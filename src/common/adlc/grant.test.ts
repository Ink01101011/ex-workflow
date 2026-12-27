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
  inputDigest: `sha256:${"b".repeat(64)}`,
  profileRevision: "profile-1",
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
  inputDigest: grant.inputDigest,
  profileRevision: grant.profileRevision,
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
  const otherDigest = { ...request, inputDigest: `sha256:${"c".repeat(64)}` };
  assert.deepEqual(denied(checkGrant(grant, otherDigest, NOW, [])), ["/inputDigest"]);
  assert.deepEqual(
    denied(checkGrant(grant, { ...request, profileRevision: "profile-2" }, NOW, [])),
    ["/profileRevision"],
  );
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

const REFUSED = (r: Checked<unknown>) => r.ok === false && r.rejections.length > 0;
const loose = (g: unknown) => g as AuthorizationGrant;

test("malformed times are refused, never allowed", () => {
  for (const g of [
    { ...grant, expiresAt: "zzz" },
    { ...grant, expiresAt: undefined },
    { ...grant, issuedAt: "", expiresAt: "9999" },
    { ...grant, expiresAt: "2026-01-01T00:00:00+07:00" },
    { ...grant, issuedAt: "2026-12-18T00:00:00+00:00" },
  ])
    assert.ok(REFUSED(checkGrant(loose(g), request, NOW, [])), JSON.stringify(g));
  assert.ok(REFUSED(checkGrant(grant, request, "not-a-time", [])));
  assert.ok(REFUSED(checkGrant(grant, request, "2026-12-18T00:30:00+07:00", [])));
  assert.ok(REFUSED(checkGrant({ ...grant, expiresAt: grant.issuedAt }, request, NOW, [])));
  assert.ok(
    REFUSED(checkGrant({ ...grant, expiresAt: "2026-12-18T00:00:00.000Z" }, request, NOW, [])),
  );
});

test("times compare as instants; issuedAt boundary is inclusive", () => {
  assert.equal(checkGrant(grant, request, grant.issuedAt, []).ok, true);
  assert.equal(
    checkGrant({ ...grant, issuedAt: "2026-12-18T00:00:00Z" }, request, NOW, []).ok,
    true,
  );
});

test("a missing or unknown use is refused, including with a replayed id", () => {
  for (const use of [undefined, "bogus", ""])
    for (const consumed of [[], ["g-1"]])
      assert.ok(REFUSED(checkGrant(loose({ ...grant, use }), request, NOW, consumed)), String(use));
});

test("empty or missing identity fields are refused, never matched", () => {
  for (const k of ["resource", "action", "actor", "inputDigest", "profileRevision"] as const)
    for (const v of ["", undefined]) {
      assert.ok(
        REFUSED(
          checkGrant(
            loose({ ...grant, [k]: v }),
            { ...request, [k]: v } as AuthorizationRequest,
            NOW,
            [],
          ),
        ),
        k,
      );
      assert.ok(
        REFUSED(checkGrant(grant, { ...request, [k]: v } as AuthorizationRequest, NOW, [])),
        k,
      );
    }
  assert.ok(REFUSED(checkGrant(loose({ ...grant, grantId: "" }), request, NOW, [])));
  assert.ok(REFUSED(checkGrant(loose({ ...grant, grantId: undefined }), request, NOW, [])));
});

test("attempt refs: each key mismatch, empty, or a missing attempt is refused without throwing", () => {
  for (const k of ["runId", "dispatchId", "itemId", "attemptId"] as const) {
    assert.deepEqual(
      denied(checkGrant(grant, { ...request, attempt: { ...attempt, [k]: "other" } }, NOW, [])),
      [`/attempt/${k}`],
    );
    const empty = { ...attempt, [k]: "" };
    assert.ok(
      REFUSED(checkGrant({ ...grant, attempt: empty }, { ...request, attempt: empty }, NOW, [])),
      k,
    );
  }
  assert.ok(REFUSED(checkGrant(loose({ ...grant, attempt: undefined }), request, NOW, [])));
  assert.ok(
    REFUSED(
      checkGrant(
        grant,
        { ...request, attempt: undefined } as unknown as AuthorizationRequest,
        NOW,
        [],
      ),
    ),
  );
});

test("a grant without the brief digest or the profile revision is refused, also on both sides", () => {
  const { inputDigest: _i, profileRevision: _p, ...oldGrant } = grant;
  const { inputDigest: _j, profileRevision: _q, ...oldRequest } = request;
  assert.deepEqual(
    denied(checkGrant(loose(oldGrant), oldRequest as AuthorizationRequest, NOW, [])),
    ["/inputDigest", "/profileRevision"],
  );
  for (const v of ["", 7, null])
    assert.deepEqual(
      denied(
        checkGrant(
          loose({ ...grant, profileRevision: v }),
          { ...request, profileRevision: v } as AuthorizationRequest,
          NOW,
          [],
        ),
      ),
      ["/profileRevision"],
      String(v),
    );
});

test("a digest that is not sha256:<64 hex> is refused even when both sides hold it", () => {
  const hex = "b".repeat(64);
  for (const v of [
    "x",
    hex,
    `sha256:${hex.slice(1)}`,
    `sha256:${hex}b`,
    `sha256:${"B".repeat(64)}`,
    `sha256:${hex}\n`,
    ` sha256:${hex}`,
  ]) {
    const r = checkGrant({ ...grant, inputDigest: v }, { ...request, inputDigest: v }, NOW, []);
    assert.deepEqual(denied(r), ["/inputDigest"], JSON.stringify(v));
  }
});

test("workflowRevision is not compared, but the grant's must be seq:<n>", () => {
  const extra = { ...request, workflowRevision: "seq:9999" };
  assert.equal(checkGrant(grant, extra, NOW, []).ok, true);
  for (const v of ["42", "seq:", "seq:-1", "seq:4.2", "seq:42\n", "xseq:42", "seq:\u0664", "", 42])
    assert.deepEqual(
      denied(checkGrant(loose({ ...grant, workflowRevision: v }), request, NOW, [])),
      ["/workflowRevision"],
      JSON.stringify(v),
    );
  assert.deepEqual(
    denied(checkGrant(loose({ ...grant, workflowRevision: undefined }), request, NOW, [])),
    ["/workflowRevision"],
  );
});
