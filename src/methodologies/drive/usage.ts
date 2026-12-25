// Rule module `usage` (spec 33.3 and 33.5). What runs cost, and which models a role may use. The
// book of runs is in usage-book.ts; the hooks a module may define are listed in hooks.ts.
import { fail } from "../../core/errors.ts";
import { getItem } from "../../core/items/record.ts";
import type { WorkItem } from "../../core/types.ts";
import { readExt } from "../../interface/ext.ts";
import { is, mapCheck, recordCheck, type ChecksOf, type FieldChecks } from "./fields.ts";
import type { DriveContext, DriveHold, DriveModule, DriveWorkflow } from "./hooks.ts";
import { unitOf } from "./record.ts";
import type { DriveState } from "./state.ts";
import { assignRun, bookExit, correctRun } from "./usage-book.ts";
import {
  allShares,
  basisOf,
  CORRECTION,
  lineOf,
  reservationOf,
  runsCheck,
  type Correction,
  type DriveRun,
} from "./usage-runs.ts";

/** The module's fields of a unit. */
export interface UsageUnit {
  /** Expected use of the unit, all its runs together. */
  estimate?: { tokens?: number; durationMs?: number };
}
/** The module's fields of the job. */
export interface UsageJob {
  /** Role id to the models it may run on; a role that is not named may run on any. */
  models?: Record<string, string[]>;
}
/** The module's fields at the top of `ext.drive`. */
export interface UsageRecord {
  runs?: DriveRun[];
}
/** `config.usage`. */
export interface UsageConfig {
  /** A unit that used more than this many times its estimate is flagged; default 2. */
  overEstimate?: number;
}

const factorOf = ({ config }: DriveContext) => config.usage.overEstimate ?? 2;

const inProgress = ({ state }: DriveContext) =>
  Object.values(state.items).filter((i) => i.status === "in_progress");

const reserved = (ctx: DriveContext, items: WorkItem[]) =>
  items.reduce((sum, i) => sum + reservationOf(ctx, i), 0);

/** The planner knows only its own guess from the weight; a unit with an estimate must fit with that. */
function hold(ctx: DriveContext, item: WorkItem): DriveHold | undefined {
  const needs = unitOf(ctx.drive, item.id).estimate?.tokens;
  const job = ctx.state.iterations.find((it) => it.id === ctx.drive.job.id);
  if (needs === undefined || job?.budget.tokens === undefined) return undefined;
  const left = Math.max(0, job.budget.tokens - job.spent.tokens - reserved(ctx, inProgress(ctx)));
  if (needs <= left) return undefined;
  return {
    reason: `is estimated at ${needs} tokens, ${left} are left in the job`,
    fix: "wait for running units, raise the budget or correct the estimate with the ceremony update",
  };
}

function brief({ drive, state, ...ctx }: DriveContext, item: WorkItem): string[] {
  const { models = {} } = drive.job;
  const { estimate } = unitOf(drive, item.id);
  const { role } = state.items[item.id]!;
  const parts = [
    ...(estimate?.tokens === undefined ? [] : [`${estimate.tokens} tokens`]),
    ...(estimate?.durationMs === undefined ? [] : [`${estimate.durationMs} ms`]),
  ];
  return [
    ...(role !== undefined && Object.hasOwn(models, role)
      ? [`Models allowed for this role: ${models[role]!.join(", ")}`]
      : []),
    ...(parts.length
      ? [
          `Estimated use: ${parts.join(", ")}; more than ${factorOf({ drive, state, ...ctx })} times that is flagged`,
        ]
      : []),
  ];
}

