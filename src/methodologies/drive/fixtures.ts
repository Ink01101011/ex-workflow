// Test support for the drive tests: builds a job and runs its units.
import { next } from "../../core/brief.ts";
import { complete } from "../../core/complete.ts";
import { init } from "../../core/methodology.ts";
import type { Handoff, Methodology } from "../../core/types.ts";
import type { ResolvedDriveConfig } from "./config.ts";
import type { DriveWorkflow } from "./hooks.ts";
import { drive } from "./index.ts";
import type { NewDriveUnit } from "./units.ts";

export type Drive = Methodology<ResolvedDriveConfig, "drive">;
export const T0 = "2026-12-25T00:00:00.000Z";

export function call(
  state: DriveWorkflow,
  m: Drive,
  name: string,
  input: Record<string, unknown> = {},
  by = "planner",
): DriveWorkflow {
  return m.ceremonies[name]!(state, { by, now: T0, ...input }).state;
}

export function openJob(
  units: NewDriveUnit[],
  {
    m = drive(),
    config = {},
    ...input
  }: { m?: Drive; config?: unknown } & Record<string, unknown> = {},
): DriveWorkflow {
  const state = init({ methodology: m, config, now: T0 }).state;
  return call(state, m, "open", { job: { id: "job1", goal: "Ship it" }, units, ...input });
}

export const start = (state: DriveWorkflow, m: Drive = drive(), max?: number) =>
  next(state, m, max === undefined ? { now: T0 } : { now: T0, max });

export function finish(
  state: DriveWorkflow,
  id: string,
  handoff: Partial<Handoff> = {},
  m: Drive = drive(),
  tokens = 100,
) {
  const role = state.items[id]!.role!;
  return complete(
    state,
    m,
    {
      item: id,
      role,
      produced: [{ kind: "code", ref: `${id}.ts` }],
      notes: `${id} finished`,
      do_not: [],
      open_questions: [],
      ...handoff,
    },
    {
      item: id,
      role,
      model: "m",
      tokensIn: tokens,
      tokensOut: 0,
      durationMs: 1000,
      startedAt: T0,
      endedAt: T0,
    },
    T0,
  );
}

/**
 * The job ended by hand, with whatever still runs. The ceremony `close` refuses that (spec 33.16);
 * the engine still has to take such a state as it is.
 */
export function endJob(state: DriveWorkflow): DriveWorkflow {
  const iterations = state.iterations.map((it) => ({ ...it, endedAt: T0, outcome: "cancelled" }));
  return { ...state, iterations } as DriveWorkflow;
}
