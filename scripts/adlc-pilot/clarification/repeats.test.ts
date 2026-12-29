import assert from "node:assert/strict";
import { test } from "node:test";
import { checkPlan } from "./check-plan.ts";
import { loadCases } from "./load.ts";

const steps = { change: "Change it.", "run-tests": "Test it.", release: "Release it." };
const rules = [
  { kind: "before", first: "change", next: "run-tests", why: "untested" },
  { kind: "before", first: "run-tests", next: "release", why: "unchecked" },
] as const;

test("a check may be listed twice, and one of the two has to stand where the rules want it", () => {
  assert.deepEqual(checkPlan(steps, rules, ["run-tests", "change", "run-tests", "release"]), []);
  assert.deepEqual(checkPlan(steps, rules, ["change", "run-tests", "release", "run-tests"]), []);
  // one before the change and one after the release: neither checks what is released
  assert.equal(checkPlan(steps, rules, ["run-tests", "change", "release", "run-tests"]).length, 1);
  assert.deepEqual(checkPlan(steps, rules, ["change", "change", "run-tests"]), [
    'step "change" is listed twice',
  ]);
});

test("the plans of the calibration that had a right order", () => {
  const plans = {
    "08-postgres-major": "replace-incompatible run-tests rehearse backup run-pg-upgrade reindex",
    "10-large-index": "measure-query pick-run-time create-index measure-query",
  };
  for (const [id, plan] of Object.entries(plans)) {
    const one = loadCases().find((c) => c.id === id)!;
    const all = [...one.rules.always, ...one.rules.truth];
    assert.deepEqual(checkPlan(one.steps, all, plan.split(" ")), [], id);
  }
});
