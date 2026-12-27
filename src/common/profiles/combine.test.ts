import { test } from "node:test";
import assert from "node:assert/strict";
import { combine, type Share } from "./combine.ts";
import { randomProfile, seeded } from "./fixtures.ts";
import { keyOf, LEVELS } from "./practices.ts";
import { readProfile } from "./read.ts";
import type { Practice, Profile, Requirement } from "./types.ts";

const share = (source: string, practices: Practice[], from: Share["from"] = "low"): Share => ({
  source,
  practices,
  from,
});
const shareOf = (p: Profile): Share =>
  share(`${p.id}@${p.version}`, p.practices, p.applies.from ?? "low");
const rows = (shares: Share[]) => {
  const r = combine(shares);
  assert.ok(r.ok, r.ok ? "" : r.rejections.map((x) => x.message).join("; "));
  return r.value;
};
const row = (shares: Share[], key: string) =>
  rows(shares).requirements.find((r) => r.key === key) ?? assert.fail(key);
const refusals = (shares: Share[]) => {
  const r = combine(shares);
  return r.ok ? [] : r.rejections.map((x) => `${x.code} ${x.path} ${x.message}`);
};

const action = (issuer: "human" | { capability: string }, more: object = {}): Practice => ({
  kind: "action",
  action: "git.push",
  issuer,
  use: "attempt",
  maxTtlMs: 5,
  ...more,
});

const backwards = <T>(list: readonly T[]): T[] => list.map((_, i) => list[list.length - 1 - i]!);

/** Why `b` is weaker than `a`; undefined when it is not. */
function weaker(a: Requirement, b: Requirement | undefined): string | undefined {
  if (b === undefined) return "gone";
  const [x, y] = [a.practice, b.practice];
  if (LEVELS.indexOf(y.from) > LEVELS.indexOf(x.from)) return "from";
  if (y.optional && !x.optional) return "optional";
  if (a.sources.some((s) => !b.sources.includes(s))) return "sources";
  if (x.kind !== "action" || y.kind !== "action") return undefined;
  if (y.maxTtlMs > x.maxTtlMs) return "maxTtlMs";
  if (y.use === "attempt" && x.use === "once") return "use";
  const same = JSON.stringify(x.issuer) === JSON.stringify(y.issuer);
  return same || y.issuer === "human" ? undefined : "issuer";
}

test("the floor is there without any profile: a person and a security review from high on", () => {
  assert.deepEqual(rows([]), {
    requirements: [
      {
        key: "approval:human",
        practice: { kind: "approval", by: "human", from: "high", optional: false },
        sources: ["floor"],
      },
      {
        key: "review:security-review",
        practice: { kind: "review", evidence: "security-review", from: "high", optional: false },
        sources: ["floor"],
      },
    ],
    guidance: [],
  });
});

test("a profile can ask for the floor earlier and never later or as optional", () => {
  const early: Practice = { kind: "approval", by: "human", from: "medium", optional: true };
  const late: Practice = { kind: "review", evidence: "security-review", from: "critical" };
  const shares = [share("a@1", [early, late])];
  assert.deepEqual(row(shares, "approval:human").practice, {
    ...early,
    optional: false,
  });
  assert.equal(row(shares, "review:security-review").practice.from, "high");
  assert.deepEqual(row(shares, "approval:human").sources, ["a@1", "floor"]);
});

test("the level of a profile holds for each of its guardrails, the ones without a level included", () => {
  const list: Practice[] = [
    { kind: "acceptance" },
    { kind: "check", evidence: "a", from: "medium" },
    { kind: "check", evidence: "b", from: "critical" },
  ];
  const shares = [share("a@1", list, "high")];
  assert.equal(row(shares, "acceptance").practice.from, "high");
  assert.equal(row(shares, "check:a").practice.from, "high");
  assert.equal(row(shares, "check:b").practice.from, "critical");
});

test("N9: two issuers with different capabilities for one action give a person", () => {
  const issuerOf = (...list: Practice[]) => {
    const { practice } = row(
      list.map((p, i) => share(`p${i}@1`, [p])),
      "action:git.push",
    );
    return practice.kind === "action" ? practice.issuer : assert.fail();
  };
  const [a, b] = [{ capability: "a" }, { capability: "b" }];
  assert.equal(issuerOf(action(a), action(b)), "human");
  assert.equal(issuerOf(action(a), action("human")), "human");
  assert.equal(issuerOf(action("human"), action(a)), "human");
  assert.deepEqual(issuerOf(action(a), action({ capability: "a" })), a);
  const shares = [
    share("a@1", [action(a, { use: "once" })]),
    share("b@1", [action(a, { maxTtlMs: 3 })]),
  ];
  assert.deepEqual(row(shares, "action:git.push").practice, {
    ...action(a),
    use: "once",
    maxTtlMs: 3,
    from: "low",
    optional: false,
  });
});

