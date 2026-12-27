// Charges beside `complete()` (C3-spec section 5; cases X37, X52, X57), on the real engine.
import { test } from "node:test";
import assert from "node:assert/strict";
import type { Usage } from "../common/adlc/types.ts";
import { next } from "../core/brief.ts";
import { complete } from "../core/complete.ts";
import { decide, raisePending } from "../core/gates.ts";
import { clearBlocker, raiseBlocker } from "../core/items/blockers.ts";
import { dropItem } from "../core/items/drop.ts";
import { moveItem } from "../core/items/move.ts";
import { addItem } from "../core/items/record.ts";
import { releaseItem } from "../core/items/release.ts";
import { init } from "../core/methodology.ts";
import type { Accounting, Methodology, WorkflowState } from "../core/types.ts";
import { correctAccounting } from "../interface/accounting.ts";
import { readExt } from "../interface/ext.ts";
import { openJob } from "../methodologies/drive/fixtures.ts";
import { drive } from "../methodologies/drive/index.ts";
import { scrum } from "../methodologies/scrum/index.ts";
import { issueRecordedAttempt, launchAttempt } from "./attempts.ts";
import { chargeBeside, chargeLate, lineFor, recordSeal, settleLeft } from "./charge.ts";
import {
  at,
  attemptFixture,
  D,
  foreignError,
  launchFixture,
  lostUsage,
  reservationFixture,
} from "./fixtures.ts";
import { nextSeal } from "./fence.ts";
import { settleAnswers } from "./questions.ts";
import {
  readRecord,
  writeRecord,
  type Answer,
  type Attempt,
  type IntegratedRecord,
} from "./record.ts";

type State = WorkflowState<string>;
type Method = Methodology<unknown, string>;
interface Bench {
  m: Method;
  state: State;
}
const ITEMS = ["T-1", "T-2"].map((id, i) => ({
  priority: 2 - i,
  id,
  title: `card ${id}`,
  weight: 1,
  acceptance: ["ok"],
}));
const actual = (over: object = {}): Usage => ({
  kind: "actual",
  tokensIn: 300,
  tokensOut: 200,
  durationMs: 9000,
  model: "model-x",
  provenance: { source: "host", hostId: "host-1" },
  ...over,
});

function value<T>(r: Answer<T>): T {
  if (!r.ok) throw new Error(JSON.stringify(r.refusals));
  return r.value;
}
const recordOf = (s: State): IntegratedRecord => value(readRecord(s))!;
const attemptOf = (s: State, id = "a"): Attempt => recordOf(s).attempts[id]!;
const ledgerOf = (s: State, id = "a") => recordOf(s).ledger.lines[`run-1/d-${id}/${id}`]!;
const spent = (s: State) => s.iterations[0]!.spent;
const types = (s: State, from: State) => s.events.slice(from.events.length).map((e) => e.type);
const runsOf = (s: State) =>
  readExt<{ runs?: Array<Record<string, unknown>> }>(s, "drive")?.runs ?? [];

/** T-1 in progress since second 1, its attempt `a` launched at second 2 (or still queued). */
function bench(name: "scrum" | "drive" = "scrum", launched = true): Bench {
  let m: Method;
  let s: State;
  if (name === "drive") {
    m = drive() as unknown as Method;
    const units = ITEMS.map((item, i) => ({ item, unit: { touches: [`src/${i}`] } }));
    const job = { id: "job1", goal: "g", models: { implementer: ["model-x", "model-y"] } };
    s = openJob(units, { job }) as unknown as State;
  } else {
    const typed = scrum();
    const config = {
      sprintBudget: { tokens: 100_000 },
      productGoal: "v1",
      definitionOfDone: [{ kind: "evidence", evidenceKind: "test-output" }],
      fallbackTokensPerWeight: 700,
    };
    let t = init({ methodology: typed, config, now: at(0) }).state;
    for (const item of ITEMS) t = addItem(t, item, "product-owner", at(0));
    const plan = { by: "scrum-master", now: at(0), goal: "g", items: ["T-1", "T-2"] };
    s = typed.ceremonies["plan"]!(t, plan).state as State;
    m = typed as unknown as Method;
  }
  const seq = s.events.at(-1)!.seq;
  s = next(s, m, { now: at(1), max: 1 }).state;
  const role = s.items["T-1"]!.role!;
  const attempt = attemptFixture("a", { role, workflowRevision: `seq:${seq}`, at: at(1) });
  const empty: IntegratedRecord = {
    v: 1,
    runId: "run-1",
    fence: 0,
    attempts: {},
    ledger: { lines: {} },
  };
  let record = value(issueRecordedAttempt(empty, attempt, reservationFixture("a")));
  if (launched) record = value(launchAttempt(record, launchFixture("a", { now: at(2) })));
  return { m, state: writeRecord(s, record) };
}
const release = ({ m, state }: Bench, seconds = 10) =>
  releaseItem(state, m, { item: "T-1", by: "human", reason: "stop" }, at(seconds)).state;
