// The question about a run that may have changed something (C3-spec section 3, D4; cases X34, X35, X36,
// X51), on the real engine: only the word of a person lets the item run again.
import { test } from "node:test";
import assert from "node:assert/strict";
import type { AttemptResult, Usage } from "../common/adlc/types.ts";
import { next } from "../core/brief.ts";
import { complete } from "../core/complete.ts";
import { decide, raisePending } from "../core/gates.ts";
import { clearBlocker } from "../core/items/blockers.ts";
import { dropItem } from "../core/items/drop.ts";
import { moveItem } from "../core/items/move.ts";
import { addItem } from "../core/items/record.ts";
import { runOf } from "../core/items/requeue.ts";
import { init } from "../core/methodology.ts";
import type { Methodology, WorkflowState } from "../core/types.ts";
import { openJob } from "../methodologies/drive/fixtures.ts";
import { drive } from "../methodologies/drive/index.ts";
import { kanban } from "../methodologies/kanban/index.ts";
import { scrum } from "../methodologies/scrum/index.ts";
import { endAttempt, issueRecordedAttempt, launchAttempt } from "./attempts.ts";
import { askPerson, settleAnswers } from "./questions.ts";
import {
  readRecord,
  writeRecord,
  type Answer,
  type Attempt,
  type AttemptOutcome,
  type IntegratedRecord,
} from "./record.ts";
import { attemptFixture, reservationFixture } from "./fixtures.ts";

type State = WorkflowState<string>;
type Method = Methodology<unknown, string>;

const T0 = Date.parse("2026-12-27T09:00:00.000Z");
const at = (minute: number) => new Date(T0 + minute * 60_000).toISOString();
const D = `sha256:${"a".repeat(64)}`;
const unknown: Usage = {
  kind: "unknown",
  reason: "lost",
  provenance: { source: "host", hostId: "host-1" },
};
const ITEMS = [
  { id: "T-1", title: "Add the\n parser", weight: 1, priority: 2, acceptance: ["ok"] },
  { id: "T-2", title: "two", weight: 1, priority: 1, acceptance: ["ok"] },
];

const boards: Record<string, () => { m: Method; state: State }> = {
  scrum() {
    const m = scrum();
    const config = {
      sprintBudget: { tokens: 100_000 },
      productGoal: "ship v1",
      definitionOfDone: [{ kind: "evidence", evidenceKind: "test-output" }],
      fallbackTokensPerWeight: 700,
    };
    let s = init({ methodology: m, config, now: at(0) }).state;
    for (const item of ITEMS) s = addItem(s, item, "product-owner", at(0));
    const plan = { by: "scrum-master", now: at(0), goal: "g", items: ["T-1", "T-2"] };
    s = m.ceremonies["plan"]!(s, plan).state;
    return { m: m as unknown as Method, state: s as State };
  },
  kanban() {
    const m = kanban();
    let s = init({ methodology: m, config: {}, now: at(0) }).state;
    const by = "service-request-manager";
    for (const item of ITEMS) s = addItem(s, item, by, at(0));
    s = m.ceremonies["replenishment"]!(s, { by, now: at(0), items: ["T-1", "T-2"] }).state;
    return { m: m as unknown as Method, state: s as State };
  },
  drive() {
    const units = ITEMS.map((item, i) => ({ item, unit: { touches: [`src/${i}`] } }));
    return { m: drive() as unknown as Method, state: openJob(units) as unknown as State };
  },
};
const board = (name = "scrum") => boards[name]!();

function value<T>(r: Answer<T>): T {
  if (!r.ok) throw new Error(JSON.stringify(r.refusals));
  return r.value;
}
const recordOf = (s: State): IntegratedRecord =>
  value(readRecord(s)) ?? {
    v: 1,
    runId: "run-1",
    fence: 0,
    attempts: {},
    ledger: { lines: {} },
  };
const attemptOf = (s: State, id = "a-1"): Attempt => recordOf(s).attempts[id]!;

