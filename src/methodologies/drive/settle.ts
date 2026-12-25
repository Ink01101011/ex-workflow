import { addSpent } from "../../core/budget.ts";
import { jobIteration, type DriveEngine } from "./engine.ts";
import type { DriveContext, DriveWorkflow } from "./hooks.ts";

/** Items that arrived another way join the job's iteration; one that joins by its own completion is charged. */
function adopt(ctx: DriveContext, completed?: string): DriveWorkflow {
  const { state } = ctx;
  const job = jobIteration(ctx);
  if (job.endedAt !== undefined) return state;
  const late = Object.values(state.items).filter(
    (i) =>
      i.iteration === undefined &&
      (i.id === completed || (i.status !== "done" && i.status !== "dropped")),
  );
  if (late.length === 0) return state;
  const items = { ...state.items };
  for (const i of late) items[i.id] = { ...i, iteration: job.id };
  const line = state.accounting.at(-1);
  const charged = completed !== undefined && line && late.some((i) => i.id === completed);
  return {
    ...state,
    items,
    iterations: charged
      ? state.iterations.map((it) =>
          it.id === job.id ? { ...it, spent: addSpent(it.spent, line) } : it,
        )
      : state.iterations,
  };
}

/** Brings the job in step after a change: late items join, then each module settles its records. */
export function settle(
  engine: DriveEngine,
  state: DriveWorkflow,
  at: string,
  completed?: string,
): DriveWorkflow {
  const ctx = engine.context(state);
  if (!ctx) return state;
  let s = adopt(ctx, completed);
  for (const m of engine.modules)
    if (m.settle)
      s = m.settle(engine.context(s)!, completed === undefined ? { at } : { at, completed });
  // what the last module wrote is checked here, not at the next call
  engine.context(s);
  return s;
}
