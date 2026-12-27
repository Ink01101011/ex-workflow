// Ingest of a receipt (C3-spec section 6; cases X16, X20 to X25, X37, X44, X57, X59), on the real engine and
// the real evidence book. Whatever comes twice, or late, or in pieces: one step, one charge.
import { test } from "node:test";
import assert from "node:assert/strict";
import { canonicalJson } from "../common/adlc/canonical.ts";
import { sampleReport } from "../common/adlc/fixtures.ts";
import type { AttemptRef, Digest } from "../common/adlc/types.ts";
import { next } from "../core/brief.ts";
import { moveItem } from "../core/items/move.ts";
import { addItem } from "../core/items/record.ts";
import { releaseItem } from "../core/items/release.ts";
import { init } from "../core/methodology.ts";
import type { Methodology, WorkflowState } from "../core/types.ts";
import { recordDispatch } from "../interface/evidence-state.ts";
import { openJob } from "../methodologies/drive/fixtures.ts";
import { drive } from "../methodologies/drive/index.ts";
import { kanban } from "../methodologies/kanban/index.ts";
import { scrum } from "../methodologies/scrum/index.ts";
import { issueRecordedAttempt, launchAttempt } from "./attempts.ts";
import { recordSeal, settleLeft } from "./charge.ts";
import { endRun } from "./end-run.ts";
import { errorCode } from "./error-code.ts";
import { memoryStore, type MemoryStore, type When } from "./fake-host.ts";
import {
  at,
  attemptFixture,
  D,
  launchFixture,
  optionsFixture,
  reservationFixture,
} from "./fixtures.ts";
import { decideIngest, ingestReceipt, trustStart } from "./ingest.ts";
import { endUnstarted } from "./unstarted.ts";
import { nextSeal } from "./fence.ts";
import { takeOver } from "./lease.ts";
import { nodeDigest } from "./node-ports.ts";
import type { IntegratedOptions } from "./options.ts";
import type { HostPorts, Receipt, ReceiptAnswer } from "./ports.ts";
import { readRecord, writeRecord, type Answer, type Attempt, type Hold } from "./record.ts";

type State = WorkflowState<string>;
type Method = Methodology<unknown, string>;
type Name = "scrum" | "kanban" | "drive";
const { sha256 } = nodeDigest();
const hold: Hold = { attemptId: "a", holder: "h-1", token: 1 };
const REF: AttemptRef = { runId: "run-1", dispatchId: "d-a", itemId: "T-1", attemptId: "a" };
const C1 = "1".repeat(40);
const A1 = `sha256:${"d".repeat(64)}`;

function value<T>(r: Answer<T>): T {
  if (!r.ok) throw new Error(JSON.stringify(r.refusals));
  return r.value;
}
const attemptOf = (s: State): Attempt => value(readRecord(s))!.attempts["a"]!;
const ledgerOf = (s: State) => value(readRecord(s))!.ledger.lines["run-1/d-a/a"]!;
const digestOf = (receipt: Receipt): Digest => {
  const text = canonicalJson(receipt);
  assert.ok(text.ok);
  return sha256(text.value);
};

interface Bench {
  m: Method;
  options: IntegratedOptions;
  state: State;
}
/** T-1 in progress, its attempt `a` launched at second 2 and told to the evidence book. */
function bench(name: Name = "scrum", over: Partial<Attempt> = {}, launched = true): Bench {
  const item = { id: "T-1", title: "card", weight: 1, acceptance: ["ok"] };
  let m: Method;
  let s: State;
  if (name === "drive") {
    m = drive() as unknown as Method;
    s = openJob([{ item }], {
      job: { id: "job1", goal: "g", models: { implementer: ["model-x"] } },
    }) as unknown as State;
  } else if (name === "kanban") {
    m = kanban() as unknown as Method;
    const by = "service-request-manager";
    s = addItem(init({ methodology: m, config: {}, now: at(0) }).state, item, by, at(0));
    s = m.ceremonies["replenishment"]!(s, { by, now: at(0), items: ["T-1"] }).state;
  } else {
    const typed = scrum();
    const config = {
      sprintBudget: { tokens: 100_000 },
      productGoal: "v1",
      definitionOfDone: [{ kind: "evidence", evidenceKind: "test-output" }],
      fallbackTokensPerWeight: 700,
    };
    const t = addItem(
      init({ methodology: typed, config, now: at(0) }).state,
      item,
      "product-owner",
      at(0),
    );
    const plan = { by: "scrum-master", now: at(0), goal: "g", items: ["T-1"] };
    s = typed.ceremonies["plan"]!(t, plan).state as State;
    m = typed as unknown as Method;
  }
  const seq = s.events.at(-1)!.seq;
  s = next(s, m, { now: at(1), max: 1 }).state;
  const role = s.items["T-1"]!.role!;
  const queued = attemptFixture("a", { role, workflowRevision: `seq:${seq}`, at: at(1), ...over });
  const empty = { v: 1 as const, runId: "run-1", fence: 0, attempts: {}, ledger: { lines: {} } };
  let record = value(issueRecordedAttempt(empty, queued, reservationFixture("a")));
  if (launched) record = value(launchAttempt(record, launchFixture("a", { now: at(2) })));
  s = writeRecord(s, record);
  if (launched) {
    const worker = { actor: queued.actor, role: queued.role };
    const sent = recordDispatch(s, { attempt: queued.ref, worker }, at(2));
    assert.ok(sent.ok);
    s = sent.value;
  }
  return { m, state: s, options: optionsFixture({ methodologyAt: () => m }) };
}

