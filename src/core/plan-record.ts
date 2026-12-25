import { appendEvent } from "./state.ts";
import type { Skipped } from "./planner.ts";
import type { WorkflowState } from "./types.ts";

/** Refusals that a short record writes out. */
const SHOWN = 5;

export interface PlanRecord {
  dispatched: string[];
  reason: string | null;
  skipped: readonly Skipped[];
  /** Only in a record that was cut: how many items were refused, by reason, the shown ones included. */
  skippedCount?: Record<string, number>;
  metrics: unknown;
}

/** What a plan that started nothing says; the details (a measured number, a time) do not count. */
const saying = ({ reason, skipped, skippedCount }: PlanRecord) =>
  JSON.stringify([reason, skipped.map((x) => [x.id, x.reason]), skippedCount ?? null]);

/**
 * Appends the `planner.resolved` event of a plan. A `short` record holds the first refusals and the
 * number of all by reason, and a plan that starts nothing and says what the event right before it
 * says is not written again: the state is returned as it is, so a host may ask as often as it likes.
 */
export function recordPlan<N extends string>(
  state: WorkflowState<N>,
  record: PlanRecord,
  at: string,
  short = false,
): WorkflowState<N> {
  let entry = record;
  if (short && record.skipped.length > SHOWN) {
    const skippedCount: Record<string, number> = {};
    for (const { reason } of record.skipped) skippedCount[reason] = (skippedCount[reason] ?? 0) + 1;
    entry = { ...record, skipped: record.skipped.slice(0, SHOWN), skippedCount };
  }
  const last = state.events.at(-1);
  // a plan that started something has just written the items' transitions, so `last` is one of them
  if (short && last?.type === "planner.resolved") {
    const before = last.payload as PlanRecord;
    if (before.dispatched.length === 0 && saying(before) === saying(entry)) return state;
  }
  return appendEvent(state, "planner.resolved", "planner", { ...entry }, at);
}
