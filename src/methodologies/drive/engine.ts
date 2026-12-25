import { fail } from "../../core/errors.ts";
import type { Iteration } from "../../core/types.ts";
import { resolveDriveConfig } from "./config.ts";
import type { DriveContext, DriveFacts, DriveModule, DriveWorkflow } from "./hooks.ts";
import { driveReader } from "./record.ts";

/** What the parts of one `drive()` share: its modules and the way to a checked context. */
export interface DriveEngine {
  modules: readonly DriveModule[];
  /** The context of a state, or nothing before the job is opened. */
  context(state: DriveWorkflow): DriveContext | undefined;
  /** The context of a state whose job must be open. */
  opened(state: DriveWorkflow): DriveContext;
}

export function driveEngine(modules: readonly DriveModule[], facts: DriveFacts): DriveEngine {
  const read = driveReader(modules);
  // the hooks of one call ask for the context of the same state once per item
  let last: { state: DriveWorkflow; ctx: DriveContext | undefined } | undefined;
  const context = (state: DriveWorkflow): DriveContext | undefined => {
    if (last?.state === state) return last.ctx;
    const drive = read(state);
    const ctx = drive && {
      state,
      drive,
      config: resolveDriveConfig(modules, state.config),
      facts,
    };
    last = { state, ctx };
    return ctx;
  };
  return {
    modules,
    context,
    opened(state) {
      const ctx = context(state);
      if (!ctx || jobIteration(ctx).endedAt !== undefined)
        fail(
          "invalid-input",
          ctx ? `job "${ctx.drive.job.id}" is closed` : "no job is open",
          ctx ? "start a new workflow for more work" : 'run the ceremony "open" first',
        );
      return ctx;
    },
  };
}

/** The one iteration of the job; its budget is the job's budget. */
export function jobIteration(ctx: Pick<DriveContext, "state" | "drive">): Iteration {
  const id = ctx.drive.job.id;
  return (
    ctx.state.iterations.find((it) => it.id === id) ??
    fail(
      "invalid-input",
      `job "${id}" has no iteration`,
      "restore the state file; the ceremony open writes both",
    )
  );
}
