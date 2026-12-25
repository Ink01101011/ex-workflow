import { failInput } from "../errors.ts";
import { appendEvent, nowOf } from "../state.ts";
import type { Methodology, Transition, WorkItem, WorkflowState } from "../types.ts";
import { getItem, putItem } from "./record.ts";
import { endUnknownRun, hasUnrecordedRun } from "./unknown-run.ts";
import { placeAfterWait } from "./waiting.ts";

export function raiseBlocker<N extends string>(
  state: WorkflowState<N>,
  id: string,
  reason: string,
  owner: string,
  by: string,
  now?: string,
): WorkflowState<N>;
export function raiseBlocker(
  state: WorkflowState,
  id: string,
  reason: string,
  owner: string,
  by: string,
  now?: string,
): WorkflowState;
export function raiseBlocker<N extends string>(
  state: WorkflowState<N>,
  id: string,
  reason: string,
  owner: string,
  by: string,
  now?: string,
): WorkflowState<N> {
  const item = getItem(state, id);
  const at = nowOf(now);
  const blockerId = `${id}-b${item.blockers.length + 1}`;
  const t: Transition | null =
    item.status === "blocked"
      ? null
      : {
          from: { stage: item.stage, status: item.status },
          to: { stage: item.stage, status: "blocked" },
          at,
          by,
        };
  const updated: WorkItem = {
    ...item,
    status: "blocked",
    blockers: [...item.blockers, { id: blockerId, reason, owner, raisedAt: at }],
    transitions: t ? [...item.transitions, t] : item.transitions,
  };
  const next = putItem(state, updated);
  return appendEvent(
    next,
    "blocker.raised",
    by,
    { id, blocker: blockerId, reason, owner, transition: t && { from: t.from, to: t.to } },
    at,
  );
}

/**
 * Close one blocker. With the last one the item goes back to where it waited before: an item blocked
 * during a run returns to the queue it was dispatched from (`queueOf`). An item that is no longer
 * blocked, because something moved it meanwhile, stays where it is; one that still has a pending
 * decision waits for that again. A run that a blocker raised past
 * `complete()` had stopped is recorded as `releaseItem` does; pass the methodology, so that its
 * `afterLeave` can keep its own bookkeeping in step.
 */
export function clearBlocker<N extends string>(
  state: WorkflowState<N>,
  id: string,
  blockerId: string,
  by: string,
  now?: string,
  note?: string,
  methodology?: Methodology<unknown, N>,
): WorkflowState<N>;
export function clearBlocker(
  state: WorkflowState,
  id: string,
  blockerId: string,
  by: string,
  now?: string,
  note?: string,
): WorkflowState;
export function clearBlocker<N extends string>(
  state: WorkflowState<N>,
  id: string,
  blockerId: string,
  by: string,
  now?: string,
  note?: string,
  methodology?: Methodology<unknown, N>,
): WorkflowState<N> {
  const item = getItem(state, id);
  const idx = item.blockers.findIndex((b) => b.id === blockerId && !b.clearedAt);
  if (idx < 0)
    failInput(
      `item "${id}" has no open blocker "${blockerId}"`,
      `open blockers: ${
        item.blockers
          .filter((b) => !b.clearedAt)
          .map((b) => b.id)
          .join(", ") || "(none)"
      }`,
      { items: [id] },
    );
  const at = nowOf(now);
  const blockers = item.blockers.map((b, i) => (i === idx ? { ...b, clearedAt: at } : b));
  const leaves = item.status === "blocked" && blockers.every((b) => b.clearedAt);
  // one that was asked about meanwhile waits for that decision again
  const { redo, ...after } = placeAfterWait(state, item);
  const asked = redo && state.pending.some((p) => p.item === id);
  const to = asked ? { stage: item.stage, status: "awaiting_human" as const } : after;
  const { role: _r, ...noRole } = item;
  const t: Transition | null = leaves
    ? { from: { stage: item.stage, status: "blocked" }, to, at, by }
    : null;
  const updated: WorkItem = {
    ...(redo && !asked && leaves ? (noRole as WorkItem) : item),
    ...(leaves ? to : {}),
    blockers,
    transitions: t ? [...item.transitions, t] : item.transitions,
  };
  const run = leaves && hasUnrecordedRun(state, item);
  const left = run
    ? endUnknownRun(state, item, by, item.blockers[idx]!.reason, at)
    : { state, exit: undefined };
  const next = appendEvent(
    putItem(left.state, updated),
    "blocker.cleared",
    by,
    { id, blocker: blockerId, transition: t && { from: t.from, to: t.to }, note: note ?? null },
    at,
  );
  return (left.exit && methodology?.afterLeave?.(next, id, left.exit, at)) ?? next;
}
