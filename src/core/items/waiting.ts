import { atWork } from "./running.ts";
import type { ItemStatus, WorkItem, WorkflowState } from "../types.ts";
import { clearRole, moveItem } from "./move.ts";
import { getItem } from "./record.ts";
import { queueOf } from "./requeue.ts";
import { stageOf } from "./stage.ts";

export const waits = (status: ItemStatus): boolean =>
  status === "blocked" || status === "awaiting_human";

/**
 * Where an item that is blocked or waits for a decision goes when nothing holds it any more: back to
 * the queue its run was started from, or to the status it had when it did not run. An item that was
 * blocked while it waited for a decision was rejected: its stage is done again, and the planner
 * chooses the role (`redo`). A move between stages while the item waits is skipped.
 */
export function placeAfterWait(
  state: WorkflowState<string>,
  item: WorkItem,
): { stage: string; status: ItemStatus; redo?: true } {
  const { stage, transitions } = item;
  let now = item.status;
  for (let i = transitions.length - 1; i >= 0; i--) {
    const { from, to } = transitions[i]!;
    if (to.status !== now || from.status === now) continue;
    if (atWork(from)) return queueOf(item);
    if (!waits(from.status)) return { stage, status: from.status };
    if (now === "blocked")
      return { stage, status: stageOf(state, stage).review ? "review" : "todo", redo: true };
    now = from.status;
  }
  return { stage, status: "todo" };
}

/**
 * Send an item that waits for a decision, while none about it is open, back to work; one with an open
 * blocker is blocked there. Any other item stays as it is.
 */
export function endWait<N extends string>(
  state: WorkflowState<N>,
  id: string,
  by: string,
  at: string,
): WorkflowState<N> {
  const item = getItem(state, id);
  if (item.status !== "awaiting_human" || state.pending.some((p) => p.item === id)) return state;
  const { redo, ...to } = placeAfterWait(state, item);
  let s = moveItem(state, id, to, by, at);
  if (redo) s = clearRole(s, id);
  return item.blockers.some((b) => !b.clearedAt)
    ? moveItem(s, id, { status: "blocked" }, by, at)
    : s;
}

/**
 * Is the decision still about the item as it is: has the item waited, blocked or not, ever since the
 * question was asked? If not, it went on without the answer and may be in another stage.
 */
export function waitsSince(
  state: WorkflowState<string>,
  { id, status }: WorkItem,
  pendingId: string,
): boolean {
  if (!waits(status)) return false;
  let left = false;
  for (let i = state.events.length - 1; i >= 0; i--) {
    const { type, payload } = state.events[i]!;
    const p = payload as {
      id?: unknown;
      to?: { status: ItemStatus };
      transition?: { to: { status: ItemStatus } } | null;
    } | null;
    if (type === "pending.raised" && p?.id === pendingId) return !left;
    const to = p?.id === id ? (type === "item.transition" ? p.to : p.transition?.to) : undefined;
    if (to && !waits(to.status)) left = true;
  }
  return true;
}
