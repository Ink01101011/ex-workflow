import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { drive } from "../methodologies/drive/index.ts";
import { methodologyFactory } from "../registry.ts";
import type { ProfileRef } from "../common/profiles/types.ts";
import { WorkflowError } from "../core/errors.ts";
import { editItem } from "../core/items/record.ts";
import { next } from "../core/brief.ts";
import type { Role } from "../core/types.ts";
import { planFits, profileBinding } from "./profile-binding.ts";
import {
  AUDITOR,
  bindingOf,
  GATE,
  HARNESS,
  must,
  RELEASE,
  Run,
  site,
} from "./profiles.fixtures.ts";
import { recordPlan } from "./profile-plan.ts";
import { resolvePlan } from "../common/profiles/resolve.ts";
import { sampleProfile } from "../common/profiles/fixtures.ts";

const { example, flowOf } = site(methodologyFactory, drive, readFileSync);

type Loose = Record<string, any>;
const NOW = "2026-12-18T00:20:00.000Z";
const good = (): Loose => structuredClone(bindingOf(flowOf("kanban"))) as Loose;

test("a binding is copied, checked and frozen once", () => {
  const input = good();
  const b = profileBinding(input);
  assert.deepEqual(b, input);
  input.trustedHosts.push("host-9");
  assert.deepEqual(b.trustedHosts, ["host-1", "host-2"]);
  assert.throws(() => (b.profiles[0]!.practices as unknown[]).push({}), TypeError);
  assert.throws(() => (b.harness["test-run"] as unknown[]).push(HARNESS), TypeError);
  assert.equal(profileBinding(b), b, "the same object is not read again");
  const flagged = good();
  flagged.gates = [
    { id: GATE, stage: "review", integrated: true },
    { id: "early", stage: "dev", integrated: false },
  ];
  assert.deepEqual(profileBinding(flagged).gates, [
    { id: GATE, stage: "review", integrated: true },
    { id: "early", stage: "dev" },
  ]);
});

test("a frozen object that this module did not make is checked", () => {
  assert.throws(
    () => profileBinding(Object.freeze({ ...good(), extra: 1 })),
    /unknown key "extra"/,
  );
});

