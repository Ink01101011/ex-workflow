// The life of an attempt in the record (C3-spec sections 2 to 5): every move, and that a refused one
// changes nothing.
import { test } from "node:test";
import assert from "node:assert/strict";
import type { BudgetReservation, Usage } from "../common/adlc/types.ts";
import { addItem } from "../core/items/record.ts";
import { createState } from "../core/state.ts";
import type { WorkflowState } from "../core/types.ts";
import {
  attemptsOf,
  endAttempt,
  issueRecordedAttempt,
  launchAttempt,
  noteRefused,
  type EndInput,
  type LaunchInput,
} from "./attempts.ts";
import { takeOver } from "./lease.ts";
import {
  readRecord,
  writeRecord,
  type Answer,
  type Attempt,
  type IntegratedRecord,
} from "./record.ts";

const T0 = Date.parse("2026-12-27T09:00:00.000Z");
const at = (seconds: number) => new Date(T0 + seconds * 1000).toISOString();
const digest = (n: number) => `sha256:${n.toString(16).padStart(64, "0")}`;
const D = digest(1);
const times = { leaseMs: 120_000, skewMs: 30_000 };
const host = { source: "host" as const, hostId: "host-1" };
const unknown: Usage = { kind: "unknown", reason: "lost", provenance: host };
const actual: Usage = {
  kind: "actual",
  tokensIn: 300,
  tokensOut: 200,
  durationMs: 1000,
  model: "model-x",
  provenance: host,
};
const JUNK = [undefined, null, "", "x", -1, 1.5, Number.NaN, {}, [], true, () => 1, 1n] as never[];

const empty: IntegratedRecord = {
  v: 1,
  runId: "run-1",
  fence: 0,
  attempts: {},
  ledger: { lines: {} },
};
const attempt = (id: string, over: Partial<Attempt> = {}, itemId = "T-1"): Attempt => ({
  ref: { runId: "run-1", dispatchId: `d-${id}`, itemId, attemptId: id },
  purpose: "work",
  role: "dev",
  actor: "agent-7",
  model: "model-x",
  state: "issued",
  at: at(0),
  inputDigest: D,
  profileRevision: D,
  workflowRevision: "seq:1",
  run: 1,
  lane: "enforced",
  ...over,
});
const held = (id: string): BudgetReservation => ({
  key: `run-1/d-${id}/${id}`,
  tokens: 700,
  wallclockMs: 3_600_000,
});
const launchOf = (id: string, over: Partial<LaunchInput> = {}): LaunchInput => ({
  attemptId: id,
  holder: "h-1",
  tableId: "table-1",
  now: at(60),
  times,
  attemptMs: 3_600_000,
  ...over,
});
function value<T>(r: Answer<T>): T {
  if (!r.ok) throw new Error(JSON.stringify(r.refusals));
  return r.value;
}
const refusals = (r: Answer<unknown>) => (r.ok ? [] : r.refusals.map((x) => `${x.code} ${x.path}`));
const queue = (id = "a", record = empty, over: Partial<Attempt> = {}) =>
  value(issueRecordedAttempt(record, attempt(id, over), held(id)));
const run = (id = "a", record = empty) => value(launchAttempt(queue(id, record), launchOf(id)));
const hold = { attemptId: "a", holder: "h-1", token: 1 };
const crash: EndInput = {
  hold,
  state: "crashed",
  outcome: "unknown",
  why: "was lost",
  usage: unknown,
  now: at(90),
};
const accepted: EndInput = {
  hold,
  state: "completed",
  result: "succeeded",
  outcome: "accepted",
  usage: actual,
  receipt: D,
  line: 2,
  now: at(90),
};
const base = () =>
  addItem(
    createState({
      methodology: "scrum",
      config: {},
      stages: [{ id: "todo", name: "t", entryPolicy: [], exitPolicy: [] }],
      roles: [],
      now: at(0),
    }),
    { id: "T-1", title: "one" },
    "po",
    at(0),
  ) as WorkflowState<string>;
/** What a step wrote is what the next load takes. */
const readable = (record: IntegratedRecord) => {
  assert.deepEqual(readRecord(writeRecord(base(), record)), { ok: true, value: record });
  return record;
};

