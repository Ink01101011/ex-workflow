// Policy `withTrustedEvidence` (ADLC C5, ex-workflow #61, docs/adlc/specs/C5-spec.md section 7): a
// guarded gate opens only on accepted, fresh evidence of the evidence book, at high risk also on an
// independent review. It only adds: what the wrapped methodology refuses stays refused.
import type { ArtifactSubject } from "../common/adlc/evidence-book.ts";
import { riskEscalation } from "../common/risk/escalation.ts";
import { fail, failInput } from "../core/errors.ts";
import { checkGate } from "../core/gates.ts";
import { freshEvidence } from "../core/items/evidence.ts";
import { appendEvent } from "../core/state.ts";
import type {
  Action,
  Event,
  GateEscalation,
  Handoff,
  Methodology,
  PendingHuman,
  Violation,
  WorkItem,
  WorkflowState,
} from "../core/types.ts";
import { violation } from "../core/violation.ts";
import { trustedEvidence, type TrustedItem } from "./evidence-state.ts";
import {
  trustedOptions,
  type TrustedEvidenceOptions,
  type TrustedEvidenceSettings,
} from "./trusted-evidence-options.ts";

export type { TrustedEvidenceOptions } from "./trusted-evidence-options.ts";

type State = WorkflowState<string>;
/** What a gate was judged on: `problems` is empty exactly when the evidence is good. */
interface Judgement {
  gate: string;
  problems: Violation[];
  reports: string[];
  subject?: ArtifactSubject;
}

const RULE = "trusted-evidence";
/** The verdicts that do not ask to pass a gate; every other one is judged. */
const STAYS: readonly unknown[] = ["rework", "blocked", "escalate", "partial"];

const isObj = (x: unknown): x is Record<string, unknown> =>
  typeof x === "object" && x !== null && !Array.isArray(x);
const payloadOf = (e: Event | undefined): Record<string, unknown> =>
  isObj(e?.payload) ? e.payload : {};
const itemOf = (state: State, id: unknown): WorkItem | undefined =>
  typeof id === "string" && Object.hasOwn(state.items, id) ? state.items[id] : undefined;
const guardedGateOf = (state: State, stage: unknown, o: TrustedEvidenceSettings) => {
  const gate = state.stages.find((s) => s.id === stage)?.gate?.id;
  return gate !== undefined && o.gates.includes(gate) ? gate : undefined;
};
const stageIn = (x: unknown): unknown => (isObj(x) ? x.stage : undefined);

/** Has the item always been of this type? An edit to `question` must not be a way past a gate. */
const always = (state: State, item: WorkItem | undefined, type: WorkItem["type"]): boolean =>
  item?.type === type &&
  !state.events.some((e) => {
    const { id, changed } = payloadOf(e);
    return (
      e.type === "item.edited" &&
      id === item.id &&
      !(Array.isArray(changed) && !changed.includes("type"))
    );
  });

function missingGates(state: State, o: TrustedEvidenceSettings): Violation[] {
  return o.gates
    .filter((id) => !state.stages.some((s) => s.gate?.id === id))
    .map((id) =>
      violation(
        RULE,
        `no stage has the guarded gate "${id}"`,
        "guard a gate that a stage has; the gate of a phase cannot be guarded here",
      ),
    );
}

/** Why the item counts as high risk at the gate, and the level found (D41). */
function riskOf(state: State, item: WorkItem, gate: string, o: TrustedEvidenceSettings) {
  const asked = { id: gate, requires: [], evidence: [], onFail: { action: "block" as const } };
  const level = riskEscalation(state, item, asked, { gates: [gate] })?.reason.level ?? "critical";
  // whoever names a danger is heard, also an assessor whose level does not count
  const factor = freshEvidence(state, item)
    .filter((e) => e.kind === "risk-assessment")
    .flatMap((e) => (isObj(e.data) && Array.isArray(e.data.factors) ? e.data.factors : []))
    .find((f) => o.highRisk.irreversibleFactors.includes(f as string)) as string | undefined;
  const high = factor !== undefined || (o.highRisk.levels as string[]).includes(level);
  return { level, factor: factor ?? null, high };
}

/** What is wrong with the evidence that decides for its kind; undefined when it is good. */
function flaw(x: TrustedItem, o: TrustedEvidenceSettings): string | undefined {
  const { report, evidence } = x;
  const host = [report.hostId, evidence.hostId, evidence.verifier.hostId].find(
    (h) => !o.trustedHosts.includes(h),
  );
  if (host !== undefined) return `comes from host "${host}", which is not trusted`;
  if (evidence.result !== "succeeded") return `says ${evidence.result}`;
  // evidence can say succeeded inside a run that failed or timed out
  return report.outcome === "succeeded" ? undefined : `is of a run that ended ${report.outcome}`;
}