const refused: Array<[string, (b: Loose) => unknown, RegExp]> = [
  ["no object", () => null, /must be an object/],
  ["a list", () => [], /must be an object/],
  ["a function in it", (b) => ({ ...b, start: [() => 1] }), /plain data/],
  ["an unknown key", (b) => ({ ...b, highRisk: {} }), /unknown key "highRisk"/],
  ...["profiles", "active", "start", "gates", "reviewers", "trustedHosts"].flatMap(
    (key): Array<[string, (b: Loose) => unknown, RegExp]> => [
      [`no ${key}`, ({ [key]: _gone, ...rest }) => rest, new RegExp(`${key} must be a non-empty`)],
      [`empty ${key}`, (b) => ({ ...b, [key]: [] }), new RegExp(`${key} must be a non-empty`)],
      [
        `${key} twice`,
        (b) => ({ ...b, [key]: [b[key][0], b[key][0]] }),
        new RegExp(`${key} names .* twice`),
      ],
    ],
  ),
  ["no harness", ({ harness: _gone, ...rest }) => rest, /harness must name/],
  ["an empty harness", (b) => ({ ...b, harness: {} }), /harness must name/],
  ["a kind without a digest", (b) => ({ ...b, harness: { x: [] } }), /harness."x" must be a non-e/],
  ["a digest that is none", (b) => ({ ...b, harness: { x: ["sha256:1"] } }), /not a digest/],
  ["a number as digest", (b) => ({ ...b, harness: { x: [1] } }), /not a digest/],
  ["a digest twice", (b) => ({ ...b, harness: { x: [HARNESS, HARNESS] } }), /twice/],
  ["a reserved kind", (b) => ({ ...b, harness: { "policy:x": [HARNESS] } }), /reserved kind/],
  ["a kind with a line break", (b) => ({ ...b, harness: { "a\nb": [HARNESS] } }), /harness/],
  [
    "a bad profile",
    (b) => ({ ...b, profiles: [{ id: "x" }] }),
    /profiles\[0\] is no valid profile/,
  ],
  ["a host with a hidden character", (b) => ({ ...b, trustedHosts: ["a\u200bb"] }), /trustedHosts/],
  ["a reviewer that is no id", (b) => ({ ...b, reviewers: ["a b"] }), /reviewers\[0\]/],
  ["a start that is no id", (b) => ({ ...b, start: ["a b"] }), /start\[0\]/],
  ["a gate that is no object", (b) => ({ ...b, gates: [GATE] }), /gates\[0\] must be an object/],
  ["a gate without a stage", (b) => ({ ...b, gates: [{ id: GATE }] }), /gates\[0\].stage/],
  ["a gate without an id", (b) => ({ ...b, gates: [{ stage: "review" }] }), /gates\[0\].id/],
  [
    "a gate with an unknown key",
    (b) => ({ ...b, gates: [{ id: GATE, stage: "review", by: "me" }] }),
    /unknown key "by"/,
  ],
  [
    "integrated as text",
    (b) => ({ ...b, gates: [{ id: GATE, stage: "review", integrated: "no" }] }),
    /integrated must be true or false/,
  ],
  [
    "two gates on one stage",
    (b) => ({ ...b, gates: [...b.gates, { id: "other", stage: "review" }] }),
    /names "review" twice/,
  ],
  [
    "an active version that is not there",
    (b) => ({ ...b, active: ["bug-fix@2"] }),
    /active names "bug-fix@2", which is not in profiles/,
  ],
  [
    "two active versions of one profile",
    (b) => ({
      ...b,
      profiles: [...b.profiles, { ...example("bug-fix"), version: 2 }],
      active: ["bug-fix@1", "bug-fix@2"] satisfies ProfileRef[],
    }),
    /names "bug-fix" twice/,
  ],
];
test("anything missing, empty, twice or unknown in a binding is invalid-input", () => {
  for (const [name, change, re] of refused)
    assert.throws(
      () => profileBinding(change(good())),
      (e) => e instanceof WorkflowError && e.code === "invalid-input" && re.test(e.message),
      name,
    );
});

const approving = (from = "medium") =>
  sampleProfile({
    applies: { classes: ["release"] },
    practices: [
      { kind: "check", evidence: "test-run" },
      { kind: "approval", by: { capability: "approve-gate" }, from },
    ],
  });
const reads = (name: string, over: object) => {
  const flow = flowOf(name);
  const binding = bindingOf(flow, over);
  const { s, id } = new Run(flow, { binding, item: RELEASE });
  const input = { item: id, by: "human" };
  return recordPlan(s, input, binding, planFits(binding, s), NOW);
};
const own = { profiles: [approving()], active: ["sample@1"] };

test("N33: an approval by a role is refused where the gate is on the stage of the author", () => {
  for (const name of ["drive", "investigation", "experimentation"]) {
    const read = reads(name, own);
    assert.equal(read.ok, false, name);
    assert.match(read.ok ? "" : read.rejections[0]!.message, /"release" is on the stage of the au/);
  }
  for (const name of ["kanban", "scrum", "waterfall"]) assert.ok(reads(name, own).ok, name);
  // with a second gate on the stage of the author no role can approve there
  const gates = [
    { id: GATE, stage: "review" },
    { id: "early", stage: "dev" },
  ];
  assert.equal(reads("kanban", { ...own, gates }).ok, false);
  // an approval by a person is possible everywhere
  assert.ok(reads("drive", {}).ok);
});

test("N34: a check without a harness in the binding is refused when the plan is recorded", () => {
  const read = reads("kanban", { harness: { "test-run": [HARNESS] } });
  assert.deepEqual(
    read.ok ? [] : read.rejections.map((r) => r.message),
    ["package-check", "rollback-check"].map(
      (k) => `the binding has no harness for the check "${k}"`,
    ),
  );
  assert.ok(must(reads("kanban", {})));
});

