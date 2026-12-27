// What a receipt says about an attempt (C3-spec section 6; cases X21, X22, X24), on the real functions
// of #61.
import { test } from "node:test";
import assert from "node:assert/strict";
import { sampleReport } from "../common/adlc/fixtures.ts";
import type { ExecutionReport } from "../common/adlc/types.ts";
import { next } from "../core/brief.ts";
import { moveItem } from "../core/items/move.ts";
import { addItem } from "../core/items/record.ts";
import { init } from "../core/methodology.ts";
import type { Methodology, WorkflowState } from "../core/types.ts";
import { recordDispatch, recordSubject, trustedEvidence } from "../interface/evidence-state.ts";
import { kanban } from "../methodologies/kanban/index.ts";
import { issueRecordedAttempt, launchAttempt } from "./attempts.ts";
import {
  at,
  attemptFixture,
  launchFixture,
  optionsFixture,
  recordFixture,
  reservationFixture,
} from "./fixtures.ts";
import { nodeDigest } from "./node-ports.ts";
import type { Receipt } from "./ports.ts";
import { writeRecord, type Attempt } from "./record.ts";
import { readLateUsage, readReport } from "./report-check.ts";

type State = WorkflowState<string>;
const C1 = "1".repeat(40);
const C2 = "2".repeat(40);
const A1 = `sha256:${"d".repeat(64)}`;
const input = { options: optionsFixture(), now: at(20), sha256: nodeDigest().sha256 };

/** Kanban, T-1 in progress with attempt `a` launched at second 2 and recorded for #61. */
function bench(): { state: State; attempt: Attempt } {
  const m = kanban() as unknown as Methodology<unknown, string>;
  let s = init({ methodology: m, config: {}, now: at(0) }).state;
  const by = "service-request-manager";
  s = addItem(s, { id: "T-1", title: "card", acceptance: ["A"] }, by, at(0));
  s = m.ceremonies["replenishment"]!(s, { by, now: at(0), items: ["T-1"] }).state;
  const seq = s.events.at(-1)!.seq;
  s = next(s, m, { now: at(1) }).state;
  const role = s.items["T-1"]!.role!;
  const queued = attemptFixture("a", { role, workflowRevision: `seq:${seq}`, at: at(1) });
  const issued = issueRecordedAttempt(recordFixture([], 0), queued, reservationFixture("a"));
  assert.ok(issued.ok);
  const launched = launchAttempt(issued.value, launchFixture("a", { now: at(2) }));
  assert.ok(launched.ok);
  const attempt = launched.value.attempts["a"]!;
  const worker = { actor: attempt.actor, role };
  const sent = recordDispatch(
    writeRecord(s, launched.value),
    { attempt: attempt.ref, worker },
    at(2),
  );
  assert.ok(sent.ok);
  return { state: sent.value, attempt };
}
const { state, attempt } = bench();

function reportOf(over: object = {}): ExecutionReport {
  const base = sampleReport();
  const evidence = base.evidence.map(({ verifier: _v, ...e }) => ({
    ...e,
    attemptId: "a",
    commit: C1,
    artifactDigest: A1,
    at: at(9),
  }));
  return {
    ...base,
    identity: { ...attempt.ref, role: attempt.role, actor: attempt.actor },
    inputDigest: attempt.inputDigest,
    startedAt: at(3),
    endedAt: at(9),
    observedAt: at(10),
    evidence,
    ...over,
  };
}
const artifact = { hostId: "host-1", commit: C1, artifactDigest: A1 };
const receiptOf = (over: object = {}, more: object = {}): Receipt => ({
  report: reportOf(over),
  artifact,
  ...more,
});
const evidenceWith = (over: object) => ({
  evidence: reportOf().evidence.map((e) => ({ ...e, ...over })),
});
const read = (receipt: unknown, s = state, a = attempt) =>
  readReport(s, receipt as Receipt, a, input);