/** A receipt of attempt `a`: 500 tokens, its evidence of commit C1. */
function receiptOf(state: State, over: object = {}, more: object = {}): Receipt {
  const attempt = attemptOf(state);
  const { role, actor, inputDigest, ref } = attempt;
  const { handoff: _h, ...base } = sampleReport();
  return JSON.parse(
    JSON.stringify({
      report: {
        ...base,
        identity: { ...ref, role, actor },
        inputDigest,
        startedAt: at(3),
        endedAt: at(9),
        observedAt: at(10),
        evidence: base.evidence.map(({ verifier: _v, ...e }) => ({
          ...e,
          kind: "test-output",
          attemptId: "a",
          commit: C1,
          artifactDigest: A1,
          at: at(9),
        })),
        usage: usageOf(300, 200),
        handoff: {
          item: "T-1",
          role,
          produced: [{ kind: "code", ref: "a.ts" }],
          notes: "finished",
          do_not: [],
          open_questions: [],
        },
        ...over,
      },
      artifact: { hostId: "host-1", commit: C1, artifactDigest: A1 },
      ...more,
    }),
  ) as Receipt;
}
const usageOf = (tokensIn: number, tokensOut = 0) => ({
  kind: "actual",
  tokensIn,
  tokensOut,
  durationMs: 9000,
  model: "model-x",
  provenance: { source: "host", hostId: "host-1" },
});

type Over = Partial<Omit<Parameters<typeof decideIngest<string>>[1], "hold">> & {
  hold?: Hold | undefined;
};
function ingest({ options }: Bench, state: State, receipt: Receipt, seconds = 20, over: Over = {}) {
  const { hold: held, ...rest } = { hold, ...over };
  return decideIngest(state, {
    options,
    ...(held ? { hold: held } : {}),
    ref: REF,
    receipt,
    digest: over.digest ?? digestOf(receipt),
    sha256,
    now: at(seconds),
    ...rest,
  });
}
/** The kind of the answer and the state after it. */
function done(b: Bench, state: State, receipt: Receipt, seconds = 20, over: Over = {}) {
  const d = ingest(b, state, receipt, seconds, over);
  return { kind: value(d.answer).kind, state: d.state ?? state, wrote: d.state !== undefined };
}
const count = (s: State, type: string) => s.events.filter((e) => e.type === type).length;
/** What must be counted once: turns, tokens, lines, steps, questions. */
const cost = (s: State) => ({
  turns: s.iterations.reduce((n, it) => n + it.spent.turns, 0),
  tokens: s.iterations.reduce((n, it) => n + it.spent.tokens, 0),
  lines: s.accounting.map((a) => a.tokensIn + a.tokensOut),
  steps: s.items["T-1"]!.transitions.length,
  asked: count(s, "pending.raised"),
});
const release = ({ m, state }: Bench) =>
  releaseItem(state, m, { item: "T-1", by: "human", reason: "stop" }, at(10)).state;
const lose = ({ m, state }: Bench) =>
  endRun(state, m, hold, { kind: "unknown", why: "was lost by its host" }, at(15)).state!;

test("X16: the same receipt twice is one commit and one `already`, in every methodology", () => {
  for (const name of ["scrum", "kanban", "drive"] as const) {
    const b = bench(name);
    const receipt = receiptOf(b.state);
    const first = done(b, b.state, receipt);
    assert.equal(first.kind, "committed", name);
    const a = attemptOf(first.state);
    assert.deepEqual([a.outcome, a.receipt, a.line], ["accepted", digestOf(receipt), 1], name);
    assert.deepEqual(
      first.state.accounting.map((x) => x.tokensIn + x.tokensOut),
      [500],
      name,
    );
    assert.equal(ledgerOf(first.state).charged, 500, name);
    assert.equal(count(first.state, "item.completed"), 1, name);
    assert.equal(count(first.state, "evidence.accepted"), 1, name);
    for (const held of [hold, undefined, { ...hold, holder: "h-2", token: 2 }]) {
      const again = done(b, first.state, receipt, 21, { hold: held });
      assert.deepEqual([again.kind, again.wrote], ["already", false], name);
    }
  }
});

test("X20: another receipt of an attempt that ended is kept as late, and costs nothing", () => {
  const b = bench();
  const first = done(b, b.state, receiptOf(b.state)).state;
  const second = receiptOf(b.state, { usage: usageOf(9000) });
  const late = done(b, first, second, 30, { hold: undefined });
  assert.equal(late.kind, "seen");
  assert.equal(attemptOf(late.state).late, digestOf(second));
  assert.equal(attemptOf(late.state).receipt, attemptOf(first).receipt);
  assert.deepEqual(cost(late.state), cost(first));
  assert.deepEqual(late.state.events, first.events);
  assert.deepEqual(ledgerOf(late.state), ledgerOf(first));
  assert.deepEqual(done(b, late.state, second, 31), { ...late, kind: "already", wrote: false });
  // a third one is counted, once
  const third = receiptOf(b.state, { usage: usageOf(1) });
  const noted = done(b, late.state, third, 32);
  assert.equal(noted.kind, "seen");
  assert.deepEqual(attemptOf(noted.state).refused, { count: 1, digests: [digestOf(third)] });
  assert.equal(attemptOf(noted.state).late, digestOf(second));
  assert.deepEqual(noted.state.events.at(-1)!.payload, {
    item: "T-1",
    attempt: "a",
    codes: ["duplicate-usage"],
    digest: digestOf(third),
  });
  assert.deepEqual(cost(noted.state), cost(first));
  const repeated = done(b, noted.state, third, 33);
  assert.deepEqual([repeated.kind, repeated.wrote], ["seen", false]);
});

