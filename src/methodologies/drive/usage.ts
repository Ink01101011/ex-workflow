import { atWork } from "../../core/items/running.ts";
import { violation } from "../../core/violation.ts";
// Rule module `usage` (spec 33.3 and 33.5). What runs cost, and which models a role may use. The
// book of runs is in usage-book.ts; the hooks a module may define are listed in hooks.ts.
import { failInput } from "../../core/errors.ts";
import { getItem } from "../../core/items/record.ts";
import type { WorkItem } from "../../core/types.ts";
import { readExt } from "../../interface/ext.ts";
import { is, mapCheck, recordCheck, type ChecksOf, type FieldChecks } from "./fields.ts";
import type { DriveContext, DriveExit, DriveModule, DriveWorkflow } from "./hooks.ts";
import { unitOf } from "./record.ts";
import type { DriveState } from "./state.ts";
import { assignRun, bookExit, correctRun } from "./usage-book.ts";
import {
  allShares,
  basisOf,
  CORRECTION,
  isRunning,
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

const inProgress = ({ state }: DriveContext) => Object.values(state.items).filter(atWork);

const reserved = (ctx: DriveContext, items: WorkItem[]) =>
  items.reduce((sum, i) => sum + reservationOf(ctx, i), 0);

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

/** Does this agent report late: was it released from the item, whose run now names another one? */
function releasedFrom({ state, drive }: DriveContext, id: string, agent: string): boolean {
  const runs = (drive.runs ?? []).filter((r) => r.item === id);
  const now = runs.find(isRunning)?.agent_id;
  // a released agent may be resumed: without a name nothing says that this is another run
  if (now === undefined || now === agent) return false;
  const own = runs.filter((r) => r.agent_id === agent);
  // a run whose usage was given later has its end in its line
  const ends = own.map((r) => r.endedAt ?? lineOf(state, r)?.endedAt);
  return state.events.some(
    ({ type, at, payload }) =>
      type === "item.released" && (payload as { id: string }).id === id && ends.includes(at),
  );
}

function settle(
  ctx: DriveContext,
  { exits }: Parameters<NonNullable<DriveModule["settle"]>>[1],
): DriveWorkflow {
  const stranger = Object.keys(ctx.drive.job.models ?? {}).find(
    (role) => !Object.hasOwn(ctx.state.roles, role),
  );
  if (stranger !== undefined)
    failInput(
      `job.models names the unknown role "${stranger}"`,
      `use one of: ${Object.keys(ctx.state.roles).join(", ")}`,
    );
  const closed = Object.entries(ctx.drive.job.models ?? {}).find(([, models]) => !models.length);
  if (closed)
    failInput(
      `job.models allows role "${closed[0]}" no model, so none of its units could finish`,
      "name at least one model, or leave the role out to allow any",
    );
  return bookExits(ctx, exits);
}

/** Books the exits in order; `past`: they are of runs from before the job came here (33.14). */
export function bookExits(
  ctx: DriveContext,
  exits: readonly DriveExit[],
  past = false,
): DriveWorkflow {
  const again = (state: DriveWorkflow): DriveContext => ({
    ...ctx,
    state,
    drive: readExt<DriveState>(state, "drive")!,
  });
  return exits.reduce((s, exit) => bookExit(again(s), exit, again, past), ctx.state);
}

function checkInput(name: string, input: unknown, checks: FieldChecks, required: string[]) {
  const problem = recordCheck(checks, required)(input);
  if (problem !== undefined)
    failInput(`${name} input${problem}`, `correct the input of the ceremony "${name}"`);
}

export const usage: DriveModule = {
  id: "usage",
  unit: {
    estimate: recordCheck({ tokens: is.amount, durationMs: is.amount }),
  } satisfies ChecksOf<UsageUnit>,
  job: { models: mapCheck(is.texts) } satisfies ChecksOf<UsageJob>,
  record: { runs: runsCheck } satisfies ChecksOf<UsageRecord>,
  config: { overEstimate: is.amount } satisfies ChecksOf<UsageConfig>,
  brief,
  tokensOf: ({ drive }, item) => unitOf(drive, item.id).estimate?.tokens,
  reservedTokens: (ctx) => reserved(ctx, inProgress(ctx)),
  complete(ctx, { id }, { role, run }, accounting) {
    if (accounting.item !== id || accounting.role !== role)
      return [
        violation(
          "drive-accounting",
          `the accounting is of "${accounting.item}" as "${accounting.role}", the handoff of "${id}" as "${role}"`,
          "pass the accounting of the run that is handed off",
          id,
        ),
      ];
    const agent = accounting.run?.agent_id;
    // the number of the run says more than who did it
    return agent === undefined || run !== undefined || !releasedFrom(ctx, id, agent)
      ? []
      : [
          violation(
            "drive-released",
            `agent "${agent}" was released from "${id}"`,
            "drop its late handoff; if it was started again, name it with the ceremony assign or give the run of its brief in handoff.run",
            id,
          ),
        ];
  },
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
