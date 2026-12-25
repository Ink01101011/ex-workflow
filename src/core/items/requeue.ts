import type { Transition, WorkItem, WorkflowState } from "../types.ts";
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
  const from = lastDispatch(getItem(state, itemId))?.from;
  const status = from?.status === "review" ? "review" : "todo";
  return moveItem(state, itemId, from ? { stage: from.stage, status } : { status }, by, now);
}

/** The transition that started the item's current run; undefined when it was never dispatched. */
export function lastDispatch(item: WorkItem): Transition | undefined {
  for (let i = item.transitions.length - 1; i >= 0; i--) {
    const t = item.transitions[i]!;
    if (t.to.status === "in_progress" && t.from.status !== "in_progress") return t;
  }
  return undefined;
}