const codes = (r: ReturnType<typeof read>) =>
  r.reading.kind === "accepted" ? [] : r.reading.refusals.map((x) => `${x.code} ${x.path}`);
const subjects = (s: State) => s.events.filter((e) => e.type === "evidence.subject");
const accepted = (s: State) => s.events.filter((e) => e.type === "evidence.accepted");

test("the host's artifact becomes the subject, and the report is checked against it", () => {
  const r = read(receiptOf());
  assert.equal(r.reading.kind, "accepted");
  assert.equal(subjects(r.state).length, 1);
  assert.equal(accepted(r.state).length, 1);
  const { commit, stage, by } = subjects(r.state)[0]!.payload as Record<string, unknown>;
  assert.deepEqual(
    [commit, stage, by],
    [C1, "delivered", { actor: "agent-7", role: attempt.role }],
  );
});

test("X21: another actor, role, input, host or attempt is no report of this attempt", () => {
  const { identity } = reportOf();
  const cases: Array<[object, string[]]> = [
    [{ identity: { ...identity, actor: "agent-8" } }, ["wrong-dispatch /identity/actor"]],
    [{ identity: { ...identity, role: "qa" } }, ["wrong-dispatch /identity/role"]],
    [{ identity: { ...identity, attemptId: "b" } }, ["wrong-attempt /identity/attemptId"]],
    [{ inputDigest: A1 }, ["wrong-dispatch /inputDigest"]],
    [{ reportedBy: { hostId: "host-9" } }, ["forged-attestation /reportedBy/hostId"]],
    [{ contractVersion: 99 }, ["unknown-schema /contractVersion"]],
    [{ state: "running", result: undefined }, ["unsupported-transition /state"]],
    [{ state: "issued", result: undefined }, ["unsupported-transition /state"]],
  ];
  for (const [over, want] of cases)
    // also without an artifact: a missing subject must not turn a foreign report into this one
    for (const more of [{}, { artifact: undefined }]) {
      const r = read(receiptOf(over, more));
      assert.equal(r.reading.kind, "foreign", want[0]);
      const own = codes(r).filter((c) => !/evidence|usage/.test(c));
      assert.deepEqual(own, want);
      assert.equal(r.state, state, "nothing is recorded for it");
    }
});

test("X22: stale or foreign evidence, or none, does not count, but the run is over", () => {
  const cases: Array<[object, object, string[]]> = [
    [evidenceWith({ commit: C2 }), {}, ["stale-evidence /evidence/0/commit"]],
    [
      evidenceWith({ artifactDigest: attempt.inputDigest }),
      {},
      ["wrong-artifact /evidence/0/artifactDigest"],
    ],
    [evidenceWith({ attemptId: "b" }), {}, ["stale-evidence /evidence/0/attemptId"]],
    [evidenceWith({ kind: "risk-assessment" }), {}, ["invalid-shape /evidence/0/kind"]],
    [{ evidence: [] }, {}, ["invalid-shape /evidence"]],
    [{ observedAt: at(4000) }, {}, ["stale-evidence /observedAt"]],
    [{}, { scope: [] }, ["invalid-shape /scope"]],
    [{}, { scope: ["../x"] }, ["invalid-shape /scope"]],
  ];
  for (const [over, more, want] of cases) {
    const r = read(receiptOf(over, more));
    assert.equal(r.reading.kind, "not-accepted", want[0]);
    assert.deepEqual(codes(r), want);
    assert.equal(subjects(r.state).length, 1, "what the host found is kept");
    assert.equal(accepted(r.state).length, 0);
  }
});

