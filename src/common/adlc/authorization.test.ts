import { test } from "node:test";
import assert from "node:assert/strict";
import { deepFreeze } from "../deep-freeze.ts";
import {
  addRequest,
  endRecord,
  issueRecord,
  readBook,
  useRecord,
  type AuthorizationBook,
  type AuthorizationRecord,
} from "./authorization.ts";
import { INPUT, T0, T1 } from "./fixtures.ts";
import type { AuthorizationRequest, Checked } from "./types.ts";

const T2 = "2026-12-18T00:20:00.000Z";
const T3 = "2026-12-18T00:30:00.000Z";
const attempt = { runId: "run-1", dispatchId: "d-1", itemId: "T-1", attemptId: "a-1" };
const human = { issuedBy: "human", expiresAt: T3 };
const why = { by: "host", reason: "not needed" };
const EMPTY: AuthorizationBook = { version: 1, records: [] };

const record = (over: Partial<AuthorizationRecord> = {}): AuthorizationRecord => ({
  grantId: "g-1",
  status: "requested",
  resource: "git:o/r#main",
  action: "git.push",
  actor: "agent-7",
  role: "dev",
  attempt,
  run: 1,
  inputDigest: INPUT,
  profileRevision: "p-1",
  workflowRevision: "seq:4",
  use: "once",
  uses: 0,
  requestedBy: "host",
  requestedAt: T0,
  pendingId: "p1",
  ...over,
});
const request: AuthorizationRequest = {
  resource: "git:o/r#main",
  action: "git.push",
  actor: "agent-7",
  attempt,
  inputDigest: INPUT,
  profileRevision: "p-1",
};
function value<T>(r: Checked<T>): T {
  assert.ok(r.ok, JSON.stringify(r));
  return deepFreeze(r.value);
}
function refused(r: Checked<unknown>): string[] {
  assert.ok(!r.ok, "not refused");
  return r.rejections.map((x) => `${x.code} ${x.path}`);
}
const requested = (over: Partial<AuthorizationRecord> = {}) =>
  value(addRequest(EMPTY, record(over)));
const issued = (over: Partial<AuthorizationRecord> = {}) =>
  value(issueRecord(requested(over), "g-1", human, T0));
const consumed = () => value(useRecord(issued(), "g-1", request, T1));
/** The one record of a book, as JSON a test may change. */
const raw = (book: AuthorizationBook): Record<string, unknown> =>
  structuredClone(book.records[0]!) as unknown as Record<string, unknown>;
const stored = (r: unknown) => readBook({ version: 1, records: [r] });

test("P1: request, issue and one use; each step gives a new book that reads back", () => {
  const book = consumed();
  assert.deepEqual(book.records, [
    record({
      status: "consumed",
      issuedBy: "human",
      issuedAt: T0,
      expiresAt: T3,
      uses: 1,
      lastUsedAt: T1,
    }),
  ]);
  for (const b of [EMPTY, requested(), issued(), book])
    assert.deepEqual(readBook(JSON.parse(JSON.stringify(b))), { ok: true, value: b });
  assert.deepEqual(readBook(undefined), { ok: true, value: EMPTY });
});

test("N31: a book of another shape refuses", () => {
  const cases: [unknown, string[]][] = [
    [null, ["/book"]],
    [[], ["/book"]],
    ["x", ["/book"]],
    [{ version: 2, records: [] }, ["/book/version"]],
    [{ records: [] }, ["/book/version"]],
    [{ version: 1 }, ["/book/records"]],
    [{ version: 1, records: {} }, ["/book/records"]],
    [{ version: 1, records: [], "a/b": 1 }, ["/book/a~1b"]],
    [{ version: 1, records: [null] }, ["/book/records/0"]],
    [{ version: 1, records: [[]] }, ["/book/records/0"]],
    [{ version: 1, records: [record(), record()] }, ["/book/records/1/grantId"]],
    [JSON.parse('{"version":1,"records":[],"__proto__":{}}'), ["/book/__proto__"]],
  ];
  for (const [book, paths] of cases)
    assert.deepEqual(
      refused(readBook(book)),
      paths.map((p) => `invalid-shape ${p}`),
    );
});

