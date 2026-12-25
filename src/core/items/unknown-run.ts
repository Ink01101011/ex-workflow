import { addSpent } from "../budget.ts";
import { openIteration } from "../planner.ts";
import { appendEvent } from "../state.ts";
import type { LeaveExit, WorkItem, WorkflowState } from "../types.ts";
import { lastDispatch } from "./requeue.ts";

/** What such a run adds to a spend with `addSpent`: its turn, and no invented figure. */
export const UNKNOWN_USAGE = /* @__PURE__ */ Object.freeze({
  tokensIn: 0,
  tokensOut: 0,
  durationMs: 0,
});

/**
 * Record that the item's current run ended and nobody knows what it used: an `item.released` event,
 * no accounting line, and one turn for the open iteration when it committed or holds the item.
 * `item` is the item as it was before it left.
 */
export function endUnknownRun<N extends string>(
  state: WorkflowState<N>,
  item: WorkItem,
  by: string,
  reason: string,
  at: string,
): { state: WorkflowState<N>; exit: LeaveExit } {
  const it = openIteration(state);
  const charged = it !== undefined && (it.committed.includes(item.id) || item.iteration === it.id);
  const next = charged
    ? {
        ...state,
        iterations: state.iterations.map((x) =>
          x.id === it.id ? { ...x, spent: addSpent(x.spent, UNKNOWN_USAGE) } : x,
        ),
      }
    : state;
  return {
    state: appendEvent(
      next,
      "item.released",
      by,
      {
        id: item.id,
        role: item.role ?? null,
        reason,
        stage: item.stage,
        startedAt: lastDispatch(item)?.at ?? null,
        usage: "unknown",
      },
      at,
    ),
    exit: { run: true, charged },
  };
}

/**
 * Was the waiting item taken out of a run that nothing has recorded? So it is after `raiseBlocker` or
 * `raisePending` on an item in progress; a completion that ended `blocked` or at a human gate has
 * recorded its run, and so has a decision that rejected the item. Read from the events, newest first, down to the item's last dispatch.
 */
export function hasUnrecordedRun(state: WorkflowState<string>, item: WorkItem): boolean {
  if (item.status !== "blocked" && item.status !== "awaiting_human") return false;
  const start = lastDispatch(item);
  if (!start) return false;
  // a run that already went back to its queue is over, whatever stopped the item afterwards
  const since = item.transitions.slice(item.transitions.indexOf(start) + 1);
  if (since.some((t) => t.to.status === "todo" || t.to.status === "review")) return false;
  for (let i = state.events.length - 1; i >= 0; i--) {
    const { type, payload } = state.events[i]!;
    const p = payload as { id?: unknown; to?: { status?: unknown } } | null;
    if (p?.id !== item.id) continue;
    if (type === "item.completed" || type === "item.released") return false;
    if (type === "item.transition" && p.to?.status === "in_progress") return true;
  }
  return false;
}
