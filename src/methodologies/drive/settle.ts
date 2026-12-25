import { addSpent } from "../../core/budget.ts";
import { jobIteration, type DriveEngine } from "./engine.ts";
import type { Verdict } from "../../core/types.ts";
import type { DriveContext, DriveExit, DriveWorkflow } from "./hooks.ts";
import { writeDrive } from "./record.ts";

/** Items that arrived another way join the job's iteration; one that joins as its own run ends is charged. */
export function adopt(
  ctx: DriveContext,
  ended?: string,
  usage: Parameters<typeof addSpent>[1] | undefined = ctx.state.accounting.at(-1),
): DriveWorkflow {
  const { state } = ctx;
  const job = jobIteration(ctx);
  if (job.endedAt !== undefined) return state;
  const late = Object.values(state.items).filter(
    (i) =>
      i.iteration === undefined &&
      (i.id === ended || (i.status !== "done" && i.status !== "dropped")),
  );
  if (late.length === 0) return state;
  const items = { ...state.items };
  for (const i of late) items[i.id] = { ...i, iteration: job.id };
  const charged = ended !== undefined && usage && late.some((i) => i.id === ended);
  return {
    ...state,
    items,
    iterations: charged
      ? state.iterations.map((it) =>
          it.id === job.id ? { ...it, spent: addSpent(it.spent, usage) } : it,
        )
      : state.iterations,
  };
}

/** The exits recorded after event `after`. Read from the events, so one made by a core function counts too. */
function exitsSince(state: DriveWorkflow, after: number): DriveExit[] {
  const out: DriveExit[] = [];
  let from = state.events.length;
  while (from > 0 && state.events[from - 1]!.seq > after) from--;
  for (const { type, by, at, payload } of state.events.slice(from)) {
    const p = payload as { id: string; verdict: Verdict; to: { status: string } };
    if (type === "item.completed") out.push({ item: p.id, how: p.verdict, by, at });
    else if (type === "item.released") out.push({ item: p.id, how: "released", by, at });
    // every way to drop an item is this transition
    else if (type === "item.transition" && p.to.status === "dropped")
      out.push({ item: p.id, how: "dropped", by, at });
  }
  return out;
}

/**
 * Brings the job in step after a change: late items join, then each module settles its records. An
 * exit that a module itself causes is settled in a further round.
 */
export function settle(
  engine: DriveEngine,
  state: DriveWorkflow,
  at: string,
  completed?: string,
): DriveWorkflow {
  const ctx = engine.context(state);
  if (!ctx) return state;
  let s = adopt(ctx, completed);
  let exits: DriveExit[];
  do {
    const { drive } = engine.context(s)!;
    exits = exitsSince(s, drive.settled);
    const settled = s.events.at(-1)!.seq;
    if (exits.length) s = writeDrive(s, { ...drive, settled });
    for (const m of engine.modules) if (m.settle) s = m.settle(engine.context(s)!, { at, exits });
  } while (exits.length > 0 && exitsSince(s, engine.context(s)!.drive.settled).length > 0);
  // what the last module wrote is checked here, not at the next call
  engine.context(s);
  return s;
}
