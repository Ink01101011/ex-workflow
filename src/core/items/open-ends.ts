import { appendEvent } from "../state.ts";
import type { PendingHuman, WorkflowState } from "../types.ts";
import { getItem, patchItem } from "./record.ts";

/** Close the item's open blockers and pending decisions, so nothing can bring it back later. */
export function closeOpenEnds<N extends string>(
  state: WorkflowState<N>,
  id: string,
  by: string,
  reason: string,
  at: string,
): WorkflowState<N> {
  const open = getItem(state, id).blockers.filter((b) => !b.clearedAt);
  let s = open.length
    ? patchItem(state, id, (i) => ({
        ...i,
        blockers: i.blockers.map((b) => (b.clearedAt ? b : { ...b, clearedAt: at })),
      }))
    : state;
  for (const b of open)
    s = appendEvent(s, "blocker.cleared", by, { id, blocker: b.id, reason }, at);
  return dropPending(s, id, by, reason, at);
}

/** Close the item's pending decisions unanswered: all of them, or those of one kind. */
export function dropPending<N extends string>(
  state: WorkflowState<N>,
  id: string,
  by: string,
  reason: string,
  at: string,
  kind?: PendingHuman["kind"],
): WorkflowState<N> {
  const goes = (p: PendingHuman) => p.item === id && (kind === undefined || p.kind === kind);
  let s = state;
  for (const p of state.pending.filter(goes))
    s = appendEvent(
      { ...s, pending: s.pending.filter((x) => x !== p) },
      "pending.dropped",
      by,
      { id: p.id, item: id, reason },
      at,
    );
  return s;
}
