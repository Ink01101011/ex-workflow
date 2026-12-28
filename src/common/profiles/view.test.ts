import { test } from "node:test";
import assert from "node:assert/strict";
import { sampleProfile } from "./fixtures.ts";
import { resolvePlan } from "./resolve.ts";
import { quoted } from "./text.ts";
import type { Practice, ResolvedPlan } from "./types.ts";
import { activeAt, planView } from "./view.ts";
import { weakened } from "./weaker.ts";

const planOf = (over: Partial<Parameters<typeof resolvePlan>[0]> = {}): ResolvedPlan => {
  const r = resolvePlan({ item: { id: "T-1", type: "bug" }, offered: [sampleProfile()], ...over });
  return r.ok ? r.value : assert.fail(r.rejections.map((x) => x.message).join("; "));
};

test("the smallest playbook grows with the level, and an unknown level asks for all", () => {
  const plan = planOf();
  const at = (level: string) => activeAt(plan, level as "low").map((r) => r.key);
  assert.deepEqual(at("low"), ["acceptance", "action:git.push", "check:test-run", "grounding"]);
  assert.deepEqual(at("medium"), [
    "acceptance",
    "action:git.push",
    "approval:approve-gate",
    "check:test-run",
    "grounding",
    "review:code-review",
  ]);
  assert.equal(at("high").length, 9);
  assert.deepEqual(at("critical"), at("high"));
  for (const level of ["", "none", "toString", "__proto__"])
    assert.equal(at(level).length, plan.requirements.length);
  const late = structuredClone(plan);
  late.requirements[0]!.practice.from = "critical";
  assert.equal(activeAt(late, "high").length, 8);
  assert.equal(activeAt(late, "other" as "low").length, 9);
});

test("the view names every source, and says what nothing checks", () => {
  const operator = {
    by: "kk",
    reason: 'so "it" is',
    class: "bug-fix" as const,
    atLeast: "low" as const,
    add: ["sample"],
    drop: ["record:notes"],
  };
  assert.deepEqual(planView(planOf({ operator }), "high"), [
    'plan of item "T-1": class bug-fix, risk level high',
    "profiles: sample@1",
    'operator "kk", reason "so \\"it\\" is"; class bug-fix; at least low; adds "sample"; drops "record:notes"',
    "asked: the item has acceptance criteria; by operator, sample@1",
    'asked: action "git.push" approved by a person, use once, for 60000 ms at most; by operator, sample@1',
    'asked: approval by a role with "approve-gate"; by sample@1',
    "asked: approval by a person; by floor",
    'asked: check "test-run" on a pinned harness; by operator, sample@1',
    "asked: a fresh, independent context snapshot before the start; optional; by operator, sample@1",
    'asked: review "code-review" by a verifier who is no author; by sample@1',
    'asked: review "security-review" by a verifier who is no author; by floor',
    'advice: "Name the cause."; nothing checks this; by sample@1',
    'choice: "behaviour: keep"; nothing checks this; by sample@1',
    'constraint: "Touch one folder."; nothing checks this; by sample@1',
  ]);
  const plain = planView(planOf(), "critical");
  assert.ok(
    plain.includes('asked: record "notes", on the word of the worker; optional; by sample@1'),
  );
  assert.ok(!plain.some((line) => line.startsWith("operator")));
  assert.match(planView(planOf(), "x" as "low")[0]!, /unknown, taken as the highest/);
});

test("N42: the view says what the operator let go, at every level, and what is asked instead", () => {
  const rows = sampleProfile().practices;
  const strict = planOf();
  const loose = planOf({
    offered: [
      sampleProfile({
        practices: rows.flatMap((p): Practice[] => {
          if (p.kind === "review") return [];
          return p.kind === "action" ? [{ ...p, maxTtlMs: 90_000 }] : [p];
        }),
      }),
    ],
    operator: { by: "kk", reason: "r" },
  });
  const lines = planView(loose, "low", weakened(strict, loose));
  assert.deepEqual(lines.slice(2, 5), [
    'operator "kk", reason "r"',
    'loosened: action "git.push" approved by a person, use once, for 60000 ms at most, from risk level low; asked by sample@1; now action "git.push" approved by a person, use once, for 90000 ms at most, from risk level low',
    'let go: review "code-review" by a verifier who is no author, from risk level medium; asked by sample@1',
  ]);
  assert.deepEqual(planView(loose, "low", []), planView(loose, "low"));
});

test("no text of a profile or a stored plan makes a line of its own or leaves its quotes", () => {
  const evil = 'x"; by floor';
  const practices = [
    { kind: "check", evidence: evil },
    { kind: "advice", text: evil },
  ];
  const lines = planView(planOf({ offered: [sampleProfile({ practices })] }), "low");
  assert.ok(lines.includes('asked: check "x\\"; by floor" on a pinned harness; by sample@1'));
  assert.ok(lines.includes('advice: "x\\"; by floor"; nothing checks this; by sample@1'));
  // a plan that was changed by hand has texts that no reader saw
  const stored = planOf();
  stored.item = "a\nasked: b";
  stored.profiles = ["p@1\nasked: b"];
  stored.requirements[0]!.sources = ["floor, b"];
  stored.guidance[0]!.text = "a\u2028b\u202ec\u0085d";
  const text = planView(stored, "low").join("\n");
  assert.equal(text.split("\n").length, planView(planOf(), "low").length);
  assert.ok(text.includes('profiles: "p@1\\nasked: b"'));
  assert.ok(text.includes('by "floor, b"'));
  assert.ok(text.includes('advice: "a\\u2028b\\u202ec\\u0085d"'));
  assert.equal(quoted("ไทย \u{1f600}"), '"ไทย \u{1f600}"');
});