const cancelSprint = ({ m, state }: Bench) =>
  m.ceremonies["cancel"]!(state, { by: "product-owner", now: at(10), reason: "no" }).state;
const handOff = (
  { m, state }: Bench,
  seconds = 10,
  tokens = 50,
  over: Partial<Accounting> = {},
) => {
  const role = state.items["T-1"]!.role!;
  const handoff = { item: "T-1", role, produced: [], notes: "n", do_not: [], open_questions: [] };
  const line = {
    item: "T-1",
    role,
    model: "model-x",
    tokensIn: tokens,
    tokensOut: 0,
    durationMs: 1,
    startedAt: at(1),
    endedAt: at(seconds),
    ...over,
  };
  return complete(state, m, { ...handoff, verdict: "partial" }, line, at(seconds)).state;
};
const estimate = {
  item: "T-1",
  role: "developer",
  model: "model-x",
  tokensIn: 700,
  tokensOut: 0,
  durationMs: 8000,
  startedAt: at(2),
  endedAt: at(10),
  estimate: true,
};
/** What `nextSeal` and the host's answer make of an ended attempt. */
function seal(state: State, seconds = 30) {
  const { record, fence } = value(nextSeal(recordOf(state), "a"));
  return { fence, decision: recordSeal(writeRecord(state, record), "a", fence, at(seconds)) };
}

test("a line has the measured figures; unknown usage is the reservation and is marked (D3)", () => {
  const a = attemptFixture("a", { role: "developer" });
  const times = { startedAt: at(2), endedAt: at(10) };
  const measured = {
    ...estimate,
    tokensIn: 300,
    tokensOut: 200,
    durationMs: 9000,
    estimate: undefined,
  };
  const { estimate: _none, ...plain } = measured;
  assert.deepEqual(lineFor(a, actual(), 700, times, false), plain);
  assert.deepEqual(lineFor(a, actual(), 700, times, true), plain);
  assert.deepEqual(lineFor(a, lostUsage, 700, times, false), estimate);
  assert.equal(lineFor(a, { ...lostUsage, model: "m-2" }, 700, times, false).model, "m-2");
  assert.equal(lineFor(a, { ...lostUsage, model: "" }, 700, times, false).model, "model-x");
  // more than the reservation is charged in full
  assert.equal(lineFor(a, actual({ tokensIn: 9000 }), 700, times, false).tokensIn, 9000);
  // 0 measured tokens need the mark; the book of `drive` has no such run
  const zero = actual({ tokensIn: 0, tokensOut: 0 });
  assert.deepEqual(lineFor(a, zero, 700, times, false), {
    ...plain,
    tokensIn: 0,
    tokensOut: 0,
    estimate: true,
  });
  assert.deepEqual(lineFor(a, zero, 700, times, true), estimate);
  const back = { startedAt: at(10), endedAt: at(2) };
  assert.equal(lineFor(a, lostUsage, 700, back, false).durationMs, 0);
});

