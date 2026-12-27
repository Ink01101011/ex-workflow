// The word of a person (C3-spec section 6 and D10): grants, gates, runs that ended and other questions,
// each through the same door. The gate after fresh evidence is in verify.test.ts (X45).
import { test } from "node:test";
import assert from "node:assert/strict";
import type { Checked } from "../common/adlc/types.ts";
import { WorkflowError } from "../core/errors.ts";
import { raisePending } from "../core/gates.ts";
import { moveItem } from "../core/items/move.ts";
import { addItem, editItem } from "../core/items/record.ts";
import { init } from "../core/methodology.ts";
import { next } from "../core/brief.ts";
import type { Methodology, WorkflowState } from "../core/types.ts";
import { AUTHORIZATION_KEY, authorizationsOf } from "../interface/authorization-current.ts";
import { EVIDENCE_KEY, recordDispatch, recordSubject } from "../interface/evidence-state.ts";
import { kanban } from "../methodologies/kanban/index.ts";
import { answerPending, decideAnswer, personProblems, type PersonAnswer } from "./answer.ts";
import { dispatchReady } from "./dispatch.ts";
import { requestEffect } from "./effect.ts";
import { fakeHost, memoryStore, type MemoryStore } from "./fake-host.ts";
import { at, D, foreignError, optionsFixture } from "./fixtures.ts";
import type { IntegratedOptions } from "./options.ts";
import type { HostPorts, StateStorePort } from "./ports.ts";
import { askPerson } from "./questions.ts";
import { readRecord, writeRecord, type Answer, type Attempt } from "./record.ts";
import { updateState } from "./update.ts";

type State = WorkflowState<string>;
type Method = Methodology<unknown, string>;
const SRM = "service-request-manager";
const rule = { issuer: "human" as const, use: "once" as const, maxTtlMs: 3_600_000 };
const optionsWith = (over: Partial<IntegratedOptions> = {}) =>
  optionsFixture({ policy: { actions: { "run.start": rule, "git.push": rule } }, ...over });
const plain = optionsWith();
const granted = optionsWith({ startGrant: () => ({ action: "run.start", resource: "repo:o/r" }) });

const value = <T>(r: Answer<T>): T => {
  if (!r.ok) throw new Error(JSON.stringify(r.refusals));
  return r.value;
};
const checked = <T>(r: Checked<T>): T => {
  if (!r.ok) throw new Error(JSON.stringify(r.rejections));
  return r.value;
};
const codes = (r: Answer<unknown>) =>
  r.ok ? ["ok"] : r.refusals.map((x) => `${x.code} ${x.path}`);
const said = (r: Answer<unknown>) => (r.ok ? "" : r.refusals.map((x) => x.message).join());
const attempts = (s: State): Attempt[] => Object.values(value(readRecord(s))!.attempts);
const grants = (s: State) => checked(authorizationsOf(s)).map((r) => r.status);
const decided = (s: State) => s.events.filter((e) => e.type === "pending.decided").length;
const load = async (store: StateStorePort) => (await store.load()).state;

function board(): State {
  const m = kanban() as unknown as Method;
  let s = init({ methodology: m, config: {}, now: at(0) }).state;
  for (const id of ["T-1", "T-2"]) s = addItem(s, { id, title: id, acceptance: ["A"] }, SRM, at(0));
  return m.ceremonies["replenishment"]!(s, { by: SRM, now: at(0), items: ["T-1"] }).state;
}
interface Bench {
  store: MemoryStore;
  ports: HostPorts;
  options: IntegratedOptions;
  h: ReturnType<typeof fakeHost>;
}
function bench(state: State, options = plain): Bench {
  const store = memoryStore(state);
  const h = fakeHost({ now: at(1) });
  return { store, h, ports: { ...h, store }, options };
}
/** T-1 is dispatched and waits for the word of a person about its start. */
async function asksToStart(): Promise<Bench> {
  const b = bench(board(), granted);
  value(await dispatchReady(b.ports, granted, "h-1", 1));
  assert.deepEqual(grants(await load(b.store)), ["requested"]);
  b.h.clock.advance(1000);
  return b;
}
/** T-1 runs, and its run waits for the word of a person about an effect. */
async function asksForEffect(): Promise<Bench> {
  const b = bench(board());
  b.h.script("T-1", "hang");
  value(await dispatchReady(b.ports, plain, "h-1", 1));
  const { attemptId } = attempts(await load(b.store))[0]!.ref;
  const ask = { attemptId, action: "git.push", resource: "git:o/r#main", by: "host" };
  value(await requestEffect(b.ports, plain, ask));
  b.h.clock.advance(1000);
  return b;
}
const set = (b: Bench, state: State) =>
  updateState(b.store, () => ({ state, answer: { ok: true, value: undefined } }));
