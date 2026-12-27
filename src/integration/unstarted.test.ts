// The end of an attempt that never ran (C3-spec section 3, D5; case X7), on the real engine.
import { test } from "node:test";
import assert from "node:assert/strict";
import { next } from "../core/brief.ts";
import { decide } from "../core/gates.ts";
import { moveItem } from "../core/items/move.ts";
import { addItem } from "../core/items/record.ts";
import { runOf } from "../core/items/requeue.ts";
import { init } from "../core/methodology.ts";
import type { Methodology, WorkflowState } from "../core/types.ts";
import { AUTHORIZATION_KEY, authorizationsOf } from "../interface/authorization-current.ts";
import { openJob } from "../methodologies/drive/fixtures.ts";
import { drive } from "../methodologies/drive/index.ts";
import { kanban } from "../methodologies/kanban/index.ts";
import { scrum } from "../methodologies/scrum/index.ts";
import { issueRecordedAttempt, launchAttempt } from "./attempts.ts";
import { setupOf } from "./current.ts";
import { askGrant } from "./grants.ts";
import {
  at,
  attemptFixture,
  launchFixture,
  optionsFixture,
  reservationFixture,
} from "./fixtures.ts";
import { nodeDigest } from "./node-ports.ts";
import { settleAnswers } from "./questions.ts";
import {
  readRecord,
  writeRecord,
  type Answer,
  type Attempt,
  type Decision,
  type Hold,
  type IntegratedRecord,
} from "./record.ts";
import { endUnstarted } from "./unstarted.ts";

type State = WorkflowState<string>;
type Method = Methodology<unknown, string>;
const { sha256 } = nodeDigest();

const boards: Record<string, () => { m: Method; state: State }> = {
  kanban() {
    const m = kanban() as unknown as Method;
    const by = "service-request-manager";
    let s = init({ methodology: m, config: {}, now: at(0) }).state;
    s = addItem(s, { id: "T-1", title: "one", acceptance: ["A"] }, by, at(0));
    return {
      m,
      state: m.ceremonies["replenishment"]!(s, { by, now: at(0), items: ["T-1"] }).state,
    };
  },
  scrum() {
    const m = scrum() as unknown as Method;
    const config = {
      sprintBudget: { tokens: 100_000 },
      productGoal: "ship v1",
      definitionOfDone: [{ kind: "evidence", evidenceKind: "test-output" }],
    };
    let s = init({ methodology: m, config, now: at(0) }).state;
    s = addItem(
      s,
      { id: "T-1", title: "one", weight: 1, acceptance: ["A"] },
      "product-owner",
      at(0),
    );
    const plan = { by: "scrum-master", now: at(0), goal: "g", items: ["T-1"] };
    return { m, state: m.ceremonies["plan"]!(s, plan).state };
  },
  drive() {
    const units = [
      { item: { id: "T-1", title: "one", acceptance: ["A"] }, unit: { touches: ["a"] } },
    ];
    return { m: drive() as unknown as Method, state: openJob(units) as unknown as State };
  },
};
const value = <T>(r: Answer<T>): T => {
  if (!r.ok) throw new Error(JSON.stringify(r.refusals));
  return r.value;
};
const recordIn = (state: State): IntegratedRecord =>
  value(readRecord(state)) ?? {
    v: 1,
    runId: "run-1",
    fence: 0,
    attempts: {},
    ledger: { lines: {} },
  };
const attemptIn = (state: State, id: string): Attempt => recordIn(state).attempts[id]!;

/** The next run of T-1 with a queued attempt, or a launched one. */
function run(m: Method, state: State, id: string, sec: number, launched = true) {
  const s = next(state, m, { now: at(sec) }).state;
  const attempt = attemptFixture(id, {
    run: runOf(s.items["T-1"]!),
    role: s.items["T-1"]!.role!,
    workflowRevision: `seq:${state.events.at(-1)!.seq}`,
    at: at(sec),
  });
  let record = value(issueRecordedAttempt(recordIn(s), attempt, reservationFixture(id)));
  if (launched) record = value(launchAttempt(record, launchFixture(id, { now: at(sec) })));
  const lease = record.attempts[id]!.lease;
  const hold: Hold | undefined = lease && { attemptId: id, holder: "h-1", token: lease.token };
  return { s: writeRecord(s, record), hold };
}
const sealed = { outcome: "never-started" as const, why: "was sealed by the host", ask: false };
const wrote = (d: Decision<Attempt>): State => {
  value(d.answer);
  assert.ok(readRecord(d.state!).ok);
  return d.state!;
};
const refusals = (d: Decision<Attempt>) =>
  d.answer.ok ? [] : d.answer.refusals.map((r) => `${r.code} ${r.path}`);

