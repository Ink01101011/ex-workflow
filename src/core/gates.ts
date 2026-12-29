import { violation } from "./violation.ts";
import { fail, failInput, idsOf } from "./errors.ts";
import { resolvedGate } from "./gate-escalation.ts";
import { advanceItem, clearRole, moveItem } from "./items/move.ts";
import { freshEvidence } from "./items/evidence.ts";
import { dropPending } from "./items/open-ends.ts";
import { getItem } from "./items/record.ts";
import { raiseBlocker } from "./items/blockers.ts";
import { endUnknownRun, hasUnrecordedRun } from "./items/unknown-run.ts";
import { endWait, waitsSince } from "./items/waiting.ts";
import { authorsOf } from "./authors.ts";
import { approverIds } from "./roles/lookup.ts";
import { appendEvent, nowOf } from "./state.ts";
import type {
  Gate,
  LeaveExit,
  Methodology,
  PendingHuman,
  Violation,
  WorkItem,
  WorkflowState,
} from "./types.ts";

export type GateResult =
  | { outcome: "pass" }
  | { outcome: "human" }
  | { outcome: "fail"; violations: Violation[] };

export function checkGate(
  state: WorkflowState<string>,
  item: WorkItem,
  gate: Gate,
  by: string,
): GateResult;
export function checkGate(state: WorkflowState, item: WorkItem, gate: Gate, by: string): GateResult;
export function checkGate(
  state: WorkflowState<string>,
  item: WorkItem,
  gate: Gate,
  by: string,
): GateResult {
  const violations: Violation[] = [];
  const fresh = freshEvidence(state, item);
  for (const kind of gate.evidence) {
    if (!fresh.some((e) => e.kind === kind)) {
      violations.push(
        violation(
          "gate:evidence",
          `gate "${gate.id}" needs evidence "${kind}" on item "${item.id}"`,
          `attach evidence { kind: "${kind}" } before approving`,
          item.id,
        ),
      );
    }
  }
  if (violations.length) return { outcome: "fail", violations };

  let needsHuman = false;
  let authors: string[] | undefined;
  for (const req of gate.requires) {
    if (req === "human") {
      if (by !== "human") needsHuman = true;
      continue;
    }
    const ok = approverIds(state, gate.id, req.capability).includes(by);
    if (!ok) {
      violations.push(
        violation(
          "gate:capability",
          `"${by}" may not approve gate "${gate.id}" (needs capability "${req.capability}" and canApprove "${gate.id}")`,
          `approve as one of: ${approverIds(state, gate.id, req.capability).join(", ") || "(no role qualifies; register one)"}`,
          item.id,
        ),
      );
      continue;
    }
    if ((authors ??= authorsOf(state, item)).includes(by)) {
      const others = approverIds(state, gate.id, req.capability).filter(
        (r) => !authors!.includes(r),
      );
      violations.push(
        violation(
          "conflict-of-interest",
          `role "${by}" did the work on "${item.id}" and may not approve it`,
          others.length
            ? `approve as a role that did none of the work: ${others.join(", ")}`
            : `register a role that did none of the work with capability "${req.capability}" and canApprove "${gate.id}"`,
          item.id,
        ),
      );
    }
  }
  if (violations.length) return { outcome: "fail", violations };
  return needsHuman ? { outcome: "human" } : { outcome: "pass" };
}

export function raisePending<N extends string>(
  state: WorkflowState<N>,
  pending: Omit<PendingHuman, "id" | "raisedAt">,
  now?: string,
): WorkflowState<N>;
export function raisePending(
  state: WorkflowState,
  pending: Omit<PendingHuman, "id" | "raisedAt">,
  now?: string,
): WorkflowState;
export function raisePending<N extends string>(
  state: WorkflowState<N>,
  pending: Omit<PendingHuman, "id" | "raisedAt">,
  now?: string,
): WorkflowState<N> {
  const at = nowOf(now);
  const id = `p${state.events.filter((e) => e.type === "pending.raised").length + 1}`;
  const entry: PendingHuman = { ...pending, id, raisedAt: at };
  let next: WorkflowState<N> = { ...state, pending: [...state.pending, entry] };
  if (pending.item) {
    const item = getItem(next, pending.item);
    if (item.status !== "awaiting_human")
      next = moveItem(next, pending.item, { status: "awaiting_human" }, "system", at);
  }
  return appendEvent(
    next,
    "pending.raised",
    "system",
    { id, kind: pending.kind, item: pending.item ?? null, gate: pending.gate ?? null },
    at,
  );
}