test("N31: every field of a stored record is checked", () => {
  const end = { by: "host", at: T1, reason: "r" };
  const long = "x".repeat(513);
  const cases: [string, unknown, AuthorizationBook, string?][] = [
    ["extra", 1, requested()],
    ["status", "open", requested()],
    ["status", undefined, requested()],
    ["grantId", "__proto__", requested()],
    ["grantId", "a..b", requested()],
    ["grantId", "x".repeat(129), requested()],
    ["role", "", requested()],
    ["attempt", null, requested()],
    ["attempt", { ...attempt, itemId: "" }, requested(), "attempt/itemId"],
    ["attempt", { ...attempt, more: 1 }, requested(), "attempt/more"],
    ["action", "", requested()],
    ["action", long, requested()],
    ["resource", 1, requested()],
    ["resource", long, requested()],
    ["actor", "", requested()],
    ["profileRevision", undefined, requested()],
    ["requestedBy", "", requested()],
    ["pendingId", "", requested()],
    ["run", 0, requested()],
    ["run", 1.5, requested()],
    ["inputDigest", "sha256:1", requested()],
    ["workflowRevision", "4", requested()],
    ["requestedAt", "2026-12-18T00:00:00Z", requested()],
    ["requestedAt", "2026-13-18T00:00:00.000Z", requested()],
    ["use", "twice", requested()],
    ["uses", -1, requested()],
    ["uses", 1, issued()],
    ["uses", 0, consumed()],
    ["lastUsedAt", T1, issued()],
    ["lastUsedAt", undefined, consumed()],
    ["issuedBy", undefined, issued()],
    ["issuedAt", undefined, issued()],
    ["expiresAt", "later", issued()],
    ["issuerActor", "", issued()],
    ["issuedBy", "human", requested()],
    ["issuerActor", "x", requested()],
    ["ended", end, issued()],
    ["revokeAfterUse", end, issued()],
    ["revokeAfterUse", { ...end, by: "" }, consumed(), "revokeAfterUse/by"],
    ["revokeAfterUse", { ...end, more: 1 }, consumed(), "revokeAfterUse/more"],
    ["revokeAfterUse", null, consumed()],
  ];
  for (const [key, bad, book, path] of cases) {
    const r = raw(book);
    r[key] = bad;
    if (bad === undefined) delete r[key];
    const paths = refused(stored(r));
    assert.ok(
      paths.includes(`invalid-shape /book/records/0/${path ?? key}`),
      `${key}: ${paths.join(", ")}`,
    );
  }
});

test("a record put in by hand does not pass by its status alone", () => {
  assert.deepEqual(refused(stored({ ...record(), status: "issued" })), [
    "invalid-shape /book/records/0/issuedBy",
    "invalid-shape /book/records/0/issuedAt",
    "invalid-shape /book/records/0/expiresAt",
  ]);
  assert.deepEqual(refused(stored({ ...record(), status: "revoked" })), [
    "invalid-shape /book/records/0/ended",
  ]);
  const many = { ...raw(issued({ use: "attempt" })), status: "consumed", uses: 1, lastUsedAt: T1 };
  assert.deepEqual(refused(stored(many)), ["invalid-shape /book/records/0/status"]);
  for (const uses of [-1, 1.5, "1", undefined]) {
    const r = { ...raw(issued({ use: "attempt" })), uses };
    assert.deepEqual(refused(stored(r)), ["invalid-shape /book/records/0/uses"]);
  }
  const never = { ...record({ use: "attempt" }), uses: 1, lastUsedAt: T1 };
  assert.deepEqual(refused(stored(never)), ["invalid-shape /book/records/0/uses"]);
});