for (const [name, board] of Object.entries(boards)) {
  test(`${name}: a sealed attempt costs nothing, and its item is planned again as a new run`, () => {
    const { m, state } = board();
    const before = state.iterations.map((i) => i.spent);
    const { s, hold } = run(m, state, "a", 1);
    const d = endUnstarted(s, "a", hold, sealed, at(2));
    const after = wrote(d);
    assert.deepEqual(value(d.answer), attemptIn(after, "a"));
    const a = attemptIn(after, "a");
    assert.deepEqual(
      [a.state, a.outcome, a.sealed, a.why],
      ["crashed", "never-started", true, sealed.why],
    );
    assert.deepEqual([after.items["T-1"]!.status, after.pending], ["todo", []]);
    assert.deepEqual([after.accounting, after.iterations.map((i) => i.spent)], [[], before]);
    assert.equal(recordIn(after).ledger.lines["run-1/d-a/a"]!.status, "released");
    assert.equal(next(after, m, { now: at(3) }).briefs.length, 1);
  });

  test(`${name}: X7: the fourth unstarted attempt in a row asks a person, still without a charge`, () => {
    const { m, state } = board();
    const spent = state.iterations.map((i) => i.spent);
    let s = state;
    for (const [i, id] of ["a", "b", "c", "d"].entries()) {
      assert.equal(s.items["T-1"]!.status, "todo");
      const next1 = run(m, s, id, 10 * i + 1);
      s = wrote(endUnstarted(next1.s, id, next1.hold, sealed, at(10 * i + 2)));
    }
    assert.equal(s.items["T-1"]!.status, "awaiting_human");
    assert.match(s.pending[0]!.question, /is number 4 in a row that never started: was sealed/);
    const said = decide(s, s.pending[0]!.id, "approve", "human", "", at(50), m);
    assert.deepEqual([said.accounting, said.iterations.map((i) => i.spent)], [[], spent]);
    // the word of a person begins a new row
    s = settleAnswers(said, at(51));
    for (const [i, id] of ["e", "f", "g"].entries()) {
      const again = run(m, s, id, 10 * i + 61);
      s = wrote(endUnstarted(again.s, id, again.hold, sealed, at(10 * i + 62)));
      assert.equal(s.items["T-1"]!.status, "todo");
    }
  });
}

/** T-1 with a queued attempt and its open question. */
function queued(state = boards.kanban!().state, id = "a", sec = 1) {
  const m = kanban() as unknown as Method;
  const { s } = run(m, state, id, sec, false);
  const setup = setupOf(optionsFixture(), at(sec));
  const ask = { action: "run.start", resource: "r", by: "system" };
  const got = value(askGrant(s, setup, attemptIn(s, id), ask, { now: at(sec), sha256 }));
  const record = recordIn(got.state);
  const attempt = { ...record.attempts[id]!, startGrant: got.grantId };
  return writeRecord(got.state, { ...record, attempts: { ...record.attempts, [id]: attempt } });
}
const denied = { outcome: "denied" as const, why: "was not allowed", ask: false };
const grants = (state: State) => {
  const book = authorizationsOf(state);
  return book.ok ? book.value.map((r) => r.status) : [];
};

test("a denied attempt takes its open grant and the question of it along", () => {
  const after = wrote(endUnstarted(queued(), "a", undefined, denied, at(2)));
  const a = attemptIn(after, "a");
  assert.deepEqual([a.state, a.outcome, a.sealed], ["cancelled", "denied", undefined]);
  assert.deepEqual([grants(after), after.pending], [["revoked"], []]);
  assert.equal(after.items["T-1"]!.status, "todo");
});

