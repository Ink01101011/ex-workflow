import { remaining } from "./budget.ts";
import { fail } from "./errors.ts";
import { eventIndex } from "./event-index.ts";
import { answerTo } from "./items/answer.ts";
import { runOf } from "./items/requeue.ts";
import { stageOf } from "./items/stage.ts";
import { oneLine } from "./one-line.ts";
import { openIteration, plan, type PlanOptions, type PlanReason, type Skipped } from "./planner.ts";
import { requireRole } from "./roles/require.ts";
import { isOpen, type ItemDropped } from "./items/dependents.ts";
import type {
  Brief,
  Handoff,
  Methodology,
  MethodologyName,
  Verdict,
  WorkItem,
  WorkflowState,
} from "./types.ts";

interface CompletedPayload {
  id: string;
  role: string;
  verdict: Verdict;
  produced: Handoff["produced"];
  notes: string;
  do_not: string[];
  open_questions?: string[];
}

function completions(
  state: WorkflowState<string>,
  itemId: string,
): Array<CompletedPayload & { at: string }> {
  return (eventIndex(state).completed.get(itemId) ?? []).map((i) => {
    const { payload, at } = state.events[i]!;
    return { ...(payload as CompletedPayload), at };
  });
}

const lastCompletion = (state: WorkflowState<string>, itemId: string) =>
  completions(state, itemId).at(-1);

/** The open bugs and change requests, which the briefs of the items they affect name. */
const openBugs = (state: WorkflowState<string>): WorkItem[] =>
  Object.values(state.items).filter(
    (i) => (i.type === "bug" || i.type === "change-request") && isOpen(i),
  );

export function synthesizeBrief<N extends string>(
  state: WorkflowState<N>,
  methodology: Methodology<unknown, N>,
  item: WorkItem,
): Brief;
export function synthesizeBrief(
  state: WorkflowState,
  methodology: Methodology,
  item: WorkItem,
): Brief;
export function synthesizeBrief<N extends string>(
  state: WorkflowState<N>,
  methodology: Methodology<unknown, N>,
  item: WorkItem,
): Brief {
  return briefFor(state, methodology, item, openBugs(state));
}

function briefFor<N extends string>(
  state: WorkflowState<N>,
  methodology: Methodology<unknown, N>,
  item: WorkItem,
  bugs: WorkItem[],
): Brief {
  if (!item.role)
    fail(
      "unknown-role",
      `item "${item.id}" has no role assigned`,
      "dispatch it with next() or set item.role",
      { items: [item.id] },
    );
  const role = requireRole(state, item.role);
  const upstream: Brief["upstream"] = [];
  const doNot = [...role.do_not];
  const forbidden = new Set(doNot);
  /** What a worker forbade, with its name: it is no rule of the role or of a person. */
  const forbid = (id: string, p: CompletedPayload) => {
    for (const d of p.do_not)
      if (!forbidden.has(d)) {
        forbidden.add(d);
        doNot.push(`From "${id}" (${p.role}): ${oneLine(d)}`);
      }
  };
  const sources = [
    ...item.dependsOn,
    ...(item.type === "bug" || item.type === "change-request" ? (item.affects ?? []) : []),
  ];
  for (const dep of sources) {
    const answer = answerTo(state, dep);
    if (answer) {
      upstream.push({ item: dep, by: answer.by, produced: [], notes: answer.text });
      continue;
    }
    const p = lastCompletion(state, dep);
    if (!p) continue;
    upstream.push({ item: dep, by: p.role, produced: p.produced, notes: p.notes });
    forbid(dep, p);
  }
  const own = completions(state, item.id);
  const priorHandoffs: Brief["priorHandoffs"] = own.map((p) => ({
    role: p.role,
    verdict: p.verdict,
    notes: p.notes,
    produced: p.produced,
    at: p.at,
    ...(p.verdict === "partial" ? { open_questions: p.open_questions ?? [] } : {}),
  }));
  // a role that continues its own partial run keeps what that run forbade
  for (const p of own) if (p.verdict === "partial" && p.role === item.role) forbid(item.id, p);
  const touched = new Set([item.id, ...item.dependsOn]);
  const relatedBugs: Brief["relatedBugs"] = bugs
    .filter((b) => b.id !== item.id && (b.affects ?? []).some((a) => touched.has(a)))
    .map((b) => ({ id: b.id, title: b.title, affects: b.affects ?? [] }));
  const it = openIteration(state);
  const gate = stageOf(state, item.stage).gate;
  const brief: Brief = {
    item,
    run: runOf(item),
    role,
    modelTier: role.modelTier,
    invariants: [
      ...methodology.invariants(state, item),
      ...startsWithout(state, item.id),
      ...state.agreements,
    ],
    do_not: doNot,
    acceptance: item.acceptance,
    upstream,
    priorHandoffs,
    relatedBugs,
    budgetRemaining: it ? remaining(it.budget, it.spent) : {},
  };
  if (gate) brief.gateAhead = gate;
  const context = methodology.briefContext?.(state, item);
  if (context) brief.context = context;
  if (item.type === "question" && item.parent) {
    const p = lastCompletion(state, item.parent);
    if (p) {
      brief.parent = {
        item: item.parent,
        role: p.role,
        notes: p.notes,
        produced: p.produced,
        open_questions: p.open_questions ?? [],
        do_not: p.do_not,
      };
      forbid(item.parent, p);
    }
  }
  return brief;
}

