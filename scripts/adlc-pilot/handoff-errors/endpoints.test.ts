import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { compareEndpoints, DATA, decideExperiment, type PilotData } from "./endpoints.ts";
import { judge } from "./verdict.ts";

const recorded = (): PilotData => JSON.parse(readFileSync(DATA, "utf8")) as PilotData;

/** Made-up endpoints: every cell passes but the two error-arm cells the baseline fails. */
function gain(): PilotData {
  const data = recorded();
  const lost = ["db-pool", "log-disk"];
  data.endpoints = data.endpoints.map((e) => ({
    ...e,
    passed: !(e.arm === "error" && e.variant === "baseline" && lost.includes(e.task)),
  }));
  data.verdict = judge(data.endpoints, []);
  return data;
}

test("compareRuns gets the 40 recorded endpoints and names no winner", () => {
  const out = compareEndpoints(recorded());
  assert.equal(out.winner, null);
  assert.deepEqual(
    out.variants.map((v) => [v.variant, v.runs, v.passed, v.mean.tokens]),
    [
      ["baseline", 20, 19, 125796 / 20],
      ["check", 20, 17, 185444 / 20],
    ],
  );
  assert.deepEqual(out.variants[1]?.regressions, ["error-budget.clean", "log-disk.clean"]);
});

test("the experiment does not adopt the check, and holds the real cost", () => {
  const state = decideExperiment(recorded());
  const e = state.experimentation;
  assert.equal(e?.status, "stopped");
  assert.equal(e?.reason, "no eligible candidate");
  assert.equal(e?.selected, undefined);
  assert.equal(e?.candidates["check"]?.status, "failed");
  assert.equal(e?.candidates["check"]?.spent.tokens, 185444);
  assert.equal(e?.overhead.tokens, 341260 - 185444);
});

test("a gain would be selected: the decision follows the rule", () => {
  assert.equal(decideExperiment(gain()).experimentation?.selected, "check");
});

test("a gain that the records do not give again is not selected", () => {
  const data = gain();
  data.verdict = { ...data.verdict, won: [] };
  assert.equal(decideExperiment(data).experimentation?.status, "stopped");
});

test("an incomplete result closes nothing", () => {
  const data = recorded();
  data.endpoints = data.endpoints.slice(1);
  assert.throws(() => decideExperiment(data), /no decision/);
});

test("an endpoint without calls refuses", () => {
  const data = recorded();
  data.calls = data.calls.filter((c) => !c.call.startsWith("db-pool.clean.check."));
  assert.throws(() => compareEndpoints(data), /no calls for db-pool\.clean\.check/);
});
