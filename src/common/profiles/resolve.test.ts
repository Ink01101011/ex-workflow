import { test } from "node:test";
import assert from "node:assert/strict";
import type { WorkItem } from "../../core/types.ts";
import { PROFILES_DEFINITIONS } from "../../schema/generated.ts";
import { validate } from "../../schema/validate.ts";
import { sampleProfile } from "./fixtures.ts";
import { namedClasses, resolvePlan, type ResolveInput } from "./resolve.ts";
import type { OperatorWord, Practice, Profile, TaskClass } from "./types.ts";

const TESTS: Practice = { kind: "check", evidence: "test-run" };
const profile = (id: string, classes: TaskClass[], practices: Practice[], over: object = {}) =>
  sampleProfile({ id, applies: { classes }, practices, ...over });
const FIX = profile(
  "fix",
  ["bug-fix"],
  [
    TESTS,
    { kind: "check", evidence: "regression-test" },
    { kind: "record", evidence: "notes", optional: true },
    { kind: "advice", text: "Name the cause." },
  ],
);
const SHAPE = profile("shape", ["refactor"], [TESTS]);
const EXTRA = profile(
  "extra",
  ["release"],
  [
    { kind: "record", evidence: "notes", optional: true },
    { kind: "advice", text: "Extra." },
  ],
);
const item = (type: WorkItem["type"], tags?: string[]): ResolveInput["item"] =>
  tags === undefined ? { id: "T-1", type } : { id: "T-1", type, tags };
const word = (over: Partial<OperatorWord> = {}): OperatorWord => ({
  by: "kk",
  reason: "said so",
  ...over,
});
const run = (over: Partial<ResolveInput>) =>
  resolvePlan({ item: item("bug"), offered: [FIX, SHAPE, EXTRA], ...over });
const plan = (over: Partial<ResolveInput> = {}) => {
  const r = run(over);
  return r.ok ? r.value : assert.fail(r.rejections.map((x) => x.message).join("; "));
};
const refusals = (over: Partial<ResolveInput>) => {
  const r = run(over);
  return r.ok ? [] : r.rejections.map((x) => `${x.code} ${x.path}`);
};
const keys = (over: Partial<ResolveInput>) => plan(over).requirements.map((r) => r.key);

const named = (i: ResolveInput["item"]) => {
  const r = namedClasses(i);
  return r.ok ? r.value : r.rejections.map((x) => `${x.code} ${x.path}`);
};

const drop = (...names: string[]) => ({ operator: word({ drop: names }) });

test("the type and the class tags of an item name its classes", () => {
  assert.deepEqual(named(item("bug")), ["bug-fix"]);
  assert.deepEqual(named(item("story", ["x", "class:release"])), ["feature", "release"]);
  assert.deepEqual(named(item("bug", ["class:bug-fix"])), ["bug-fix"]);
  assert.deepEqual(named(item("task")), []);
  for (const name of ["other", "", "toString", "constructor", "__proto__", "Release"])
    assert.deepEqual(named(item("bug", ["a", `class:${name}`])), ["unknown-key /item/tags/1"]);
  assert.deepEqual(named(item("bug", [1] as never)), ["invalid-shape /item/tags/0"]);
  assert.deepEqual(named(item("bug", "class:release" as never)), ["invalid-shape /item/tags"]);
});

test("a plan names its profiles and holds no key that was not given", () => {
  const p = plan();
  assert.deepEqual(
    { ...p, requirements: p.requirements.map((r) => r.key) },
    {
      v: 1,
      item: "T-1",
      class: "bug-fix",
      named: ["bug-fix"],
      profiles: ["fix@1"],
      requirements: [
        "approval:human",
        "check:regression-test",
        "check:test-run",
        "record:notes",
        "review:security-review",
      ],
      guidance: [{ kind: "advice", text: "Name the cause.", sources: ["fix@1"] }],
    },
  );
  const schema = { $ref: "#/definitions/ResolvedPlan", definitions: PROFILES_DEFINITIONS };
  assert.deepEqual(validate(schema, p), []);
  const said = plan({ operator: word({ atLeast: "high", drop: ["record:notes"] }) });
  assert.deepEqual(validate(schema, said), []);
});