test("X22: without a subject of this run an older one does not vouch for it", () => {
  const by = { actor: "agent-7", role: attempt.role };
  const older = recordSubject(
    state,
    { item: "T-1", ...artifact, stage: "delivered", by },
    ["host-1"],
    at(3),
  );
  assert.ok(older.ok);
  const cases: Array<[unknown, string]> = [
    [undefined, "invalid-shape /subject"],
    [null, "invalid-shape /subject"],
    [{ ...artifact, hostId: "host-9" }, "forged-attestation /hostId"],
    [{ ...artifact, commit: "main" }, "invalid-shape /commit"],
    [{ ...artifact, artifactDigest: 7 }, "invalid-shape /artifactDigest"],
    ["x", "invalid-shape /commit"],
  ];
  for (const [bad, want] of cases) {
    const r = read(receiptOf({}, { artifact: bad }), older.value);
    assert.equal(r.reading.kind, "not-accepted", want);
    assert.deepEqual(codes(r), [want]);
    assert.equal(r.state, older.value);
  }
});

test("X24: figures that the reporting host does not attest are unknown usage", () => {
  const { usage } = reportOf();
  const kinds: Array<[object, string]> = [
    [usage, "actual"],
    [{ ...usage, provenance: { source: "agent", actor: "agent-7" } }, "unknown"],
    [{ ...usage, provenance: { source: "legacy" } }, "unknown"],
    [{ ...usage, provenance: { source: "host", hostId: "host-2" } }, "unknown"],
    [{ ...usage, kind: "estimated", basis: "b" }, "estimated"],
    [
      { ...usage, kind: "estimated", basis: "b", provenance: { source: "agent", actor: "x" } },
      "unknown",
    ],
    [{ kind: "unknown", reason: "r", provenance: { source: "legacy" } }, "unknown"],
    // a sum that no ledger line can hold
    [{ ...usage, tokensIn: Number.MAX_SAFE_INTEGER, tokensOut: 0 }, "actual"],
    [{ ...usage, tokensIn: Number.MAX_SAFE_INTEGER, tokensOut: 1 }, "unknown"],
  ];
  for (const [given, want] of kinds) {
    const r = read(receiptOf({ usage: given }));
    assert.equal(r.reading.kind, "accepted", "the result of the run still counts");
    if (r.reading.kind === "accepted") assert.equal(r.reading.report.usage.kind, want);
    const late = readLateUsage(state, receiptOf({ usage: given }), attempt, input);
    assert.equal(late?.kind, want);
    if ((given as { reason?: string }).reason) assert.deepEqual(late, given);
    const refused = read(receiptOf({ usage: given, evidence: [] })).reading;
    if (refused.kind === "not-accepted") assert.equal(refused.usage.kind, want);
    else assert.fail(refused.kind);
  }
  // a host that is trusted elsewhere is not the one that reports
  const two = { ...input, options: optionsFixture({ trustedHosts: ["host-1", "host-2"] }) };
  const other = { ...usage, provenance: { source: "host", hostId: "host-2" } };
  assert.equal(readLateUsage(state, receiptOf({ usage: other }), attempt, two)?.kind, "unknown");
});

test("a check after the merge does not take integrated back; another commit is a new delivery", () => {
  const by = { actor: "merger", role: "worker" };
  const merged = recordSubject(
    state,
    { item: "T-1", ...artifact, stage: "integrated", by },
    ["host-1"],
    at(3),
  );
  assert.ok(merged.ok);
  const same = read(receiptOf(), merged.value);
  assert.equal(same.reading.kind, "accepted");
  const item = same.state.items["T-1"]!;
  const now = trustedEvidence(same.state, item, item.stage);
  assert.ok(now.ok);
  assert.equal(now.value.subject!.stage, "integrated");
  assert.deepEqual(now.value.subject!.by, by);
  const other = read(
    receiptOf(evidenceWith({ commit: C2 }), { artifact: { ...artifact, commit: C2 } }),
    merged.value,
  );
  assert.equal(other.reading.kind, "accepted");
  assert.equal(subjects(other.state).length, 2);
  // the same commit with another digest is refused by the book
  const odd = read(
    receiptOf({}, { artifact: { ...artifact, artifactDigest: attempt.inputDigest } }),
    merged.value,
  );
  assert.deepEqual(codes(odd), ["unsupported-transition /stage"]);
});