/** The dispatch of T-1 and its launch, as attempt `id`. */
function start(state: State, m: Method, id = "a-1", minute = 1): State {
  const { state: s, briefs } = next(state, m, { now: at(minute), max: 1 });
  assert.deepEqual(
    briefs.map((b) => b.item.id),
    ["T-1"],
  );
  const attempt = attemptFixture(id, {
    role: briefs[0]!.role.id,
    at: at(minute),
    workflowRevision: `seq:${state.events.at(-1)!.seq}`,
    run: runOf(s.items["T-1"]!),
  });
  const issued = value(issueRecordedAttempt(recordOf(s), attempt, reservationFixture(id, 1000)));
  const launch = {
    attemptId: id,
    holder: "h-1",
    tableId: "table-1",
    now: at(minute),
    times: { leaseMs: 120_000, skewMs: 0 },
    attemptMs: 3_600_000,
  };
  return writeRecord(s, value(launchAttempt(issued, launch)));
}

interface End {
  outcome?: AttemptOutcome;
  why?: string;
  receipt?: string;
  result?: AttemptResult;
}
/** The run of T-1 ends without an accepted completion: one line, one charge. */
function stops(state: State, m: Method, minute: number): State {
  const role = state.items["T-1"]!.role!;
  const now = at(minute);
  return complete(
    state,
    m,
    {
      item: "T-1",
      role,
      produced: [],
      notes: "the runtime ended this run",
      do_not: [],
      open_questions: [],
      verdict: "partial",
    },
    {
      item: "T-1",
      role,
      model: "model-x",
      tokensIn: 700,
      tokensOut: 0,
      durationMs: 1000,
      startedAt: now,
      endedAt: now,
      estimate: true,
    },
    now,
  ).state;
}
/** The same for an attempt of the runtime, which ends with it. */
function lose(state: State, m: Method, end: End = {}, id = "a-1", minute = 2): State {
  const { outcome = "unknown", ...rest } = end;
  const now = at(minute);
  const s = stops(state, m, minute);
  const { holder, token } = attemptOf(state, id).lease!;
  const record = value(
    endAttempt(recordOf(s), id, {
      hold: { attemptId: id, holder, token },
      state: end.result ? "completed" : "crashed",
      outcome,
      usage: unknown,
      now,
      ...rest,
    }),
  );
  return writeRecord(s, record);
}
/** T-1 was started, lost and asked about. */
function asked(name = "scrum", end: End = {}) {
  const { m, state } = board(name);
  const s = askPerson(lose(start(state, m), m, end), "a-1", at(2));
  return { m, state: s, pending: attemptOf(s).pending! };
}
const statusOf = (s: State, id = "T-1") => s.items[id]!.status;
const spent = (s: State) => {
  const { tokens, turns } = s.iterations.at(-1)?.spent ?? { tokens: 0, turns: 0 };
  return [tokens, turns, s.accounting.length];
};
const offered = (s: State, m: Method) => next(s, m, { now: at(50) }).briefs.map((b) => b.item.id);

test("one question is raised with the end, the item waits for it, and the attempt names it", () => {
  const { state, pending, m } = asked("scrum", { why: "was lost by\nthe host." });
  assert.deepEqual(state.pending, [
    {
      id: pending,
      kind: "decision",
      item: "T-1",
      raisedAt: at(2),
      question:
        'Attempt a-1 of "Add the parser" (T-1) was lost by the host. It may have changed things outside. ' +
        "Nobody could confirm that it stopped: it may still be running, and approving can then put two " +
        "runs at work. Approve: plan it again. Reject: keep it stopped.",
    },
  ]);
  assert.equal(statusOf(state), "awaiting_human");
  assert.deepEqual(offered(state, m), ["T-2"]);
  assert.equal(askPerson(state, "a-1", at(3)), state, "asked once");
});

test("X51: only an end that nobody saw warns that the run may still be alive", () => {
  const warning = /Nobody could confirm that it stopped/;
  const ends: Array<[End, boolean]> = [
    [{ outcome: "unknown" }, true],
    [{ outcome: "left" }, true],
    [{ outcome: "left", receipt: D }, false],
    [{ outcome: "not-accepted", receipt: D }, false],
    [{ outcome: "not-accepted", receipt: D, result: "failed" }, false],
  ];
  for (const [end, warns] of ends) {
    const { question } = asked("scrum", end).state.pending[0]!;
    assert.equal(warning.test(question), warns, JSON.stringify(end));
    assert.match(question, new RegExp(`\\(T-1\\) ended as ${end.outcome}\\. It may have`));
  }
});