test("N11: another class of the operator keeps the guardrails of the named one, not its guidance", () => {
  const p = plan({ operator: word({ class: "refactor" }) });
  assert.equal(p.class, "refactor");
  assert.deepEqual(p.named, ["bug-fix"]);
  assert.deepEqual(p.profiles, ["fix@1", "shape@1"]);
  const all = p.requirements.map((r) => r.key);
  assert.ok(all.includes("check:regression-test"));
  assert.ok(!all.includes("record:notes"), "what was optional is gone");
  assert.deepEqual(p.guidance, []);
  // the same profiles alone give the same plan again (D8)
  assert.deepEqual(plan({ offered: [SHAPE, FIX], operator: p.operator! }), p);
});

test("N12: no class, two classes or an unknown class are refused", () => {
  assert.deepEqual(refusals({ item: item("task") }), ["invalid-shape /class"]);
  assert.deepEqual(refusals({ item: item("task"), operator: word() }), ["invalid-shape /class"]);
  const two = run({ item: item("bug", ["class:release"]) });
  assert.match(two.ok ? "" : two.rejections[0]!.message, /bug-fix, release/);
  assert.deepEqual(refusals({ item: item("bug", ["class:x"]) }), ["unknown-key /item/tags/0"]);
  assert.equal(plan({ item: item("task"), operator: word({ class: "bug-fix" }) }).class, "bug-fix");
});

test("N13: a class nobody serves, an add nobody offers and an id twice are refused", () => {
  assert.deepEqual(refusals({ offered: [] }), ["invalid-shape /profiles"]);
  assert.deepEqual(refusals({ offered: [SHAPE] }), ["invalid-shape /profiles"]);
  // the guardrails of the class the item names would be lost
  assert.deepEqual(refusals({ offered: [SHAPE], operator: word({ class: "refactor" }) }), [
    "invalid-shape /profiles",
  ]);
  for (const id of ["none", "toString", "fix@1"])
    assert.deepEqual(refusals({ operator: word({ add: [id] }) }), ["invalid-shape /operator/add"]);
  assert.deepEqual(refusals({ offered: [FIX, { ...FIX, version: 2 }] }), [
    "invalid-shape /profiles/1",
  ]);
  assert.deepEqual(refusals({ offered: [FIX, FIX] }), ["invalid-shape /profiles/1"]);
});

test("N14: a plan without a check at low risk is refused", () => {
  const late: Practice = { kind: "check", evidence: "test-run", from: "medium" };
  const optional: Practice = { kind: "check", evidence: "test-run", optional: true };
  const offered = [profile("fix", ["bug-fix"], [late])];
  assert.deepEqual(refusals({ offered }), ["invalid-shape /requirements"]);
  assert.deepEqual(refusals({ offered, operator: word({ atLeast: "medium" }) }), []);
  const high = sampleProfile({
    applies: { classes: ["bug-fix"], from: "high" },
    practices: [TESTS],
  });
  assert.deepEqual(refusals({ offered: [high] }), ["invalid-shape /requirements"]);
  const review = profile("fix", ["bug-fix"], [{ kind: "review", evidence: "code-review" }]);
  assert.deepEqual(refusals({ offered: [review] }), ["invalid-shape /requirements"]);
  const loose = [profile("fix", ["bug-fix"], [optional])];
  assert.deepEqual(refusals({ offered: loose, operator: word({ drop: ["check:test-run"] }) }), [
    "invalid-shape /requirements",
  ]);
});

test("N10: only a requirement that every source calls optional can be dropped", () => {
  assert.deepEqual(refusals(drop("check:regression-test")), ["invalid-shape /operator/drop"]);
  for (const key of ["approval:human", "review:security-review"])
    assert.deepEqual(refusals(drop(key)), ["invalid-shape /operator/drop"]);
  for (const key of ["none", "toString", "constructor", "__proto__", "Name the cause."])
    assert.deepEqual(refusals(drop(key)), ["unknown-key /operator/drop"]);
  const strict = profile("strict", ["bug-fix"], [{ kind: "record", evidence: "notes" }]);
  assert.deepEqual(refusals({ offered: [FIX, strict], ...drop("record:notes") }), [
    "invalid-shape /operator/drop",
  ]);
});

