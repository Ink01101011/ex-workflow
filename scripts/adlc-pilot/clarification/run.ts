// The driver of the pilot of #54: docs/research/clarification-questions.md.
//   node --import tsx scripts/adlc-pilot/clarification/run.ts plan | calibrate ... | run ... |
//     report ...

import { pathToFileURL } from "node:url";
import { pilotCli } from "../handoff-errors/cli-args.ts";
import type { DriveOptions, Summary } from "../handoff-errors/paid-calls.ts";
import { STOP_FACTOR } from "../kit/index.ts";
import { calibrate } from "./calibrate.ts";
import { JUDGE_MODEL, judgeCommand } from "./judge.ts";
import { ESTIMATE_TOKENS, JUDGE_ESTIMATE_TOKENS, paid, PER_CALL_TOKENS } from "./paid.ts";
import type { RunOptions } from "./paid.ts";
import { PILOT, report } from "./report.ts";
import { MAX_TURNS } from "./score.ts";
import { runOrder, walk } from "./walk.ts";

export const run = (options: RunOptions): Promise<Summary> =>
  paid(PILOT, options.store, options, walk);

export const plan = () => ({
  pilot: PILOT,
  estimateTokens: ESTIMATE_TOKENS,
  stopTokens: STOP_FACTOR * ESTIMATE_TOKENS,
  perCallTokens: PER_CALL_TOKENS,
  maxCallsInAll: runOrder().length * MAX_TURNS,
  judge: { model: JUDGE_MODEL, estimateTokens: JUDGE_ESTIMATE_TOKENS },
  runs: runOrder().map(({ one, arm }) => `${arm}.${one.id}`),
});

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const [first, ...rest] = process.argv.slice(2);
  const judge = { model: JUDGE_MODEL, command: () => judgeCommand(JUDGE_MODEL) };
  const start = first === "calibrate" ? calibrate : run;
  process.exitCode = await pilotCli(
    first === "calibrate" ? ["run", ...rest] : process.argv.slice(2),
    { plan, run: (options: DriveOptions) => start({ ...options, judge }), report },
  );
}