const word = (over: Partial<PersonAnswer> = {}): PersonAnswer => ({
  pendingId: "p1",
  decision: "approve",
  by: "human",
  note: "",
  ...over,
});
const until = { expiresAt: at(900) };
const say = (b: Bench, over: Partial<PersonAnswer> = {}) =>
  answerPending(b.ports, b.options, word(over));
/** The answer is refused so, and nothing is written. */
async function refuses(b: Bench, over: object, expected: string): Promise<void> {
  const { writes } = b.store;
  const answer = await say(b, over);
  assert.deepEqual([codes(answer)[0], b.store.writes], [expected, writes]);
}
const { sha256 } = fakeHost().digest;
const at20 = (s: State, over: Partial<PersonAnswer> = {}, options = plain, now = at(20)) =>
  decideAnswer(s, word(over), { options, now, sha256 });

// ---- grants

test("an approved start grant is issued under the name of the person, and the run starts", async () => {
  const b = await asksToStart();
  const { grantId } = value(await say(b, { ...until, by: "human", actor: "Ann", note: "go" }));
  const s = await load(b.store);
  assert.equal(grantId, attempts(s)[0]!.startGrant);
  assert.deepEqual([grants(s), s.pending], [["issued"], []]);
  assert.match(JSON.stringify(s.events.concat(s.ext as never)), /"Ann"/);
  assert.equal(value(await dispatchReady(b.ports, granted, "h-1", 1)).orders.length, 1);
});

test("a rejected start ends the attempt and blocks the item in the same write", async () => {
  const b = await asksToStart();
  const { writes } = b.store;
  value(await say(b, { decision: "reject", note: "not now" }));
  assert.equal(b.store.writes, writes + 1);
  const s = await load(b.store);
  const item = s.items["T-1"]!;
  assert.deepEqual([attempts(s)[0]!.outcome, item.status], ["denied", "blocked"]);
  assert.equal(item.blockers[0]!.reason, "not now");
  assert.equal(s.accounting.length, 0);
  assert.deepEqual(next(s, kanban() as unknown as Method, { now: at(9) }).briefs, []);
});

test("an effect: approved it is issued; rejected the run goes on and nothing is blocked", async () => {
  const yes = await asksForEffect();
  value(await say(yes, until));
  assert.deepEqual(grants(await load(yes.store)), ["issued"]);
  const no = await asksForEffect();
  value(await say(no, { decision: "reject" }));
  const s = await load(no.store);
  assert.deepEqual(grants(s), ["rejected"]);
  assert.deepEqual([attempts(s)[0]!.state, s.items["T-1"]!.status], ["running", "in_progress"]);
  assert.deepEqual(s.items["T-1"]!.blockers, []);
});

test("an approval needs an end, and one in the range of the policy", async () => {
  const b = await asksToStart();
  assert.equal((await say(b)).ok, false);
  assert.equal((await say(b, { expiresAt: at(1) })).ok, false);
  assert.equal((await say(b, { expiresAt: at(9999) })).ok, false);
  assert.deepEqual(grants(await load(b.store)), ["requested"]);
});

test("an answer about a changed spec is refused, approve and reject", async () => {
  const b = await asksToStart();
  const s = await load(b.store);
  await set(b, editItem(s, "T-1", { acceptance: ["B"] }, SRM, at(2)));
  for (const decision of ["approve", "reject"] as const) {
    const { writes } = b.store;
    assert.equal((await say(b, { ...until, decision })).ok, false);
    assert.equal(b.store.writes, writes);
  }
});