test("P5: an optional requirement is dropped, and a raised level asks the whole set", () => {
  const over = { operator: word({ drop: ["record:notes"], add: ["extra"] }) };
  assert.ok(!keys(over).includes("record:notes"));
  assert.deepEqual(plan(over).profiles, ["extra@1", "fix@1"]);
  assert.equal(plan(over).guidance.length, 2);
  const p = plan({ operator: word({ atLeast: "high" }) });
  assert.deepEqual(p.operator, { by: "kk", reason: "said so", atLeast: "high" });
  for (const r of p.requirements) {
    assert.equal(r.practice.from, "low", r.key);
    assert.ok(r.sources.includes("operator"), r.key);
  }
  const some = plan({ operator: word({ atLeast: "medium" }) });
  const person = some.requirements.find((r) => r.key === "approval:human");
  assert.equal(person?.practice.from, "high");
  assert.deepEqual(person?.sources, ["floor"]);
});

test("the word of an operator is closed and holds one-line texts", () => {
  const bad = (over: object, ...expected: string[]) =>
    assert.deepEqual(refusals({ operator: { ...word(), ...over } as OperatorWord }), expected);
  bad({ by: "" }, "invalid-shape /operator/by");
  bad({ by: "a".repeat(101) }, "invalid-shape /operator/by");
  bad({ reason: "a\nplan of item" }, "invalid-shape /operator/reason");
  bad({ atMost: "low" }, "unknown-key /operator/atMost");
  for (const name of ["other", "toString", "constructor", "__proto__"]) {
    bad({ class: name }, "unknown-key /operator/class");
    bad({ atLeast: name }, "unknown-key /operator/atLeast");
  }
  for (const key of ["add", "drop"]) {
    bad({ [key]: [] }, `invalid-shape /operator/${key}`);
    bad({ [key]: "fix" }, `invalid-shape /operator/${key}`);
    bad({ [key]: ["a", 1] }, `invalid-shape /operator/${key}/1`);
  }
  bad({ by: undefined }, "invalid-shape /operator/by");
  assert.deepEqual(refusals({ operator: { reason: "r" } as OperatorWord }), [
    "invalid-shape /operator/by",
  ]);
  for (const operator of [null, "kk", []] as unknown as OperatorWord[])
    assert.deepEqual(refusals({ operator }), ["invalid-shape /operator"]);
  assert.deepEqual(refusals({ operator: (() => 1) as unknown as OperatorWord }), [
    "invalid-shape /operator",
  ]);
  const twice = plan({ operator: word({ add: ["shape", "extra", "shape"] }) });
  assert.deepEqual(twice.operator?.add, ["extra", "shape"]);
});

test("a bad profile, a bad list and input that throws are refusals", () => {
  const bad = { ...SHAPE, version: 0 };
  assert.deepEqual(refusals({ offered: [FIX, bad] }), ["invalid-shape /profiles/1/version"]);
  assert.deepEqual(refusals({ offered: [FIX, null as unknown as Profile] }), [
    "invalid-shape /profiles/1",
  ]);
  assert.deepEqual(refusals({ offered: "fix" as never }), ["invalid-shape /profiles"]);
  assert.deepEqual(refusals({ item: { type: "bug" } as never }), ["invalid-shape /item/id"]);
  assert.deepEqual(refusals({ item: { id: "", type: "bug" } }), ["invalid-shape /item/id"]);
  assert.deepEqual(refusals({ item: undefined as never }), ["invalid-shape /"]);
  const clash = [FIX, sampleProfile({ practices: [{ kind: "review", evidence: "test-run" }] })];
  assert.deepEqual(refusals({ offered: clash }), ["invalid-shape /profiles"]);
});