test("nobody is asked about a closed item", () => {
  const { m, state } = board();
  const lost = lose(start(state, m), m);
  const closed = dropItem(lost, m, { item: "T-1", by: "product-owner", reason: "no" }, at(3)).state;
  assert.equal(askPerson(closed, "a-1", at(4)), closed);
});

test("a question that cannot be stored is an error, never silence", () => {
  const { m, state } = board();
  const running = start(state, m);
  const broken = writeRecord(running, { ...recordOf(running), fence: 0 });
  for (const [s, id] of [
    [running, "a-1"],
    [running, "nobody"],
    [running, "constructor"],
    [running, null as never],
    [state, "a-1"],
    [broken, "a-1"],
  ] as const)
    assert.throws(() => askPerson(s, id, at(3)), /no valid record of an ended attempt/);
});

for (const name of Object.keys(boards)) {
  test(`${name}: a lost run is charged once, and approve plans the item again`, () => {
    const { m, state, pending } = asked(name);
    const charged = spent(state);
    assert.deepEqual(charged, name === "kanban" ? [0, 0, 1] : [700, 1, 1]);
    assert.equal(settleAnswers(state, at(3)), state, "an open question is left alone");
    const decided = decide(state, pending, "approve", "human", "go on", at(4), m);
    assert.equal(statusOf(decided), "todo");
    const settled = settleAnswers(decided, at(5));
    assert.deepEqual(spent(settled), charged);
    assert.deepEqual(attemptOf(settled).answer, { decision: "approve", by: "human", at: at(4) });
    assert.equal(settled.events.length, decided.events.length);
    assert.ok(offered(settled, m).includes("T-1"));
    assert.equal(settleAnswers(settled, at(6)), settled, "settled once");
  });

  test(`X36: ${name}: a rejection with decide() alone blocks the item before the next plan`, () => {
    const { m, state, pending } = asked(name);
    const decided = decide(state, pending, "reject", "mai", "look at the branch first", at(4), m);
    assert.equal(statusOf(decided), "todo", "the engine itself puts it back");
    const settled = settleAnswers(decided, at(5));
    assert.equal(statusOf(settled), "blocked");
    assert.deepEqual(settled.items["T-1"]!.blockers, [
      { id: "T-1-b1", reason: "look at the branch first", owner: "mai", raisedAt: at(5) },
    ]);
    assert.deepEqual(attemptOf(settled).answer, { decision: "reject", by: "mai", at: at(4) });
    assert.deepEqual(spent(settled), spent(state));
    assert.ok(!offered(settled, m).includes("T-1"));
    assert.equal(settleAnswers(settled, at(6)), settled);
    // the person lifts it; the answer is not applied a second time
    const lifted = clearBlocker(settled, "T-1", "T-1-b1", "mai", at(7), "done", m);
    assert.equal(settleAnswers(lifted, at(8)), lifted);
    assert.ok(offered(lifted, m).includes("T-1"));
  });

  test(`X35: ${name}: an answer by a role, or by the engine, is asked again`, () => {
    for (const by of [Object.keys(board(name).state.roles)[0]!, "system"])
      for (const decision of ["approve", "reject"] as const) {
        const { m, state, pending } = asked(name);
        const decided = decide(state, pending, decision, by, "fine", at(4), m);
        const again = settleAnswers(decided, at(5));
        const { pending: second, answer } = attemptOf(again);
        assert.notEqual(second, pending);
        assert.equal(answer, undefined);
        assert.deepEqual(
          again.pending.map((p) => [p.id, p.question]),
          [
            [
              second,
              `${state.pending[0]!.question} The answer of "${by}" did not count: "${by}" is not a person.`,
            ],
          ],
        );
        assert.equal(statusOf(again), "awaiting_human");
        assert.deepEqual(spent(again), spent(state));
        const word = decide(again, second!, "approve", "human", "", at(6), m);
        assert.equal(attemptOf(settleAnswers(word, at(7))).answer?.by, "human");
      }
  });
}

