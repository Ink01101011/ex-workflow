import { test } from "node:test";
import assert from "node:assert/strict";
import { checkGrant } from "./grant.ts";
import type { AuthorizationGrant, AuthorizationRequest, Checked } from "./types.ts";

const attempt = { runId: "run-1", dispatchId: "d-1", itemId: "T-1", attemptId: "a-1" };
const grant: AuthorizationGrant = {
  grantId: "g-1",
  resource: "git:acme/alpha-service#feat-x",
  action: "git.push",
  actor: "agent-7",
  attempt,
  workflowRevision: "seq:42",
  issuedBy: "pending:P3",
  issuedAt: "2026-12-18T00:00:00.000Z",
  expiresAt: "2026-12-18T01:00:00.000Z",
  use: "once",
};
const request: AuthorizationRequest = {
  resource: grant.resource,
  action: grant.action,
  actor: grant.actor,
  attempt,
  workflowRevision: grant.workflowRevision,
};
const NOW = "2026-12-18T00:30:00.000Z";
const denied = (r: Checked<unknown>) => (r.ok ? [] : r.rejections.map((x) => x.path));

test("an exact match within its window is granted", () => {
  assert.deepEqual(checkGrant(grant, request, NOW, []), { ok: true, value: grant });
});

test("every mismatch is denied, fail closed, and listed", () => {
  assert.deepEqual(
    denied(checkGrant(grant, { ...request, resource: "git:acme/beta-web#main" }, NOW, [])),
    ["/resource"],
  );
  assert.deepEqual(denied(checkGrant(grant, { ...request, action: "git.force-push" }, NOW, [])), [
    "/action",
  ]);
  assert.deepEqual(denied(checkGrant(grant, { ...request, actor: "agent-8" }, NOW, [])), [
    "/actor",
  ]);
  assert.deepEqual(denied(checkGrant(grant, { ...request, workflowRevision: "seq:43" }, NOW, [])), [
    "/workflowRevision",
  ]);
  assert.deepEqual(
    denied(checkGrant(grant, { ...request, attempt: { ...attempt, attemptId: "a-2" } }, NOW, [])),
    ["/attempt/attemptId"],
  );
  const r = checkGrant(grant, { ...request, actor: "x", action: "y" }, NOW, []);
  assert.equal(r.ok, false);
  if (!r.ok) assert.ok(r.rejections.every((x) => x.code === "grant-denied"));
});

test("expiry and not-yet-valid use the injected now", () => {
  assert.deepEqual(denied(checkGrant(grant, request, "2026-12-18T01:00:00.000Z", [])), [
    "/expiresAt",
  ]);
  assert.deepEqual(denied(checkGrant(grant, request, "2026-12-17T23:59:59.999Z", [])), [
    "/issuedAt",
  ]);
});

test("a once grant presented again is a replay; an attempt grant is reusable in its attempt", () => {
  assert.deepEqual(denied(checkGrant(grant, request, NOW, ["g-1"])), ["/grantId"]);
  const reusable = { ...grant, use: "attempt" as const };
  assert.equal(checkGrant(reusable, request, NOW, ["g-1"]).ok, true);
});