test("X37: a release by hand ends the attempt as left, charged once, and asks", () => {
  const b = bench();
  const freed = release(b);
  const s = settleLeft(freed, at(20));
  const { pending, ...a } = attemptOf(s);
  assert.equal(a.outcome, "left");
  assert.equal(a.state, "crashed");
  assert.equal(a.line, 1);
  assert.equal(a.lease, undefined);
  assert.deepEqual(s.accounting, [estimate]);
  // the turn is the one of the release
  assert.deepEqual(spent(s), { tokens: 700, turns: 1, wallclockMs: 8000 });
  assert.equal(ledgerOf(s).charged, 700);
  assert.deepEqual(
    s.pending.map((p) => [p.id, p.item, p.kind]),
    [[pending, "T-1", "decision"]],
  );
  assert.match(s.pending[0]!.question, /it may still be running/);
  assert.equal(s.items["T-1"]!.status, "awaiting_human");
  assert.deepEqual(types(s, freed), ["item.transition", "pending.raised"]);
  assert.equal(settleLeft(s, at(21)), s, "nothing is left to settle");
});

test("X37: a sprint cancel counted no turn, so the runtime counts it in the closed sprint", () => {
  const s = settleLeft(cancelSprint(bench()), at(20));
  assert.deepEqual(s.accounting, [estimate]);
  assert.deepEqual(spent(s), { tokens: 700, turns: 1, wallclockMs: 8000 });
  assert.equal(attemptOf(s).outcome, "left");
  assert.equal(s.pending.length, 1);
});

test("X37: a run stopped by a blocker or a question costs one turn, now and later", () => {
  const b = bench();
  const blocked = raiseBlocker(b.state, "T-1", "r", "human", "human", at(10));
  let s = settleLeft(blocked, at(20));
  assert.deepEqual(spent(s), { tokens: 700, turns: 1, wallclockMs: 8000 });
  s = decide(s, s.pending[0]!.id, "approve", "human", "", at(21), b.m);
  s = clearBlocker(s, "T-1", s.items["T-1"]!.blockers[0]!.id, "human", at(22), "", b.m);
  assert.equal(spent(s).turns, 1);
  assert.equal(s.events.filter((e) => e.type === "item.released").length, 1);

  const asked = raisePending(b.state, { kind: "decision", item: "T-1", question: "?" }, at(10));
  s = settleLeft(asked, at(20));
  assert.equal(s.pending.length, 2);
  for (const { id } of s.pending) s = decide(s, id, "approve", "human", "", at(21), b.m);
  assert.deepEqual(spent(s), { tokens: 700, turns: 1, wallclockMs: 8000 });
});

test("X37: a run completed by hand has its line already; only the attempt ends", () => {
  const s = settleLeft(handOff(bench()), at(20));
  assert.equal(s.accounting.length, 1);
  assert.equal(spent(s).tokens, 50);
  assert.equal(spent(s).turns, 1);
  assert.equal(attemptOf(s).line, undefined);
  assert.equal(attemptOf(s).outcome, "left");
  assert.equal(s.pending.length, 1);
});

test("X37: the next run of the item is another run, and its end is not the one of the attempt", () => {
  const b = bench();
  // back in the queue without a release, then started and completed by hand
  let s = moveItem(b.state, "T-1", { stage: "sprint", status: "todo" }, "human", at(10));
  s = next(s, b.m, { now: at(11), max: 1 }).state;
  assert.equal(s.items["T-1"]!.status, "in_progress");
  const running = settleLeft(s, at(12));
  assert.equal(attemptOf(running).outcome, "left");
  assert.deepEqual(running.accounting, [estimate]);
  assert.deepEqual(spent(running), { tokens: 700, turns: 1, wallclockMs: 8000 });
  s = settleLeft(handOff({ m: b.m, state: s }, 13), at(20));
  assert.equal(s.accounting.length, 2);
  assert.deepEqual(s.accounting[1], estimate);
  assert.equal(attemptOf(s).line, 2);
  assert.equal(spent(s).tokens, 750);
  assert.equal(spent(s).turns, 2);
});

test("X37: a later run that nobody recorded is not released in the name of the attempt", () => {
  const b = bench();
  let s = moveItem(b.state, "T-1", { stage: "sprint", status: "todo" }, "human", at(10));
  s = next(s, b.m, { now: at(11), max: 1 }).state;
  s = raiseBlocker(s, "T-1", "r", "human", "human", at(12));
  const settled = settleLeft(s, at(20));
  assert.equal(settled.events.filter((e) => e.type === "item.released").length, 0);
  assert.deepEqual(settled.accounting, [estimate]);
  assert.equal(spent(settled).turns, spent(s).turns + 1);
});

