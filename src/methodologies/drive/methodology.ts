import { moveItem } from "../../core/items/move.ts";
import { getItem } from "../../core/items/record.ts";
import { queueOf } from "../../core/items/requeue.ts";
import { UNKNOWN_USAGE } from "../../core/items/unknown-run.ts";
import { isTerminalStage } from "../../core/items/stage.ts";
import type { Methodology, PendingHuman, Violation, WorkItem } from "../../core/types.ts";
import { driveInvariants } from "./brief.ts";
import { driveCeremonies } from "./ceremonies.ts";
import { resolveDriveConfig, type ResolvedDriveConfig } from "./config.ts";
import { driveEngine, jobIteration } from "./engine.ts";
import type { DriveContext, DriveFacts, DriveModule, DriveWorkflow } from "./hooks.ts";
import { driveMetrics, driveReport } from "./metrics.ts";
import { readyOrder } from "./order.ts";
import { driveRoles } from "./roles.ts";
import { driveRules } from "./rules.ts";
import { adopt, settle } from "./settle.ts";
import { driveStages, MAY_START, WORK } from "./stages.ts";

/** A decision that is no gate moves no item in the core: the unit it stopped waits for its next run. */
function backToWork(
  state: DriveWorkflow,
  { item: id }: PendingHuman,
  by: string,
  now: string,
): DriveWorkflow {
  if (id === undefined || state.pending.some((p) => p.item === id)) return state;
  const item = getItem(state, id);
  return item.status === "awaiting_human"
    ? moveItem(state, id, { ...queueOf(item), status: "todo" }, by, now)
    : state;
}

/** `drive` made of the given rule modules; `drive()` passes the real ones, a test may pass its own. */
export function composeDrive(
  modules: readonly DriveModule[],
  facts: DriveFacts = {},
): Methodology<ResolvedDriveConfig, "drive"> {
  const engine = driveEngine(modules, { ...facts });

  const held = (ctx: DriveContext, item: WorkItem): Violation[] =>
    modules.flatMap((m) => {
      const hold = m.hold?.(ctx, item);
      return hold
        ? [
            {
              rule: `drive-${m.id}`,
              severity: "error" as const,
              item: item.id,
              message:
                hold.by === undefined ? hold.reason : `${hold.reason} (held by "${hold.by}")`,
              fix: hold.fix,
            },
          ]
        : [];
    });

  /** The answer of the first module that has one. */
  function first<T>(ask: (m: DriveModule) => T | undefined): T | undefined {
    for (const m of modules) {
      const answer = ask(m);
      if (answer !== undefined) return answer;
    }
    return undefined;
  }

  function candidates(state: DriveWorkflow): WorkItem[] {
    const ctx = engine.context(state);
    if (!ctx || jobIteration(ctx).endedAt !== undefined) return [];
    // a decision without an item is about the job: nothing starts until it is made
    if (state.pending.some((p) => p.item === undefined)) return [];
    return Object.values(state.items).filter(
      (i) => i.status === "todo" && !isTerminalStage(state, i.stage),
    );
  }

  const methodology: Methodology<ResolvedDriveConfig, "drive"> = {
    name: "drive",
    vocabulary: {
      backlog: "Units",
      item: "Unit",
      stage: "Stage",
      iteration: "Job",
      increment: "Finished job",
      ceremony: "Job action",
      gate: "Gate",
    },
    validateConfig: (raw) => resolveDriveConfig(modules, raw),
    defaultStages: driveStages,
    defaultRoles: driveRoles,
    requiredCapabilities: ["facilitate", "deliver", "review", "escalate"],
    exclusiveCapabilities: [],
    humanDefaults: { gates: "none" },
    plannerOptions(state) {
      const ctx = engine.context(state);
      const concurrency = ctx?.config.concurrency;
      const line = ctx ? readyOrder(modules, ctx, candidates(state)) : [];
      const turn = new Map(line.map((i, at) => [i.id, line.length - at] as const));
      return {
        schedulerMode: "level",
        dispatchStage: WORK,
        // an item that still waits for another is in no first batch, so its place does not matter
        priorityOf: (item) => turn.get(item.id) ?? 0,
        // a cap ends the plan quietly; the limit on the stage names every unit that waits, which a
        // job of hundreds would write into each planner event
        ...(concurrency === undefined
          ? {}
          : { concurrencyCap: Math.max(1, concurrency - driveMetrics(state)["inProgress"]!) }),
        wipLimitOf: (stage) => (stage.id === WORK ? concurrency : stage.wipLimit),
        reservedTokens: ctx
          ? modules.reduce((sum, m) => sum + (m.reservedTokens?.(ctx) ?? 0), 0)
          : 0,
        roleFor: (item) => first((m) => ctx && m.roleFor?.(ctx, item)),
        tokensOf: (item) => first((m) => ctx && m.tokensOf?.(ctx, item)),
        // nothing here counts plans, and a host may ask often while hundreds of units are held
        shortRecord: true,
      };
    },
    candidates,
    customPolicy(state, item, policy) {
      if (policy.id !== MAY_START) return undefined;
      const ctx = engine.context(state);
      return ctx ? held(ctx, item) : [];
    },
    invariants(state, item) {
      const ctx = engine.context(state);
      return ctx ? driveInvariants(engine, ctx, item) : [];
    },
    afterComplete: (state, item, now) => settle(engine, state, now, { completed: item }),
    // the modules read the exit from the events at the next settle; only the turn is due now
    afterLeave(state, item, exit) {
      const ctx = exit.run && !exit.charged ? engine.context(state) : undefined;
      return ctx ? adopt(ctx, item, UNKNOWN_USAGE) : state;
    },
    // an approval ends a unit without an exit, so the modules are told that they may add work
    afterDecide(state, entry, decision, by, _note, now) {
      const { item, kind } = entry;
      const done = decision === "approve" && kind === "gate" && item !== undefined;
      return settle(engine, backToWork(state, entry, by, now), now, {
        mayAdd: true,
        ...(done && state.items[item]!.status === "done" && { approved: item }),
      });
    },
    ceremonies: driveCeremonies(engine, () => methodology as Methodology<unknown, "drive">),
    rules: driveRules(engine),
    metrics: driveMetrics,
    report: (state) => driveReport(engine, state),
  };
  return methodology;
}