/** The evidence of the item for a guarded gate, with the item placed in `stage`. */
function judge(
  state: State,
  item: WorkItem,
  stage: string,
  gate: string,
  o: TrustedEvidenceSettings,
): Judgement {
  const problems = missingGates(state, o);
  const reports = new Set<string>();
  const bad = (what: string, fix: string) =>
    problems.push(violation(RULE, `gate "${gate}" on "${item.id}": ${what}`, fix, item.id));
  const read = trustedEvidence(state, item, stage);
  if (!read.ok) {
    const why = read.rejections.map((r) => `${r.path} ${r.message}`).join("; ");
    bad(`the evidence cannot be read: ${why}`, "repair the evidence book or the event it names");
    return { gate, problems, reports: [] };
  }
  const { subject, items } = read.value;
  if (!subject) {
    bad("no commit and artifact are recorded", "record the subject, then verify it");
    return { gate, problems, reports: [] };
  }
  if (o.integratedGates.includes(gate) && subject.stage !== "integrated")
    bad("the artifact is not integrated", "integrate it, record the subject and verify it again");

  /** The last evidence of the kind that is not stale decides (D35). */
  const deciding = (kind: string): TrustedItem | undefined => {
    const all = items.filter((x) => x.evidence.kind === kind);
    const last = all.filter((x) => x.stale.length === 0).at(-1);
    const old = all.at(-1);
    const why = last ? flaw(last, o) : old ? `is stale (${old.stale.join(", ")})` : "is missing";
    if (why === undefined) reports.add(last!.report.id);
    else bad(`accepted evidence "${kind}" ${why}`, `run "${kind}" on the current artifact`);
    return why === undefined ? last : undefined;
  };
  for (const { kind, harness } of o.checks) {
    const x = deciding(kind);
    if (x && !harness.includes(x.evidence.harnessDigest ?? ""))
      bad(`"${kind}" ran on a harness that is not pinned`, "run it with a pinned harness");
  }
  if (riskOf(state, { ...item, stage }, gate, o).high) {
    const x = deciding(o.review.kind);
    if (x && !x.independent)
      bad(
        `the review by "${x.evidence.verifier.role}" is not independent of the authors`,
        "let another role and another actor review it",
      );
  }
  return { gate, problems, reports: [...reports], subject };
}

/** Throws `gate-unmet` when a judgement has a problem: nothing of the call is stored then. */
function assertTrusted(judged: readonly Judgement[], item?: string): void {
  const all = judged.flatMap((j) => j.problems);
  if (all.length)
    fail("gate-unmet", all.map((v) => v.message).join("; "), all.map((v) => v.fix).join("; "), {
      ...(item !== undefined ? { items: [item] } : {}),
      rule: RULE,
    });
}

function recordTrusted<N extends string>(
  state: WorkflowState<N>,
  item: string,
  judged: readonly Judgement[],
  now: string,
): WorkflowState<N> {
  let next = state;
  for (const { gate, reports, subject } of judged)
    next = appendEvent(next, "gate.trusted", "system", { item, gate, reports, subject }, now);
  return next;
}

function checkAction(state: State, action: Action, o: TrustedEvidenceSettings): Violation[] {
  if (action.type === "init") return missingGates(state, o);
  if (action.type !== "item.complete") return [];
  const { handoff } = (action.payload ?? {}) as { handoff?: Handoff };
  if (STAYS.includes(handoff?.verdict)) return [];
  const item = itemOf(state, handoff?.item);
  if (!item)
    return [violation(RULE, "the completion names no item", "complete an item that exists")];
  const missing = missingGates(state, o);
  if (item.type === "question") {
    if (always(state, item, "question")) return missing;
    // its completion goes to the last stage and passes no gate on the way
    const here = Math.max(
      0,
      state.stages.findIndex((s) => s.id === item.stage),
    );
    return state.stages.slice(here).some((s) => guardedGateOf(state, s.id, o) !== undefined)
      ? [
          ...missing,
          violation(
            RULE,
            `"${item.id}" was made a question and would pass its gates unseen`,
            "give the item its former type back",
            item.id,
          ),
        ]
      : missing;
  }
  const gate = guardedGateOf(state, item.stage, o);
  return gate === undefined ? missing : judge(state, item, item.stage, gate, o).problems;
}

