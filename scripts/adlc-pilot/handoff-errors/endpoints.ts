// Gives the recorded endpoints of #53 to `compareRuns` and to the Experimentation methodology.
// Reads only the data file and starts nothing.
//   node --import tsx scripts/adlc-pilot/handoff-errors/endpoints.ts

import { readFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { pathToFileURL } from "node:url";
import { compareRuns, type RunRecord } from "../../../src/common/compare-runs.ts";
import { addItem } from "../../../src/core/items/record.ts";
import { init } from "../../../src/core/methodology.ts";
import type { CeremonyInput, WorkflowState } from "../../../src/core/types.ts";
import { experimentation } from "../../../src/methodologies/experimentation/index.ts";
import { judge, type Endpoint, type Verdict } from "./verdict.ts";

export interface PilotData {
  model: string;
  verdict: Verdict;
  excluded: { task: string }[];
  endpoints: Endpoint[];
  calls: {
    call: string;
    task: string;
    arm: string | null;
    variant: string | null;
    startedAt: string;
    durationMs: number;
    tokens: { input: number; output: number; cacheWrite: number; cacheRead: number };
  }[];
}

export const DATA = new URL(
  "../../../docs/research/data/handoff-error-pilot.json",
  import.meta.url,
);
/** The commit of the preregistration, and the commit whose code made the calls. */
const PREREGISTERED_SHA = "8a652eb0f10a4426c2c58bac21e50e25943e7c46";
const RAN_SHA = "c069f182228bdd2244353ac6033179ed5cf45548";
/** The owner's budget of the pilot. */
const BUDGET_TOKENS = 1_300_000;

type Call = PilotData["calls"][number];

const lineOf = (c: Call, model: string) => ({
  item: c.task,
  role: "pilot",
  model,
  tokensIn: c.tokens.input + c.tokens.cacheWrite + c.tokens.cacheRead,
  tokensOut: c.tokens.output,
  durationMs: c.durationMs,
  startedAt: c.startedAt,
  endedAt: new Date(Date.parse(c.startedAt) + c.durationMs).toISOString(),
});

/** One record for each chain; its cost is the calls of the chain, without the shared stage 1. */
export function compareEndpoints(data: PilotData) {
  const records: RunRecord[] = data.endpoints.map((e) => {
    const chain = data.calls.filter(
      (c) => c.task === e.task && c.arm === e.arm && c.variant === e.variant,
    );
    if (chain.length === 0) throw new Error(`no calls for ${e.task}.${e.arm}.${e.variant}`);
    const accounting = chain.map((c) => lineOf(c, data.model));
    const state = { events: [], items: {}, accounting } as unknown as RunRecord["state"];
    return { variant: e.variant, scenario: `${e.task}.${e.arm}`, passed: e.passed, state };
  });
  const mustPass = records.map((r) => r.scenario).filter((s) => s.endsWith(".clean"));
  return compareRuns(records, { baseline: "baseline", mustPass: [...new Set(mustPass)] });
}

const spentBy = (calls: readonly Call[]) => ({
  tokens: calls.reduce(
    (n, c) => n + c.tokens.input + c.tokens.output + c.tokens.cacheWrite + c.tokens.cacheRead,
    0,
  ),
  turns: calls.length,
  wallclockMs: calls.reduce((n, c) => n + c.durationMs, 0),
});

/**
 * The check as the one candidate of an experiment. `judge` is the independent validation: the
 * candidate passes only on "gain", and `reproducible` says that the records give the recorded
 * verdict again, not that the model would answer the same.
 */
export function decideExperiment(data: PilotData): WorkflowState {
  const verdict = judge(
    data.endpoints,
    data.excluded.map((e) => e.task),
  );
  // no ceremony says "no result yet": the experiment must not be closed on it
  if (verdict.result === "incomplete") throw new Error(`no decision: ${verdict.reason}`);
  const comparison = compareEndpoints(data);
  const times = data.calls.map((c) => c.startedAt).sort();
  const method = experimentation();
  let state: WorkflowState = init({
    methodology: method,
    config: {
      objective:
        "Adopt the check only on gain: at least 2 net wins in the error arm and no clean regression (#53)",
      direction: "maximize",
      candidateBudget: { tokens: BUDGET_TOKENS },
      totalBudget: { tokens: BUDGET_TOKENS },
    },
    now: times[0] as string,
  }).state;
  const step = (name: string, by: string, input: Record<string, unknown>): void => {
    const full = { by, now: times.at(-1), ...input } as CeremonyInput;
    state = method.ceremonies[name]!(state, full).state;
  };
  const acceptance = ["the preregistered rule of #53 says gain"];
  state = addItem(state, { id: "check", title: "Check step", acceptance }, "coordinator", times[0]);
  const harness = "scripts/adlc-pilot/handoff-errors";
  const candidates = [{ id: "check", item: "check", author: "builder" }];
  const workspace = "pilot-store-53";
  step("freeze", "coordinator", { baseSha: PREREGISTERED_SHA, harness, candidates });
  step("provision", "coordinator", {
    candidate: "check",
    workspace,
    baseSha: PREREGISTERED_SHA,
    isolated: true,
  });
  step("start", "builder", { candidate: "check" });
  step("submit", "builder", {
    candidate: "check",
    sha: RAN_SHA,
    baseSha: PREREGISTERED_SHA,
    harness,
    workspace,
    score: verdict.won.length - verdict.lost.length,
    spent: spentBy(data.calls.filter((c) => c.variant === "check")),
    command: "node --import tsx scripts/adlc-pilot/handoff-errors/run.ts run",
    log: "docs/research/data/handoff-error-pilot.json",
  });
  step("validate", "validator", {
    candidate: "check",
    sha: RAN_SHA,
    harness,
    passed: verdict.result === "gain",
    reproducible: isDeepStrictEqual(verdict, data.verdict),
    evidence: JSON.stringify({ verdict, compareRuns: comparison.reason }),
    // the baseline and stage 1 are no candidate: their cost is the rest of the experiment
    spent: spentBy(data.calls.filter((c) => c.variant !== "check")),
    log: "docs/research/data/handoff-error-pilot.json",
  });
  step("compare", "coordinator", {});
  return state;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const data = JSON.parse(readFileSync(DATA, "utf8")) as PilotData;
  const { variants, winner, reason } = compareEndpoints(data);
  const e = decideExperiment(data).experimentation;
  const tokens = Object.fromEntries(variants.map((v) => [v.variant, v.mean.tokens]));
  console.log(
    JSON.stringify(
      { winner, reason, tokens, status: e?.status, why: e?.reason, candidates: e?.candidates },
      null,
      2,
    ),
  );
}