test("X21: a report of another actor, input, host or attempt changes nothing but a note", () => {
  const b = bench();
  const { role, actor, ref } = attemptOf(b.state);
  const identity = { ...ref, role, actor };
  const cases: Array<[object, string]> = [
    [{ identity: { ...identity, actor: "agent-8" } }, "wrong-dispatch"],
    [{ identity: { ...identity, attemptId: "b" } }, "wrong-attempt"],
    [{ inputDigest: A1 }, "wrong-dispatch"],
    [{ reportedBy: { hostId: "host-9" } }, "forged-attestation"],
  ];
  for (const [over, code] of cases) {
    const bad = receiptOf(b.state, over);
    const r = done(b, b.state, bad);
    assert.equal(r.kind, "ignored");
    const { refused, ...rest } = attemptOf(r.state);
    assert.deepEqual(refused, { count: 1, digests: [digestOf(bad)] });
    assert.deepEqual(rest, attemptOf(b.state), "it goes on");
    assert.deepEqual(r.state.items, b.state.items);
    assert.deepEqual(cost(r.state), cost(b.state));
    const added = r.state.events.slice(b.state.events.length);
    assert.deepEqual(
      added.map((e) => e.type),
      ["attempt.refused"],
    );
    assert.ok((added[0]!.payload as { codes: string[] }).codes.includes(code));
    assert.equal(done(b, r.state, bad, 21).wrote, false, "noted once");
    // the right one still ends it
    assert.equal(done(b, r.state, receiptOf(b.state), 22).kind, "committed");
  }
});

test("X22: success with stale evidence, or none, is not accepted, but paid and asked about", () => {
  const b = bench();
  const cases: Array<[object, object]> = [
    [{}, { artifact: { hostId: "host-1", commit: "2".repeat(40), artifactDigest: A1 } }],
    [{}, { artifact: undefined }],
    [{ evidence: [] }, {}],
  ];
  for (const [over, more] of cases) {
    const r = done(b, b.state, receiptOf(b.state, over, more));
    assert.equal(r.kind, "committed");
    assert.equal(attemptOf(r.state).outcome, "not-accepted");
    assert.equal(r.state.pending.length, 1);
    assert.deepEqual(cost(r.state).lines, [500]);
    assert.equal(count(r.state, "evidence.accepted"), 0);
  }
});

test("X23: a handoff the engine refuses keeps the evidence, one charge and one question", () => {
  const b = bench();
  const r = done(b, b.state, receiptOf(b.state, { handoff: { item: "T-1", role: "developer" } }));
  // a handoff that is no handoff makes the document unreadable: that is no report
  assert.equal(r.kind, "ignored");
  const handoff = {
    item: "T-1",
    role: "scrum-master",
    produced: [],
    notes: "n",
    do_not: [],
    open_questions: [],
  };
  const s = done(b, b.state, receiptOf(b.state, { handoff })).state;
  assert.equal(attemptOf(s).outcome, "not-accepted");
  assert.deepEqual(cost(s).lines, [500]);
  assert.equal(cost(s).asked, 1);
  assert.equal(count(s, "evidence.accepted"), 1);
});

test("X24: forged or unknown usage is charged as the reservation, and marked", () => {
  const forged = { ...usageOf(1), provenance: { source: "agent", actor: "agent-7" } };
  const unknown = {
    kind: "unknown",
    reason: "r",
    provenance: { source: "host", hostId: "host-1" },
  };
  for (const name of ["scrum", "drive"] as const)
    for (const usage of [forged, unknown]) {
      const b = bench(name);
      const s = done(b, b.state, receiptOf(b.state, { usage })).state;
      assert.equal(attemptOf(s).outcome, "accepted");
      assert.deepEqual([s.accounting.length, s.accounting[0]!.tokensIn], [1, 700]);
      assert.equal(s.accounting[0]!.estimate, true);
      assert.equal(ledgerOf(s).usage?.kind, "unknown");
    }
});

test("X25: usage that arrives after an unknown end corrects the line once", () => {
  for (const name of ["scrum", "kanban", "drive"] as const) {
    const b = bench(name);
    const lost = lose(b);
    const receipt = receiptOf(b.state);
    const late = done(b, lost, receipt, 30, { hold: undefined });
    assert.equal(late.kind, "late", name);
    assert.equal(attemptOf(late.state).late, digestOf(receipt));
    assert.equal(attemptOf(late.state).outcome, "unknown", "the end stays as it was");
    assert.deepEqual(
      late.state.accounting.map((x) => x.tokensIn + x.tokensOut),
      [500],
      name,
    );
    assert.equal(ledgerOf(late.state).charged, 500, name);
    const { turns, steps, asked } = cost(lost);
    const after = cost(late.state);
    assert.deepEqual([after.turns, after.steps, after.asked], [turns, steps, asked], name);
    assert.deepEqual(late.state.items, lost.items, name);
    // a second one with other figures books nothing
    const other = done(b, late.state, receiptOf(b.state, { usage: usageOf(9000) }), 31);
    assert.equal(other.kind, "seen");
    assert.deepEqual(cost(other.state), after, name);
    assert.deepEqual(ledgerOf(other.state), ledgerOf(late.state));
  }
});