test("a cancelled one asks its question once, when the item is back in its queue", () => {
  const end = { outcome: "cancelled" as const, why: "was cancelled by human", ask: true };
  const after = wrote(endUnstarted(queued(), "a", undefined, end, at(2)));
  assert.deepEqual([grants(after), after.pending.length], [["revoked"], 1]);
  assert.equal(after.pending[0]!.item, "T-1");
  const said = decide(after, after.pending[0]!.id, "approve", "human", "", at(3));
  assert.equal(said.events.filter((e) => e.type === "item.released").length, 0);
});

test("a rejection is the word of a person: it blocks, and does not count in the row", () => {
  let s = boards.kanban!().state;
  for (const [i, id] of ["a", "b", "c", "d", "e"].entries()) {
    const sec = 10 * i + 1;
    s = queued(s, id, sec);
    const rejected = id === "b";
    if (rejected) s = decide(s, s.pending[0]!.id, "reject", "human", " no ", at(sec + 1));
    s = wrote(endUnstarted(s, id, undefined, denied, at(sec + 2)));
    const item = s.items["T-1"]!;
    assert.equal(item.status, rejected ? "blocked" : "todo", id);
    if (!rejected) continue;
    assert.deepEqual([item.blockers[0]!.reason, item.blockers[0]!.owner], ["no", "human"]);
    s = moveItem(s, "T-1", { status: "todo" }, "human", at(sec + 3));
  }
});

test("an item that is not in the run of the attempt is not moved and nobody is asked", () => {
  const m = kanban() as unknown as Method;
  const { s, hold } = run(m, boards.kanban!().state, "a", 1);
  const left = moveItem(s, "T-1", { status: "todo" }, "exwf", at(2));
  const again = moveItem(left, "T-1", { status: "in_progress" }, "exwf", at(3));
  for (const state of [left, again]) {
    const after = wrote(endUnstarted(state, "a", hold, { ...sealed, ask: true }, at(4)));
    assert.deepEqual([after.items, after.pending], [state.items, []]);
  }
});

test("a verify attempt only gives its reservation back", () => {
  const m = kanban() as unknown as Method;
  const { s, hold } = run(m, boards.kanban!().state, "a", 1);
  const record = recordIn(s);
  const verify = { ...record.attempts["a"]!, purpose: "verify" as const };
  const state = writeRecord(s, { ...record, attempts: { a: verify } });
  const after = wrote(endUnstarted(state, "a", hold, { ...sealed, ask: true }, at(2)));
  assert.deepEqual([after.items, after.pending], [state.items, []]);
  assert.equal(recordIn(after).ledger.lines["run-1/d-a/a"]!.status, "released");
});

test("who has no hold, an old one, or no such attempt ends nothing", () => {
  const m = kanban() as unknown as Method;
  const { s, hold } = run(m, boards.kanban!().state, "a", 1);
  const cases: Array<[State, string, Hold | undefined, string]> = [
    [s, "a", undefined, "stale-lease /hold"],
    [s, "a", { ...hold!, token: 9 }, "stale-lease /hold"],
    [s, "b", hold, "unknown-attempt /attemptId"],
    [s, "toString", undefined, "unknown-attempt /attemptId"],
    [boards.kanban!().state, "a", hold, "unknown-attempt /attemptId"],
    [{ ...s, ext: { integrated: { v: 2 } } }, "a", hold, "invalid-record /ext/integrated/runId"],
  ];
  for (const [state, id, h, expected] of cases) {
    const d = endUnstarted(state, id, h, sealed, at(2));
    assert.deepEqual([d.state, refusals(d)[0]], [undefined, expected]);
  }
  // an authorization book that cannot be read may hold an open grant of it
  const broken = { ...s, ext: { ...s.ext, [AUTHORIZATION_KEY]: { version: 9 } } };
  const d = endUnstarted(broken, "a", hold, sealed, at(2));
  assert.deepEqual([d.state, refusals(d)[0]], [undefined, "invalid-shape /book/version"]);
});