test("X37: in drive a run moved out and started again by hand is charged in the ledger only", () => {
  const b = bench("drive");
  let s = moveItem(b.state, "T-1", { stage: "ready", status: "todo" }, "human", at(10));
  s = next(s, b.m, { now: at(11), max: 1 }).state;
  assert.equal(s.items["T-1"]!.status, "in_progress");
  s = settleLeft(s, at(20));
  assert.equal(attemptOf(s).outcome, "left");
  assert.equal(ledgerOf(s).charged, 700);
  assert.deepEqual([s.accounting, s.pending], [[], []]);
  assert.equal(s.items["T-1"]!.status, "in_progress", "the other run goes on");
  assert.equal(chargeLate(s, b.m, "a", actual(), at(30)), s);
});

test("X37: in drive its own book charges the run once, however it ended", () => {
  const b = bench("drive");
  const reserved = 20_000;
  const ends: Array<[string, State]> = [
    ["release", release(b)],
    ["blocker", raiseBlocker(b.state, "T-1", "r", "human", "human", at(10))],
    ["moved", moveItem(b.state, "T-1", { stage: "ready", status: "todo" }, "human", at(10))],
  ];
  for (const [name, left] of ends) {
    let s = settleLeft(left, at(20));
    assert.equal(attemptOf(s).outcome, "left", name);
    assert.deepEqual(s.accounting, [], name);
    assert.equal(ledgerOf(s).charged, 700, name);
    // the job settles at its next step
    s = decide(s, s.pending[0]!.id, "approve", "human", "", at(21), b.m);
    assert.equal(spent(s).tokens, reserved, name);
    assert.equal(spent(s).turns, 1, name);
    assert.equal(runsOf(s).length, 1, name);
  }
});

test("X52: a queued attempt that left is only released; a closed item asks nobody", () => {
  const queued = settleLeft(release(bench("scrum", false)), at(20));
  assert.equal(attemptOf(queued).outcome, "left");
  assert.equal(attemptOf(queued).state, "cancelled");
  assert.equal(ledgerOf(queued).status, "released");
  assert.deepEqual(queued.accounting, []);
  assert.deepEqual(queued.pending, []);
  assert.equal(spent(queued).tokens, 0);

  const b = bench();
  const input = { item: "T-1", by: "product-owner", reason: "gone" };
  const dropped = settleLeft(dropItem(release(b), b.m, input, at(11)).state, at(20));
  assert.equal(dropped.items["T-1"]!.status, "dropped");
  assert.equal(attemptOf(dropped).outcome, "left");
  assert.deepEqual(dropped.pending, []);
  assert.deepEqual(spent(dropped), { tokens: 700, turns: 1, wallclockMs: 8000 });

  // `drive` books a drop that no function of the engine released by the move itself
  const d = bench("drive");
  const gone = moveItem(d.state, "T-1", { status: "dropped" }, "human", at(10));
  assert.deepEqual(types(settleLeft(gone, at(20)), gone), []);
});

test("another hand has started the item again: ours has left and is charged, and is asked about later", () => {
  for (const name of ["scrum", "drive"] as const) {
    const b = bench(name);
    const freed = moveItem(release(b), "T-2", { status: "blocked" }, "human", at(11));
    const busy = next(freed, b.m, { now: at(12), max: 1 }).state;
    assert.equal(busy.items["T-1"]!.status, "in_progress", name);
    const s = settleLeft(busy, at(20));
    assert.deepEqual([s.items, s.pending], [busy.items, []], `${name}: that run goes on`);
    assert.deepEqual([attemptOf(s).outcome, attemptOf(s).pending], ["left", undefined], name);
    assert.equal(ledgerOf(s).charged, 700, name);
    assert.equal(settleAnswers(s, at(21)), s, `${name}: not yet`);
    const over = releaseItem(s, b.m, { item: "T-1", by: "human", reason: "r" }, at(22)).state;
    const asked = settleAnswers(over, at(23));
    assert.equal(asked.items["T-1"]!.status, "awaiting_human", name);
    assert.deepEqual(
      asked.pending.map((p) => [p.id, p.item]),
      [[attemptOf(asked).pending, "T-1"]],
    );
    assert.match(asked.pending[0]!.question, /^Attempt a .* lost its item/);
    assert.equal(settleAnswers(asked, at(24)), asked, "once");
    // nothing is asked about a closed item, or about a run that never started
    const done = moveItem(s, "T-1", { status: "done" }, "human", at(22));
    assert.equal(settleAnswers(done, at(23)), done, name);
  }
  const queued = settleLeft(release(bench("scrum", false)), at(20));
  assert.equal(settleAnswers(queued, at(21)), queued);
});

