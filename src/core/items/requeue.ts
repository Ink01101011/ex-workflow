import { atWork } from "./running.ts";
import type { ItemStatus, Transition, WorkItem, WorkflowState } from "../types.ts";
import { moveItem } from "./move.ts";
import { getItem } from "./record.ts";

/**
 * Put an in-progress item back where its last dispatch took it from: the same stage, waiting for
 * review when it was pulled from `review`, else `todo`. The role is kept, so the same role is
 * briefed again. A move between stages while in progress is not a dispatch.
 */
export function returnToQueue<N extends string>(
  state: WorkflowState<N>,
  itemId: string,
  by: string,
  now: string,
): WorkflowState<N> {
  return moveItem(state, itemId, queueOf(getItem(state, itemId)), by, now);
}

/**
 * Where an item that was in progress waits when its run ends without completing: the place its last
 * dispatch took it from. The one answer for `partial`, `escalate`, `releaseItem` and a cleared blocker.
 */
export function queueOf(item: WorkItem): { stage: string; status: ItemStatus } {
  const from = lastDispatch(item)?.from;
  return {
    stage: from?.stage ?? item.stage,
    status: from?.status === "review" ? "review" : "todo",
  };
}

/** The number of the item's latest run, counted from 1; 0 before the first. */
export const runOf = (item: WorkItem): number =>
  item.transitions.filter((t) => atWork(t.to) && !atWork(t.from)).length;

/** The transition that started the item's current run; undefined when it was never dispatched. */
export function lastDispatch(item: WorkItem): Transition | undefined {
  for (let i = item.transitions.length - 1; i >= 0; i--) {
    const t = item.transitions[i]!;
    if (atWork(t.to) && !atWork(t.from)) return t;
  }
  return undefined;
}