const planFor = (run: Run) => must(resolvePlan({ item: run.item, offered: run.flow.examples }));
/** What the plan of a release is refused for because of the reviewers; empty when it fits. */
const reviewIssue = (run: Run, reviewers: string[]): string[] => {
  const binding = bindingOf(run.flow, { reviewers });
  const plan = planFor(run);
  return planFits(binding, run.s)(plan).map((r) => `${r.path} ${r.message}`);
};
const release = (name: string) => new Run(flowOf(name), { item: RELEASE });
const WORKS =
  /^\/binding\/reviewers every reviewer of the binding works on "[^"]+" \(.*name in reviewers a reg/;

test("N44: a plan with a review is refused when no reviewer is a registered role", () => {
  for (const reviewers of [["nobody"], ["nobody", "nobody-else"], ["human"]]) {
    const [why, ...more] = reviewIssue(release("kanban"), reviewers);
    assert.match(why!, /^\/binding\/reviewers no reviewer of the binding is a registered role \("/);
    assert.match(why!, /register the role, or name a registered one in reviewers$/);
    assert.deepEqual(more, [], "once, not for each review");
  }
  // the ways out: a registered one is named, or the role is registered
  assert.deepEqual(reviewIssue(release("kanban"), ["nobody", "auditor"]), []);
  const run = release("kanban");
  const nobody: Role = { ...run.s.roles.auditor!, id: "nobody" };
  run.s = { ...run.s, roles: { ...run.s.roles, nobody } };
  assert.deepEqual(reviewIssue(run, ["nobody"]), []);
});

test("N44: a plan is refused when every reviewer works on the item; the default roles in all six", () => {
  const authors = {
    kanban: "worker",
    scrum: "developer",
    waterfall: "developer",
    drive: "implementer",
    investigation: "investigator",
    experimentation: "builder",
  };
  for (const [name, author] of Object.entries(authors)) {
    const [why] = reviewIssue(release(name), [author]);
    assert.match(why ?? "", WORKS, name);
    // another role is registered in each of them, and that alone is no answer
    assert.deepEqual(reviewIssue(release(name), [author, "auditor", "code-auditor"]), [], name);
  }
});

test("N44: who works on it is the role it has, then every role that was at work on it", () => {
  const run = release("kanban");
  const second: Role = { ...run.s.roles.worker!, id: "second" };
  run.s = { ...run.s, roles: { ...run.s.roles, second } };
  // both can deliver, and nobody has the item yet
  assert.match(reviewIssue(run, ["second"])[0]!, WORKS);
  run.s = editItem(run.s, run.id, { role: "worker" }, "human", NOW);
  assert.deepEqual(reviewIssue(run, ["second"]), []);
  run.s = editItem(run.s, run.id, { role: "second" }, "human", NOW);
  assert.match(reviewIssue(run, ["second"])[0]!, WORKS);
  assert.deepEqual(reviewIssue(run, ["worker"]), []);
});

test("N44: a reviewer that comes to the gate and sends the work back is still a reviewer", () => {
  const run = release("kanban").plan().toGate();
  assert.equal(run.item.role, "worker");
  // the second run of the review stage is the auditor's
  run.finish({ verdict: "partial" });
  run.s = editItem(run.s, run.id, { role: "auditor" }, "human", NOW);
  run.s = next(run.s, run.m, { now: NOW }).state;
  assert.equal(run.item.role, "auditor");
  assert.deepEqual(reviewIssue(run, [AUDITOR.role]), []);
  assert.match(reviewIssue(run, ["worker"])[0]!, WORKS);
  run.finish({ verdict: "rework" });
  assert.notEqual(run.item.stage, "review");
  assert.deepEqual(reviewIssue(run, [AUDITOR.role]), []);
  assert.match(reviewIssue(run, ["worker"])[0]!, WORKS);
});

test("N44: work behind the last gate, as the validation of a candidate, makes no author", () => {
  const run = release("experimentation").plan().next();
  const at = (stage: string, status: "review" | "in_progress") => ({ stage, status });
  const { item } = run;
  const step = { from: at("building", "review"), to: at("validation", "in_progress"), at: NOW };
  const transitions = [...item.transitions, { ...step, by: "auditor" }];
  run.s = { ...run.s, items: { [run.id]: { ...item, transitions } } };
  assert.ok(run.s.stages.some((s: { id: string }) => s.id === "validation"));
  assert.deepEqual(reviewIssue(run, ["auditor", "code-auditor"]), []);
  assert.match(reviewIssue(run, ["builder"])[0]!, WORKS);
});

test("N44: where the gate is on the stage of the author, a run there is work", () => {
  const run = release("drive").plan().next();
  const { item } = run;
  assert.equal(item.role, "implementer");
  // the unit goes to somebody else; who began it is an author all the same
  run.s = { ...run.s, items: { [run.id]: { ...item, role: "reviewer" } } };
  assert.match(reviewIssue(run, ["implementer"])[0]!, WORKS);
});

test("N44b: on the stage of the author a plan needs a reviewer role for each kind of review", () => {
  for (const name of ["drive", "investigation", "experimentation"]) {
    const run = release(name);
    const [why, ...more] = reviewIssue(run, ["auditor"]);
    assert.match(why!, /^\/binding\/reviewers gate "release" is on the stage of the author/, name);
    assert.match(why!, /2 kinds \("code-review", "security-review"\)/);
    assert.match(why!, /names 1 that can review the item \("auditor"\); name 1 more registered/);
    assert.deepEqual(more, []);
    // nobody starts, so no run is paid for
    const binding = bindingOf(run.flow, { reviewers: ["auditor"] });
    const plan = recordPlan(
      run.s,
      { item: run.id, by: "human" },
      binding,
      planFits(binding, run.s),
      NOW,
    );
    assert.equal(plan.ok, false);
    // one that is not registered or that works on the item is not counted
    const author = { drive: "implementer", investigation: "investigator" }[name] ?? "builder";
    for (const second of ["nobody", author])
      assert.match(reviewIssue(run, ["auditor", second])[0]!, /names 1 that can/, second);
    assert.deepEqual(reviewIssue(run, ["auditor", "code-auditor"]), [], name);
    // one kind of review needs one reviewer
    const plain = planFor(run);
    const requirements = plain.requirements.filter(
      (r) => r.practice.kind !== "review" || r.practice.evidence === "security-review",
    );
    assert.deepEqual(planFits(binding, run.s)({ ...plain, requirements }), [], name);
  }
});

test("N44b: with a stage for reviews one reviewer is enough", () => {
  for (const name of ["kanban", "scrum", "waterfall"])
    assert.deepEqual(reviewIssue(release(name), ["auditor"]), [], name);
  // a second gate, on the stage of the author, asks for both kinds there
  const run = release("kanban");
  const gates = [
    { id: GATE, stage: "review" },
    { id: "early", stage: "dev" },
  ];
  const fits = (reviewers: string[]) =>
    planFits(bindingOf(run.flow, { reviewers, gates }), run.s)(planFor(run)).map((r) => r.message);
  assert.match(fits(["auditor"])[0]!, /^gate "early" is on the stage of the author/);
  assert.deepEqual(fits(["auditor", "code-auditor"]), []);
});

test("N44: a plan without a review does not ask who reviews", () => {
  const run = release("kanban");
  const plan = planFor(run);
  const requirements = plan.requirements.filter((r) => r.practice.kind !== "review");
  const binding = bindingOf(run.flow, { reviewers: ["nobody"] });
  assert.deepEqual(planFits(binding, run.s)({ ...plan, requirements }), []);
});
