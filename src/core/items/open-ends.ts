import { appendEvent } from "../state.ts";
import type { WorkflowState } from "../types.ts";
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
  const pending = s.pending.filter((p) => p.item === id);
  if (pending.length) s = { ...s, pending: s.pending.filter((p) => p.item !== id) };
  for (const p of pending)
    s = appendEvent(s, "pending.dropped", by, { id: p.id, item: id, reason }, at);
  return s;
}
