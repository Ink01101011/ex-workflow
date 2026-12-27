import { test } from "node:test";
import assert from "node:assert/strict";
import { actionRule, authorizationPolicy, grantOf } from "./authorization-policy.ts";
import type { AuthorizationRecord } from "./authorization.ts";
import { INPUT, T0, T1 } from "./fixtures.ts";

const rule = { issuer: { capability: "control-change" }, use: "once", maxTtlMs: 1000 };
const paths = (input: unknown): string[] => {
  const r = authorizationPolicy(input);
  assert.ok(!r.ok, "not refused");
  return r.rejections.map((x) => `${x.code} ${x.path}`);
};

test("a policy is copied and frozen", () => {
  const input = { actions: { "git.push": structuredClone(rule) } };
  const r = authorizationPolicy(input);
  assert.ok(r.ok);
  assert.deepEqual(r.value, input);
  input.actions["git.push"].issuer.capability = "deliver";
  assert.deepEqual(actionRule(r.value, "git.push"), rule);
  const own = r.value.actions["git.push"]!;
  for (const part of [r.value, r.value.actions, own, own.issuer]) assert.ok(Object.isFrozen(part));
});

test("a malformed policy refuses, with every problem", () => {
  for (const input of [undefined, null, [], {}, { actions: null }, { actions: [] }])
    assert.deepEqual(paths(input), ["invalid-shape /actions"]);
  assert.deepEqual(paths({ actions: {}, more: 1 }), ["invalid-shape /more"]);
  const at = (over: object) => paths({ actions: { "a/b": { ...rule, ...over } } });
  assert.deepEqual(at({ more: 1 }), ["invalid-shape /actions/a~1b/more"]);
  assert.deepEqual(at({ issuer: "lead" }), ["invalid-shape /actions/a~1b/issuer"]);
  assert.deepEqual(at({ issuer: undefined }), ["invalid-shape /actions/a~1b/issuer"]);
  assert.deepEqual(at({ issuer: { capability: "" } }), [
    "invalid-shape /actions/a~1b/issuer/capability",
  ]);
  assert.deepEqual(at({ issuer: { capability: "x", role: "y" } }), [
    "invalid-shape /actions/a~1b/issuer/role",
  ]);
  for (const maxTtlMs of [0, -1, 1.5, NaN, Infinity, "5", undefined])
    assert.deepEqual(at({ maxTtlMs }), ["invalid-shape /actions/a~1b/maxTtlMs"]);
  assert.deepEqual(at({ use: "twice", maxTtlMs: 0 }), [
    "invalid-shape /actions/a~1b/use",
    "invalid-shape /actions/a~1b/maxTtlMs",
  ]);
  assert.deepEqual(paths({ actions: { x: null, "": rule } }), [
    "invalid-shape /actions/x",
    "invalid-shape /actions/",
  ]);
  const proto = JSON.parse(`{"actions":{"__proto__":${JSON.stringify(rule)}}}`) as unknown;
  assert.deepEqual(paths(proto), ["invalid-shape /actions/__proto__"]);
});

test("D20: an action that is not listed is for human, once, 15 minutes", () => {
  const r = authorizationPolicy({ actions: { "git.push": rule } });
  assert.ok(r.ok);
  for (const action of ["git.Push", "constructor", "__proto__", ""])
    assert.deepEqual(actionRule(r.value, action), {
      issuer: "human",
      use: "once",
      maxTtlMs: 900_000,
    });
});

test("the grant carries what was approved; a record that is not issued has none", () => {
  const attempt = { runId: "run-1", dispatchId: "d-1", itemId: "T-1", attemptId: "a-1" };
  const base = {
    grantId: "g-1",
    resource: "r",
    action: "git.push",
    actor: "agent-7",
    attempt,
    inputDigest: INPUT,
    profileRevision: "p-1",
    workflowRevision: "seq:4",
    use: "once" as const,
  };
  const record: AuthorizationRecord = {
    ...base,
    status: "issued",
    role: "dev",
    run: 1,
    uses: 0,
    requestedBy: "host",
    requestedAt: T0,
    pendingId: "p3",
    issuedBy: "human",
    issuedAt: T0,
    expiresAt: T1,
  };
  assert.deepEqual(grantOf(record), {
    ok: true,
    value: { ...base, issuedBy: "pending:p3", issuedAt: T0, expiresAt: T1 },
  });
  for (const status of ["requested", "rejected", "consumed", "revoked", "superseded"] as const) {
    const r = grantOf({ ...record, status });
    assert.ok(!r.ok);
    assert.deepEqual(
      r.rejections.map((x) => [x.code, x.path]),
      [["grant-denied", "/status"]],
    );
  }
});
