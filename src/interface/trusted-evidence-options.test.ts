import { test } from "node:test";
import assert from "node:assert/strict";
import { WorkflowError } from "../core/errors.ts";
import { trustedOptions, type TrustedEvidenceOptions } from "./trusted-evidence-options.ts";

type Loose = Record<string, any>;
const HARNESS = `sha256:${"d".repeat(64)}`;
const good = (): TrustedEvidenceOptions => ({
  gates: ["release"],
  checks: [{ kind: "test-run", harness: [HARNESS] }],
  review: { kind: "review" },
  trustedHosts: ["host-1"],
});
const refused = (options: unknown, re: RegExp) =>
  assert.throws(
    () => trustedOptions(options, "who"),
    (e) => e instanceof WorkflowError && e.code === "invalid-input" && re.test(e.message),
    JSON.stringify(options),
  );
const but = (over: Loose) => ({ ...good(), ...over });

test("the defaults are filled in and everything is frozen", () => {
  const o = trustedOptions(good(), "who");
  assert.deepEqual(o, {
    ...good(),
    integratedGates: [],
    highRisk: {
      levels: ["high", "critical"],
      requires: ["human"],
      irreversibleFactors: ["irreversible"],
    },
  });
  const seen: object[] = [];
  const walk = (v: unknown): void => {
    if (typeof v !== "object" || v === null) return;
    seen.push(v);
    assert.ok(Object.isFrozen(v));
    Object.values(v).forEach(walk);
  };
  walk(o);
  assert.ok(seen.length > 8);
});

test("the caller's object is copied", () => {
  const mine = good();
  const o = trustedOptions(mine, "who");
  mine.gates.length = 0;
  mine.trustedHosts.push("evil");
  mine.checks[0]!.harness.push("x");
  assert.deepEqual(
    [o.gates, o.trustedHosts, o.checks[0]!.harness],
    [["release"], ["host-1"], [HARNESS]],
  );
});

test("N64, D43: missing, empty, unknown or malformed options are refused", () => {
  for (const x of [undefined, null, [], "x", 1]) refused(x, /options/);
  for (const k of ["gates", "checks", "trustedHosts"])
    for (const v of [undefined, null, [], "release", {}]) refused(but({ [k]: v }), new RegExp(k));
  for (const v of [undefined, null, [], {}, { kind: "" }, { kind: 1 }, { kind: "review", x: 1 }])
    refused(but({ review: v }), /review/);
  refused(but({ gate: [] }), /unknown key "gate"/);
  refused(Object.create(good()), /gates/);
  refused(but({ gates: ["no good"] }), /valid id/);
  refused(but({ trustedHosts: ["host-1", " "] }), /trustedHosts/);
  refused(but({ trustedHosts: () => ["host-1"] }), /plain data/);
});

test("N64: a check needs a kind of its own and pinned harness digests", () => {
  const check = (c: unknown) => but({ checks: [c] });
  refused(check({ kind: "test-run" }), /harness/);
  refused(check({ kind: "test-run", harness: [] }), /harness/);
  refused(check({ kind: "test-run", harness: ["latest"] }), /not a digest/);
  refused(check({ harness: [HARNESS] }), /kind/);
  refused(check({ kind: "risk-assessment", harness: [HARNESS] }), /reserved/);
  refused(but({ review: { kind: "policy:review" } }), /reserved/);
  refused(check({ kind: "review", harness: [HARNESS] }), /different kinds/);
  const twice = { kind: "test-run", harness: [HARNESS] };
  refused(but({ checks: [twice, twice] }), /different kinds/);
});

test("integratedGates is a non-empty part of gates", () => {
  assert.deepEqual(trustedOptions(but({ integratedGates: ["release"] }), "who").integratedGates, [
    "release",
  ]);
  refused(but({ integratedGates: ["other"] }), /not in gates/);
  refused(but({ integratedGates: [] }), /integratedGates/);
});

test("N64, D42: the high levels have no gap and end at critical", () => {
  const levels = (l: unknown) => but({ highRisk: { levels: l } });
  for (const l of [["critical"], ["critical", "high"], ["low", "medium", "high", "critical"]])
    assert.deepEqual(trustedOptions(levels(l), "who").highRisk.levels, l);
  for (const l of [["high"], ["medium", "critical"], ["low"], ["critical", "extreme"]])
    refused(levels(l), /without a gap/);
  for (const l of [[], null, "critical"]) refused(levels(l), /levels/);
});

test("highRisk: requirements and factors are checked", () => {
  const high = (h: unknown) => but({ highRisk: h });
  const o = trustedOptions(
    high({ requires: ["human", { capability: "review" }], irreversibleFactors: ["deploy"] }),
    "who",
  );
  assert.deepEqual(o.highRisk.requires, ["human", { capability: "review" }]);
  assert.deepEqual(o.highRisk.irreversibleFactors, ["deploy"]);
  for (const requires of [[], ["robot"], [{}], [{ capability: "" }], [{ capability: "x", y: 1 }]])
    refused(high({ requires }), /requires/);
  for (const irreversibleFactors of [[], [""], "irreversible"])
    refused(high({ irreversibleFactors }), /irreversibleFactors/);
  for (const h of [null, [], { level: [] }]) refused(high(h), /highRisk/);
});