test("a new attempt is issued and its reservation held", () => {
  const record = readable(queue());
  assert.deepEqual(record.attempts, { a: attempt("a") });
  assert.deepEqual(record.ledger.lines, {
    "run-1/d-a/a": {
      key: "run-1/d-a/a",
      reserved: 700,
      status: "reserved",
      charged: 0,
      at: at(0),
    },
  });
  assert.deepEqual(empty.attempts, {}, "the given record is not changed");
});

test("an attempt that cannot be new is refused", () => {
  const record = queue();
  const other = { dispatchId: "d-b", itemId: "T-2" };
  const cases: Array<[string, Attempt, BudgetReservation, string]> = [
    [
      "another run",
      attempt("b", { ref: { ...attempt("b").ref, runId: "run-2" } }),
      held("b"),
      "wrong-attempt /attempt/ref/runId",
    ],
    [
      "a known id",
      attempt("a", { ref: { ...attempt("a").ref, ...other } }),
      held("a"),
      "wrong-attempt /attempt/ref/attemptId",
    ],
    [
      "the item has an open one",
      attempt("b"),
      held("b"),
      "unsupported-transition /attempt/ref/itemId",
    ],
    [
      "ended",
      attempt("b", { state: "cancelled", outcome: "denied" }, "T-2"),
      held("b"),
      "unsupported-transition /attempt/state",
    ],
    [
      "malformed",
      attempt("b", { role: "not an id" }, "T-2"),
      held("b"),
      "invalid-shape /attempt/role",
    ],
    [
      "the key of another one",
      attempt("b", {}, "T-2"),
      held("a"),
      "invalid-shape /reservation/key",
    ],
    [
      "negative tokens",
      attempt("b", {}, "T-2"),
      { ...held("b"), tokens: -1 },
      "invalid-shape /reservation",
    ],
  ];
  for (const [name, a, r, expected] of cases)
    assert.deepEqual(refusals(issueRecordedAttempt(record, a, r)), [expected], name);
});

test("a key is reserved once, ever", () => {
  const { a: _gone, ...attempts } = queue().attempts;
  assert.deepEqual(
    refusals(issueRecordedAttempt({ ...queue(), attempts }, attempt("a"), held("a"))),
    ["duplicate-usage /reservation/key"],
  );
});

test("a verify attempt runs beside a work attempt of its item, a second one does not", () => {
  const verify = queue("v", queue(), { purpose: "verify" });
  assert.deepEqual(Object.keys(verify.attempts), ["a", "v"]);
  const second = attempt("w", { purpose: "verify" });
  assert.deepEqual(refusals(issueRecordedAttempt(verify, second, held("w"))), [
    "unsupported-transition /attempt/ref/itemId",
  ]);
});

test("a launch gives the next fence, a lease, the table and a deadline in one step", () => {
  const record = readable(run());
  assert.equal(record.fence, 1);
  assert.deepEqual(record.attempts.a, {
    ...attempt("a"),
    state: "running",
    at: at(60),
    startedAt: at(60),
    tableId: "table-1",
    deadlineAt: at(3660),
    lease: { holder: "h-1", token: 1, until: at(180) },
  });
  assert.equal(run("b", { ...empty, fence: 8 }).attempts.b!.lease!.token, 9);
});

test("an attempt is launched once", () => {
  assert.deepEqual(refusals(launchAttempt(run(), launchOf("a", { holder: "h-2" }))), [
    "unsupported-transition /state",
  ]);
  const denied = value(
    endAttempt(queue(), "a", { state: "cancelled", outcome: "denied", usage: "none", now: at(1) }),
  );
  assert.deepEqual(refusals(launchAttempt(denied, launchOf("a"))), [
    "unsupported-transition /state",
  ]);
});

