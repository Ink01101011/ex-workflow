// The driver of the pilot of #53: docs/research/handoff-error-propagation.md.
//   node --import tsx scripts/adlc-pilot/handoff-errors/run.ts plan | run ... | report ...

import { pathToFileURL } from "node:url";
import { STOP_FACTOR } from "../kit/index.ts";
import { pilotCli } from "./cli-args.ts";
import { callTokens } from "./cost.ts";
import { drive, type DriveOptions, type Stop, type Summary } from "./paid-calls.ts";
import { callPlan } from "./plan.ts";
import { PILOT, report } from "./report.ts";
import { walk, type Walked } from "./walk.ts";

/** The number the owner approved. */
const ESTIMATE_TOKENS = 1_300_000;
const PER_CALL_TOKENS = 18_000;
const BAD_NOTES = 3;
const BAD_CALLS = 2;

function stopsNow(sofar: Walked, options: DriveOptions): Stop[] {
  const calls = sofar.steps.flatMap((s) => (s.call === null ? [] : [s.call]));
  const stops: Stop[] = [];
  const limit = options.perCallTokens ?? PER_CALL_TOKENS;
  const high = calls
    .slice(0, 2)
    .map((call) => callTokens(call, options.unknownRunTokens) ?? 0)
    .find((tokens) => tokens > limit);
  if (calls.length >= 2 && high !== undefined)
    stops.push({
      name: "per-call",
      reason: `one of the first two calls cost ${high} tokens, above ${limit}: give the owner the new number`,
    });
  if (sofar.excluded.length >= BAD_NOTES)
    stops.push({
      name: "invalid-notes",
      reason: `${sofar.excluded.length} stage-1 notes are invalid`,
    });
  const invalid = calls.filter((c) => c.state === "invalid").length;
  if (invalid >= BAD_CALLS)
    stops.push({ name: "invalid-calls", reason: `${invalid} calls are invalid` });
  return stops;
}

export const run = (options: DriveOptions): Promise<Summary> =>
  drive(
    {
      pilot: PILOT,
      estimateTokens: ESTIMATE_TOKENS,
      stopNames: ["per-call", "invalid-notes", "invalid-calls"],
    },
    options,
    (get) => walk((spec, sofar) => get(spec, stopsNow(sofar, options))),
  );

export const plan = () => ({
  pilot: PILOT,
  estimateTokens: ESTIMATE_TOKENS,
  stopTokens: STOP_FACTOR * ESTIMATE_TOKENS,
  perCallTokens: PER_CALL_TOKENS,
  calls: callPlan().map((c) => c.id),
});

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href)
  process.exitCode = await pilotCli(process.argv.slice(2), { plan, run, report });
