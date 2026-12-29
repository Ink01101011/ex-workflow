import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { checkPlan } from "./check-plan.ts";
import { compareEndpoints, DATA, type PilotData } from "./endpoints.ts";
import { loadCases } from "./load.ts";

const recorded = (): PilotData => JSON.parse(readFileSync(DATA, "utf8")) as PilotData;

test("the recorded feasibility is what the checker says about the recorded plans", () => {
  const cases = loadCases();
  const { runs } = recorded();
  assert.equal(runs.length, 20);
  for (const run of runs) {
    const one = cases.find((c) => c.id === run.case)!;
    const faults = checkPlan(one.steps, [...one.rules.always, ...one.rules.truth], run.plan);
    assert.equal(faults.length === 0, run.feasible, `${run.arm}.${run.case}`);
  }
});

test("the recorded pairs give the recorded won and lost cases", () => {
  const { runs, verdict } = recorded();
  const passed = (arm: string): string[] =>
    runs.filter((r) => r.arm === arm && r.feasible).map((r) => r.case);
  const only = (a: string, b: string): string[] =>
    passed(a).filter((id) => !passed(b).includes(id));
  assert.deepEqual(only("explain", "baseline").sort(), verdict.won);
  assert.deepEqual(only("baseline", "explain").sort(), verdict.lost);
  assert.equal(verdict.result, "no-gain");
});

// compareRuns takes any higher pass rate; the preregistered rule asks for 2 net wins
test("compareRuns names explain, where the preregistered rule says no gain", () => {
  const out = compareEndpoints(recorded());
  assert.equal(out.winner, "explain");
  assert.deepEqual(
    out.variants.map((v) => [v.variant, v.runs, v.passed, v.mean.tokens, v.mean.turns]),
    [
      ["explain", 10, 8, 6329.8, 1.7],
      ["baseline", 10, 7, 4612.5, 1.3],
    ],
  );
});

test("a run without calls refuses", () => {
  const data = recorded();
  data.runs[0]!.calls = [];
  assert.throws(() => compareEndpoints(data), /no calls for/);
});