test("junk in a launch is refused", () => {
  const record = queue();
  const expected: Record<keyof LaunchInput, string> = {
    attemptId: "unknown-attempt /attemptId",
    holder: "invalid-shape /attempt/lease",
    tableId: "invalid-shape /attempt/tableId",
    now: "invalid-shape /times",
    times: "invalid-shape /times",
    attemptMs: "invalid-shape /times",
  };
  for (const junk of JUNK) {
    assert.deepEqual(refusals(launchAttempt(record, junk)), ["unknown-attempt /attemptId"]);
    for (const [key, refusal] of Object.entries(expected)) {
      // "x" is an id like any other
      if (junk === "x" && (key === "holder" || key === "tableId")) continue;
      const found = refusals(launchAttempt(record, { ...launchOf("a"), [key]: junk }));
      assert.deepEqual(found, [refusal], `${key} = ${String(junk)}`);
    }
  }
  for (const over of [{ attemptMs: 0 }, { times: { ...times, leaseMs: 0 } }])
    assert.deepEqual(refusals(launchAttempt(record, launchOf("a", over))), [
      "invalid-shape /times",
    ]);
});

test("a run that ended is charged what it used, once, and gives its lease back", () => {
  const record = readable(value(endAttempt(run(), "a", accepted)));
  const { lease: _over, ...ran } = run().attempts.a!;
  assert.deepEqual(record.attempts.a, {
    ...ran,
    state: "completed",
    result: "succeeded",
    at: at(90),
    outcome: "accepted",
    receipt: D,
    line: 2,
  });
  const line = record.ledger.lines["run-1/d-a/a"]!;
  assert.deepEqual([line.status, line.charged, line.usage], ["reconciled", 500, actual]);
  assert.deepEqual(refusals(endAttempt(record, "a", accepted)), ["stale-lease /hold"]);
  const { hold: _none, ...left } = accepted;
  assert.deepEqual(refusals(endAttempt(record, "a", { ...left, outcome: "left" })), [
    "unsupported-transition /state",
  ]);
});

test("an unknown run is charged its whole reservation", () => {
  const line = readable(value(endAttempt(run(), "a", crash))).ledger.lines["run-1/d-a/a"]!;
  assert.deepEqual([line.status, line.charged], ["reconciled", 700]);
});

test("a sealed attempt is free, whatever ends it", () => {
  for (const [state, outcome] of [
    ["crashed", "never-started"],
    ["cancelled", "cancelled"],
    ["crashed", "left"],
  ] as const) {
    const end: EndInput = { hold, state, outcome, usage: "none", now: at(90) };
    const record = readable(value(endAttempt(run(), "a", end)));
    assert.equal(record.attempts.a!.sealed, true);
    assert.equal(record.ledger.lines["run-1/d-a/a"]!.status, "released");
  }
});

test("an attempt that may have run is not free, and one that never started is not charged", () => {
  const { hold: _none, ...noHold } = crash;
  for (const end of [
    { ...crash, usage: "none" as const },
    { ...crash, outcome: "not-accepted" as const, usage: "none" as const },
    { ...noHold, outcome: "left" as const, usage: "none" as const },
  ])
    assert.deepEqual(refusals(endAttempt(run(), "a", end)), ["invalid-shape /usage"]);
  const queued: EndInput = { state: "cancelled", outcome: "left", usage: unknown, now: at(9) };
  assert.deepEqual(refusals(endAttempt(queue(), "a", queued)), ["invalid-shape /usage"]);
  const sealed: EndInput = { ...crash, outcome: "never-started" };
  assert.deepEqual(refusals(endAttempt(run(), "a", sealed)), ["invalid-shape /attempt/outcome"]);
});

test("a queued attempt ends without a hold, and nothing is charged", () => {
  for (const outcome of ["denied", "cancelled", "left"] as const) {
    const end: EndInput = { state: "cancelled", outcome, usage: "none", now: at(9) };
    const record = readable(value(endAttempt(queue(), "a", end)));
    assert.equal(record.attempts.a!.sealed, undefined);
    const line = record.ledger.lines["run-1/d-a/a"]!;
    assert.deepEqual([line.status, line.charged], ["released", 0]);
  }
});

test("a run whose item left ends without a hold; no other launched one does", () => {
  const { hold: _none, ...end } = crash;
  assert.ok(endAttempt(run(), "a", { ...end, outcome: "left" }).ok);
  assert.deepEqual(refusals(endAttempt(run(), "a", end)), ["stale-lease /hold"]);
});