/** The guarded gate this completion passed, judged on what is stored now. */
function judgeCompletion(state: State, itemId: string, o: TrustedEvidenceSettings): Judgement[] {
  const { events } = state;
  let i = events.length - 1;
  while (i >= 0 && !(events[i]!.type === "item.completed" && payloadOf(events[i]).id === itemId))
    i--;
  // complete() writes item.transition, gate.passed, item.completed in this order
  const passed = events[i - 1];
  const { item: id, gate } = payloadOf(passed);
  const item = itemOf(state, itemId);
  if (passed?.type !== "gate.passed" || id !== itemId || !item) return [];
  if (!o.gates.includes(gate as string)) return [];
  const left = stageIn(payloadOf(events[i - 2]).from);
  return [judge(state, item, typeof left === "string" ? left : item.stage, gate as string, o)];
}

/**
 * The guarded gates an approval is about: the one the entry names, the one core recorded as passed
 * and the one of the stage the item left, because `raisePending` takes any gate name (N59).
 */
function judgeApproval(
  state: State,
  entry: PendingHuman,
  by: string,
  o: TrustedEvidenceSettings,
): { judged: Judgement[]; passed: boolean } {
  const { events } = state;
  let i = events.length - 1;
  while (i >= 0 && !(events[i]!.type === "pending.decided" && payloadOf(events[i]).id === entry.id))
    i--;
  const after = i < 0 ? [] : events.slice(i + 1);
  const move = after.find((e) => e.type === "item.transition" && payloadOf(e).id === entry.item);
  const { from, to } = payloadOf(move);
  const done = isObj(to) && to.status === "done";
  const left = stageIn(from) !== stageIn(to) || done ? stageIn(from) : undefined;
  const pass = after.find((e) => e.type === "gate.passed" && payloadOf(e).item === entry.item);
  const named = [guardedGateOf(state, left, o), entry.gate, payloadOf(pass).gate];
  const gates = [...new Set(named)].filter((g): g is string => o.gates.includes(g as string));
  const item = itemOf(state, entry.item);
  const judged = gates.map((gate): Judgement => {
    if (!item) {
      const why = `gate "${gate}" is guarded, but decision "${entry.id}" is about no item`;
      return {
        gate,
        problems: [violation(RULE, why, "ask about the item, or do not guard this gate")],
        reports: [],
      };
    }
    const stage = typeof left === "string" ? left : item.stage;
    const j = judge(state, item, stage, gate, o);
    const placed = { ...item, stage };
    // a question raised by hand carries no escalation, so what high risk asks is asked here too
    if (by !== "human" && riskOf(state, placed, gate, o).high) {
      const asked = { id: gate, requires: o.highRisk.requires, evidence: [] };
      const res = checkGate(state, placed, { ...asked, onFail: { action: "block" } }, by);
      if (res.outcome !== "pass")
        j.problems.push(
          violation(
            RULE,
            `"${by}" may not approve gate "${gate}" on "${item.id}" at high risk`,
            "let a person decide",
            item.id,
          ),
        );
    }
    return j;
  });
  return { judged, passed: pass !== undefined };
}

/** A hook may return anything; core skips what is malformed, so it must not break the merge. */
const entries = <T>(x: T[] | undefined): T[] => (x === undefined || x === null ? [] : [x].flat());

/**
 * `methodology` with the policy: `complete()` and `decide()` pass a gate of `options.gates` only on
 * trusted, fresh evidence. The unwrapped methodology is not guarded; `untrustedPasses` finds what
 * went that way. Invalid options fail `invalid-input` here, once.
 */
export function withTrustedEvidence<C, N extends string>(
  methodology: Methodology<C, N>,
  options: TrustedEvidenceOptions,
): Methodology<C, N> {
  const o = trustedOptions(options, "withTrustedEvidence");
  const { afterComplete, afterDecide, escalateGate } = methodology;
  return {
    ...methodology,
    rules: [
      ...methodology.rules,
      { id: RULE, severity: "error", check: (state, action) => checkAction(state, action, o) },
    ],
    escalateGate(state, item, gate) {
      const prior = escalateGate?.call(methodology, state, item, gate);
      if (!o.gates.includes(gate.id)) return prior;
      const { level, factor, high } = riskOf(state, item, gate.id, o);
      return {
        requires: [...entries(prior?.requires), ...(high ? o.highRisk.requires : [])],
        evidence: entries(prior?.evidence),
        reason: { ...prior?.reason, "trusted-level": level, "trusted-factor": factor },
      } satisfies GateEscalation;
    },
    afterComplete(state, itemId, now) {
      const judged = judgeCompletion(state, itemId, o);
      assertTrusted(judged, itemId);
      const next = recordTrusted(state, itemId, judged, now);
      return afterComplete ? afterComplete.call(methodology, next, itemId, now) : next;
    },
    afterDecide(state, entry, decision, by, note, now) {
      let next = state;
      if (decision === "approve") {
        const { judged, passed } = judgeApproval(state, entry, by, o);
        assertTrusted(judged, entry.item);
        if (passed) next = recordTrusted(state, entry.item!, judged, now);
      }
      return afterDecide
        ? afterDecide.call(methodology, next, entry, decision, by, note, now)
        : next;
    },
  };
}