test("X25: zero, unknown and too much, late", () => {
  const b = bench();
  const lost = lose(b);
  const tokens = (usage: object) => {
    const r = done(b, lost, receiptOf(b.state, { usage }), 30);
    return [r.kind, cost(r.state).tokens, ledgerOf(r.state).charged];
  };
  assert.deepEqual(tokens(usageOf(0)), ["late", 0, 0]);
  assert.deepEqual(tokens(usageOf(5000)), ["late", 5000, 5000]);
  const unknown = {
    kind: "unknown",
    reason: "r",
    provenance: { source: "host", hostId: "host-1" },
  };
  assert.deepEqual(tokens(unknown), ["seen", 700, 700]);
  const agent = { ...usageOf(1), provenance: { source: "agent", actor: "agent-7" } };
  assert.deepEqual(tokens(agent), ["seen", 700, 700]);
  // the first late receipt is the only chance: another one after it books nothing
  const seen = done(b, lost, receiptOf(b.state, { usage: unknown }), 30).state;
  const after = done(b, seen, receiptOf(b.state), 31);
  assert.deepEqual([after.kind, cost(after.state).tokens], ["seen", 700]);
});

test("a sum of tokens that is no safe integer is unknown usage, in time and late", () => {
  const b = bench();
  const receipt = receiptOf(b.state, { usage: usageOf(Number.MAX_SAFE_INTEGER, 1) });
  const inTime = done(b, b.state, receipt);
  assert.equal(inTime.kind, "committed");
  const late = done(b, lose(b), receipt, 30);
  assert.equal(late.kind, "seen");
  const left = done(b, release(b), receipt);
  assert.equal(left.kind, "committed");
  for (const { state } of [inTime, late, left]) {
    assert.deepEqual([cost(state).lines, ledgerOf(state).charged], [[700], 700]);
    assert.equal(ledgerOf(state).usage?.kind, "unknown");
  }
});

test("a state whose record cannot be read is never given back", () => {
  const b = bench("drive");
  const lost = lose(b);
  // the job loses its events, and with them the position that the attempt names
  const usage: Method["ceremonies"][string] = (s, input) => {
    const applied = b.m.ceremonies["usage"]!(s, input);
    return { ...applied, state: { ...applied.state, events: [] } };
  };
  const broken = { ...b.m, ceremonies: { ...b.m.ceremonies, usage } };
  const options = { ...b.options, methodologyAt: () => broken };
  assert.throws(() => ingest(b, lost, receiptOf(b.state), 30, { options }), /record/);
});

test("a late report that is foreign or cannot be read is seen and books nothing", () => {
  const b = bench();
  const lost = lose(b);
  for (const receipt of [receiptOf(b.state, { inputDigest: A1 }), { report: "x" } as Receipt]) {
    const r = done(b, lost, receipt, 30);
    assert.equal(r.kind, "seen");
    assert.equal(attemptOf(r.state).late, digestOf(receipt));
    assert.deepEqual(cost(r.state), cost(lost));
  }
});

test("X37: a receipt of a run whose item left is one commit: left, its own figures, asked", () => {
  for (const name of ["scrum", "drive"] as const) {
    const b = bench(name);
    const freed = release(b);
    const receipt = receiptOf(b.state);
    const r = done(b, freed, receipt);
    assert.equal(r.kind, "committed", name);
    const a = attemptOf(r.state);
    assert.deepEqual([a.outcome, a.receipt, a.late], ["left", digestOf(receipt), undefined], name);
    assert.deepEqual(cost(r.state).lines, [500], name);
    assert.deepEqual([cost(r.state).turns, cost(r.state).tokens], [1, 500], name);
    assert.equal(cost(r.state).asked, 1, name);
    assert.doesNotMatch(r.state.pending[0]!.question, /may still be running/, name);
    assert.equal(count(r.state, "item.completed"), 0, name);
    assert.equal(done(b, r.state, receipt, 21).kind, "already", name);
    // settled first by another decision, the same receipt is late
    const left = settleLeft(freed, at(19));
    const late = done(b, left, receipt, 20, { hold: undefined });
    assert.equal(late.kind, "late", name);
    assert.deepEqual(cost(late.state), cost(r.state), name);
  }
});

test("X37: only the first receipt of a run whose item left can bring its figures", () => {
  const b = bench();
  const usage = { kind: "unknown", reason: "r", provenance: { source: "host", hostId: "host-1" } };
  const first = done(b, release(b), receiptOf(b.state, { usage }));
  assert.equal(first.kind, "committed");
  assert.deepEqual(cost(first.state).lines, [700]);
  const second = done(b, first.state, receiptOf(b.state), 21);
  assert.equal(second.kind, "seen");
  assert.deepEqual(cost(second.state), cost(first.state));
});

test("X37: a foreign receipt of a run whose item left does not tell how it ended", () => {
  const b = bench();
  const r = done(b, release(b), receiptOf(b.state, { inputDigest: A1 }));
  assert.equal(r.kind, "seen");
  const a = attemptOf(r.state);
  assert.deepEqual([a.outcome, a.receipt], ["left", undefined]);
  assert.match(r.state.pending[0]!.question, /may still be running/);
  assert.deepEqual(cost(r.state).lines, [700]);
});

