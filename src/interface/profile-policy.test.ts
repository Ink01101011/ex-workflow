import { test } from "node:test";
import assert from "node:assert/strict";
import { actionRule, authorizationPolicy } from "../common/adlc/authorization-policy.ts";
import type { Practice, Profile } from "../common/profiles/types.ts";
import { WorkflowError } from "../core/errors.ts";
import { tightenPolicy } from "./profile-policy.ts";
import { must } from "./profiles.fixtures.ts";
import { sampleProfile } from "../common/profiles/fixtures.ts";

type Rule = {
  issuer: "human" | { capability: string };
  use: "once" | "attempt";
  maxTtlMs: number;
};
const LEAD = { capability: "approve-gate" };
const policy = (actions: Record<string, Rule>) => must(authorizationPolicy({ actions }));
const profile = (id: string, ...rows: Array<[string, Rule]>): Profile =>
  sampleProfile({
    id,
    practices: [
      { kind: "check", evidence: "test-run" },
      ...rows.map(([action, rule]): Practice => ({ kind: "action", action, ...rule })),
    ],
  });
const loose: Rule = { issuer: LEAD, use: "attempt", maxTtlMs: 600_000 };

test("N37: a looser row changes nothing, a stricter one holds, field by field", () => {
  const strict: Rule = { issuer: "human", use: "once", maxTtlMs: 1000 };
  const base = policy({ push: strict });
  assert.deepEqual(
    actionRule(tightenPolicy(base, [profile("a", ["push", loose])]), "push"),
    strict,
  );
  const open = policy({ push: loose });
  const one = (over: Partial<Rule>) =>
    actionRule(tightenPolicy(open, [profile("a", ["push", { ...loose, ...over }])]), "push");
  assert.deepEqual(one({}), loose);
  assert.deepEqual(one({ issuer: "human" }), { ...loose, issuer: "human" });
  assert.deepEqual(one({ issuer: { capability: "deploy" } }), { ...loose, issuer: "human" });
  assert.deepEqual(one({ use: "once" }), { ...loose, use: "once" });
  assert.deepEqual(one({ maxTtlMs: 5 }), { ...loose, maxTtlMs: 5 });
});

test("N37: an action the policy does not list is at its strictest already; a row only shortens it", () => {
  const base = policy({ push: loose });
  const at = (maxTtlMs: number) =>
    actionRule(tightenPolicy(base, [profile("a", ["publish", { ...loose, maxTtlMs }])]), "publish");
  assert.deepEqual(at(86_400_000), { issuer: "human", use: "once", maxTtlMs: 900_000 });
  assert.deepEqual(at(7), { issuer: "human", use: "once", maxTtlMs: 7 });
});

test("the rows of all profiles count, in any order; other actions and the base stay", () => {
  const base = policy({ push: loose, tag: loose });
  const before = structuredClone(base);
  const a = profile("a", ["push", { ...loose, use: "once" }]);
  const b = profile("b", ["push", { ...loose, maxTtlMs: 9 }]);
  const both = tightenPolicy(base, [a, b]);
  assert.deepEqual(both, tightenPolicy(base, [b, a]));
  assert.deepEqual(actionRule(both, "push"), { issuer: LEAD, use: "once", maxTtlMs: 9 });
  assert.deepEqual(actionRule(both, "tag"), loose);
  assert.deepEqual(base, before);
  assert.deepEqual(tightenPolicy(base, []), base);
});

test("a base that is no policy is invalid-input", () => {
  assert.throws(
    () => tightenPolicy({ actions: { push: { issuer: "me" } } } as never, []),
    (e) =>
      e instanceof WorkflowError &&
      e.code === "invalid-input" &&
      e.message.startsWith("tightenPolicy"),
  );
});

test("N37: a profile that does not read is invalid-input, with its place: no row is dropped", () => {
  const strict: Rule = { issuer: "human", use: "once", maxTtlMs: 1000 };
  const good = profile("a", ["push", strict]);
  const row = good.practices[1] as unknown as Record<string, unknown>;
  const said = (profiles: unknown) => {
    try {
      tightenPolicy(policy({ push: loose }), profiles as never);
      return "taken";
    } catch (e) {
      assert.ok(e instanceof WorkflowError && e.code === "invalid-input", String(e));
      return e.message;
    }
  };
  assert.equal(said([good]), "taken");
  for (const [over, path] of [
    [{ kind: "Action" }, "/kind"],
    [{ kind: ["action"] }, "/kind"],
    [{ use: "onec" }, "/use"],
    [{ issuer: "Human" }, "/issuer"],
    [{ maxTtlMs: "1000" }, "/maxTtlMs"],
    [{ action: ["push"] }, "/action"],
    [{ action: "" }, "/action"],
    // it looks like "push" and would bind another action
    [{ action: "push " }, "/action"],
    [{ action: "push\u200b" }, "/action"],
  ] as const) {
    const bad = { ...good, practices: [good.practices[0], { ...row, ...over }] };
    assert.ok(said([good, bad]).includes(` /profiles/1/practices/1${path} `), said([good, bad]));
  }
  for (const practices of [7, undefined, {}, []])
    assert.ok(
      said([{ ...good, practices }]).includes(" /profiles/0/practices "),
      String(practices),
    );
  for (const none of [7, null, "x", ["push"]])
    assert.ok(said([none]).includes(" /profiles/0"), String(none));
  for (const profiles of [7, undefined, null, {}, "ab"])
    assert.ok(said(profiles).includes(" /profiles "), String(profiles));
});