/** Gate and item of a pass that cannot be named. */
const UNKNOWN = "?";

/** The guarded gates a move goes past: the one of the stage it leaves and those it jumps over. */
function gatesPassed(
  state: State,
  item: WorkItem | undefined,
  from: unknown,
  to: Record<string, unknown>,
  o: TrustedEvidenceSettings,
): string[] {
  if (to.status === "dropped" || (to.stage === from && to.status !== "done")) return [];
  if (always(state, item, "question")) return [];
  const rank = (stage: unknown) => state.stages.findIndex((s) => s.id === stage);
  const start = rank(from);
  // the stage was renamed or removed since, so nobody can say which gate it had
  if (start < 0) return [UNKNOWN];
  const listed = rank(to.stage);
  let end = to.status === "done" ? Math.max(listed, start + 1) : listed;
  if (listed < 0) end = start + 1;
  // an approved change request goes from its first stage to the end; it is no delivery
  if (always(state, item, "change-request")) end = Math.min(end, start + 1);
  return state.stages.slice(start, Math.max(start, end)).flatMap((s) => {
    const gate = guardedGateOf(state, s.id, o);
    return gate === undefined ? [] : [gate];
  });
}

/**
 * Every pass of a guarded gate after event `since` that no `gate.trusted` event of the same step
 * confirms: `complete()` or `decide()` with the unwrapped methodology, `moveItem`, a ceremony. A
 * move out of a stage that no longer exists is listed too, with the gate `?`.
 */
export function untrustedPasses(
  state: WorkflowState<string>,
  options: TrustedEvidenceOptions,
  since = 0,
): { item: string; gate: string; seq: number }[] {
  const o = trustedOptions(options, "untrustedPasses");
  if (!Number.isSafeInteger(since) || since < 0)
    failInput("untrustedPasses: since must be an event position", "pass 0 or the seq of an event");
  type Pass = { item: string; gate: string; seq: number };
  const out: Pass[] = [];
  const open = new Map<string, Pass[]>();
  for (const e of state.events) {
    if (e.seq <= since) continue;
    const p = payloadOf(e);
    const { seq } = e;
    const move = e.type === "item.transition" ? p : p.transition;
    // an answer about an item that already moved on does not confirm that move
    if (e.type === "pending.decided" && typeof p.item === "string") {
      out.push(...(open.get(p.item) ?? []));
      open.delete(p.item);
    }
    if (isObj(move)) {
      const { from, to } = move;
      if (typeof p.id !== "string" || !isObj(from) || !isObj(to)) {
        out.push({ item: UNKNOWN, gate: UNKNOWN, seq });
        continue;
      }
      const id = p.id;
      // the next move ends the step: a later pass does not confirm an earlier one
      out.push(...(open.get(id) ?? []));
      const gates = gatesPassed(state, itemOf(state, id), from.stage, to, o);
      open.set(
        id,
        gates.map((gate) => ({ item: id, gate, seq })),
      );
    } else if (e.type === "gate.passed" && o.gates.includes(p.gate as string)) {
      const id = String(p.item);
      const gate = p.gate as string;
      const now = open.get(id) ?? [];
      if (!now.some((x) => x.gate === gate)) open.set(id, [...now, { item: id, gate, seq }]);
    } else if (e.type === "gate.trusted") {
      const id = String(p.item);
      const rest = (open.get(id) ?? []).filter((x) => x.gate !== p.gate && x.gate !== UNKNOWN);
      open.set(id, rest);
    }
  }
  for (const rest of open.values()) out.push(...rest);
  // no Array#toSorted: it needs Node 20
  // oxlint-disable-next-line unicorn/no-array-sort
  return out.sort((a, b) => a.seq - b.seq);
}