function report(ctx: DriveContext): Record<string, unknown> {
  const { state, drive } = ctx;
  const shares = allShares(ctx);
  const tokens = { actual: 0, estimated: 0, unknownCharged: 0 };
  const used = new Map<string, { tokens: number; durationMs: number }>();
  const runs = (drive.runs ?? []).map((run) => {
    const { id, item, agent_id = null, note = null } = run;
    const line = lineOf(state, run);
    const who = { run: id, item, agent_id, model: line?.model ?? run.model ?? null, note };
    const share = shares.get(id);
    if (!share) return { ...who, basis: "running", since: run.startedAt ?? null };
    const basis = basisOf(run, line);
    const own = share.tokensIn + share.tokensOut;
    tokens[basis === "unknown" ? "unknownCharged" : basis] += own;
    const sum = used.get(item) ?? { tokens: 0, durationMs: 0 };
    used.set(item, {
      tokens: sum.tokens + (basis === "unknown" ? 0 : own),
      durationMs: sum.durationMs + share.durationMs,
    });
    return {
      ...who,
      basis,
      tokens: basis === "unknown" ? "unknown" : own,
      // one total has no input and output; none is made up
      ...(basis === "unknown" || run.split
        ? {}
        : { tokensIn: share.tokensIn, tokensOut: share.tokensOut }),
      ...(basis === "unknown" ? { charged: own } : {}),
      ...(share.coveredBy === undefined ? {} : { coveredBy: share.coveredBy }),
      durationMs: line ? share.durationMs : "unknown",
      ...(run.toolUses === undefined ? {} : { toolUses: share.toolUses }),
      ...(run.waitedMs === undefined ? {} : { waitedMs: share.waitedMs }),
    };
  });
  const over = (id: string, key: "tokens" | "durationMs") => {
    const estimate = unitOf(drive, id).estimate?.[key];
    return estimate !== undefined && used.get(id)![key] > factorOf(ctx) * estimate;
  };
  return {
    tokens,
    runs,
    unknown: runs.filter((r) => r.basis === "unknown").map((r) => r.run),
    /** From known usage only: a unit with unknown runs may have used more. */
    overEstimate: [...used.keys()].filter((id) => over(id, "tokens") || over(id, "durationMs")),
  };
}

function settle(
  ctx: DriveContext,
  { exits }: Parameters<NonNullable<DriveModule["settle"]>>[1],
): DriveWorkflow {
  const stranger = Object.keys(ctx.drive.job.models ?? {}).find(
    (role) => !Object.hasOwn(ctx.state.roles, role),
  );
  if (stranger !== undefined)
    fail(
      "invalid-input",
      `job.models names the unknown role "${stranger}"`,
      `use one of: ${Object.keys(ctx.state.roles).join(", ")}`,
    );
  const closed = Object.entries(ctx.drive.job.models ?? {}).find(([, models]) => !models.length);
  if (closed)
    fail(
      "invalid-input",
      `job.models allows role "${closed[0]}" no model, so none of its units could finish`,
      "name at least one model, or leave the role out to allow any",
    );
  const again = (state: DriveWorkflow): DriveContext => ({
    ...ctx,
    state,
    drive: readExt<DriveState>(state, "drive")!,
  });
  return exits.reduce((s, exit) => bookExit(again(s), exit, again), ctx.state);
}

function checkInput(name: string, input: unknown, checks: FieldChecks, required: string[]) {
  const problem = recordCheck(checks, required)(input);
  if (problem !== undefined)
    fail("invalid-input", `${name} input${problem}`, `correct the input of the ceremony "${name}"`);
}

export const usage: DriveModule = {
  id: "usage",
  unit: {
    estimate: recordCheck({ tokens: is.amount, durationMs: is.amount }),
  } satisfies ChecksOf<UsageUnit>,
  job: { models: mapCheck(is.texts) } satisfies ChecksOf<UsageJob>,
  record: { runs: runsCheck } satisfies ChecksOf<UsageRecord>,
  config: { overEstimate: is.amount } satisfies ChecksOf<UsageConfig>,
  hold,
  brief,
  reservedTokens: (ctx) => reserved(ctx, inProgress(ctx)),
  settle,
  ceremonies: {
    assign: {
      capability: "facilitate",
      run(ctx, input) {
        const who = { agent_id: is.text, model: is.text, note: is.text };
        checkInput("assign", input, { item: is.text, ...who }, ["item"]);
        const { item, ...rest } = input as { item: string } & Pick<DriveRun, keyof typeof who>;
        getItem(ctx.state, item);
        const { state, run } = assignRun(ctx, item, rest);
        return { state, data: { item, run, ...rest } };
      },
    },
    usage: {
      capability: "facilitate",
      run(ctx, input, call) {
        checkInput("usage", input, { run: is.text, ...CORRECTION }, ["run"]);
        const { run, ...patch } = input as unknown as { run: string } & Correction;
        return { state: correctRun(ctx, run, patch, call), data: { run, ...patch } };
      },
    },
  },
  report,
};