test("X34: a sprint cancel drops the question; it is asked again and nothing starts", () => {
  const { m, state, pending } = asked("scrum");
  const cancel = { by: "product-owner", now: at(4), reason: "goal is gone" };
  const cancelled = m.ceremonies["cancel"]!(state, cancel).state;
  assert.deepEqual(cancelled.pending, [], "the engine drops it");
  assert.equal(statusOf(cancelled), "todo");
  const again = settleAnswers(cancelled, at(5));
  assert.equal(statusOf(again), "awaiting_human");
  assert.equal(again.pending.length, 1);
  assert.notEqual(again.pending[0]!.id, pending);
  assert.equal(attemptOf(again).pending, again.pending[0]!.id);
  assert.equal(again.pending[0]!.question, state.pending[0]!.question, "nobody has answered");
  assert.equal(settleAnswers(again, at(6)), again);
});

test("a question that is gone is not asked again about a closed item", () => {
  const { m, state } = asked();
  const drop = { item: "T-1", by: "product-owner", reason: "not needed" };
  const closed = dropItem(state, m, drop, at(4)).state;
  assert.deepEqual(closed.pending, []);
  assert.equal(settleAnswers(closed, at(5)), closed);
});

test("an item that went on by hand is put back to its open question before the next plan", () => {
  for (const name of Object.keys(boards)) {
    const { m, state, pending } = asked(name);
    const moved = moveItem(state, "T-1", { status: "todo" }, "human", at(4));
    assert.ok(offered(moved, m).includes("T-1"), `${name}: the engine would start it`);
    const back = settleAnswers(moved, at(5));
    assert.equal(statusOf(back), "awaiting_human", name);
    assert.deepEqual(back.pending, state.pending, "the same question");
    assert.ok(!offered(back, m).includes("T-1"), name);
    assert.equal(settleAnswers(back, at(6)), back, "once");
    const yes = settleAnswers(decide(back, pending, "approve", "human", "", at(7), m), at(8));
    assert.ok(offered(yes, m).includes("T-1"), name);
    const no = settleAnswers(decide(back, pending, "reject", "human", "", at(7), m), at(8));
    assert.equal(statusOf(no), "blocked", name);
  }
});

test("an item that is blocked or at work by another hand is no candidate, and is left there", () => {
  const { state } = asked();
  for (const status of ["blocked", "in_progress"] as const) {
    const s = moveItem(state, "T-1", { status }, "human", at(4));
    assert.equal(settleAnswers(s, at(5)), s, status);
  }
});

test("another hand is at work on the item: no word stops that run, and a lost question waits for its end", () => {
  for (const name of Object.keys(boards)) {
    const { m, state, pending } = asked(name);
    const todo = moveItem(state, "T-1", { status: "todo" }, "human", at(4));
    const busy = next(todo, m, { now: at(5), max: 1 }).state;
    assert.equal(statusOf(busy), "in_progress", name);
    const approved = settleAnswers(decide(busy, pending, "approve", "human", "", at(6), m), at(7));
    assert.deepEqual(attemptOf(approved).answer, { decision: "approve", by: "human", at: at(6) });
    assert.deepEqual([approved.items, approved.pending], [busy.items, []], name);
    const after = stops(approved, m, 8);
    assert.equal(settleAnswers(after, at(9)), after, "it may be planned again");
    const role = attemptOf(state).role;
    const wrong = decide(busy, pending, "approve", role, "", at(6), m);
    assert.equal(settleAnswers(wrong, at(7)), wrong, `${name}: asked later`);
    const again = settleAnswers(stops(wrong, m, 8), at(9));
    assert.equal(statusOf(again), "awaiting_human", name);
    assert.deepEqual(
      again.pending.map((p) => [p.id, p.item]),
      [[attemptOf(again).pending, "T-1"]],
    );
    assert.match(again.pending[0]!.question, /did not count/);
  }
});