test("N83: a hidden character in a name is refused, one of a script or an emoji is not", () => {
  const hidden = [
    0x00, 0x1f, 0x7f, 0x9f, 0x61c, 0x200e, 0x200f, 0x202a, 0x202e, 0x2066, 0x2069, 0xad, 0x180e,
    0x200b, 0x200d, 0x2028, 0x2029, 0x2060, 0x2064, 0xfeff, 0xe0041,
  ];
  for (const c of hidden)
    for (const key of ["action", "resource", "actor", "grantId"]) {
      const bad = record({ [key]: `a${String.fromCodePoint(c)}b` });
      assert.deepEqual(refused(addRequest(EMPTY, bad)), [`invalid-shape /${key}`], c.toString(16));
    }
  for (const c of [0x20, 0x7e, 0xac, 0xae, 0x61b, 0x2010, 0x2027, 0x1f680])
    assert.ok(addRequest(EMPTY, record({ resource: `a${String.fromCodePoint(c)}b` })).ok);
  const alias = { ...human, issuerActor: "agent-7\u200b" };
  assert.deepEqual(refused(issueRecord(requested(), "g-1", alias, T0)), [
    "invalid-shape /issuedBy/actor",
  ]);
  const byHand = { ...raw(issued()), issuerActor: "agent-7\u200b" };
  assert.deepEqual(refused(stored(byHand)), ["invalid-shape /book/records/0/issuerActor"]);
});

test("a new record is requested, with an id of its own and one open record for a target", () => {
  assert.deepEqual(refused(addRequest(EMPTY, record({ action: "" }))), ["invalid-shape /action"]);
  const done = issued().records[0]!;
  assert.deepEqual(refused(addRequest(EMPTY, done)), ["invalid-shape /status"]);
  const book = requested();
  assert.deepEqual(refused(addRequest(book, record({ action: "x" }))), ["invalid-shape /grantId"]);
  for (const b of [book, issued()])
    assert.deepEqual(refused(addRequest(b, record({ grantId: "g-2" }))), [
      "unsupported-transition /resource",
    ]);
  assert.ok(addRequest(consumed(), record({ grantId: "g-2" })).ok);
  const other = { ...attempt, itemId: "T-2" };
  assert.ok(addRequest(book, record({ grantId: "g-2", attempt: other })).ok);
});

test("an item has at most 16 open records", () => {
  let book = EMPTY;
  for (let i = 0; i < 16; i++)
    book = value(addRequest(book, record({ grantId: `g-${i}`, resource: `r-${i}` })));
  const extra = record({ grantId: "g-x", resource: "r-x" });
  assert.deepEqual(refused(addRequest(book, extra)), ["unsupported-transition /attempt/itemId"]);
  assert.ok(addRequest(book, { ...extra, attempt: { ...attempt, itemId: "T-2" } }).ok);
  book = value(endRecord(book, "g-3", "revoked", why, T1)).book;
  assert.ok(addRequest(book, extra).ok);
});

test("N33: an approval names its issuer and ends after now", () => {
  const issue = (by: object, now = T1) =>
    refused(issueRecord(requested(), "g-1", { ...human, ...by }, now));
  assert.deepEqual(issue({ expiresAt: T1 }), ["invalid-shape /expiresAt"]);
  assert.deepEqual(issue({ expiresAt: T0 }), ["invalid-shape /expiresAt"]);
  assert.deepEqual(issue({ expiresAt: undefined }), ["invalid-shape /expiresAt"]);
  assert.deepEqual(issue({ issuedBy: "" }), ["invalid-shape /issuedBy"]);
  assert.deepEqual(issue({ issuerActor: "" }), ["invalid-shape /issuedBy/actor"]);
  assert.deepEqual(issue({}, "now"), ["invalid-shape /now"]);
  for (const book of [issued(), consumed()])
    assert.deepEqual(refused(issueRecord(book, "g-1", human, T1)), [
      "unsupported-transition /status",
    ]);
});

test("N10, N25: only an issued record is used, and a once grant one time", () => {
  const ended = (to: "rejected" | "revoked" | "superseded", book: AuthorizationBook) =>
    value(endRecord(book, "g-1", to, why, T1)).book;
  for (const book of [
    requested(),
    consumed(),
    ended("rejected", requested()),
    ended("revoked", issued()),
    ended("superseded", issued()),
  ])
    assert.deepEqual(refused(useRecord(book, "g-1", request, T1)), ["grant-denied /status"]);
});

