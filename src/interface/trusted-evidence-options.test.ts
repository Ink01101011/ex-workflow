import { test } from "node:test";
import assert from "node:assert/strict";
import { WorkflowError } from "../core/errors.ts";
import {
  gateSettings,
  trustedOptions,
  type TrustedEvidenceOptions,
} from "./trusted-evidence-options.ts";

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

test("P23: the settings of a gate have one order and only what decides for it", () => {
  const second = `sha256:${"0".repeat(64)}`;
  const one = {
    gates: ["release", "deploy"],
    checks: [
      { kind: "test-run", harness: [HARNESS, second] },
      { kind: "lint", harness: [HARNESS] },
    ],
    review: { kind: "review" },
    trustedHosts: ["host-2", "host-1"],
    integratedGates: ["deploy"],
    highRisk: {
      levels: ["critical" as const, "medium" as const, "high" as const],
      requires: ["human" as const, { capability: "review" as const }],
      irreversibleFactors: ["b", "a"],
    },
  };
  const other = {
    gates: ["release"],
    checks: [
      { kind: "lint", harness: [HARNESS, HARNESS] },
      { kind: "test-run", harness: [second, HARNESS] },
    ],
    review: { kind: "review" },
    trustedHosts: ["host-1", "host-2", "host-1"],
    highRisk: {
      levels: ["medium" as const, "high" as const, "critical" as const],
      requires: [{ capability: "review" as const }, "human" as const],
      irreversibleFactors: ["a", "b"],
    },
  };
  const settings = gateSettings(trustedOptions(one, "who"), "release");
  assert.deepEqual(settings, {
    checks: [
      { kind: "lint", harness: [HARNESS] },
      { kind: "test-run", harness: [second, HARNESS] },
    ],
    review: "review",
    hosts: ["host-1", "host-2"],
    integrated: false,
    high: "medium",
    requires: ["human", "role:review"],
    factors: ["a", "b"],
  });
  assert.equal(
    JSON.stringify(gateSettings(trustedOptions(other, "who"), "release")),
    JSON.stringify(settings),
  );
  assert.equal(gateSettings(trustedOptions(one, "who"), "deploy").integrated, true);
});

test("N26: a level has to be known, and one check is asked at every level", () => {
  const check = (from: unknown, kind = "test-run") => ({ kind, harness: [HARNESS], from });
  const odd = ["none", "", "LOW", null, 1, ["low"], "constructor"];
  for (const from of odd) {
    refused(but({ checks: [check(from)] }), /checks\[0\]\.from must be a known/);
    refused(but({ review: { kind: "review", from } }), /review\.from must be a known/);
    refused(but({ reviews: [{ kind: "audit", from }] }), /reviews\[0\]\.from must be a known/);
  }
  refused(but({ reviews: [{ kind: "audit" }] }), /reviews\[0\]\.from/);
  for (const checks of [[check("medium")], [check("high"), check("critical", "lint")]])
    refused(but({ checks }), /asked at every level/);
  for (const from of ["low", undefined])
    assert.ok(trustedOptions(but({ checks: [check("high", "lint"), check(from)] }), "who"));
});

test("N26: every kind is named once, and reviews is a non-empty list of rows", () => {
  const reviews = (...kinds: string[]) =>
    but({ reviews: kinds.map((kind) => ({ kind, from: "low" })) });
  assert.ok(trustedOptions(reviews("audit", "design"), "who"));
  for (const x of [reviews("audit", "audit"), reviews("review"), reviews("test-run")])
    refused(x, /different kinds/);
  for (const kind of ["risk-assessment", "policy:x"]) refused(reviews(kind), /reserved/);
  refused(reviews(""), /reviews\[0\]\.kind/);
  for (const v of [[], {}, null, "audit"]) refused(but({ reviews: v }), /reviews/);
  refused(but({ reviews: ["audit"] }), /reviews\[0\]/);
  refused(but({ reviews: [{ kind: "audit", from: "low", harness: [] }] }), /unknown key "harness"/);
});

test("N27, P7: the settings have the new fields only when they were given", () => {
  const of = (over: Loose) => gateSettings(trustedOptions(but(over), "who"), "release");
  assert.deepEqual(Object.keys(of({})), [
    "checks",
    "review",
    "hosts",
    "integrated",
    "high",
    "requires",
    "factors",
  ]);
  assert.deepEqual(Object.keys(of({}).checks[0]!), ["kind", "harness"]);
  const rows = [
    { kind: "design", from: "medium" },
    { kind: "audit", from: "low" },
  ];
  const lint = { kind: "lint", harness: [HARNESS], from: "high" };
  const given = { checks: [...good().checks, lint], review: { kind: "review", from: "medium" } };
  const settings = of({ ...given, reviews: rows });
  assert.deepEqual(settings.checks, [lint, ...good().checks]);
  assert.deepEqual([settings.review, settings.reviewFrom], ["review", "medium"]);
  assert.deepEqual(settings.reviews, [rows[1], rows[0]]);
  const turned = of({ ...given, reviews: [rows[1], rows[0]] });
  assert.equal(JSON.stringify(turned), JSON.stringify(settings));
});
