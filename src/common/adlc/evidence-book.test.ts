import { test } from "node:test";
import assert from "node:assert/strict";
import {
  plainCopy,
  readEvidenceBook,
  type AcceptedReport,
  type ArtifactSubject,
  type EvidenceBook,
} from "./evidence-book.ts";
import { ARTIFACT, COMMIT, INPUT, T1 } from "./fixtures.ts";
import type { Checked } from "./types.ts";

type Loose = Record<string, any>;
const subject = (over: Partial<ArtifactSubject> = {}): ArtifactSubject => ({
  commit: COMMIT,
  artifactDigest: ARTIFACT,
  stage: "delivered",
  hostId: "host-1",
  seq: 44,
  at: T1,
  ...over,
});
const problems = (c: Checked<unknown>) =>
  c.ok ? [] : c.rejections.map((r) => `${r.code} ${r.path}`);
const record = (): AcceptedReport => ({
  id: "run-1/d-1/a-1",
  attempt: { runId: "run-1", dispatchId: "d-1", itemId: "T-1", attemptId: "a-1" },
  worker: { actor: "agent-7", role: "dev" },
  hostId: "host-1",
  outcome: "succeeded",
  commit: COMMIT,
  artifactDigest: ARTIFACT,
  inputDigest: INPUT,
  profileRevision: "scrum@1",
  since: 42,
  seq: 50,
  at: T1,
  scope: ["src/a.ts"],
  evidence: [
    {
      kind: "test-run",
      ref: "ci/run/1",
      at: T1,
      result: "succeeded",
      hostId: "host-1",
      verifier: { actor: "verifier-2", role: "qa", hostId: "host-1" },
    },
  ],
});

test("plainCopy takes JSON data only", () => {
  const loop: Loose = {};
  loop.self = loop;
  for (const bad of [
    undefined,
    NaN,
    Infinity,
    () => 1,
    Symbol("x"),
    1n,
    [undefined],
    { a: () => 1 },
    loop,
    JSON.parse('{"__proto__":{"a":1}}'),
  ])
    assert.equal(plainCopy(bad).ok, false);
  const nested = (depth: number): unknown => (depth ? [nested(depth - 1)] : 1);
  assert.equal(plainCopy(nested(64)).ok, true);
  assert.equal(plainCopy(nested(65)).ok, false);
  const value = { a: [1, { b: null }], c: "x", d: undefined };
  assert.deepEqual(plainCopy(value), { ok: true, value: { a: [1, { b: null }], c: "x" } });
});

const bookOf = (): EvidenceBook => ({
  version: 1,
  items: {
    "T-1": {
      subjects: [subject()],
      reports: [record()],
      workers: [{ actor: "agent-7", role: "dev" }],
    },
  },
});

test("readEvidenceBook: undefined is empty, a good book comes back as a copy", () => {
  assert.deepEqual(readEvidenceBook(undefined), { ok: true, value: { version: 1, items: {} } });
  const book = bookOf();
  const got = readEvidenceBook(book);
  assert.ok(got.ok);
  assert.deepEqual(got.value, book);
  assert.notEqual(got.value.items["T-1"], book.items["T-1"]);
});

