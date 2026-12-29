// The entry ex-workflow/profiles (spec D1 section 8): its names, and `recordPlan` with the binding of a
// site. That a gate opens with this entry alone (P14) is proven on the built package: scripts/check-dist.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { bindingOf, FEATURE, must, NOW, Run, site } from "../interface/profiles.fixtures.ts";
import { drive } from "../methodologies/drive/index.ts";
import { methodologyFactory } from "../registry.ts";
import { validate } from "../schema/index.ts";
import * as entry from "./index.ts";

const { example, flowOf } = site(methodologyFactory, drive, readFileSync);
const kanban = flowOf("kanban");

test("the entry has the values of the spec, and no other", () => {
  // oxlint-disable-next-line unicorn/no-array-sort
  assert.deepEqual(Object.keys(entry).sort(), [
    "acceptExecution",
    "activateCandidate",
    "approveCandidate",
    "bindingFor",
    "candidateText",
    "candidateView",
    "dryRun",
    "impactView",
    "planOf",
    "planView",
    "profileGuard",
    "profilePasses",
    "profileSchema",
    "promotionOptions",
    "readCandidate",
    "readProfile",
    "recordBaseline",
    "recordCandidate",
    "recordDispatch",
    "recordPlan",
    "recordSubject",
    "removeVersion",
    "resolvePlan",
    "resolvedPlanSchema",
    "revokeApproval",
    "rollBack",
    "tightenPolicy",
    "versionText",
    "withProfiles",
    "withPromotion",
    "withdrawVersion",
  ]);
});

test("recordPlan stores the plan once, refuses one that this site cannot ask for, and a wrong binding", () => {
  const { s } = new Run(kanban, { item: FEATURE });
  const binding = bindingOf(kanban);
  const input = { item: "T-1", by: "human" };
  const { state, plan } = must(entry.recordPlan(s, input, binding, NOW));
  assert.deepEqual(must(entry.planOf(state, "T-1"))!.plan, plan);
  assert.equal(must(entry.recordPlan(state, input, binding, NOW)).state, state);
  const { "test-run": _t, ...harness } = binding.harness;
  const lacking = entry.recordPlan(s, input, bindingOf(kanban, { harness }), NOW);
  assert.ok(!lacking.ok);
  assert.match(lacking.rejections[0]!.message, /no harness for the check "test-run"/);
  assert.throws(() => entry.recordPlan(s, input, { ...binding, start: [] }, NOW), /start/);
});

test("the schemas take an example profile and its plan, and refuse what is none", () => {
  const profile = example("feature");
  const item = { id: "T-1", type: "task" as const, tags: ["class:feature"] };
  const plan = must(entry.resolvePlan({ item, offered: [profile] }));
  assert.deepEqual(validate(entry.profileSchema, profile), []);
  assert.deepEqual(validate(entry.resolvedPlanSchema, plan), []);
  assert.notDeepEqual(validate(entry.profileSchema, plan), []);
  assert.notDeepEqual(validate(entry.resolvedPlanSchema, profile), []);
});