test("X44: the receipt has to say what became of each permitted effect", () => {
  const b = bench();
  const record = value(readRecord(b.state))!;
  const effects = {
    "push-0": { grantId: "g-0", at: at(4) },
    "push-1": { grantId: "g-1", at: at(5) },
  };
  const attempts = { a: { ...record.attempts["a"]!, effects } };
  const state = writeRecord(b.state, { ...record, attempts });
  const results = (said: unknown) => {
    const s = done(b, state, receiptOf(b.state, {}, { effects: said })).state;
    const a = attemptOf(s);
    assert.deepEqual(cost(s).lines, [500]);
    return [a.outcome, a.effects!["push-0"]!.result, a.effects!["push-1"]!.result];
  };
  assert.deepEqual(results({ "push-0": "done", "push-1": "failed", other: "done" }), [
    "accepted",
    "done",
    "failed",
  ]);
  assert.deepEqual(results({ "push-0": "done" }), ["not-accepted", "done", "unknown"]);
  for (const junk of [undefined, null, 7, "done", [], { "push-0": "ok", "push-1": {} }])
    assert.deepEqual(results(junk), ["not-accepted", "unknown", "unknown"]);
  // a key that was never permitted is not stored
  const s = done(b, state, receiptOf(b.state, {}, { effects: { other: "done" } })).state;
  assert.deepEqual(Object.keys(attemptOf(s).effects!), ["push-0", "push-1"]);
});

test("X44: a late receipt says what became of the effects too, when it is a report of the attempt", () => {
  const b = bench();
  const record = value(readRecord(b.state))!;
  const effects = {
    "push-0": { grantId: "g-0", at: at(4) },
    "push-1": { grantId: "g-1", at: at(5) },
  };
  const attempts = { a: { ...record.attempts["a"]!, effects } };
  const own = { ...b, state: writeRecord(b.state, { ...record, attempts }) };
  const results = (s: State) => Object.values(attemptOf(s).effects!).map((e) => e.result);
  const told = receiptOf(own.state, {}, { effects: { "push-0": "done" } });
  const foreign = receiptOf(own.state, { inputDigest: A1 }, { effects: { "push-0": "done" } });

  // its item left, and the receipt tells how it ended: the question names what is still open
  const left = done(own, release(own), told);
  assert.deepEqual([left.kind, results(left.state)], ["committed", ["done", "unknown"]]);
  assert.match(left.state.pending[0]!.question, /became of "push-1"\./);
  const strange = done(own, release(own), foreign).state;
  assert.deepEqual(results(strange), ["unknown", "unknown"]);
  assert.match(strange.pending[0]!.question, /became of "push-0", "push-1"\./);

  // it had ended before
  for (const ended of [lose(own), settleLeft(release(own), at(19))]) {
    assert.deepEqual(results(ended), ["unknown", "unknown"]);
    const late = done(own, ended, told, 30, { hold: undefined });
    assert.deepEqual([late.kind, results(late.state)], ["late", ["done", "unknown"]]);
    assert.deepEqual(results(done(own, ended, foreign, 30).state), ["unknown", "unknown"]);
  }
  // a clear word stays, whatever a second receipt says
  const ends = done(own, own.state, told).state;
  const both = { effects: { "push-0": "failed", "push-1": "failed" } };
  const second = done(own, ends, receiptOf(own.state, {}, both), 30);
  assert.deepEqual([second.kind, results(second.state)], ["seen", ["done", "failed"]]);
});

test("X57: a receipt after the seal books nothing: that run never was", () => {
  const b = bench();
  const lost = lose(b);
  const { record, fence } = value(nextSeal(value(readRecord(lost))!, "a"));
  const sealed = recordSeal(writeRecord(lost, record), "a", fence, at(20)).state!;
  assert.equal(cost(sealed).tokens, 0);
  const r = done(b, sealed, receiptOf(b.state), 30);
  assert.equal(r.kind, "seen");
  assert.deepEqual(cost(r.state), cost(sealed));
  // and usage that came first stops the seal
  const late = done(b, writeRecord(lost, record), receiptOf(b.state), 19).state;
  assert.equal(recordSeal(late, "a", fence, at(20)).answer.ok, false);
});

test("a receipt of an attempt that never started is a problem: it books nothing and is not seen", () => {
  const b = bench("scrum", {}, false);
  const receipt = receiptOf(b.state);
  const left = settleLeft(release(b), at(15));
  const end = { outcome: "denied", why: "no", ask: false } as const;
  const denied = endUnstarted(b.state, "a", undefined, end, at(15)).state!;
  // also when this decision is the one that sees that its item left
  for (const state of [left, release(b), denied]) {
    const { state: next, answer } = ingest(b, state, receipt);
    assert.equal(next, undefined);
    assert.deepEqual(answer.ok ? [] : answer.refusals, [
      {
        code: "unsupported-transition",
        path: "/receipt",
        message:
          'a receipt waits for "a", which never started by this state: its work may have been planned again beside that run',
      },
    ]);
  }
  // while it is queued nobody holds it, so nobody can end it
  const { state: next, answer } = ingest(b, b.state, receiptOf(b.state));
  assert.equal(next, undefined);
  const [queued] = answer.ok ? [] : answer.refusals;
  assert.deepEqual([queued?.code, queued?.path], ["unsupported-transition", "/receipt"]);
  assert.match(queued!.message, /"a", which has not started by this state/);
});