/** One line for each dropped item the item was released from: its result will not come. */
function startsWithout(state: WorkflowState<string>, itemId: string): string[] {
  return (eventIndex(state).released.get(itemId) ?? []).map((i) => {
    const { id, reason } = state.events[i]!.payload as ItemDropped;
    return oneLine(
      `Starts without the result of "${id}" (${state.items[id]?.title}), dropped: ${reason}`,
    );
  });
}

/** Open questions of finished items: the last completion per item, verdict done/needs-review, with open_questions left unanswered. */
export function openQuestions(
  state: WorkflowState<string>,
): Array<{ item: string; role: string; questions: string[]; at: string }>;
export function openQuestions(
  state: WorkflowState,
): Array<{ item: string; role: string; questions: string[]; at: string }>;
export function openQuestions(
  state: WorkflowState<string>,
): Array<{ item: string; role: string; questions: string[]; at: string }> {
  const last = new Map<string, CompletedPayload & { at: string }>();
  for (const ev of state.events) {
    if (ev.type !== "item.completed") continue;
    const p = ev.payload as CompletedPayload;
    last.delete(p.id);
    last.set(p.id, { ...p, at: ev.at });
  }
  return [...last.values()]
    .filter(
      (p) =>
        (p.verdict === "done" || p.verdict === "needs-review") &&
        (p.open_questions ?? []).length > 0,
    )
    .map((p) => ({ item: p.id, role: p.role, questions: p.open_questions ?? [], at: p.at }));
}

export interface NextResult<N extends string = MethodologyName> {
  state: WorkflowState<N>;
  briefs: Brief[];
  skipped: Skipped[];
  reason?: PlanReason;
}

export function next<N extends string>(
  state: WorkflowState<N>,
  methodology: Methodology<unknown, N>,
  opts?: PlanOptions,
): NextResult<N>;
export function next(
  state: WorkflowState,
  methodology: Methodology,
  opts?: PlanOptions,
): NextResult;
export function next<N extends string>(
  state: WorkflowState<N>,
  methodology: Methodology<unknown, N>,
  opts: PlanOptions = {},
): NextResult<N> {
  const res = plan(state, methodology, opts);
  const bugs = openBugs(res.state);
  const briefs = res.dispatched.map((d) =>
    briefFor(res.state, methodology, res.state.items[d.id]!, bugs),
  );
  return res.reason
    ? { state: res.state, briefs, skipped: res.skipped, reason: res.reason }
    : { state: res.state, briefs, skipped: res.skipped };
}