test("settleLeft leaves alone what did not leave, and what it cannot read", () => {
  const { state } = bench();
  assert.equal(settleLeft(state, at(20)), state);
  const freed = release(bench());
  assert.equal(settleLeft(freed, "soon"), freed);
  const broken = { ...freed, ext: { integrated: { v: 2 } } } as State;
  assert.equal(settleLeft(broken, at(20)), broken);
  const none = { ...freed, ext: {} } as State;
  assert.equal(settleLeft(none, at(20)), none);
  // a verify attempt never was in the run of the item
  const record = recordOf(freed);
  const verify = { ...record.attempts["a"]!, purpose: "verify" as const };
  const checking = writeRecord(freed, { ...record, attempts: { a: verify } });
  assert.equal(settleLeft(checking, at(20)), checking);
});

test("settleLeft keeps the receipt that told the end, for the named attempt only", () => {
  const freed = release(bench());
  const seen = settleLeft(freed, at(20), { attemptId: "a", receipt: D });
  assert.equal(attemptOf(seen).receipt, D);
  assert.doesNotMatch(seen.pending[0]!.question, /may still be running/);
  const other = settleLeft(freed, at(20), { attemptId: "b", receipt: D });
  assert.equal(attemptOf(other).receipt, undefined);
  const queued = release(bench("scrum", false));
  const idle = settleLeft(queued, at(20), { attemptId: "a", receipt: D });
  assert.equal(attemptOf(idle).receipt, undefined);
});

test("a second line for an attempt is not added; without its record the charge throws", () => {
  const s = settleLeft(release(bench()), at(20));
  assert.equal(chargeBeside(s, "a", s.accounting[0]!, true), s);
  assert.throws(() => chargeBeside(s, "b", s.accounting[0]!, true), /no valid record/);
  assert.throws(() => chargeBeside({ ...s, ext: {} }, "a", s.accounting[0]!, true), /no valid/);
});

test("a charge goes to the iteration that carried the item at the end of the run", () => {
  const s = settleLeft(release(bench()), at(20));
  const { line: _line, ...bare } = attemptOf(s);
  const record = recordOf(s);
  const open = writeRecord({ ...s, accounting: [] }, { ...record, attempts: { a: bare } });
  const [it] = open.iterations;
  const add = (over: object, endedAt = at(10)) => {
    const { iteration: _i, ...item } = open.items["T-1"]!;
    const state = {
      ...open,
      items: { ...open.items, "T-1": item },
      iterations: [{ ...it!, spent: { tokens: 0, turns: 0, wallclockMs: 0 }, ...over }],
    };
    return spent(chargeBeside(state, "a", { ...estimate, endedAt }, true)).tokens;
  };
  assert.equal(add({}), 700);
  assert.equal(add({ committed: ["T-2"] }), 0);
  // an item pulled into the iteration later is carried by it too
  const pulled = { ...open, iterations: [{ ...it!, committed: [] }] };
  assert.equal(spent(chargeBeside(pulled, "a", estimate, true)).turns, it!.spent.turns + 1);
  assert.equal(add({ endedAt: at(9) }), 0);
  assert.equal(add({ endedAt: at(10) }), 700);
  assert.equal(add({ startedAt: at(11) }), 0);
});