test("X59: a receipt of an attempt the state does not know writes nothing", () => {
  const b = bench();
  const receipt = receiptOf(b.state);
  const refs: unknown[] = [
    { ...REF, attemptId: "b" },
    { ...REF, attemptId: "constructor" },
    { ...REF, runId: "run-2" },
    { ...REF, dispatchId: "d-b" },
    { ...REF, itemId: "T-2" },
    undefined,
    null,
    {},
    { ...REF, attemptId: 7 },
  ];
  for (const ref of refs) {
    const r = done(b, b.state, receipt, 20, { ref: ref as AttemptRef });
    assert.deepEqual([r.kind, r.wrote], ["ignored", false]);
  }
  const none = { ...b.state, ext: {} } as State;
  assert.deepEqual(done(b, none, receipt).kind, "ignored");
  const broken = ingest(b, { ...b.state, ext: { integrated: 1 } } as State, receipt);
  assert.equal(broken.state, undefined);
  assert.ok(!broken.answer.ok && broken.answer.refusals[0]!.code === "invalid-record");
});

test("after a takeover only the new holder ends the run, once", () => {
  const b = bench();
  const times = { leaseMs: 120_000, skewMs: 30_000 };
  const { record, holds } = takeOver(value(readRecord(b.state))!, "h-2", at(500), times, {
    attemptMs: 3_600_000,
  });
  assert.equal(holds.length, 1);
  const s = writeRecord(b.state, record);
  const [mine] = holds;
  const { token } = mine!;
  const receipt = receiptOf(b.state);
  for (const held of [hold, undefined, { ...hold, attemptId: "b" }, { ...hold, token }]) {
    const old = ingest(b, s, receipt, 501, { hold: held });
    assert.equal(old.state, undefined);
    assert.ok(!old.answer.ok);
    assert.equal(old.answer.refusals[0]!.code, "stale-lease");
  }
  const r = done(b, s, receipt, 501, { hold: mine! });
  assert.equal(r.kind, "committed");
  assert.deepEqual([cost(r.state).turns, cost(r.state).tokens], [1, 500]);
  assert.equal(done(b, r.state, receipt, 502).kind, "already");
});

test("a receipt that waits for the lease of another holder is refused with its name and its end", () => {
  const b = bench();
  const { until } = attemptOf(b.state).lease!;
  for (const wrong of [undefined, { ...hold, holder: "h-2" }, { ...hold, attemptId: "b" }]) {
    const { answer, state } = ingest(b, b.state, receiptOf(b.state), 20, { hold: wrong });
    assert.equal(state, undefined);
    assert.deepEqual(answer.ok ? [] : answer.refusals, [
      {
        code: "stale-lease",
        path: "/hold",
        message: `a receipt waits, and "h-1" supervises "a" until ${until}`,
      },
    ]);
  }
});

test("the hold on another attempt does not end this one", () => {
  const b = bench();
  const other = attemptFixture("b", { purpose: "verify", at: at(3) });
  const queued = issueRecordedAttempt(value(readRecord(b.state))!, other, reservationFixture("b"));
  const both = value(launchAttempt(value(queued), launchFixture("b", { now: at(3) })));
  const s = writeRecord(b.state, both);
  const { holder, token } = both.attempts["b"]!.lease!;
  const wrong = ingest(b, s, receiptOf(s), 20, { hold: { attemptId: "b", holder, token } });
  assert.equal(wrong.state, undefined);
  assert.equal(wrong.answer.ok, false);
});

test("an end that is refused leaves the state as it was", () => {
  const b = bench();
  const rule = {
    id: "never",
    severity: "error" as const,
    check: (_s: State, a: { type: string }) =>
      a.type === "item.complete"
        ? [{ rule: "never", severity: "error" as const, message: "no", fix: "none" }]
        : [],
  };
  const m = { ...b.m, rules: [...b.m.rules, rule] } as unknown as Method;
  const options = { ...b.options, methodologyAt: () => m };
  const r = ingest({ ...b, options }, b.state, receiptOf(b.state));
  assert.equal(r.state, undefined);
  assert.ok(!r.answer.ok && r.answer.refusals[0]!.code === "engine-refused");
  for (const digest of ["", "x", undefined as never, `sha256:${"A".repeat(64)}`]) {
    const bad = ingest(b, b.state, receiptOf(b.state), 20, { digest });
    assert.equal(bad.state, undefined);
    assert.ok(!bad.answer.ok && bad.answer.refusals[0]!.path === "/digest");
  }
});

test("junk in any field of a receipt: no throw, nothing committed", () => {
  const b = bench();
  const junk = [null, "", "x", -1, 1.5, {}, [], true, [null], () => 1, 1n, Number.NaN];
  const report = receiptOf(b.state).report as Record<string, unknown>;
  const receipts: unknown[] = [undefined, ...junk, ...junk.map((bad) => ({ report: bad }))];
  for (const key of Object.keys(report))
    for (const bad of junk)
      // an empty list of evidence can be read: that is X22
      if (key !== "evidence" || !Array.isArray(bad) || bad.length)
        receipts.push({ ...receiptOf(b.state), report: { ...report, [key]: bad } });
  for (const receipt of receipts) {
    const r = done(b, b.state, receipt as Receipt, 20, { digest: D });
    assert.equal(r.kind, "ignored");
    assert.deepEqual(cost(r.state), cost(b.state));
    assert.deepEqual(r.state.items, b.state.items);
    assert.equal(attemptOf(r.state).outcome, undefined);
  }
});

