// ADLC C3 (ex-workflow #62, docs/adlc/specs/C3-spec.md D18): a guarded gate refused what a run brought. A
// new run would meet the same gate, so the question is about the gate: ask it again, or work again.
import { EVIDENCE_ITEM_FIELDS } from "../common/adlc/acceptance.ts";
import type { Timestamp } from "../common/adlc/types.ts";
import { raisePending } from "../core/gates.ts";
import { moveItem } from "../core/items/move.ts";
import { queueOf } from "../core/items/requeue.ts";
import { waits } from "../core/items/waiting.ts";
import { appendEvent } from "../core/state.ts";
import type { Event, WorkflowState } from "../core/types.ts";
import { changesPlan } from "../interface/config-events.ts";

type Payload = Record<string, unknown> | null;

/** The stage whose gate this is. */
const stageOfGate = (state: WorkflowState<string>, gateId: string) =>
  state.stages.find((s) => s.gate?.id === gateId);

/**
 * Raises the question of a gate and lets the item wait at it, as the engine does: what is verified
 * there counts there. The record is that of a gate that asks a person, so no role can take the decision,
 * by whatever door.
 */
export function askAtGate<N extends string>(
  state: WorkflowState<N>,
  itemId: string,
  gateId: string,
  question: string,
  now: Timestamp,
): WorkflowState<N> {
  const { id: stage, gate } = stageOfGate(state, gateId)!;
  const { requires, evidence } = gate!;
  const payload = {
    item: itemId,
    gate: gateId,
    requires: [...requires.filter((r) => r !== "human"), "human"],
    evidence,
    reason: { refused: true },
  };
  const { stage: queue, status } = state.items[itemId]!;
  // a pull can have taken it into this stage from another one, and the end of its run took it back
  const there = queue === stage ? state : moveItem(state, itemId, { stage, status }, "system", now);
  const noted = appendEvent(there, "gate.resolved", "system", payload, now);
  return raisePending(noted, { kind: "gate", item: itemId, gate: gateId, question }, now);
}

const raisedAt = (state: WorkflowState<string>, pendingId: string): number =>
  state.events.findIndex(
    (e) => e.type === "pending.raised" && (e.payload as Payload)?.id === pendingId,
  );

/** The gate that a question is about, as long as the item has not moved to another stage since. */
export function gateAsked(
  state: WorkflowState<string>,
  itemId: string,
  pendingId: string,
): string | undefined {
  const at = raisedAt(state, pendingId);
  // a question about a run names no gate
  const { gate } = (state.events[at]?.payload ?? {}) as { gate?: unknown };
  if (typeof gate !== "string" || !stageOfGate(state, gate)) return undefined;
  const moved = state.events.slice(at + 1).some((e) => {
    const { id, from, to } = (e.payload ?? {}) as {
      id?: unknown;
      from?: { stage?: unknown };
      to?: { stage?: unknown };
    };
    return e.type === "item.transition" && id === itemId && from?.stage !== to?.stage;
  });
  return moved ? undefined : gate;
}

/** Does the event change what the question showed: the text of the item, its plan or its subject? */
function changes({ type, payload }: Event, itemId: string): boolean {
  if (changesPlan({ type, payload }, itemId)) return true;
  const p = payload as Payload;
  if (type === "evidence.subject") return p?.item === itemId;
  if (type !== "item.edited" || p?.id !== itemId) return false;
  const { changed } = p;
  return !Array.isArray(changed) || changed.some((k) => EVIDENCE_ITEM_FIELDS.includes(k));
}

/** The event that changed what the question showed, when there is one: a word is only about that. */
export function changedSince(
  state: WorkflowState<string>,
  itemId: string,
  pendingId: string,
): string | undefined {
  const event = state.events.slice(raisedAt(state, pendingId) + 1).find((e) => changes(e, itemId));
  return event && `${event.type} at seq:${event.seq}`;
}

/** Back to the stage from which its run was pulled: the planner looks for it there. */
export function leaveGate<N extends string>(
  state: WorkflowState<N>,
  itemId: string,
  now: Timestamp,
): WorkflowState<N> {
  const item = state.items[itemId]!;
  const queue = queueOf(item);
  if (item.stage === queue.stage) return state;
  const status = waits(item.status) ? item.status : queue.status;
  return moveItem(state, itemId, { stage: queue.stage, status }, "system", now);
}