test("X57: a seal after the end takes the charge back, once; the turn stays", () => {
  const lost = settleLeft(cancelSprint(bench()), at(20));
  const { fence, decision } = seal(lost);
  const s = decision.state!;
  assert.deepEqual(decision.answer, { ok: true, value: attemptOf(s) });
  assert.equal(attemptOf(s).sealed, true);
  assert.deepEqual(s.accounting, [{ ...estimate, tokensIn: 0, durationMs: 0 }]);
  assert.deepEqual(spent(s), { tokens: 0, turns: 1, wallclockMs: 0 });
  const { usage, ...held } = ledgerOf(s);
  assert.equal(usage, undefined);
  assert.equal(held.status, "released");
  assert.equal(held.charged, 0);
  assert.deepEqual(types(s, lost), ["accounting.corrected"]);
  const figures = { tokensOut: 0, model: "model-x" };
  assert.deepEqual(s.events.at(-1)!.payload, {
    item: "T-1",
    line: 1,
    iteration: s.iterations[0]!.id,
    before: { ...figures, tokensIn: 700, durationMs: 8000 },
    after: { ...figures, tokensIn: 0, durationMs: 0 },
    delta: { tokens: -700, durationMs: -8000 },
  });
  const again = recordSeal(s, "a", fence, at(31));
  assert.equal(again.state, undefined);
  assert.equal(again.answer.ok, false);
  // usage that comes after the seal is of a run that never was
  assert.equal(chargeLate(s, bench().m, "a", actual(), at(32)), s);
});

test("X57: in drive the charge stays", () => {
  const lost = settleLeft(release(bench("drive")), at(20));
  const s = seal(lost).decision.state!;
  assert.equal(attemptOf(s).sealed, true);
  assert.equal(ledgerOf(s).charged, 700);
  assert.deepEqual(s.events, lost.events);
  assert.equal(chargeLate(s, bench("drive").m, "a", actual(), at(32)), s);
});

test("a seal is recorded for the last try only, and for an attempt nobody saw end", () => {
  const codes = (d: ReturnType<typeof recordSeal>) => {
    assert.equal(d.state, undefined);
    return d.answer.ok ? [] : d.answer.refusals.map((r) => `${r.code} ${r.path}`);
  };
  const running = bench().state;
  assert.deepEqual(codes(recordSeal(running, "a", 1, at(30))), [
    "unsupported-transition /attemptId",
  ]);
  const lost = settleLeft(release(bench()), at(20));
  assert.deepEqual(codes(recordSeal(lost, "b", 1, at(30))), ["unknown-attempt /attemptId"]);
  const none = { ...lost, ext: {} } as State;
  assert.deepEqual(codes(recordSeal(none, "a", 1, at(30))), ["unknown-attempt /attemptId"]);
  const broken = { ...lost, ext: { integrated: 1 } } as State;
  assert.deepEqual(codes(recordSeal(broken, "a", 1, at(30))), ["invalid-record /ext/integrated"]);
  const { record, fence } = value(nextSeal(recordOf(lost), "a"));
  const asked = writeRecord(lost, record);
  for (const wrong of [fence - 1, fence + 1, undefined as never])
    assert.deepEqual(codes(recordSeal(asked, "a", wrong, at(30))), ["stale-lease /fence"]);
  assert.deepEqual(codes(recordSeal(asked, "a", fence, "now")), ["invalid-shape /now"]);
  // a receipt that came between shows that it ran
  const late = { ...record, attempts: { a: { ...record.attempts["a"]!, late: D } } };
  assert.deepEqual(codes(recordSeal(writeRecord(lost, late), "a", fence, at(30))), [
    "unsupported-transition /attemptId",
  ]);
});

test("a person's correction of the line is not undone by a seal or by late usage", () => {
  const left = settleLeft(release(bench()), at(20));
  const mine = correctAccounting(left, "T-1", { tokensIn: 123 }, "human", at(21), 1);
  const sealed = seal(mine).decision.state!;
  assert.deepEqual(sealed.accounting, mine.accounting);
  assert.deepEqual(spent(sealed), spent(mine));
  const late = chargeLate(mine, bench().m, "a", actual(), at(22));
  assert.deepEqual(late.accounting, mine.accounting);
  assert.equal(ledgerOf(late).charged, 500);
  const gone = { ...left, accounting: [] };
  assert.deepEqual(chargeLate(gone, bench().m, "a", actual(), at(22)).accounting, []);
});

