// D1 spec D15 (N42), end to end: whoever may edit an item cannot lose a look that failed by giving the
// item another class. A fake host with a fake clock: this does not show that a real host enforces it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { Profile } from "../common/profiles/types.ts";
import { planView } from "../common/profiles/view.ts";
import { WorkflowError } from "../core/errors.ts";
import { editItem } from "../core/items/record.ts";
import { drive } from "../methodologies/drive/index.ts";
import { methodologyFactory } from "../registry.ts";
import { planFits } from "./profile-binding.ts";
import { planOf, recordPlan } from "./profile-plan.ts";
import {
  AUDITOR,
  bindingOf,
  BUG,
  FEATURE,
  must,
  NOW,
  Run,
  site,
  type ItemOf,
  type Worker,
} from "./profiles.fixtures.ts";

const { flowOf } = site(methodologyFactory, drive, readFileSync);
const kanban = flowOf("kanban");
/** A class that asks for one check and no review of its own. */
const PLAIN: Profile = {
  id: "plain",
  version: 1,
  title: "Plain",
  applies: { classes: ["performance"] },
  practices: [{ kind: "acceptance" }, { kind: "check", evidence: "test-run" }],
};
const { profiles, active } = bindingOf(kanban);
const binding = bindingOf(kanban, {
  profiles: [...profiles, PLAIN],
  active: [...active, "plain@1"],
});

const cases: [name: string, item: ItemOf, kind: string, who: Worker | undefined, edit: object][] = [
  ["a feature whose review failed", FEATURE, "code-review", AUDITOR, {}],
  ["a bug whose regression test failed", BUG, "regression-test", undefined, { type: "task" }],
];
/** The look failed, the work went back, and the worker gave the item the class that asks for less. */
function reclassed([, item, kind, who, edit]: (typeof cases)[number]) {
  const run = new Run(kanban, { binding, item }).ground().plan().toGate().subject();
  run.evidence(kind, who ?? run.worker, (e) => (e.result = "failed"));
  run.finish({ verdict: "partial" });
  const by = run.item.role!;
  run.s = editItem(run.s, run.id, { ...edit, tags: ["class:performance"] }, by, NOW);
  return { run, by };
}
const record = (run: Run, by: string, operator?: { by: string; reason: string }) =>
  recordPlan(
    run.s,
    { item: run.id, by, ...(operator ? { operator } : {}) },
    binding,
    planFits(binding, run.s),
    NOW,
  );
const refusal = (run: Run): string => {
  try {
    run.finish();
  } catch (e) {
    assert.ok(e instanceof WorkflowError);
    return e.message;
  }
  return "";
};
const good = (run: Run) => run.next().assess("low").evidence("test-run");

for (const one of cases)
  test(`N42: ${one[0]}: the worker gives it another class and records the plan`, () => {
    const [, item, kind] = one;
    const { run, by } = reclassed(one);
    const said = record(run, by);
    assert.ok(!said.ok);
    assert.deepEqual(
      said.rejections.map((r) => `${r.code} ${r.path}`),
      ["grant-denied /operator"],
    );
    assert.match(said.rejections[0]!.message, new RegExp(`"[a-z]+:${kind}"`));
    // the old plan does not hold for the item as it is, so the gate stays closed
    assert.match(refusal(run.next()), /does not hold/);
    run.finish({ verdict: "partial" });
    // one way out: the item is what it was, and the failed look counts
    const back = { type: item.type!, tags: item.tags ?? [] };
    run.s = editItem(run.s, run.id, back, by, NOW);
    assert.equal(must(record(run, by)).state, run.s, "it has that plan already");
    assert.match(refusal(good(run)), new RegExp(`"${kind}"`));
    assert.equal(run.passed, false);
  });

for (const one of cases)
  test(`N42: ${one[0]}: an operator gives a reason, and the view says what went`, () => {
    const [, , kind] = one;
    const { run, by } = reclassed(one);
    run.s = must(record(run, by, { by: "human", reason: "only a number changes" })).state;
    const entry = must(planOf(run.s, run.id))!;
    assert.ok(entry.gone!.some((r) => r.key.endsWith(`:${kind}`)));
    const view = planView(entry.plan, "low", entry.gone);
    assert.ok(view.some((x) => x.includes('operator "human", reason "only a number changes"')));
    assert.ok(view.some((x) => x.startsWith("let go: ") && x.includes(`"${kind}"`)));
    const keys = entry.plan.requirements.map((r) => r.key);
    for (const floor of ["approval:human", "review:security-review"])
      assert.ok(keys.includes(floor));
    assert.equal(refusal(good(run)), "");
    assert.equal(run.passed, true);
  });