test("a use goes through checkGrant, and its time is one the book can store", () => {
  const use = (over: object, now = T1) =>
    refused(useRecord(issued(), "g-1", { ...request, ...over }, now));
  assert.deepEqual(use({ actor: "x" }), ["grant-denied /actor"]);
  assert.deepEqual(use({}, T3), ["grant-denied /expiresAt"]);
  assert.deepEqual(use({}, "2026-12-17T23:59:59.999Z"), ["grant-denied /issuedAt"]);
  assert.deepEqual(use({}, "2026-12-18T00:10:00Z"), ["grant-denied /now"]);
});

test("P12: an attempt grant counts its uses until it is revoked", () => {
  let book = issued({ use: "attempt" });
  book = value(useRecord(book, "g-1", request, T1));
  book = value(useRecord(book, "g-1", request, T2));
  assert.equal(book.records[0]!.uses, 2);
  assert.equal(book.records[0]!.lastUsedAt, T2);
  const end = value(endRecord(book, "g-1", "revoked", why, T2));
  assert.equal(end.started, true);
  assert.ok(readBook(end.book).ok);
  assert.deepEqual(refused(useRecord(end.book, "g-1", request, T2)), ["grant-denied /status"]);
});

test("N27: a revoke after the use keeps the record consumed and the first revoke", () => {
  const first = value(endRecord(consumed(), "g-1", "revoked", why, T2));
  assert.equal(first.started, true);
  assert.equal(first.book.records[0]!.status, "consumed");
  assert.deepEqual(first.book.records[0]!.revokeAfterUse, { ...why, at: T2 });
  assert.ok(readBook(first.book).ok);
  const again = value(endRecord(first.book, "g-1", "revoked", { by: "x", reason: "y" }, T3));
  assert.deepEqual(again, first);
});

test("N32: an ended record has no way out, and an unknown grant is unknown", () => {
  const end = (book: AuthorizationBook, to: "rejected" | "revoked" | "superseded") =>
    endRecord(book, "g-1", to, why, T1);
  const no = ["unsupported-transition /status"];
  assert.equal(value(end(issued(), "revoked")).started, false);
  assert.deepEqual(refused(end(issued(), "rejected")), no);
  assert.deepEqual(refused(end(consumed(), "superseded")), no);
  for (const to of ["rejected", "revoked", "superseded"] as const)
    for (const then of ["rejected", "revoked", "superseded"] as const)
      assert.deepEqual(refused(end(value(end(requested(), to)).book, then)), no);
  const unknown = ["unknown-key /grantId"];
  assert.deepEqual(refused(endRecord(EMPTY, "g-1", "revoked", why, T1)), unknown);
  assert.deepEqual(refused(issueRecord(EMPTY, "g-1", human, T1)), unknown);
  assert.deepEqual(refused(useRecord(EMPTY, "__proto__", request, T1)), unknown);
});

test("an end needs who, when and why", () => {
  const end = (over: object, now = T1) =>
    refused(endRecord(requested(), "g-1", "revoked", { ...why, ...over }, now));
  assert.deepEqual(end({ by: "" }), ["invalid-shape /by"]);
  assert.deepEqual(end({ reason: "" }), ["invalid-shape /reason"]);
  assert.deepEqual(end({ reason: "x".repeat(501) }), ["invalid-shape /reason"]);
  assert.deepEqual(end({}, ""), ["invalid-shape /at"]);
});

test("N118: a name with a blank or a space at its end is refused in a request, an approval and a book", () => {
  for (const name of ["a\u3164", "a\u00a0b", "a\ufe0f", "a "]) {
    for (const key of ["action", "resource", "actor", "grantId"])
      assert.deepEqual(refused(addRequest(EMPTY, record({ [key]: name }))), [
        `invalid-shape /${key}`,
      ]);
    assert.deepEqual(
      refused(issueRecord(requested(), "g-1", { ...human, issuerActor: name }, T0)),
      ["invalid-shape /issuedBy/actor"],
    );
    assert.deepEqual(refused(stored({ ...raw(issued()), issuerActor: name })), [
      "invalid-shape /book/records/0/issuerActor",
    ]);
  }
});