test('a "no" given while another hand is at work holds the item when that run has ended', () => {
  for (const name of Object.keys(boards)) {
    const { m, state, pending } = asked(name);
    const byHand = (s: State, minute: number) => next(s, m, { now: at(minute), max: 1 }).state;
    const todo = moveItem(state, "T-1", { status: "todo" }, "human", at(4));
    const refused = decide(byHand(todo, 5), pending, "reject", "human", "not again", at(6), m);
    assert.equal(
      settleAnswers(refused, at(7)),
      refused,
      `${name}: it waits for the end of that run`,
    );
    // that run ended and another began before the runtime looked
    const again = byHand(stops(refused, m, 8), 9);
    assert.equal(settleAnswers(again, at(10)), again, name);
    const held = settleAnswers(stops(again, m, 11), at(12));
    assert.equal(statusOf(held), "blocked", name);
    assert.deepEqual(
      held.items["T-1"]!.blockers.map((b) => [b.reason, b.owner]),
      [["not again", "human"]],
    );
    assert.deepEqual(attemptOf(held).answer, { decision: "reject", by: "human", at: at(6) });
    assert.equal(settleAnswers(held, at(13)), held, "once");
    // a run that finished the item leaves nothing to hold
    const done = moveItem(refused, "T-1", { status: "done" }, "human", at(8));
    const over = settleAnswers(done, at(9));
    assert.deepEqual(over.items, done.items);
    assert.equal(attemptOf(over).answer!.decision, "reject");
  }
});

test("a word that does not count is named in the next question, with the reason", () => {
  const { m, state, pending } = asked();
  const first = state.pending[0]!.question;
  const askedAfter = (by: string, s = state, id = pending) =>
    settleAnswers(decide(s, id, "approve", by, "", at(4), m), at(5));
  const { actor } = attemptOf(state);
  const why: Array<[string, string]> = [
    ["alice ", '"alice" did not count: the name has a space at its start or its end'],
    [actor, `"${actor}" did not count: "${actor}" worked on "T-1"`],
    ["a\nb", '"a b" did not count: the name has a character that a reader does not see'],
    [" ", '"" did not count: nobody is named'],
  ];
  for (const [by, sentence] of why)
    assert.equal(
      askedAfter(by).pending[0]!.question,
      `${first} The answer of ${sentence}.`,
      JSON.stringify(by),
    );
  // only the last word is named, however often it is asked
  const twice = askedAfter("system", askedAfter("alice "), "p2");
  assert.equal(
    twice.pending[0]!.question,
    `${first} The answer of "system" did not count: "system" is not a person.`,
  );
});

test("the question of a closed item, or of an older attempt, stays; a word is stored and moves nothing", () => {
  const { m, state, pending } = asked();
  const closed = moveItem(state, "T-1", { status: "done" }, "human", at(4));
  // started again past the question, by a release before this rule
  const again = start(moveItem(state, "T-1", { status: "todo" }, "human", at(4)), m, "a-2", 6);
  const newer = lose(again, m, { outcome: "not-accepted" }, "a-2", 7);
  for (const s of [closed, again, newer]) {
    assert.equal(settleAnswers(s, at(8)), s, "the question stays open");
    assert.ok(s.pending.some((p) => p.id === pending));
    for (const decision of ["approve", "reject"] as const) {
      const decided = decide(s, pending, decision, "human", "no", at(9), m);
      const settled = settleAnswers(decided, at(10));
      assert.deepEqual(attemptOf(settled).answer, { decision, by: "human", at: at(9) });
      assert.deepEqual(settled.items, s.items);
      assert.deepEqual(settled.pending, []);
    }
    // only the last attempt is asked about again
    const byRole = decide(s, pending, "approve", "developer", "", at(9), m);
    assert.equal(settleAnswers(byRole, at(10)), byRole);
  }
});

test("whoever worked on the item is no person who may answer, also not by a plain decide()", () => {
  const { m, state, pending } = asked();
  for (const by of [attemptOf(state).actor, " ", "a\nb"]) {
    const again = settleAnswers(decide(state, pending, "approve", by, "", at(4), m), at(5));
    assert.equal(attemptOf(again).answer, undefined, by);
    assert.equal(statusOf(again), "awaiting_human", by);
    assert.notEqual(attemptOf(again).pending, pending, by);
  }
});