test("a verify attempt is charged and its item stays where it is", () => {
  const b = bench("scrum", { purpose: "verify", role: "scrum-master" });
  const r = done(b, b.state, receiptOf(b.state));
  assert.equal(r.kind, "committed");
  assert.equal(attemptOf(r.state).outcome, "verified");
  assert.deepEqual(cost(r.state), { ...cost(b.state), turns: 1, tokens: 500, lines: [500] });
  // the accepted evidence is a fact about it; everything else of the item is as it was
  const { evidence: _e, ...item } = r.state.items["T-1"]!;
  const { evidence: _f, ...given } = b.state.items["T-1"]!;
  assert.deepEqual(item, given);
});

// ---- the position up to which passes of guarded gates were looked at

const evidence = {
  gates: ["g"],
  checks: [{ kind: "test-output", harness: [D] }],
  review: { kind: "review" },
};
function guarded(): Bench {
  const b = bench();
  const gate = { id: "g", requires: [], evidence: [], onFail: { action: "block" as const } };
  const stages = b.state.stages.map((x) => (x.id === "review" ? { ...x, gate } : x));
  return { ...b, state: { ...b.state, stages }, options: { ...b.options, evidence } };
}

test("a clean answer about untrusted passes moves the start of the next question", () => {
  const b = guarded();
  assert.equal(trustStart(b.state, b.options, sha256), 0);
  const s = done(b, b.state, receiptOf(b.state)).state;
  assert.equal(attemptOf(s).outcome, "accepted");
  const last = s.events.at(-1)!.seq;
  assert.equal(trustStart(s, b.options, sha256), last);
  // the operator can be further, and another guard starts again
  const longer = { ...s, events: [...s.events, { ...s.events.at(-1)!, seq: last + 5 }] };
  assert.equal(trustStart(longer, { ...b.options, trustSince: last + 5 }, sha256), last + 5);
  assert.equal(trustStart(s, { ...b.options, trustSince: 2 }, sha256), last);
  const more = { ...b.options, trustedHosts: ["host-1", "host-2"] };
  assert.equal(trustStart(s, more, sha256), 0);
  const checks = { ...evidence, checks: [{ kind: "test-output", harness: [A1] }] };
  assert.equal(trustStart(s, { ...b.options, evidence: checks, trustSince: 3 }, sha256), 3);
  // without a guard there is nothing to look for
  const plain = bench();
  const t = done(plain, plain.state, receiptOf(plain.state)).state;
  assert.equal((t.ext as Record<string, unknown>)["integrated-trust"], undefined);
});

test("a trustSince after the last event is a broken configuration, and no receipt gets lost by it", () => {
  const b = guarded();
  const last = b.state.events.at(-1)!.seq;
  const since = (trustSince: number) => ({ ...b.options, trustSince });
  assert.equal(trustStart(b.state, since(last), sha256), last);
  for (const wrong of [last + 1, 1_000_000, Number.NaN])
    assert.throws(
      () => trustStart(b.state, since(wrong), sha256),
      (e) => errorCode(e) === "config-invalid" && /after the last event/.test((e as Error).message),
    );
  const r = done(b, b.state, receiptOf(b.state), 20, { options: since(1_000_000) });
  assert.equal(r.kind, "committed");
  // the commit does not take the wrong position for a clean one
  assert.equal(trustStart(r.state, b.options, sha256), 0);
});

test("a stored position that cannot be true is not used", () => {
  const b = guarded();
  const s = done(b, b.state, receiptOf(b.state)).state;
  const ext = s.ext as Record<string, { upTo: number; guard: string }>;
  const last = s.events.at(-1)!.seq;
  const withTrust = (trust: unknown) =>
    trustStart({ ...s, ext: { ...ext, "integrated-trust": trust } } as State, b.options, sha256);
  const { guard } = ext["integrated-trust"]!;
  assert.equal(withTrust({ upTo: last, guard }), last);
  for (const upTo of [last + 1, -1, 1.5, "9", null, undefined, Number.NaN])
    assert.equal(withTrust({ upTo, guard }), 0);
  for (const junk of [null, 7, "x", [], { upTo: 3 }]) assert.equal(withTrust(junk), 0);
});

test("an untrusted pass keeps the start where it was", () => {
  const b = guarded();
  // past the guarded gate and back by hand; then the run goes on
  let s = moveItem(b.state, "T-1", { stage: "review", status: "in_progress" }, "human", at(3));
  s = moveItem(s, "T-1", { stage: "done", status: "in_progress" }, "human", at(4));
  s = moveItem(s, "T-1", { stage: "in_progress", status: "in_progress" }, "human", at(5));
  const r = done(b, s, receiptOf(b.state));
  assert.equal(r.kind, "committed");
  assert.equal(trustStart(r.state, b.options, sha256), 0);
});

// ---- the shell

