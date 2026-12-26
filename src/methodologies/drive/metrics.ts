import { atWork } from "../../core/items/running.ts";
import type { ItemStatus } from "../../core/types.ts";
import { jobIteration, type DriveEngine } from "./engine.ts";
import type { DriveWorkflow } from "./hooks.ts";

export function driveMetrics(state: DriveWorkflow): Record<string, number> {
  const items = Object.values(state.items);
  const count = (status: ItemStatus) => items.filter((i) => i.status === status).length;
  let tokens = 0;
  let durationMs = 0;
  for (const a of state.accounting) {
    tokens += a.tokensIn + a.tokensOut;
    durationMs += a.durationMs;
  }
  return {
    units: items.length,
    done: count("done"),
    dropped: count("dropped"),
    inProgress: count("in_progress"),
    blocked: count("blocked"),
    runs: state.accounting.length,
    tokens,
    durationMs,
  };
}

export function driveReport(engine: DriveEngine, state: DriveWorkflow): Record<string, unknown> {
  const ctx = engine.context(state);
  if (!ctx) return { job: null };
  const { id, goal } = ctx.drive.job;
  const { outcome, endedAt } = jobIteration(ctx);
  const out: Record<string, unknown> = {
    job: { id, goal, outcome: outcome ?? null, endedAt: endedAt ?? null },
    inProgress: Object.values(state.items)
      .filter(atWork)
      .map((i) => i.id),
    /** Decisions without an item stop the whole job. */
    stoppedBy: state.pending.filter((p) => p.item === undefined).map((p) => p.id),
  };
  for (const m of engine.modules) if (m.report) out[m.id] = m.report(ctx);
  return out;
}