export function decide<N extends string>(
  state: WorkflowState<N>,
  pendingId: string,
  decision: "approve" | "reject",
  by: string,
  note: string,
  now?: string,
  methodology?: Methodology<unknown, N>,
): WorkflowState<N>;
export function decide(
  state: WorkflowState,
  pendingId: string,
  decision: "approve" | "reject",
  by: string,
  note: string,
  now?: string,
  methodology?: Methodology,
): WorkflowState;
export function decide<N extends string>(
  state: WorkflowState<N>,
  pendingId: string,
  decision: "approve" | "reject",
  by: string,
  note: string,
  now?: string,
  methodology?: Methodology<unknown, N>,
): WorkflowState<N> {
  const approved = decision === "approve";
  if (!approved && decision !== "reject")
    failInput(
      `decision must be "approve" or "reject" (got ${JSON.stringify(decision)})`,
      "pass approve or reject",
    );
  const entry = state.pending.find((p) => p.id === pendingId);
  if (!entry)
    fail(
      "unknown-pending",
      `no pending decision "${pendingId}"`,
      `open decisions: ${idsOf(state.pending)}`,
    );
  const item0 = entry.kind === "gate" && entry.item ? getItem(state, entry.item) : undefined;
  const gate0 =
    item0 &&
    (state.stages.find((s) => s.gate?.id === entry.gate)?.gate ??
      state.stages.find((s) => s.id === item0.stage)?.gate);
  // one backward scan: the item's last item.completed (does it want review?) and the pending's own
  // pending.raised, whose gate.resolved is the escalation complete() recorded (spec 27, #35, G3-1)
  let wantsReview = false;
  let done = false;
  let raised = -1;
  if (item0)
    for (let i = state.events.length - 1; i >= 0 && (!done || raised < 0); i--) {
      const e = state.events[i]!;
      const p = e.payload as { id?: string; verdict?: string } | null;
      if (!done && e.type === "item.completed" && p?.id === item0.id) {
        done = true;
        wantsReview = p.verdict === "needs-review";
      } else if (raised < 0 && e.type === "pending.raised" && p?.id === pendingId) raised = i;
    }
  const gate = gate0 && resolvedGate(state, item0.id, gate0, raised);
  const unmet = (message: string, fix: string) =>
    fail("gate-unmet", message, fix, { items: [entry.item!], rule: "gate" });
  if (item0 && gate && by !== "human") {
    const res = gate.requires.includes("human") ? undefined : checkGate(state, item0, gate, by);
    if (res?.outcome !== "pass")
      unmet(
        `"${by}" may not decide gate "${gate.id}" on "${item0.id}"`,
        `decide as one of: human${gate.requires
          .flatMap((q) => (q === "human" ? [] : approverIds(state, gate.id, q.capability)))
          .filter((r) => !authorsOf(state, item0).includes(r))
          .map((r) => `, ${r}`)
          .join("")}`,
      );
  }
  // an item that went on without the answer stays where it is, and the answer is only recorded
  const moves = item0 && waitsSince(state, item0, pendingId);
  const open = item0?.blockers.filter((b) => !b.clearedAt);
  if (moves && approved && open!.length)
    unmet(`"${item0.id}" is blocked`, `clear ${idsOf(open!)} first`);
  const at = nowOf(now);
  let next: WorkflowState<N> = {
    ...state,
    pending: state.pending.filter((p) => p.id !== pendingId),
  };
  next = appendEvent(
    next,
    "pending.decided",
    by,
    { id: pendingId, decision, note, item: entry.item ?? null, gate: entry.gate ?? null },
    at,
  );
  // raised past complete(): the decision ends a run that nothing has recorded
  const stopped =
    entry.item !== undefined && Object.hasOwn(state.items, entry.item)
      ? state.items[entry.item]!
      : undefined;
  let exit: LeaveExit | undefined;
  if (stopped && hasUnrecordedRun(state, stopped))
    ({ state: next, exit } = endUnknownRun(next, stopped, by, entry.question, at));
  if (item0) {
    const id = item0.id;
    const gateId = entry.gate ?? ((moves && gate?.id) || null);
    if (approved) {
      // the item leaves its stage with the last approval
      const asks = (p: PendingHuman) =>
        p.kind === "gate" && p.item === id && waitsSince(state, item0, p.id);
      if (moves && !next.pending.some(asks)) next = advanceItem(next, id, by, wantsReview, at);
    } else if (moves) {
      // the work will change, so what else was asked about it has no object any more
      next = dropPending(next, id, by, `"${pendingId}" was rejected`, at, "gate");
      const onFail = gate?.onFail;
      if (onFail?.action === "return-to") {
        next = clearRole(moveItem(next, id, { stage: onFail.stage, status: "todo" }, by, at), id);
        if (open!.length) next = moveItem(next, id, { status: "blocked" }, by, at);
      } else {
        const reason = `gate "${gateId ?? "?"}" rejected: ${note || "no reason given"}`;
        next = raiseBlocker(next, id, reason, by, by, at);
      }
    }
    next = appendEvent(
      next,
      approved ? "gate.passed" : "gate.failed",
      by,
      { item: id, gate: gateId, ...(!approved && { note }) },
      at,
    );
  }
  if (exit) next = methodology?.afterLeave?.(next, stopped!.id, exit, at) ?? next;
  if (methodology?.afterDecide) next = methodology.afterDecide(next, entry, decision, by, note, at);
  // nobody else moves an item whose last decision was no gate
  return stopped ? endWait(next, stopped.id, by, at) : next;
}