test("late usage replaces the estimate once and adds nothing", () => {
  const { m } = bench();
  const left = settleLeft(cancelSprint(bench()), at(20));
  const s = chargeLate(left, m, "a", actual(), at(30));
  const { estimate: _mark, ...line } = estimate;
  assert.deepEqual(s.accounting, [{ ...line, tokensIn: 300, tokensOut: 200, durationMs: 9000 }]);
  assert.deepEqual(spent(s), { tokens: 500, turns: 1, wallclockMs: 9000 });
  assert.deepEqual(ledgerOf(s), {
    ...ledgerOf(left),
    charged: 500,
    usage: actual(),
    at: at(30),
  });
  assert.deepEqual(types(s, left), ["accounting.corrected"]);
  assert.equal(chargeLate(s, m, "a", actual({ tokensIn: 1 }), at(31)), s, "only the first");
  // the item does not move
  assert.deepEqual(s.items, left.items);
});

test("late usage that says nothing keeps the estimate; measured 0 and an overrun count", () => {
  const { m } = bench();
  const left = settleLeft(release(bench()), at(20));
  assert.equal(chargeLate(left, m, "a", lostUsage, at(30)), left);
  const guess = { ...actual(), kind: "estimated", basis: "b" } as Usage;
  assert.equal(chargeLate(left, m, "a", guess, at(30)), left);
  const zero = chargeLate(left, m, "a", actual({ tokensIn: 0, tokensOut: 0 }), at(30));
  assert.deepEqual(zero.accounting, [{ ...estimate, tokensIn: 0, durationMs: 9000 }]);
  assert.deepEqual(spent(zero), { tokens: 0, turns: 1, wallclockMs: 9000 });
  assert.equal(ledgerOf(zero).charged, 0);
  assert.equal(ledgerOf(zero).status, "reconciled");
  const over = chargeLate(left, m, "a", actual({ tokensIn: 5000 }), at(30));
  assert.equal(spent(over).tokens, 5200);
  // figures the engine does not take leave everything as it was
  assert.equal(chargeLate(left, m, "a", actual({ model: "" }), at(30)), left);
  // a line of that number is there, but the attempt ended in another way
  const record = recordOf(left);
  const cancelled = { ...record.attempts["a"]!, state: "cancelled", outcome: "cancelled" };
  const other = writeRecord(left, { ...record, attempts: { a: cancelled as Attempt } });
  assert.equal(chargeLate(other, m, "a", actual(), at(30)), other);
});

test("a broken hook of the operator is not taken for a refusal of the figures", () => {
  const left = settleLeft(release(bench("drive")), at(20));
  let calls = 0;
  const broken = () => {
    calls++;
    throw new RangeError("hook");
  };
  const m = { ...bench("drive").m, ceremonies: { usage: broken } } as unknown as Method;
  assert.throws(() => chargeLate(left, m, "a", actual(), at(30)), /hook/);
  assert.equal(calls, 1);
});

test("X37: runs before the attempt and runs of other items do not tell how this one ended", () => {
  const b = bench();
  let s: State = release({ m: b.m, state: { ...b.state, ext: {} } });
  s = next(s, b.m, { now: at(11), max: 2 }).state;
  assert.equal(s.items["T-2"]!.status, "in_progress");
  const seq = s.events.findIndex((e) => e.type === "item.released") + 1;
  const attempt = attemptFixture("a", {
    role: "developer",
    workflowRevision: `seq:${seq}`,
    run: 2,
    at: at(11),
  });
  const empty = { v: 1 as const, runId: "run-1", fence: 0, attempts: {}, ledger: { lines: {} } };
  const issued = value(issueRecordedAttempt(empty, attempt, reservationFixture("a")));
  s = writeRecord(s, value(launchAttempt(issued, launchFixture("a", { now: at(12) }))));
  s = releaseItem(s, b.m, { item: "T-2", by: "human", reason: "r" }, at(13)).state;
  const before = spent(s).turns;
  s = settleLeft(cancelSprint({ m: b.m, state: s }), at(20));
  assert.equal(attemptOf(s).line, 1);
  assert.equal(spent(s).turns, before + 1);
});

