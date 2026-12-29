// The paid calls of #54: planner calls in one store, judge calls in a store under it, and the
// one budget of the planner calls of the pilot and its calibrations.

import { dirname, basename, join } from "node:path";
import { callTokens } from "../handoff-errors/cost.ts";
import { drive, type DriveOptions, type Stop, type Summary } from "../handoff-errors/paid-calls.ts";
import { readCall, type CallSpec, type CallState } from "../handoff-errors/pilot-store.ts";
import { STOP_FACTOR, type Command } from "../kit/index.ts";
import type { Case } from "./case.ts";
import type { Judge } from "./drive-run.ts";
import { JUDGE_PILOT, judgeWith } from "./judge.ts";
import { spentIn, storesIn } from "./spent.ts";
import type { Driven } from "./walk.ts";

/** The number the owner approved, for the planner calls of pilot and calibrations. */
export const ESTIMATE_TOKENS = 1_000_000;
export const PER_CALL_TOKENS = 18_000;
/** The judge has a line of its own. */
export const JUDGE_ESTIMATE_TOKENS = 200_000;

export interface RunOptions extends DriveOptions {
  judge: { model: string; command: (spec: CallSpec) => Command };
}

/** The judge that only reads kept verdicts. */
export const judged = (store: string): ((one: Case) => Judge) =>
  judgeWith(async (spec) => readCall(store, spec));

/** After the first two driven runs: their mean per call. */
function perCall(sofar: readonly Driven[], options: DriveOptions): Stop[] {
  if (sofar.length < 2) return [];
  const calls = sofar.slice(0, 2).flatMap((d) => d.calls);
  const total = calls.reduce(
    (sum, call) => sum + (callTokens(call, options.unknownRunTokens) ?? 0),
    0,
  );
  const limit = options.perCallTokens ?? PER_CALL_TOKENS;
  const mean = total / calls.length;
  if (!(mean > limit)) return [];
  const reason = `the first two runs cost ${mean} tokens a call, above ${limit}`;
  return [{ name: "per-call", reason }];
}

/** The other stores whose planner calls count against the same number. */
function others(store: string): string[] {
  const parent = dirname(store);
  const calibration = basename(parent) === "calibration";
  const pilot = calibration ? dirname(parent) : store;
  const all = [pilot, ...storesIn(join(pilot, "calibration"))];
  return all.filter((other) => other !== store);
}

export async function paid(
  pilot: string,
  store: string,
  options: RunOptions,
  walk: (
    get: (spec: CallSpec, sofar: readonly Driven[]) => Promise<CallState>,
    judge: (one: Case) => Judge,
  ) => Promise<unknown>,
): Promise<Summary> {
  const estimate = options.estimateTokens ?? ESTIMATE_TOKENS;
  const spent = spentIn(others(store), options.unknownRunTokens);
  const left = STOP_FACTOR * estimate - (spent ?? 0);
  const elsewhere: Stop[] = [];
  if (spent === undefined)
    elsewhere.push({ name: "unknown-cost", reason: "a run of another store has no known cost" });
  else if (!(left > 0))
    elsewhere.push({ name: "budget", reason: `${spent} tokens spent in other stores` });

  const { judge, ...rest } = options;
  let summary: Summary | undefined;
  const judging = await drive(
    { pilot: JUDGE_PILOT, estimateTokens: JUDGE_ESTIMATE_TOKENS, stopNames: ["per-call"] },
    {
      ...rest,
      store: join(store, "judge"),
      model: judge.model,
      command: judge.command,
      maxCalls: Number.MAX_SAFE_INTEGER,
      estimateTokens: JUDGE_ESTIMATE_TOKENS,
    },
    async (getJudge) => {
      summary = await drive(
        { pilot, estimateTokens: ESTIMATE_TOKENS, stopNames: ["per-call", "unknown-cost"] },
        { ...rest, store, estimateTokens: Math.max(left, 1) / STOP_FACTOR },
        (get) =>
          walk(
            (spec, sofar) => get(spec, [...elsewhere, ...perCall(sofar, options)]),
            judgeWith((spec) => getJudge(spec, [])),
          ),
      );
    },
  );
  return summary ?? judging;
}