test("X17: the old holder ends nothing after a takeover", () => {
  const record = takeOver(run(), "h-2", at(9999), times).record;
  for (const end of [accepted, crash, { ...crash, outcome: "never-started", usage: "none" }])
    assert.deepEqual(refusals(endAttempt(record, "a", end as EndInput)), ["stale-lease /hold"]);
  const now = { ...hold, holder: "h-2", token: 2 };
  assert.ok(endAttempt(record, "a", { ...accepted, hold: now }).ok);
});

test("a hold on one attempt ends no other one", () => {
  const second = value(issueRecordedAttempt(run(), attempt("b", {}, "T-2"), held("b")));
  const record = value(launchAttempt(second, launchOf("b")));
  assert.deepEqual(refusals(endAttempt(record, "b", crash)), ["stale-lease /hold"]);
  const nobody = { ...crash, hold: { ...hold, attemptId: "c" } };
  assert.deepEqual(refusals(endAttempt(record, "a", nobody)), ["stale-lease /hold"]);
});

test("the reason is cut at 300 characters, not inside one", () => {
  const whyOf = (why: string) => value(endAttempt(run(), "a", { ...crash, why })).attempts.a!.why;
  assert.equal(whyOf("x".repeat(400)), "x".repeat(300));
  assert.equal(whyOf("x".repeat(299) + "😀"), "x".repeat(299));
  assert.equal(whyOf("x".repeat(298) + "😀"), "x".repeat(298) + "😀");
});

test("junk in an end is refused", () => {
  const record = run();
  for (const junk of JUNK) {
    assert.equal(endAttempt(record, "a", junk).ok, false, String(junk));
    assert.deepEqual(refusals(endAttempt(record, junk, crash)), ["unknown-attempt /attemptId"]);
    for (const key of Object.keys(accepted)) {
      if (junk === undefined && (key === "receipt" || key === "line")) continue;
      const end = { ...accepted, [key]: junk };
      assert.equal(endAttempt(record, "a", end).ok, false, `${key} = ${String(junk)}`);
    }
    if (junk === undefined || typeof junk === "string") continue;
    assert.equal(endAttempt(record, "a", { ...crash, why: junk }).ok, false, String(junk));
  }
  assert.deepEqual(refusals(endAttempt(record, "constructor", crash)), [
    "unknown-attempt /attemptId",
  ]);
  assert.deepEqual(refusals(endAttempt(record, "a", (() => 1) as never)), ["invalid-shape /"]);
  // an integer for the schema, and too large to add up
  const huge = { ...actual, tokensIn: 2 ** 53 } as Usage;
  assert.deepEqual(refusals(endAttempt(record, "a", { ...crash, usage: huge })), [
    "invalid-shape /usage",
  ]);
  const free = { ...unknown, tokensIn: 0 } as Usage;
  assert.deepEqual(refusals(endAttempt(record, "a", { ...crash, usage: free })), [
    "invalid-shape /usage",
  ]);
});

test("junk in a new attempt is refused", () => {
  for (const junk of JUNK) {
    assert.equal(issueRecordedAttempt(empty, junk, held("a")).ok, false);
    assert.equal(issueRecordedAttempt(empty, attempt("a"), junk).ok, false);
    for (const key of Object.keys(attempt("a"))) {
      // any text names a model, and any profile
      if (junk === "x" && !["ref", "purpose", "state", "at"].includes(key)) continue;
      const a = { ...attempt("a"), [key]: junk };
      assert.equal(issueRecordedAttempt(empty, a, held("a")).ok, false, `${key} ${String(junk)}`);
    }
    for (const key of Object.keys(held("a"))) {
      const r = { ...held("a"), [key]: junk };
      assert.equal(
        issueRecordedAttempt(empty, attempt("a"), r).ok,
        false,
        `${key} ${String(junk)}`,
      );
    }
  }
});

