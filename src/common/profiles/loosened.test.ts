import { test } from "node:test";
import assert from "node:assert/strict";
import { canonicalJson } from "../adlc/canonical.ts";
import { combine } from "./combine.ts";
import { randomProfile, sampleProfile, seeded } from "./fixtures.ts";
import { loosened } from "./loosened.ts";
import type { Profile } from "./types.ts";

type Loose = Record<string, any>;
/** What gets looser when the sample is changed like this. */
const after = (change: (p: Loose) => void, from: Loose = {}): string[] => {
  const present = sampleProfile(from);
  const next = structuredClone(present) as Loose;
  change(next);
  return loosened(present, next as Profile);
};
const row = (p: Loose, kind: string): Loose => p.practices.find((x: Loose) => x.kind === kind);
const drop = (kind: string) => (p: Loose) => {
  p.practices = p.practices.filter((x: Loose) => x.kind !== kind);
};

const TWO = { applies: { classes: ["bug-fix", "feature"] } };
const LOOSER: [string, (p: Loose) => void, string[], Loose?][] = [
  ["a check is gone", drop("check"), ["check:test-run"]],
  ["a review is gone", drop("review"), ["review:code-review"]],
  ["a record is gone", drop("record"), ["record:notes"]],
  ["acceptance is gone", drop("acceptance"), ["acceptance"]],
  ["a check from a higher level", (p) => (row(p, "check").from = "high"), ["check:test-run"]],
  ["a check is optional", (p) => (row(p, "check").optional = true), ["check:test-run"]],
  ["a check has another name", (p) => (row(p, "check").evidence = "x"), ["check:test-run"]],
  [
    "an action has another issuer",
    (p) => (row(p, "action").issuer = { capability: "a" }),
    ["action:git.push"],
  ],
  ["an action for an attempt", (p) => (row(p, "action").use = "attempt"), ["action:git.push"]],
  ["an action lives longer", (p) => (row(p, "action").maxTtlMs = 60_001), ["action:git.push"]],
  ["an action is gone", drop("action"), ["action:git.push"]],
  ["a class is not served", (p) => (p.applies.classes = ["feature"]), ["class:bug-fix"], TWO],
  [
    "another class",
    (p) => (p.applies.classes = ["release"]),
    ["class:bug-fix", "class:feature"],
    TWO,
  ],
  ["a choice is gone", drop("choice"), ["choice:behaviour"]],
  ["a choice has another value", (p) => (row(p, "choice").value = "change"), ["choice:behaviour"]],
  ["a constraint is gone", drop("constraint"), ["constraint:Touch one folder."]],
  [
    "a constraint has another text",
    (p) => (row(p, "constraint").text = "x"),
    ["constraint:Touch one folder."],
  ],
  [
    "a constraint is advice now",
    (p) => (row(p, "constraint").kind = "advice"),
    ["constraint:Touch one folder."],
  ],
];
for (const [name, change, expected, from] of LOOSER)
  test(`NE11: ${name}`, () => assert.deepEqual(after(change, from), expected));

test("NE11: a later level of the whole profile loosens every row that was asked earlier", () => {
  const names = after((p) => (p.applies.from = "high"));
  assert.ok(names.includes("check:test-run") && names.includes("acceptance"), names.join());
  // it is asked from high on in both
  assert.ok(!names.includes("record:notes"), names.join());
});

test("NE11: several rows are named in the order of their names, each once", () => {
  const names = after((p) => (p.practices = [{ kind: "advice", text: "x" }]));
  assert.deepEqual(names, [
    "acceptance",
    "action:git.push",
    "approval:approve-gate",
    "check:test-run",
    "choice:behaviour",
    "constraint:Touch one folder.",
    "grounding",
    "record:notes",
    "review:code-review",
  ]);
});

const STRICT: [string, (p: Loose) => void][] = [
  ["advice is gone", drop("advice")],
  ["a check from a lower level", (p) => (row(p, "review").from = "low")],
  ["a row is not optional now", (p) => (row(p, "record").optional = false)],
  ["an action lives shorter", (p) => (row(p, "action").maxTtlMs = 1)],
  ["more classes", (p) => (p.applies.classes = ["bug-fix", "feature"])],
  [
    "new rows",
    (p) => p.practices.push({ kind: "check", evidence: "x" }, { kind: "constraint", text: "x" }),
  ],
  ["another title and order", (p) => ((p.title = "x"), p.practices.reverse())],
];
for (const [name, change] of STRICT)
  test(`NE11: not looser: ${name}`, () => assert.deepEqual(after(change), []));

test("NE11: a row that only repeats the floor may go, and one that asks more may not", () => {
  const repeat = { kind: "review", evidence: "security-review", from: "high" };
  const at = (from: string) => ({
    practices: [...sampleProfile().practices, { ...repeat, from }],
  });
  const pop = (p: Loose) => p.practices.pop();
  assert.deepEqual(after(pop, at("high")), []);
  assert.deepEqual(after(pop, at("medium")), ["review:security-review"]);
});

test("NE12: for random pairs the guardrails are empty exactly when I1 holds", () => {
  const pick = seeded(67);
  const rows = (...profiles: Profile[]) => {
    const r = combine(
      profiles.map((p) => ({ source: "s", from: p.applies.from ?? "low", practices: p.practices })),
    );
    if (!r.ok) return undefined;
    const said = canonicalJson(r.value.requirements.map((x) => [x.key, x.practice]));
    assert.ok(said.ok);
    return said.value;
  };
  let same = 0;
  let compared = 0;
  for (let i = 0; i < 4000; i++) {
    const present = randomProfile("a", pick);
    // every second one keeps most of the present rows, or almost nothing would hold
    const next =
      i % 2
        ? randomProfile("a", pick)
        : {
            ...present,
            practices: present.practices.filter((_, n) => n === 0 || pick(8) > 0),
          };
    assert.deepEqual(loosened(present, present), []);
    const names = loosened(present, next).filter((n) => !/^(choice|constraint|class):/.test(n));
    // guidance is not of I1, and two values of a choice give no rows at all
    const bare = (p: Profile): Profile => ({
      ...p,
      practices: p.practices.filter((x) => x.kind !== "choice"),
    });
    const both = rows(bare(present), bare(next));
    // one kind as check and as review: the row of the present version is gone
    if (both === undefined) {
      assert.ok(names.length);
      continue;
    }
    compared++;
    const holds = both === rows(bare(next));
    if (holds) same++;
    assert.equal(names.length === 0, holds, JSON.stringify({ present, next, names }));
  }
  assert.ok(same > 200 && compared - same > 200, `${same} of ${compared}`);
});

test("what no reader accepted is an error, not an empty list", () => {
  const two = sampleProfile({
    practices: ["check", "review"].map((kind) => ({ kind, evidence: "x" })),
  });
  assert.throws(() => loosened(two, sampleProfile()), /not a profile that readProfile accepts/);
});