test("an attempt that is to stop gets no grant, and its question can be rejected", async () => {
  const b = await asksForEffect();
  const s = await load(b.store);
  const record = value(readRecord(s))!;
  const [a] = attempts(s);
  const cancel = { by: "human", reason: "stop", at: at(2) };
  const stopping = { ...record.attempts, [a!.ref.attemptId]: { ...a!, cancel } };
  await set(b, writeRecord(s, { ...record, attempts: stopping }));
  await refuses(b, until, "grant-denied /attempt/cancel");
  value(await say(b, { decision: "reject" }));
  assert.deepEqual(grants(await load(b.store)), ["rejected"]);
});

test("a grant whose attempt is not stored is refused, never answered as a plain question", async () => {
  const b = await asksForEffect();
  const s = await load(b.store);
  const record = value(readRecord(s))!;
  await set(b, writeRecord(s, { ...record, attempts: {}, ledger: { lines: {} } }));
  await refuses(b, until, "unknown-attempt /pendingId");
  const { integrated: _i, ...ext } = s.ext as Record<string, unknown>;
  await set(b, { ...s, ext } as State);
  await refuses(b, until, "unknown-attempt /pendingId");
});

// ---- who

test("no role, engine or worker answers, for each kind of question", async () => {
  const start = await asksToStart();
  const effect = await asksForEffect();
  const worked = await load(effect.store);
  const about = (kind: "gate" | "decision", item?: string) =>
    bench(raisePending(worked, { kind, question: "?", ...(item ? { item } : {}) }, at(3)));
  const benches: Array<[string, Bench, string]> = [
    ["start", start, "p1"],
    ["effect", effect, "p1"],
    ["gate", about("gate", "T-1"), "p2"],
    ["item", about("decision", "T-1"), "p2"],
    ["job", about("decision"), "p2"],
  ];
  for (const [name, b, pendingId] of benches) {
    for (const by of [SRM, "system", "agent-7"])
      await refuses(b, { ...until, pendingId, by }, "actor-conflict /by");
    for (const actor of [SRM, "system", "agent-7"])
      await refuses(b, { ...until, pendingId, actor }, "actor-conflict /actor");
    assert.equal(decided(await load(b.store)), 0, name);
  }
  // who worked on another item only is a person for this one
  const other = bench(
    raisePending(worked, { kind: "decision", item: "T-2", question: "?" }, at(3)),
  );
  assert.deepEqual(codes(await say(other, { pendingId: "p2", actor: "agent-7" })), ["ok"]);
});

test("whoever the evidence book names as sent or as deliverer worked on the item too", () => {
  let s = board();
  const sent = { worker: { actor: "sent-1", role: SRM } };
  const attempt = { runId: "r", dispatchId: "d", itemId: "T-1", attemptId: "a" };
  s = checked(recordDispatch(s, { attempt, ...sent }, at(1)));
  const subject = {
    item: "T-1",
    commit: "1".repeat(40),
    artifactDigest: D,
    stage: "delivered" as const,
    hostId: "host-1",
    by: { actor: "gave-1", role: SRM },
  };
  s = checked(recordSubject(s, subject, ["host-1"], at(1)));
  for (const by of ["sent-1", "gave-1"]) {
    assert.deepEqual(
      personProblems(s, { by }, "T-1").map((r) => r.path),
      ["/by"],
    );
    assert.deepEqual(
      personProblems(s, { by }, undefined).map((r) => r.path),
      ["/by"],
    );
    assert.deepEqual(personProblems(s, { by }, "T-2"), []);
  }
  const broken = { ...s, ext: { ...s.ext, [EVIDENCE_KEY]: { version: 9 } } } as State;
  assert.ok(personProblems(broken, { by: "human" }, "T-1").length);
  const unread = { ...s, ext: { ...s.ext, integrated: { v: 2 } } } as State;
  assert.ok(personProblems(unread, { by: "human" }, "T-1").length);
});

