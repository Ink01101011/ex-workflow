import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { drive } from "../methodologies/drive/index.ts";
import { methodologyFactory } from "../registry.ts";
import type { ProfileRef } from "../common/profiles/types.ts";
import { WorkflowError } from "../core/errors.ts";
import { planFits, profileBinding } from "./profile-binding.ts";
import { bindingOf, GATE, HARNESS, must, RELEASE, Run, site } from "./profiles.fixtures.ts";
import { recordPlan } from "./profile-plan.ts";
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
  ...["profiles", "active", "start", "gates", "trustedHosts"].flatMap(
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