test("in drive measured 0 late tokens change nothing, also after a person's correction", () => {
  const b = bench("drive");
  const left = settleLeft(release(b), at(20));
  const settled = decide(left, left.pending[0]!.id, "approve", "human", "", at(25), b.m);
  const figures = { tokensIn: 9, tokensOut: 0, durationMs: 1, model: "model-x" };
  const mine = b.m.ceremonies["usage"]!(settled, {
    by: "planner",
    now: at(26),
    run: "T-1#1",
    ...figures,
  }).state;
  const record = recordOf(mine);
  const s = writeRecord(mine, {
    ...record,
    attempts: { a: { ...record.attempts["a"]!, line: 1 } },
  });
  assert.equal(chargeLate(s, b.m, "a", actual({ tokensIn: 0, tokensOut: 0 }), at(30)), s);
  const late = chargeLate(s, b.m, "a", actual(), at(30));
  assert.deepEqual(late.accounting, mine.accounting, "the person's figures stay");
  assert.equal(ledgerOf(late).charged, 500);
});

test("late usage goes through the book of drive, also before it has settled the exit", () => {
  const b = bench("drive");
  const left = settleLeft(release(b), at(20));
  assert.deepEqual(runsOf(left), [], "the exit is not settled yet");
  const early = chargeLate(left, b.m, "a", actual(), at(30));
  const settled = decide(left, left.pending[0]!.id, "approve", "human", "", at(25), b.m);
  assert.equal(runsOf(settled).length, 1);
  const later = chargeLate(settled, b.m, "a", actual(), at(30));
  for (const s of [early, later]) {
    assert.equal(spent(s).tokens, 500);
    assert.equal(spent(s).turns, 1);
    assert.equal(s.accounting.length, 1);
    assert.equal(ledgerOf(s).charged, 500);
    assert.equal(chargeLate(s, b.m, "a", actual({ tokensIn: 9 }), at(31)), s);
  }
  const zero = actual({ tokensIn: 0, tokensOut: 0 });
  assert.equal(chargeLate(left, b.m, "a", zero, at(30)), left);
  // a model the job does not allow is booked as the one that was asked for
  const throwing = (hook: (model: string) => void): Method => ({
    ...b.m,
    ceremonies: {
      ...b.m.ceremonies,
      usage: (s, input) => {
        hook((input as unknown as { model: string }).model);
        return b.m.ceremonies["usage"]!(s, input);
      },
    },
  });
  // the same refusal by another copy of the package
  const foreign = throwing((model) => {
    if (model === "model-z") throw foreignError("accounting-invalid", "no such model");
  });
  for (const m of [b.m, foreign]) {
    const strange = chargeLate(left, m, "a", actual({ model: "model-z" }), at(30));
    assert.equal(strange.accounting[0]!.model, "model-x");
    assert.equal(spent(strange).tokens, 500);
  }
  const closed = throwing(() => {
    throw foreignError("rule-violation", "the job is closed");
  });
  assert.equal(chargeLate(left, closed, "a", actual(), at(30)), left);
});

test("late usage in drive never lands on the run of somebody else", () => {
  const b = bench("drive");
  // completed by hand: the book has a line with other figures
  const done = settleLeft(handOff(b), at(20));
  assert.equal(chargeLate(done, b.m, "a", actual(), at(30)), done);
  // and a second run by hand, whose exit is the next one to be settled
  let s = decide(done, done.pending[0]!.id, "approve", "human", "", at(21), b.m);
  s = next(s, b.m, { now: at(22), max: 1 }).state;
  assert.equal(s.items["T-1"]!.status, "in_progress");
  s = release({ m: b.m, state: s }, 23);
  assert.equal(chargeLate(s, b.m, "a", actual(), at(30)), s);
});

test("the closed job of drive takes no late usage", () => {
  const b = bench("drive");
  const left = settleLeft(release(b), at(20));
  const iterations = left.iterations.map((it) => ({ ...it, endedAt: at(21) }));
  const closed = { ...left, iterations };
  assert.equal(chargeLate(closed, b.m, "a", actual(), at(30)), closed);
});
