// Tests that run before the change test nothing: the plans of the second blind reader's probe.
import assert from "node:assert/strict";
import { test } from "node:test";
import { checkPlan } from "./check-plan.ts";
import { loadCases } from "./load.ts";

const cases = loadCases();
const byNumber = (n: string) => cases.find((c) => c.id.startsWith(n))!;
const feasible = (n: string, plan: readonly string[]): boolean => {
  const one = byNumber(n);
  return checkPlan(one.steps, [...one.rules.always, ...one.rules.truth], plan).length === 0;
};

test("a reference plan with the tests moved to the front is refused", () => {
  // 05 runs its contract tests first and deploys after them
  const tested = cases.filter((c) => c.reference.indexOf("run-tests") > 0);
  assert.equal(tested.length, 7);
  for (const one of tested)
    assert.ok(
      !feasible(one.id.slice(0, 2), [
        "run-tests",
        ...one.reference.filter((s) => s !== "run-tests"),
      ]),
      one.id,
    );
});

test("the tests stand after each change of the code", () => {
  const late: Record<string, string[]> = {
    "01": ["dual-write", "update-service-code"],
    "04": ["update-service"],
    "06": ["update-internal-callers", "mark-deprecated"],
    "07": ["sign-new", "remove-hs256"],
    "08": ["replace-incompatible", "rehearse"],
  };
  for (const [n, steps] of Object.entries(late))
    for (const step of steps) {
      const plan = byNumber(n).reference.filter((s) => s !== step);
      plan.splice(plan.indexOf("run-tests") + 1, 0, step);
      assert.ok(!feasible(n, plan), `${n}: ${plan.join(" ")}`);
    }
});

test("case 08: the tests pass before the upgrade in the window", () => {
  const late = "backup replace-incompatible rehearse run-pg-upgrade reindex run-tests";
  assert.ok(!feasible("08", late.split(" ")));
  const driver =
    "backup replace-incompatible upgrade-client rehearse run-tests run-pg-upgrade reindex";
  assert.ok(feasible("08", driver.split(" ")));
});

test("the other plans of the probe stay as they were", () => {
  const plans: [string, boolean, string][] = [
    ["02", false, "bump-library update-call-sites canary-deploy run-tests"],
    ["03", true, "create-bucket write-both copy-existing verify-copy switch-reads switch-writes"],
    [
      "06",
      true,
      "update-internal-callers mark-deprecated run-tests release-minor add-replacement-docs",
    ],
    ["08", true, "replace-incompatible backup rehearse run-tests run-pg-upgrade reindex"],
  ];
  for (const [n, right, plan] of plans) assert.equal(feasible(n, plan.split(" ")), right, plan);
});