test("a rejection without a note still says why the item is blocked", () => {
  const { m, state, pending } = asked();
  const settled = settleAnswers(decide(state, pending, "reject", "human", " ", at(4), m), at(5));
  assert.equal(
    settled.items["T-1"]!.blockers[0]!.reason,
    "attempt a-1 was rejected without a reason",
  );
});

test("each lost run has its own question and its own answer", () => {
  const { m, state, pending } = asked();
  let s = settleAnswers(decide(state, pending, "approve", "human", "", at(4), m), at(5));
  s = askPerson(lose(start(s, m, "a-2", 6), m, {}, "a-2", 7), "a-2", at(7));
  const second = attemptOf(s, "a-2").pending!;
  assert.notEqual(second, pending);
  s = settleAnswers(decide(s, second, "reject", "human", "enough", at(8), m), at(9));
  assert.equal(attemptOf(s, "a-1").answer!.decision, "approve");
  assert.equal(attemptOf(s, "a-2").answer!.decision, "reject");
  assert.equal(statusOf(s), "blocked");
  assert.deepEqual(spent(s), [1400, 2, 2]);
});

test("two questions about one item are settled in one step, and both changes are kept", () => {
  const { m, state, pending } = asked();
  let s = settleAnswers(decide(state, pending, "approve", "human", "", at(4), m), at(5));
  s = askPerson(lose(start(s, m, "a-2", 6), m, {}, "a-2", 7), "a-2", at(7));
  // the first answer is taken out of the record, as if it was never settled
  const record = recordOf(s);
  const { answer: _gone, ...first } = record.attempts["a-1"]!;
  s = writeRecord(s, { ...record, attempts: { ...record.attempts, "a-1": first } });
  s = decide(s, attemptOf(s, "a-2").pending!, "reject", "human", "stop", at(8), m);
  const settled = settleAnswers(s, at(9));
  assert.equal(attemptOf(settled, "a-1").answer?.decision, "approve");
  assert.equal(attemptOf(settled, "a-2").answer?.decision, "reject");
});

test("a decision event that says neither approve nor reject is no answer", () => {
  const { m, state, pending } = asked();
  const decided = decide(state, pending, "approve", "human", "", at(4), m);
  const over = [{ payload: { id: pending, decision: "maybe" } }, { by: "" }];
  for (const change of over) {
    const events = decided.events.map((e) =>
      e.type === "pending.decided" ? { ...e, ...change } : e,
    );
    const again = settleAnswers({ ...decided, events }, at(5));
    assert.equal(statusOf(again), "awaiting_human");
    assert.match(
      again.pending[0]!.question,
      /The answer of "(human|)" did not count: (it is neither approve nor reject|nobody is named)\.$/,
    );
  }
});

test("a decision that was stored with another form of time gets the time of the settlement", () => {
  const { m, state, pending } = asked();
  const decided = decide(state, pending, "approve", "human", "", "2026-12-27", m);
  assert.equal(attemptOf(settleAnswers(decided, at(5))).answer!.at, at(5));
});

test("an unreadable record or clock changes nothing", () => {
  const { m, state, pending } = asked();
  const decided = decide(state, pending, "reject", "human", "", at(4), m);
  const broken = writeRecord(decided, { ...recordOf(decided), runId: "run-2" });
  assert.equal(settleAnswers(broken, at(5)), broken);
  assert.equal(settleAnswers(board().state, at(5)).ext, undefined);
  for (const junk of [undefined, null, "", "x", 1, {}] as never[])
    assert.equal(settleAnswers(decided, junk), decided);
});

// what D1 rests on: the request for a start grant names no item
for (const name of Object.keys(boards))
  test(`engine, ${name}: a decision without an item leaves the run alone`, () => {
    const { m, state } = board(name);
    const { state: s } = next(state, m, { now: at(1), max: 1 });
    const open = raisePending(s, { kind: "decision", question: "May it start?" }, at(2));
    assert.deepEqual(offered(open, m), name === "drive" ? [] : ["T-2"]);
    const decided = decide(open, open.pending[0]!.id, "approve", "human", "", at(3), m);
    assert.equal(decided.items["T-1"], s.items["T-1"]);
    assert.deepEqual(spent(decided), [0, 0, 0]);
  });