test("N6: opposite values of one topic are refused with both profiles, in any order", () => {
  const [a, b] = ["keep", "change"].map((value, i) =>
    share(`p${i}@1`, [{ kind: "choice", topic: "behaviour", value }]),
  ) as [Share, Share];
  const expected = [
    'invalid-shape /profiles "behaviour" is asked as "change" (p1@1) and as "keep" (p0@1)',
  ];
  assert.deepEqual(refusals([a, b]), expected);
  assert.deepEqual(refusals([b, a]), expected);
  assert.deepEqual(rows([a, { ...a, source: "c@1" }]).guidance, [
    { kind: "choice", text: "behaviour: keep", sources: ["c@1", "p0@1"] },
  ]);
});

test("N7: one evidence kind as check and as review is refused with both profiles", () => {
  const a = share("a@1", [{ kind: "check", evidence: "x" }]);
  const b = share("b@1", [{ kind: "review", evidence: "x", optional: true }]);
  const expected = ['invalid-shape /profiles "x" is a check for a@1 and a review for b@1'];
  assert.deepEqual(refusals([a, b]), expected);
  assert.deepEqual(refusals([b, a]), expected);
  const record = share("c@1", [{ kind: "record", evidence: "x" }]);
  assert.deepEqual(refusals([a, record]), []);
});

test("the same text is one row for each kind of guidance", () => {
  const shares = [
    share("a@1", [{ kind: "constraint", text: "Same." }]),
    share("b@1", [{ kind: "advice", text: "Same." }]),
    share("c@1", [{ kind: "constraint", text: "Same." }]),
  ];
  assert.deepEqual(rows(shares).guidance, [
    { kind: "advice", text: "Same.", sources: ["b@1"] },
    { kind: "constraint", text: "Same.", sources: ["a@1", "c@1"] },
  ]);
});

test("N8: no order and no further profile makes a plan weaker (I1)", () => {
  const pick = seeded(63);
  const compared = new Set<string>();
  let resolved = 0;
  for (let n = 0; n < 12000; n++) {
    const all = Array.from({ length: 2 + pick(3) }, (_, i) => randomProfile(`p${i}`, pick));
    for (const p of all) {
      const r = readProfile(p);
      assert.ok(r.ok, JSON.stringify(r));
    }
    const shares = all.map(shareOf);
    const whole = combine(shares);
    const shuffled = shares
      .map((s) => ({ s: { ...s, practices: backwards(s.practices) }, at: pick(1000) }))
      // oxlint-disable-next-line unicorn/no-array-sort
      .sort((a, b) => a.at - b.at)
      .map((x) => x.s);
    assert.deepEqual(combine(shuffled), whole, `order, run ${n}`);
    assert.deepEqual(combine([...shares, ...shares]), whole, `twice, run ${n}`);
    const fewer = combine(shares.slice(1));
    if (!whole.ok || !fewer.ok) {
      // what cannot stand together does not stand together with one more either
      assert.ok(fewer.ok || !whole.ok, `run ${n}`);
      continue;
    }
    resolved++;
    const byKey = new Map(whole.value.requirements.map((r) => [r.key, r]));
    for (const r of fewer.value.requirements) {
      assert.equal(weaker(r, byKey.get(r.key)), undefined, `run ${n} ${r.key}`);
      compared.add(r.key.split(":")[0]!);
    }
    for (const g of fewer.value.guidance) {
      const now = whole.value.guidance.find((x) => x.kind === g.kind && x.text === g.text);
      assert.ok(now && g.sources.every((s) => now.sources.includes(s)), `run ${n} ${g.text}`);
    }
    // every guardrail that somebody asks for is there, with that source
    for (const s of shares)
      for (const p of s.practices) {
        if (p.kind === "choice" || p.kind === "constraint" || p.kind === "advice") continue;
        assert.ok(byKey.get(keyOf(p))?.sources.includes(s.source), `run ${n} ${keyOf(p)}`);
      }
  }
  assert.ok(resolved >= 5000, String(resolved));
  assert.equal(compared.size, 7);
});