interface Shell {
  ports: HostPorts;
  store: MemoryStore;
  acks: Digest[];
  /** the next acknowledge throws, before or after the host did it */
  failAck(when: When): void;
}
/** A host with one receipt, which it gives until it is acknowledged under its own digest. */
function shellOf(state: State, given: ReceiptAnswer, seconds = 20): Shell {
  const store = memoryStore(state);
  const acks: Digest[] = [];
  const failures: When[] = [];
  const ports = {
    store,
    clock: { now: () => at(seconds) },
    digest: { sha256 },
    receipts: {
      pending: async () => [],
      read: async () => (acks.length ? { kind: "none" } : given),
      async acknowledge(_ref: AttemptRef, digest: Digest) {
        const when = failures.shift();
        if (when === "before") throw new Error("acknowledge");
        assert.ok(given.kind === "receipt" && digest === digestOf(given.receipt));
        acks.push(digest);
        if (when === "after") throw new Error("acknowledge");
      },
    },
  } as unknown as HostPorts;
  return { ports, store, acks, failAck: (when) => void failures.push(when) };
}
const stateIn = async ({ store }: Shell) => (await store.load()).state;

test("ingestReceipt saves, then acknowledges", async () => {
  const b = bench();
  const receipt = receiptOf(b.state);
  const sh = shellOf(b.state, { kind: "receipt", receipt });
  const go = () => ingestReceipt(sh.ports, b.options, hold, REF);
  assert.deepEqual(await go(), { ok: true, value: { kind: "committed", attemptId: "a" } });
  assert.deepEqual([sh.acks, sh.store.writes], [[digestOf(receipt)], 1]);
  assert.deepEqual(await go(), { ok: true, value: { kind: "none" } });
  const lost = shellOf(b.state, { kind: "lost", message: "m" });
  const answer = await ingestReceipt(lost.ports, b.options, hold, REF);
  assert.deepEqual(answer, { ok: true, value: { kind: "lost" } });
  assert.deepEqual([lost.acks, lost.store.writes], [[], 0]);
});

test("X59, X21: what is not a receipt of an attempt here is never acknowledged", async () => {
  const b = bench();
  const receipt = receiptOf(b.state);
  const foreign = receiptOf(b.state, { inputDigest: A1 });
  const cases: Array<[Receipt, AttemptRef, number]> = [
    [receipt, { ...REF, attemptId: "b" }, 0],
    [foreign, REF, 1],
    [{ report: 1n } as Receipt, REF, 0],
  ];
  for (const [given, ref, writes] of cases) {
    const sh = shellOf(b.state, { kind: "receipt", receipt: given });
    const answer = await ingestReceipt(sh.ports, b.options, hold, ref);
    assert.deepEqual(answer, { ok: true, value: { kind: "ignored", attemptId: ref.attemptId } });
    assert.deepEqual([sh.acks, sh.store.writes], [[], writes]);
  }
  // a refusal is not acknowledged either: the holder still needs the receipt
  const sh = shellOf(b.state, { kind: "receipt", receipt });
  const stale = await ingestReceipt(sh.ports, b.options, { ...hold, token: 9 }, REF);
  assert.equal(stale.ok, false);
  assert.deepEqual([sh.acks, sh.store.writes], [[], 0]);
});

test("X16: two runners at the same time: one commit, one `already`", async () => {
  const b = bench();
  const receipt = receiptOf(b.state);
  const sh = shellOf(b.state, { kind: "receipt", receipt });
  const both = await Promise.all([
    ingestReceipt(sh.ports, b.options, hold, REF),
    ingestReceipt(sh.ports, b.options, hold, REF),
  ]);
  const kinds = both.map((r) => value(r).kind);
  assert.deepEqual(kinds.slice().sort(), ["already", "committed"]);
  assert.equal(sh.store.writes, 1);
  assert.equal(cost(await stateIn(sh)).tokens, 500);
});

test("a crash around the save or the acknowledgement counts everything once", async () => {
  const b = bench();
  const lost = lose(b);
  const receipt = receiptOf(b.state);
  for (const [from, held] of [
    [b.state, hold],
    [lost, undefined],
  ] as const) {
    const clean = shellOf(from, { kind: "receipt", receipt });
    await ingestReceipt(clean.ports, b.options, held, REF);
    const want = await stateIn(clean);
    for (const when of ["before", "after"] as const) {
      const save = shellOf(from, { kind: "receipt", receipt });
      save.store.failNext(when);
      const { kind } = value(await ingestReceipt(save.ports, b.options, held, REF));
      if (when === "after") assert.equal(kind, "already");
      assert.deepEqual(await stateIn(save), want);
      assert.deepEqual([save.acks.length, save.store.writes], [1, 1]);

      const ack = shellOf(from, { kind: "receipt", receipt });
      ack.failAck(when);
      assert.ok((await ingestReceipt(ack.ports, b.options, held, REF)).ok);
      // the next round: the host still has it, or it is gone
      const again = value(await ingestReceipt(ack.ports, b.options, held, REF));
      assert.equal(again.kind, when === "before" ? "already" : "none");
      assert.deepEqual(await stateIn(ack), want);
      assert.deepEqual([ack.acks.length, ack.store.writes], [1, 1]);
    }
  }
});

test("a save that keeps failing goes to the caller, and nothing is acknowledged", async () => {
  const b = bench();
  const sh = shellOf(b.state, { kind: "receipt", receipt: receiptOf(b.state) });
  for (let i = 0; i < 4; i++) sh.store.failNext("before");
  await assert.rejects(ingestReceipt(sh.ports, b.options, hold, REF), /save failed/);
  assert.deepEqual([sh.acks, sh.store.writes], [[], 0]);
});