test("the stored attempts count too, and for a grant those of its item", async () => {
  const b = await asksForEffect();
  const s = await load(b.store);
  const record = value(readRecord(s))!;
  const [a] = attempts(s);
  const attempt = { ...a!, actor: "moved-1" };
  const moved = writeRecord(s, { ...record, attempts: { [a!.ref.attemptId]: attempt } });
  assert.equal(personProblems(moved, { by: "moved-1" }, "T-1").length, 1);
  // a worker of T-2 is a person for the grant of T-1, so the policy is asked about the name
  const ref = { runId: "r", dispatchId: "d", itemId: "T-2", attemptId: "b" };
  const worker = { actor: "other-1", role: SRM };
  await set(b, checked(recordDispatch(s, { attempt: ref, worker }, at(2))));
  assert.deepEqual(codes(await say(b, { ...until, actor: "other-1" })), ["ok"]);
});

test("without the texts of the present there is no answer about a grant", async () => {
  const s = await load((await asksForEffect()).store);
  const input = { options: plain, now: at(3), sha256: () => "short" };
  const d = decideAnswer(s, word(until), input);
  assert.deepEqual([codes(d.answer), d.state], [["grant-denied /current"], undefined]);
});

// ---- other questions

const waiting = (kind: "gate" | "decision" = "decision", over: object = {}): State =>
  raisePending(board(), { kind, item: "T-1", question: "?", ...over }, at(2));

test("a rejected question blocks its item in the same write: it is never a candidate", async () => {
  const b = bench(waiting());
  const { writes } = b.store;
  value(await say(b, { decision: "reject", note: " no \n" }));
  assert.equal(b.store.writes, writes + 1);
  const { status, blockers } = (await load(b.store)).items["T-1"]!;
  assert.deepEqual(
    [status, blockers.map((x) => [x.reason, x.owner])],
    ["blocked", [["no", "human"]]],
  );
  const silent = at20(waiting(), { decision: "reject", note: " " }).state!;
  assert.equal(
    silent.items["T-1"]!.blockers[0]!.reason,
    'question "p1" was rejected without a reason',
  );
  // an older blocker does not stand for this answer
  const held = moveItem(waiting(), "T-1", { status: "blocked" }, SRM, at(3));
  assert.equal(at20(held, { decision: "reject" }).state!.items["T-1"]!.blockers.length, 1);
  // approved it goes back to its queue; a question without an item has nothing to block
  const go = at20(waiting(), { note: "yes" }).state!;
  assert.deepEqual([go.items["T-1"]!.status, go.items["T-1"]!.blockers], ["todo", []]);
  const free = raisePending(board(), { kind: "decision", question: "?" }, at(2));
  assert.deepEqual(at20(free, { decision: "reject" }).state!.items, free.items);
});

test("a gate takes the word of human only, also a gate that no stage has", () => {
  for (const s of [waiting("gate"), waiting("gate", { gate: "gone" })]) {
    const d = at20(s, { by: "Ann" });
    assert.deepEqual([codes(d.answer), d.state], [["engine-refused /by"], undefined]);
    const no = at20(s, { decision: "reject", note: "bad" }).state!;
    // the engine raised the one blocker of a gate
    assert.equal(no.items["T-1"]!.blockers.length, 1);
    assert.equal(no.events.filter((e) => e.type === "gate.failed").length, 1);
  }
});

test("an answer to a question whose item went on closes it and moves nothing; no gate is passed so", () => {
  const status = (s: State, to: "todo" | "blocked" | "done") =>
    moveItem(s, "T-1", { status: to }, SRM, at(3));
  const unmoved = (s: State, over: Partial<PersonAnswer>) => {
    const d = at20(s, over);
    assert.deepEqual(codes(d.answer), ["ok"]);
    assert.deepEqual([d.state!.items, d.state!.pending], [s.items, []]);
  };
  const [plainly, gate] = [waiting(), waiting("gate")];
  for (const left of [
    status(plainly, "todo"),
    status(plainly, "done"),
    status(status(plainly, "todo"), "blocked"),
  ])
    for (const decision of ["approve", "reject"] as const) unmoved(left, { decision });
  const past = status(gate, "todo");
  const pass = at20(past);
  assert.deepEqual(
    [codes(pass.answer), pass.state],
    [["unsupported-transition /pendingId"], undefined],
  );
  assert.match(said(pass.answer), /went on without it; reject closes the question/);
  unmoved(past, { decision: "reject" });
  const noItem = { ...waiting(), items: {} };
  assert.deepEqual(codes(at20(noItem).answer), ["unsupported-transition /pendingId"]);
});