test("attempts of an item come oldest first, whatever their ids look like", () => {
  const add = (record: IntegratedRecord, a: Attempt) => ({
    ...record,
    attempts: { ...record.attempts, [a.ref.attemptId]: a },
  });
  let record = add(empty, attempt("9", { workflowRevision: "seq:9" }));
  record = add(record, attempt("1", { workflowRevision: "seq:10" }));
  record = add(record, attempt("0", { workflowRevision: "seq:10", at: at(5) }));
  // ended late, but launched before the two others of its revision
  record = add(record, attempt("z", { workflowRevision: "seq:10", at: at(99), startedAt: at(-1) }));
  record = add(record, attempt("5", {}, "T-2"));
  const ids = (item: string) => attemptsOf(record, item).map((a) => a.ref.attemptId);
  assert.deepEqual(ids("T-1"), ["9", "z", "1", "0"]);
  assert.deepEqual(ids("T-2"), ["5"]);
  assert.deepEqual(ids("T-3"), []);
});

const events = (s: WorkflowState<string>) =>
  s.events.filter((e) => e.type === "attempt.refused" || e.type === "authorization.denied");
const refusedOf = (s: WorkflowState<string>) => value(readRecord(s))!.attempts.a!.refused;

test("a refused report is an event with its attempt, codes and digest", () => {
  const state = writeRecord(base(), run());
  const codes = ["wrong-attempt", "wrong-attempt", "stale-evidence"];
  const next = noteRefused(state, "a", { type: "attempt.refused", digest: D, codes }, at(9));
  assert.deepEqual(
    events(next).map(({ type, by, at: when, payload }) => ({ type, by, when, payload })),
    [
      {
        type: "attempt.refused",
        by: "system",
        when: at(9),
        payload: {
          item: "T-1",
          attempt: "a",
          codes: ["wrong-attempt", "stale-evidence"],
          digest: D,
        },
      },
    ],
  );
  assert.deepEqual(refusedOf(next), { count: 1, digests: [D] });
  // the loop reads the same receipt again in each round
  const again = noteRefused(next, "a", { type: "attempt.refused", digest: D, codes }, at(10));
  assert.equal(again, next);
});

test("X49: the 9th refusal of an attempt is counted and is no event", () => {
  let s = writeRecord(base(), run());
  for (let i = 1; i <= 12; i++) {
    const type = i % 2 ? "attempt.refused" : "authorization.denied";
    s = noteRefused(s, "a", { type, digest: digest(i), codes: ["grant-denied"] }, at(i));
    assert.equal(events(s).length, Math.min(i, 8));
    assert.equal(refusedOf(s)!.count, i);
    assert.equal(refusedOf(s)!.digests.length, Math.min(i, 8));
  }
});

test("a denied use counts each time, with or without a digest", () => {
  let s = writeRecord(base(), run());
  const note = { type: "authorization.denied" as const, codes: ["effect-replayed"] };
  s = noteRefused(s, "a", note, at(1));
  assert.deepEqual(events(s)[0]!.payload, { item: "T-1", attempt: "a", codes: note.codes });
  s = noteRefused(
    noteRefused(s, "a", { ...note, digest: D }, at(2)),
    "a",
    { ...note, digest: D },
    at(3),
  );
  assert.deepEqual(refusedOf(s), { count: 3, digests: [D] });
});

test("a refusal of an attempt the state does not know, or a malformed one, notes nothing", () => {
  const state = writeRecord(base(), run());
  const note = { type: "attempt.refused" as const, digest: D, codes: [] };
  assert.equal(noteRefused(state, "b", note, at(1)), state);
  assert.equal(noteRefused(base(), "a", note, at(1)).events.length, base().events.length);
  const broken = writeRecord(base(), { ...run(), fence: 0 });
  assert.equal(noteRefused(broken, "a", note, at(1)), broken);
  for (const junk of JUNK) {
    assert.equal(noteRefused(state, junk, note, at(1)), state);
    assert.equal(noteRefused(state, "a", junk, at(1)), state);
    assert.equal(noteRefused(state, "a", { ...note, type: junk }, at(1)), state);
    if (junk !== undefined)
      assert.equal(noteRefused(state, "a", { ...note, digest: junk }, at(1)), state);
    const noCodes = noteRefused(state, "a", { ...note, codes: junk }, at(1));
    assert.deepEqual((events(noCodes)[0]!.payload as { codes: unknown }).codes, []);
  }
});
