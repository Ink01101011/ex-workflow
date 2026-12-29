// Gives the recorded endpoints of #54 to `compareRuns`. Reads only the data file and starts
// nothing.
//   node --import tsx scripts/adlc-pilot/clarification/endpoints.ts

import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { compareRuns, type RunRecord } from "../../../src/common/compare-runs.ts";

export interface PilotData {
  model: string;
  verdict: { result: string; won: string[]; lost: string[] };
  runs: {
    case: string;
    arm: string;
    feasible: boolean;
    plan: string[];
    calls: {
      startedAt: string;
      durationMs: number;
      tokens: { input: number; output: number; cacheWrite: number; cacheRead: number };
    }[];
  }[];
}

export const DATA = new URL(
  "../../../docs/research/data/clarification-pilot.json",
  import.meta.url,
);

type Run = PilotData["runs"][number];

const lineOf = (run: Run, c: Run["calls"][number], model: string) => ({
  item: run.case,
  role: "pilot",
  model,
  tokensIn: c.tokens.input + c.tokens.cacheWrite + c.tokens.cacheRead,
  tokensOut: c.tokens.output,
  durationMs: c.durationMs,
  startedAt: c.startedAt,
  endedAt: new Date(Date.parse(c.startedAt) + c.durationMs).toISOString(),
});

/**
 * One record for each driven run; `passed` is "the plan is feasible", the cost is the planner's
 * calls without the judge. No case is `mustPass`: the preregistration names none.
 */
export function compareEndpoints(data: PilotData) {
  const records: RunRecord[] = data.runs.map((run) => {
    if (run.calls.length === 0) throw new Error(`no calls for ${run.arm}.${run.case}`);
    const accounting = run.calls.map((c) => lineOf(run, c, data.model));
    const state = { events: [], items: {}, accounting } as unknown as RunRecord["state"];
    return { variant: run.arm, scenario: run.case, passed: run.feasible, state };
  });
  return compareRuns(records, { baseline: "baseline" });
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const data = JSON.parse(readFileSync(DATA, "utf8")) as PilotData;
  console.log(JSON.stringify(compareEndpoints(data), null, 2));
}