/** The run of T-1 ended, nobody knows how, and a person is asked. */
async function lost(): Promise<State> {
  const b = bench(board());
  b.h.script("T-1", "hang");
  value(await dispatchReady(b.ports, plain, "h-1", 1));
  const s = await load(b.store);
  const record = value(readRecord(s))!;
  const [a] = attempts(s);
  const { lease: _l, ...rest } = a!;
  const usage = {
    kind: "unknown" as const,
    reason: "lost",
    provenance: { source: "host" as const, hostId: "host-1" },
  };
  const [[key, line]] = Object.entries(record.ledger.lines) as [[string, object]];
  const done = { status: "reconciled" as const, charged: 700, usage };
  const ended = writeRecord(moveItem(s, "T-1", { status: "todo" }, "system", at(3)), {
    ...record,
    attempts: {
      [a!.ref.attemptId]: { ...rest, state: "crashed", outcome: "unknown", why: "was lost" },
    },
    ledger: { lines: { [key]: { ...line, ...done } as never } },
  });
  return askPerson(ended, a!.ref.attemptId, at(4));
}

test("the answer about an ended attempt is stored with it, and a rejection blocks once", async () => {
  const s = await lost();
  const yes = at20(s, { note: "again" }).state!;
  assert.deepEqual(attempts(yes)[0]!.answer, { decision: "approve", by: "human", at: at(20) });
  assert.equal(yes.items["T-1"]!.status, "todo");
  const no = at20(s, { decision: "reject", note: "enough" }).state!;
  assert.equal(attempts(no)[0]!.answer!.decision, "reject");
  assert.deepEqual(
    no.items["T-1"]!.blockers.map((x) => x.reason),
    ["enough"],
  );
  assert.equal(no.items["T-1"]!.status, "blocked");
});

test("another question about an item with an ended attempt is a plain one, for any person", async () => {
  const s = at20(await lost()).state!;
  const asked = raisePending(s, { kind: "decision", item: "T-1", question: "?" }, at(21));
  const d = at20(
    asked,
    { pendingId: "p2", decision: "reject", by: "Ann", note: "no" },
    plain,
    at(22),
  );
  assert.deepEqual(
    d.state!.items["T-1"]!.blockers.map((x) => x.owner),
    ["Ann"],
  );
  assert.deepEqual(attempts(d.state!), attempts(s));
});

test("an answer about an older attempt is stored and moves nothing; a verification is no newer one", async () => {
  const s = await lost();
  const record = value(readRecord(s))!;
  const [first] = attempts(s);
  const { pending: _p, ...rest } = first!;
  const [[key, line]] = Object.entries(record.ledger.lines) as [[string, object]];
  const withNewer = (purpose: Attempt["purpose"]) => {
    const ref = { ...rest.ref, dispatchId: "d-2", attemptId: "a-2" };
    const seq = s.events.at(-1)!.seq;
    const newer = { ...rest, ref, purpose, workflowRevision: `seq:${seq}` };
    const key2 = `${ref.runId}/d-2/a-2`;
    return writeRecord(s, {
      ...record,
      attempts: { ...record.attempts, "a-2": newer },
      ledger: { lines: { [key]: line as never, [key2]: { ...line, key: key2 } as never } },
    });
  };
  const reject = { decision: "reject" as const, note: "no" };
  // it has started again meanwhile
  const gone = moveItem(withNewer("work"), "T-1", { status: "todo" }, "system", at(5));
  const old = at20(gone, reject).state!;
  assert.deepEqual([old.items, old.pending], [gone.items, []]);
  assert.equal(value(readRecord(old))!.attempts[first!.ref.attemptId]!.answer?.decision, "reject");
  assert.equal(at20(withNewer("verify"), reject).state!.items["T-1"]!.status, "blocked");
});

// ---- once

