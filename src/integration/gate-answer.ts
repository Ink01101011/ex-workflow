// ADLC C3 (ex-workflow #62, docs/adlc/specs/C3-spec.md D18): what a person's answer to the question of a
// refused gate does. The question itself is in gate-question.ts.
import type { Timestamp } from "../common/adlc/types.ts";
import { complete } from "../core/complete.ts";
import { decide } from "../core/gates.ts";
import { moveItem } from "../core/items/move.ts";
import { runOf } from "../core/items/requeue.ts";
import type { Methodology, PendingHuman, WorkflowState } from "../core/types.ts";
import { leaveGate } from "./gate-question.ts";
import type { Attempt } from "./record.ts";

/** The word of a person on the question `id`. */
interface Word {
  id: string;
  by: string;
  note: string;
}

/**
 * Lets the item pass its gate on the word of a person. The completion is tried first, in a state that
 * nobody keeps: all that would have kept the gate from asking its own question refuses here too. Throws
 * what the engine throws.
 */
export function approveAtGate<N extends string>(
  state: WorkflowState<N>,
  methodology: Methodology<unknown, N>,
  { ref: { itemId }, role, model, review }: Attempt,
  { id, by, note }: Word,
  now: Timestamp,
): WorkflowState<N> {
  // the trial is no run: a recorded move would be one that nobody is known to have done
  const item = { ...state.items[itemId]!, status: "in_progress" as const };
  const at = { ...state, items: { ...state.items, [itemId]: item } };
  const as = item.role ?? role;
  const handoff = {
    item: itemId,
    role: as,
    run: runOf(item),
    produced: [],
    notes: "",
    do_not: [],
    open_questions: [],
  };
  const line = {
    item: itemId,
    role: as,
    model,
    tokensIn: 0,
    tokensOut: 0,
    durationMs: 0,
    startedAt: now,
    endedAt: now,
    estimate: true,
  };
  complete(at, methodology, handoff, line, now);
  const passed = decide(state, id, "approve", by, note, now, methodology);
  // the engine reads this wish from a completion that it accepted
  return review && passed.items[itemId]!.status === "todo"
    ? moveItem(passed, itemId, { status: "review" }, by, now)
    : passed;
}

/** Puts the item back in its queue: the question is closed as one about its run, and no gate is passed. */
export function workAgain<N extends string>(
  state: WorkflowState<N>,
  methodology: Methodology<unknown, N>,
  itemId: string,
  { id, by, note }: Word,
  now: Timestamp,
): WorkflowState<N> {
  const aboutRun = ({ gate: _g, ...p }: PendingHuman): PendingHuman => ({ ...p, kind: "decision" });
  const pending = state.pending.map((p) => (p.id === id ? aboutRun(p) : p));
  const decided = decide({ ...state, pending }, id, "approve", by, note, now, methodology);
  return leaveGate(decided, itemId, now);
}