test("the scope of the receipt is kept with the report", () => {
  const r = read(receiptOf({}, { scope: ["src"] }));
  const { scope } = accepted(r.state)[0]!.payload as { scope?: string[] };
  assert.deepEqual(scope, ["src"]);
});

test("a run that ended badly is accepted as such; a closed item takes no evidence", () => {
  const crash = { state: "crashed", result: undefined, evidence: [] };
  const r = read(receiptOf(crash));
  assert.equal(r.reading.kind, "accepted");
  const closed = moveItem(state, "T-1", { status: "dropped" }, "human", at(5));
  const late = read(receiptOf(), closed);
  assert.equal(late.reading.kind, "not-accepted");
  assert.deepEqual(codes(late), ["unsupported-transition /item/status"]);
});

test("an attempt that #61 was not told about gets no report accepted", () => {
  const untold = writeRecord(
    { ...state, ext: {}, events: state.events.filter((e) => e.type !== "evidence.dispatched") },
    (state.ext as { integrated: never }).integrated,
  );
  const r = read(receiptOf(), untold);
  assert.equal(r.reading.kind, "foreign");
  assert.deepEqual(codes(r), ["unknown-key /identity/attemptId"]);
  assert.equal(r.state, untold);
});

test("usage is read for an attempt that ended, whatever became of its item", () => {
  const { lease: _l, ...rest } = attempt;
  const record = recordFixture([{ ...rest, state: "crashed", outcome: "unknown", at: at(15) }]);
  const { role: _r, ...item } = state.items["T-1"]!;
  const moved = { ...state, items: { "T-1": item } };
  const gone = writeRecord(moved, record);
  const ended = record.attempts["a"]!;
  const usage = (over: object = {}, more: object = {}) =>
    readLateUsage(gone, receiptOf(over, more), ended, input);
  assert.deepEqual(usage(), reportOf().usage);
  assert.deepEqual(usage({ evidence: [] }, { artifact: undefined }), reportOf().usage);
  assert.equal(usage({ state: "crashed", result: undefined })?.kind, "actual");
  assert.equal(usage({ state: "running", result: undefined }), undefined);
  assert.equal(usage({ inputDigest: A1 }), undefined);
  assert.equal(readLateUsage(gone, {} as Receipt, ended, input), undefined);
  // no dispatch can be rebuilt for a role that is gone
  const nobody = { ...gone, roles: {} };
  assert.equal(readLateUsage(nobody, receiptOf(), ended, input), undefined);
  assert.deepEqual(codes(read(receiptOf(), { ...state, roles: {} })), ["invalid-shape /dispatch"]);
});

test("junk in any place of a receipt is foreign or not accepted, and never throws", () => {
  const junk = [null, "", "x", -1, 1.5, Number.NaN, {}, [], true, () => 1, 1n, [null]];
  const getter = Object.defineProperty({}, "report", {
    enumerable: true,
    get() {
      throw new Error("getter");
    },
  });
  for (const bad of [undefined, ...junk, getter]) {
    assert.equal(read(bad).reading.kind, "foreign");
    assert.equal(read({ report: bad, artifact }).reading.kind, "foreign");
    assert.equal(readLateUsage(state, bad as never, attempt, input), undefined);
  }
  const optional = new Set(["startedAt", "endedAt", "handoff", "error"]);
  for (const key of Object.keys(reportOf()))
    for (const bad of junk) {
      const r = read(receiptOf({ [key]: bad }));
      const fine = key === "evidence" && Array.isArray(bad) && !bad.length;
      assert.equal(r.reading.kind, fine ? "not-accepted" : "foreign", `${key} ${String(bad)}`);
    }
  for (const key of optional)
    assert.equal(read(receiptOf({ [key]: undefined })).reading.kind, "accepted");
  for (const key of ["artifact", "scope"])
    for (const bad of junk) {
      const { kind } = read(receiptOf({}, { [key]: bad })).reading;
      assert.notEqual(kind, "accepted", `${key} ${String(bad)}`);
    }
});