test("the same answer again, the other one, or one to no question: refused, nothing is counted twice", async () => {
  const b = bench(waiting());
  value(await say(b));
  await refuses(b, {}, "unsupported-transition /pendingId");
  await refuses(b, { decision: "reject" }, "unsupported-transition /pendingId");
  assert.match(said(await say(b)), /was answered: approve by "human"/);
  await refuses(b, { pendingId: "p9" }, "unsupported-transition /pendingId");
  assert.match(said(await say(b, { pendingId: "p9" })), /no question "p9"/);
  assert.equal(decided(await load(b.store)), 1);
  const s = waiting();
  const dropped = { seq: 99, at: at(3), type: "pending.dropped", by: SRM, payload: { id: "p1" } };
  const gone = at20({ ...s, pending: [], events: [...s.events, dropped] });
  assert.match(said(gone.answer), /was closed by/);
});

test("two answers at the same time: one counts", async () => {
  for (const make of [asksToStart, asksForEffect, async () => bench(waiting())]) {
    const b = await make();
    const before = decided(await load(b.store));
    const both = await Promise.all([say(b, until), say(b, { decision: "reject", note: "no" })]);
    assert.deepEqual(
      both.map((r) => r.ok),
      [true, false],
    );
    assert.deepEqual(codes(both[1]!), ["unsupported-transition /pendingId"]);
    assert.equal(decided(await load(b.store)), before + 1);
  }
});

test("a save that throws: before it wrote the answer counts once; after it wrote the refusal says so", async () => {
  const b = await asksToStart();
  b.store.failNext("before");
  assert.deepEqual(codes(await say(b, until)), ["ok"]);
  const c = await asksToStart();
  c.store.failNext("after");
  const answer = await say(c, until);
  assert.match(said(answer), /was answered: approve by "human"/);
  assert.deepEqual(grants(await load(c.store)), ["issued"]);
});

// ---- junk and errors

test("junk in every field is refused, changes nothing and does not throw", async () => {
  const junk: unknown[] = [undefined, null, 0, "", " ", "x\u200b", [], {}, () => 1, 10n];
  for (const b of [await asksToStart(), bench(waiting()), bench(waiting("gate"))]) {
    for (const j of junk) {
      for (const key of ["pendingId", "decision", "by", "note", "expiresAt", "actor"]) {
        if (j === undefined && (key === "actor" || key === "expiresAt")) continue;
        // a text is a note
        if (key === "note" && typeof j === "string") continue;
        const { writes } = b.store;
        const answer = await say(b, { ...until, [key]: j });
        assert.deepEqual([answer.ok, b.store.writes], [false, writes], `${key} ${String(j)}`);
      }
      assert.equal((await answerPending(b.ports, b.options, j as never)).ok, false);
    }
    await refuses(b, { note: "x".repeat(501) }, "invalid-shape /note");
    await refuses(b, { by: "Ann " }, "invalid-shape /by");
  }
  assert.deepEqual(codes(at20(waiting(), { note: "x".repeat(500) }).answer), ["ok"]);
  assert.deepEqual(codes(at20(waiting(), {}, plain, "noon").answer), ["invalid-shape /now"]);
  // each wrong field is named
  const all = at20(waiting(), {
    pendingId: "",
    decision: "yes",
    note: 1,
    expiresAt: "noon",
  } as never);
  assert.deepEqual(
    codes(all.answer).map((c) => c.split(" ")[1]),
    ["/pendingId", "/decision", "/note", "/expiresAt"],
  );
});

test("an unreadable book is a refusal", () => {
  const s = waiting();
  const d = at20({
    ...s,
    ext: { [AUTHORIZATION_KEY]: { version: 9 } },
  } as State);
  assert.deepEqual([d.answer.ok, d.state], [false, undefined]);
});

const throwing = (error: Error) =>
  optionsWith({
    methodologyAt: () => ({
      ...(kanban() as unknown as Method),
      afterDecide: () => {
        throw error;
      },
    }),
  });

test("what the engine refuses is a refusal; an error of the operator's code is not hidden", () => {
  for (const error of [
    new WorkflowError("gate-unmet", "not yet", "wait"),
    foreignError("gate-unmet", "not yet"),
  ]) {
    const d = at20(waiting(), {}, throwing(error));
    assert.deepEqual([codes(d.answer), d.state], [["engine-refused /decision"], undefined]);
    assert.match(said(d.answer), /not yet/);
  }
  assert.throws(() => at20(waiting(), {}, throwing(new TypeError("a bug"))), /a bug/);
});