test("N55: a malformed, unknown or contradictory book is refused at the place of the fault", () => {
  const item = "/book/items/T-1";
  const rep = `${item}/reports/0`;
  const ev = `${rep}/evidence/0`;
  const cases: [string, (b: Loose, t: Loose) => void][] = [
    ["/book/version", (b) => (b.version = 2)],
    ["/book/version", (b) => delete b.version],
    ["/book/extra", (b) => (b.extra = 1)],
    ["/book/items", (b) => (b.items = [])],
    ["/book/items/a/b", (b) => (b.items["a/b"] = { subjects: [], reports: [], workers: [] })],
    [item, (b) => (b.items["T-1"] = null)],
    [item, (_, t) => (t.subjects = {})],
    [`${item}/extra`, (_, t) => (t.extra = 1)],
    [`${item}/subjects`, (_, t) => (t.subjects = [])],
    [`${item}/subjects/0/commit`, (_, t) => (t.subjects[0].commit = "abc")],
    [`${item}/subjects/0/artifactDigest`, (_, t) => (t.subjects[0].artifactDigest = "abc")],
    [`${item}/subjects/0/stage`, (_, t) => (t.subjects[0].stage = "merged")],
    [`${item}/subjects/0/hostId`, (_, t) => (t.subjects[0].hostId = "")],
    [`${item}/subjects/0/seq`, (_, t) => (t.subjects[0].seq = "44")],
    [`${item}/subjects/0/at`, (_, t) => (t.subjects[0].at = "2026-13-45T00:00:00.000Z")],
    [`${item}/subjects/0/x`, (_, t) => (t.subjects[0].x = 1)],
    [`${item}/subjects/1/seq`, (_, t) => t.subjects.push(subject({ seq: 44 }))],
    [`${item}/workers/0/actor`, (_, t) => (t.workers = [{ actor: "", role: "dev" }])],
    [`${item}/workers/1/role`, (_, t) => t.workers.push({ actor: "x", role: "" })],
    [`${rep}/worker`, (_, t) => (t.workers = [])],
    [`${rep}/worker`, (_, t) => (t.workers[0].role = "ops")],
    [`${rep}/extra`, (_, t) => (t.reports[0].extra = 1)],
    [`${rep}/id`, (_, t) => (t.reports[0].id = "run-1/d-1/a-2")],
    [`${rep}/attempt`, (_, t) => (t.reports[0].attempt = null)],
    [`${rep}/attempt/itemId`, (_, t) => (t.reports[0].attempt.itemId = "T-2")],
    [`${rep}/attempt/runId`, (_, t) => (t.reports[0].attempt.runId = "")],
    [`${rep}/hostId`, (_, t) => (t.reports[0].hostId = "")],
    [`${rep}/outcome`, (_, t) => (t.reports[0].outcome = "passed")],
    [`${rep}/outcome`, (_, t) => (t.reports[0].evidence[0].result = "failed")],
    [`${rep}/outcome`, (_, t) => (t.reports[0].evidence = [])],
    [`${rep}/commit`, (_, t) => (t.reports[0].commit = "abc")],
    [`${rep}/artifactDigest`, (_, t) => (t.reports[0].artifactDigest = "abc")],
    [`${rep}/inputDigest`, (_, t) => (t.reports[0].inputDigest = "abc")],
    [`${rep}/profileRevision`, (_, t) => (t.reports[0].profileRevision = "")],
    [`${rep}/since`, (_, t) => (t.reports[0].since = 50)],
    [`${rep}/seq`, (_, t) => (t.reports[0].seq = 1.5)],
    [`${rep}/at`, (_, t) => (t.reports[0].at = "yesterday")],
    [`${rep}/scope`, (_, t) => (t.reports[0].scope = [])],
    [`${rep}/evidence`, (_, t) => (t.reports[0].evidence = {})],
    [`${ev}/kind`, (_, t) => (t.reports[0].evidence[0].kind = "policy:x")],
    [`${ev}/ref`, (_, t) => (t.reports[0].evidence[0].ref = "")],
    [`${ev}/at`, (_, t) => (t.reports[0].evidence[0].at = "")],
    [`${ev}/result`, (_, t) => (t.reports[0].evidence[0].result = "ok")],
    [`${ev}/harnessDigest`, (_, t) => (t.reports[0].evidence[0].harnessDigest = "x")],
    [`${ev}/hostId`, (_, t) => (t.reports[0].evidence[0].hostId = "")],
    [`${ev}/x`, (_, t) => (t.reports[0].evidence[0].x = 1)],
    [`${ev}/verifier`, (_, t) => (t.reports[0].evidence[0].verifier = null)],
    [`${ev}/verifier/actor`, (_, t) => (t.reports[0].evidence[0].verifier.actor = "")],
    [`${ev}/verifier/role`, (_, t) => (t.reports[0].evidence[0].verifier.role = "")],
    [`${ev}/verifier/hostId`, (_, t) => (t.reports[0].evidence[0].verifier.hostId = "")],
    [`${ev}/verifier/x`, (_, t) => (t.reports[0].evidence[0].verifier.x = 1)],
    [`${item}/reports/1/id`, (_, t) => t.reports.push({ ...t.reports[0], seq: 51 })],
    [`${item}/reports/1/seq`, (_, t) => t.reports.push({ ...t.reports[0] })],
  ];
  for (const [path, change] of cases) {
    const book = structuredClone(bookOf()) as unknown as Loose;
    change(book, book.items["T-1"]);
    const found = problems(readEvidenceBook(book));
    assert.ok(found.includes(`invalid-shape ${path}`), `${path}: ${found} (${change})`);
  }
  for (const value of [null, [], "x", 1, () => 1, JSON.parse('{"__proto__":{}}')])
    assert.equal(readEvidenceBook(value).ok, false);
});
