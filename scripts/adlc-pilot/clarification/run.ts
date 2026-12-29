// The driver of the pilot of #54: docs/research/clarification-questions.md.
//   node --import tsx scripts/adlc-pilot/clarification/run.ts plan | run ... | report ...

import { pathToFileURL } from "node:url";
import { pilotCli } from "../handoff-errors/cli-args.ts";
import { callTokens } from "../handoff-errors/cost.ts";
import { drive, type DriveOptions, type Stop, type Summary } from "../handoff-errors/paid-calls.ts";
import { STOP_FACTOR } from "../kit/index.ts";
import { PILOT, report } from "./report.ts";
import { MAX_TURNS } from "./score.ts";
import { runOrder, walk, type Driven } from "./walk.ts";

/** The number the owner approved. */
const ESTIMATE_TOKENS = 1_000_000;
const PER_CALL_TOKENS = 18_000;

/** After the first two driven runs: their mean per call. */
function stopsNow(sofar: readonly Driven[], options: DriveOptions): Stop[] {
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

export const run = (options: DriveOptions): Promise<Summary> =>
  drive(
    { pilot: PILOT, estimateTokens: ESTIMATE_TOKENS, stopNames: ["per-call"] },
    options,
    (get) => walk((spec, sofar) => get(spec, stopsNow(sofar, options))),
  );

export const plan = () => ({
  pilot: PILOT,
  estimateTokens: ESTIMATE_TOKENS,
  stopTokens: STOP_FACTOR * ESTIMATE_TOKENS,
  perCallTokens: PER_CALL_TOKENS,
  maxCallsInAll: runOrder().length * MAX_TURNS,
  runs: runOrder().map(({ one, arm }) => `${arm}.${one.id}`),
});

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href)
  process.exitCode = await pilotCli(process.argv.slice(2), { plan, run, report });
