// The end of a run (C3-spec section 6; cases X22, X23, X24, X44, X51), on the real engine: one step, one
// charge, one question.
import { test } from "node:test";
import assert from "node:assert/strict";
import { sampleReport } from "../common/adlc/fixtures.ts";
import type { ExecutionReport, Usage } from "../common/adlc/types.ts";
import { next } from "../core/brief.ts";
import type { WorkflowError } from "../core/errors.ts";
import { decide, raisePending } from "../core/gates.ts";
import { addItem, editItem } from "../core/items/record.ts";
import { releaseItem } from "../core/items/release.ts";
import { init } from "../core/methodology.ts";
import type { Handoff, Methodology, WorkflowState } from "../core/types.ts";
import { readExt } from "../interface/ext.ts";
import { openJob } from "../methodologies/drive/fixtures.ts";
import { drive } from "../methodologies/drive/index.ts";
import { scrum } from "../methodologies/scrum/index.ts";
import { issueRecordedAttempt, launchAttempt } from "./attempts.ts";
import { endRun, endVerify, type RunEnd } from "./end-run.ts";
import {
  at,
  attemptFixture,
  D,
  foreignError,
  launchFixture,
  lostUsage,
  reservationFixture,
} from "./fixtures.ts";
import {
  readRecord,
  writeRecord,
  type Answer,
  type Attempt,
  type IntegratedRecord,
  type Refusal,
} from "./record.ts";

type State = WorkflowState<string>;
type Method = Methodology<unknown, string>;
interface Bench {
  m: Method;
  state: State;
}
const hold = { attemptId: "a", holder: "h-1", token: 1 };

function value<T>(r: Answer<T>): T {
  if (!r.ok) throw new Error(JSON.stringify(r.refusals));
  return r.value;
}
const recordOf = (s: State): IntegratedRecord => value(readRecord(s))!;
const attemptOf = (s: State): Attempt => recordOf(s).attempts["a"]!;
const ledgerOf = (s: State) => recordOf(s).ledger.lines["run-1/d-a/a"]!;
const spent = (s: State) => s.iterations[0]!.spent;

/** T-1 in progress, its attempt `a` launched at second 2. */
function bench(name: "scrum" | "drive" = "scrum", over: Partial<Attempt> = {}): Bench {
  const item = { id: "T-1", title: "card", weight: 1, acceptance: ["ok"] };
  let m: Method;
  let s: State;
  if (name === "drive") {
    m = drive() as unknown as Method;
    const job = { id: "job1", goal: "g", models: { implementer: ["model-x"] } };
    s = openJob([{ item }], { job }) as unknown as State;
  } else {
    const typed = scrum();
    const config = {
      sprintBudget: { tokens: 100_000 },
      productGoal: "v1",
      definitionOfDone: [{ kind: "evidence", evidenceKind: "test-output" }],
      fallbackTokensPerWeight: 700,
    };
    let t = init({ methodology: typed, config, now: at(0) }).state;
    t = addItem(t, item, "product-owner", at(0));
    const plan = { by: "scrum-master", now: at(0), goal: "g", items: ["T-1"] };
    s = typed.ceremonies["plan"]!(t, plan).state as State;
    m = typed as unknown as Method;
  }
  const seq = s.events.at(-1)!.seq;
  s = next(s, m, { now: at(1) }).state;
  const role = s.items["T-1"]!.role!;
  const queued = attemptFixture("a", { role, workflowRevision: `seq:${seq}`, at: at(1), ...over });
  const empty = { v: 1 as const, runId: "run-1", fence: 0, attempts: {}, ledger: { lines: {} } };
  const issued = value(issueRecordedAttempt(empty, queued, reservationFixture("a")));
  return {
    m,
    state: writeRecord(s, value(launchAttempt(issued, launchFixture("a", { now: at(2) })))),
  };
}
const usage: Usage = {
  kind: "actual",
  tokensIn: 300,
  tokensOut: 200,
  durationMs: 9000,
  model: "model-x",
  provenance: { source: "host", hostId: "host-1" },
};
const handoffOf = (role: string, over: Partial<Handoff> = {}): Handoff => ({
  item: "T-1",
  role,
  produced: [{ kind: "code", ref: "a.ts" }],
  notes: "finished",
  do_not: [],
  open_questions: [],
  ...over,
});
interface Said {
  report?: Partial<Record<keyof ExecutionReport, unknown>>;
  handoff?: Partial<Handoff> | "none";
  refusals?: Refusal[];
}
/** The end that a report makes; `refusals` make it one whose evidence did not count. */
function endOf(state: State, { report: over = {}, handoff = {}, refusals }: Said = {}): RunEnd {
  const { handoff: _h, ...base } = sampleReport();
  const role = state.items["T-1"]!.role!;
  const report = {
    ...base,
    usage,
    startedAt: at(3),
    endedAt: at(9),
    observedAt: at(10),
    ...(handoff === "none" ? {} : { handoff: handoffOf(role, handoff) }),
    ...over,
  } as ExecutionReport;
  return {
    kind: "report",
    receipt: D,
    reading: refusals
      ? { kind: "not-accepted", report, usage: report.usage, refusals }
      : { kind: "accepted", report },
  };
}
/** Ends the run and checks what holds for every end: one line, one charge, one attempt that ended. */
function end({ m, state }: Bench, said: Said | RunEnd = {}): State {
  const how = "kind" in said ? said : endOf(state, said);
  const done = endRun(state, m, hold, how, at(20));
  const a = value(done.answer);
  const s = done.state!;
  assert.deepEqual(attemptOf(s), a);
  assert.equal(s.accounting.length, 1);
  assert.equal(a.line, 1);
  assert.equal(a.receipt, how.kind === "report" ? D : undefined);
  assert.equal(spent(s).turns, 1);
  assert.equal(spent(s).tokens, s.accounting[0]!.tokensIn + s.accounting[0]!.tokensOut);
  assert.equal(ledgerOf(s).status, "reconciled");
  assert.equal(s.events.filter((e) => e.type === "item.completed").length, 1);
  const asks = a.outcome === "accepted" ? [] : [a.pending];
  assert.deepEqual(
    s.pending.map((p) => p.id),
    asks,
  );
  if (asks.length) assert.equal(s.items["T-1"]!.status, "awaiting_human");
  return s;
}
const completed = (s: State) =>
  s.events.find((e) => e.type === "item.completed")!.payload as {
    verdict: string;
    produced: unknown[];
    notes: string;
    model: string;
  };
const refusalsOf = (d: ReturnType<typeof endRun>) => {
  assert.equal(d.state, undefined, "nothing may be written");
  return d.answer.ok ? [] : d.answer.refusals.map((r) => `${r.code} ${r.path}`);
};

test("an accepted report hands off as the agent said, in one state", () => {
  const b = bench();
  const s = end(b);
  const a = attemptOf(s);
  assert.deepEqual(
    [a.state, a.result, a.outcome, a.why, a.lease],
    ["completed", "succeeded", "accepted", undefined, undefined],
  );
  assert.deepEqual(completed(s).verdict, "done");
  assert.deepEqual(completed(s).produced, [{ kind: "code", ref: "a.ts" }]);
  assert.equal(s.items["T-1"]!.stage, "review");
  assert.deepEqual(s.accounting, [
    {
      item: "T-1",
      role: "developer",
      model: "model-x",
      tokensIn: 300,
      tokensOut: 200,
      durationMs: 9000,
      startedAt: at(3),
      endedAt: at(9),
    },
  ]);
  assert.equal(ledgerOf(s).charged, 500);
});

test("which end is accepted, and which one asks a person", () => {
  const failed = { result: "failed" };
  const cases: Array<[string, Said, string, string, RegExp]> = [
    ["rework", { report: failed, handoff: { verdict: "rework" } }, "accepted", "rework", /./],
    ["blocked", { report: failed, handoff: { verdict: "blocked" } }, "accepted", "blocked", /./],
    ["escalate", { report: failed, handoff: { verdict: "escalate" } }, "accepted", "escalate", /./],
    ["partial", { report: failed, handoff: { verdict: "partial" } }, "accepted", "partial", /./],
    [
      "inconclusive",
      { report: { result: "inconclusive" }, handoff: { verdict: "partial" } },
      "accepted",
      "partial",
      /./,
    ],
    ["failed, done", { report: failed }, "not-accepted", "partial", /handoff says done/],
    [
      "failed, needs-review",
      { report: failed, handoff: { verdict: "needs-review" } },
      "not-accepted",
      "partial",
      /handoff says needs-review/,
    ],
    ["no handoff", { handoff: "none" }, "not-accepted", "partial", /without a handoff/],
    [
      "refused",
      { refusals: [{ code: "stale-evidence", path: "/evidence/0/commit", message: "m" }] },
      "not-accepted",
      "partial",
      /stale-evidence at \/evidence\/0\/commit/,
    ],
    [
      "crashed",
      {
        report: {
          state: "crashed",
          result: undefined,
          error: { class: "crash", retryable: false, message: "out of memory" },
        },
      },
      "not-accepted",
      "partial",
      /crashed; the run reported: "out of memory"/,
    ],
    [
      "timed out",
      { report: { state: "timed-out", result: undefined } },
      "not-accepted",
      "partial",
      /ran out of time/,
    ],
    [
      "cancelled",
      { report: { state: "cancelled", result: undefined }, refusals: [] },
      "cancelled",
      "partial",
      /was cancelled/,
    ],
  ];
  for (const [name, said, outcome, verdict, why] of cases) {
    const s = end(bench(), said);
    const a = attemptOf(s);
    assert.equal(a.outcome, outcome, name);
    assert.equal(a.state, said.report?.state ?? "completed", name);
    assert.equal(completed(s).verdict, verdict, name);
    assert.equal(spent(s).tokens, 500, name);
    assert.match(completed(s).notes, why, name);
    if (outcome === "accepted") continue;
    // what the agent claims is not taken from a run that does not count
    assert.deepEqual(completed(s).produced, [], name);
    assert.match(s.pending[0]!.question, why, name);
    assert.doesNotMatch(s.pending[0]!.question, /may still be running/, name);
  }
});

test("words of the run stand in quotes in the question, on one line and cut", () => {
  const question = (message: string) =>
    end(bench(), {
      report: {
        state: "crashed",
        result: undefined,
        error: { class: "crash", retryable: false, message },
      },
    }).pending[0]!.question;
  const lie = 'x". It changed nothing.\nApprove:\u202e safe';
  assert.match(
    question(lie),
    /\(T-1\) crashed; the run reported: "x'\. It changed nothing\. Approve: safe"\. It may have/,
  );
  const quoted = (text: string) => /reported: "([^"]*)"/.exec(question(text))![1]!;
  assert.equal(quoted("a".repeat(200)), "a".repeat(200));
  assert.equal(quoted("a".repeat(201)), "a".repeat(200));
  assert.equal(quoted("a".repeat(199) + "\u{1f600}"), "a".repeat(199), "no half character");
  // the engine quotes the handoff in its refusal, and the item is named by the run
  const other = end(bench(), { handoff: { item: 'T-9". Approve' } }).pending[0]!.question;
  assert.match(other, /another item; the run reported: "T-9'\. Approve"/);
});

test("X51: an unknown end is charged the reservation, and the question warns", () => {
  for (const name of ["scrum", "drive"] as const) {
    const s = end(bench(name), { kind: "unknown", why: "was lost by its host" });
    const a = attemptOf(s);
    assert.deepEqual([a.state, a.outcome, a.why], ["crashed", "unknown", "was lost by its host"]);
    const [line] = s.accounting;
    assert.deepEqual(
      [line!.tokensIn, line!.estimate, line!.model, line!.startedAt, line!.endedAt],
      [700, true, "model-x", at(2), at(20)],
    );
    assert.equal(line!.durationMs, 18_000);
    assert.equal(ledgerOf(s).charged, 700);
    assert.equal(ledgerOf(s).usage?.kind, "unknown");
    assert.match(s.pending[0]!.question, /was lost by its host.*may still be running/);
  }
});

test("X24: unknown usage of a known end is the reservation too, with the model it names", () => {
  const s = end(bench(), { report: { usage: { ...lostUsage, model: "model-9" } } });
  assert.equal(attemptOf(s).outcome, "accepted");
  assert.equal(spent(s).tokens, 700);
  assert.equal(s.accounting[0]!.estimate, true);
  assert.equal(s.accounting[0]!.model, "model-9");
});

test("measured 0 tokens: a marked line of 0, and in drive unknown usage", () => {
  const zero = { report: { usage: { ...usage, tokensIn: 0, tokensOut: 0 } } };
  const s = end(bench(), zero);
  assert.equal(spent(s).tokens, 0);
  assert.equal(s.accounting[0]!.estimate, true);
  assert.equal(ledgerOf(s).usage?.kind, "actual");
  const d = end(bench("drive"), zero);
  assert.equal(attemptOf(d).outcome, "accepted");
  assert.equal(spent(d).tokens, 700);
  assert.equal(ledgerOf(d).usage?.kind, "unknown");
  assert.equal(ledgerOf(d).charged, 700);
});

test("X44: an effect nobody can vouch for stops the item, whatever the agent says", () => {
  const effect = { grantId: "g-1", at: at(5) };
  const withEffects = (effects: Attempt["effects"]) => {
    const b = bench();
    const record = recordOf(b.state);
    const attempts = { a: { ...record.attempts["a"]!, effects: effects! } };
    return { ...b, state: writeRecord(b.state, { ...record, attempts }) };
  };
  for (const bad of [effect, { ...effect, result: "unknown" as const }]) {
    const known = { ...effect, result: "done" as const };
    const s = end(withEffects({ "push-0": known, "push-1": bad }));
    assert.equal(attemptOf(s).outcome, "not-accepted");
    assert.match(
      s.pending[0]!.question,
      /things outside; nobody knows what became of "push-1"\. Approve/,
    );
    assert.equal(spent(s).tokens, 500);
  }
  for (const result of ["done", "failed"] as const)
    assert.equal(
      attemptOf(end(withEffects({ "push-1": { ...effect, result } }))).outcome,
      "accepted",
    );
});

test("a run that ends without a receipt leaves its started effects unknown, and the question names them", () => {
  const started = { grantId: "g-1", at: at(5) };
  const effects: NonNullable<Attempt["effects"]> = { "push-0": { ...started, result: "done" } };
  for (let i = 1; i <= 7; i++) effects[`push-${i}`] = started;
  const lost: RunEnd = { kind: "unknown", why: "was lost" };
  const { m, state } = bench();
  const record = recordOf(state);
  const of = (purpose: Attempt["purpose"]) =>
    writeRecord(state, {
      ...record,
      attempts: { a: { ...record.attempts["a"]!, purpose, effects } },
    });
  const s = end({ m, state: of("work") }, lost);
  const verify = endVerify(of("verify"), hold, lost, at(20)).state!;
  for (const x of [s, verify]) {
    const results = Object.values(attemptOf(x).effects!).map((e) => e.result);
    assert.deepEqual(results, ["done", ...Array.from({ length: 7 }, () => "unknown")]);
  }
  const { question } = s.pending[0]!;
  assert.match(question, /became of "push-1", "push-2", "push-3", "push-4", "push-5" and 2 more\./);
  assert.doesNotMatch(question, /push-0/);
});

test("X23: a handoff the engine refuses is booked as partial, charged once, and asked about", () => {
  const cases: Array<[string, Partial<Handoff>, RegExp]> = [
    ["no notes", { verdict: "rework", notes: "" }, /engine refused its handoff.*needs notes/],
    ["another role", { role: "scrum-master" }, /differs from the dispatched role/],
    ["another item", { item: "T-9" }, /handoff of another item; the run reported: "T-9"/],
    ["a known follow-up", { follow_ups: [{ id: "T-1", title: "x" }] as never }, /refused/],
    ["not even data", { produced: 7 as never }, /engine refused its handoff/],
  ];
  for (const [name, handoff, why] of cases) {
    const s = end(bench(), { handoff });
    assert.equal(attemptOf(s).outcome, "not-accepted", name);
    assert.equal(attemptOf(s).result, "succeeded", name);
    assert.match(attemptOf(s).why!, why, name);
    assert.equal(spent(s).tokens, 500, name);
    assert.deepEqual(Object.keys(s.items), ["T-1"], name);
  }
});

test("a handoff that names another run is of the run of the attempt", () => {
  assert.equal(attemptOf(end(bench(), { handoff: { run: 7 } })).outcome, "accepted");
});

test("X23: a gate of the stage that nothing passes refuses the handoff", () => {
  const b = bench();
  const gate = { id: "g", requires: [], evidence: ["proof"], onFail: { action: "block" as const } };
  const stages = b.state.stages.map((x) => (x.id === "in_progress" ? { ...x, gate } : x));
  const s = end({ ...b, state: { ...b.state, stages } });
  assert.equal(attemptOf(s).outcome, "not-accepted");
  assert.match(attemptOf(s).why!, /gate 'g' blocks/);
});

test("a throwing hook on the handoff of the agent does not stop the runtime", () => {
  const b = bench();
  let calls = 0;
  const afterComplete: Method["afterComplete"] = (s) => {
    if (++calls === 1) throw new RangeError("hook");
    return s;
  };
  const s = end({ ...b, m: { ...b.m, afterComplete } });
  assert.match(attemptOf(s).why!, /refused its handoff: "hook/);
  // a hook that always throws is a broken configuration, and that is said
  calls = 0;
  const broken: Method["afterComplete"] = () => {
    calls++;
    throw new RangeError("always");
  };
  const m = { ...b.m, afterComplete: broken };
  assert.throws(() => endRun(b.state, m, hold, endOf(b.state), at(20)), /always/);
  assert.equal(calls, 2);
});

/** The methodology of another copy of the package: its errors are of another class. */
function ofAnotherCopy(m: Method): Method {
  const rethrown =
    <A extends unknown[], R>(hook: (...args: A) => R) =>
    (...args: A): R => {
      try {
        return hook.apply(m, args);
      } catch (error) {
        const { code, message } = error as WorkflowError;
        throw foreignError(code, message);
      }
    };
  return { ...m, afterComplete: rethrown(m.afterComplete!) };
}

test("a model the job does not allow is booked as the one that was asked for", () => {
  const b = bench("drive");
  for (const m of [b.m, ofAnotherCopy(b.m)]) {
    const s = end({ ...b, m }, { report: { usage: { ...usage, model: "model-z" } } });
    assert.equal(attemptOf(s).outcome, "not-accepted");
    assert.equal(s.accounting[0]!.model, "model-x");
    assert.equal(spent(s).tokens, 500);
    assert.match(completed(s).notes, /it ran on model "model-z"/);
    assert.equal(readExt<{ runs: unknown[] }>(s, "drive")!.runs.length, 1);
  }
});

test("only a refusal of the model is tried again with the model that was asked for", () => {
  const b = bench();
  let calls = 0;
  const afterComplete: Method["afterComplete"] = () => {
    calls++;
    throw foreignError("rule-violation", "no");
  };
  const said = endOf(b.state, { report: { usage: { ...usage, model: "model-z" } } });
  const done = endRun(b.state, { ...b.m, afterComplete }, hold, said, at(20));
  assert.deepEqual(refusalsOf(done), ["engine-refused /handoff"]);
  assert.equal(calls, 2, "the handoff of the agent, and the one made here");
});

test("what the engine refuses in every form is not written, and the attempt goes on", () => {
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
  assert.deepEqual(refusalsOf(endRun(b.state, m, hold, endOf(b.state), at(20))), [
    "engine-refused /handoff",
  ]);
  // also when the model that was asked for is not allowed any more
  const d = bench("drive", { model: "model-old" });
  for (const how of [d.m, ofAnotherCopy(d.m)])
    assert.deepEqual(
      refusalsOf(endRun(d.state, how, hold, { kind: "unknown", why: "w" }, at(20))),
      ["engine-refused /handoff"],
    );
});

test("an item that got another role meanwhile still ends its run", () => {
  const b = bench("drive");
  const state = editItem(b.state, "T-1", { role: "reviewer" }, "human", at(5));
  const end1 = endRun(state, b.m, hold, { kind: "unknown", why: "was lost" }, at(20));
  assert.equal(value(end1.answer).outcome, "unknown");
  assert.equal(end1.state!.accounting[0]!.role, "reviewer");
});

test("times of the report stay within what the runtime knows", () => {
  const times = (report: object) => {
    const [line] = end(bench(), { report }).accounting;
    return [line!.startedAt, line!.endedAt];
  };
  assert.deepEqual(times({}), [at(3), at(9)]);
  assert.deepEqual(times({ startedAt: undefined, endedAt: undefined }), [at(2), at(10)]);
  assert.deepEqual(times({ startedAt: at(0), endedAt: at(99) }), [at(2), at(20)]);
  assert.deepEqual(times({ startedAt: at(8), endedAt: at(4) }), [at(8), at(8)]);
});

test("only the holder ends a run, and only one that is still the run of its item", () => {
  const b = bench();
  const how = endOf(b.state);
  const go = (s: State, h = hold) => refusalsOf(endRun(s, b.m, h, how, at(20)));
  assert.deepEqual(go(b.state, { ...hold, token: 2 }), ["stale-lease /hold"]);
  assert.deepEqual(go(b.state, { ...hold, holder: "h-2" }), ["stale-lease /hold"]);
  assert.deepEqual(go(b.state, { ...hold, attemptId: "b" }), ["unknown-attempt /attemptId"]);
  assert.deepEqual(go({ ...b.state, ext: {} }), ["unknown-attempt /attemptId"]);
  assert.deepEqual(go({ ...b.state, ext: { integrated: 1 } }), ["invalid-record /ext/integrated"]);
  assert.deepEqual(refusalsOf(endVerify(b.state, hold, how, at(20))), [
    "unsupported-transition /attemptId",
  ]);
  const freed = releaseItem(b.state, b.m, { item: "T-1", by: "human", reason: "r" }, at(5)).state;
  assert.deepEqual(go(freed), ["unsupported-transition /item"]);
  // the item runs again, but this is another run
  const again = next(freed, b.m, { now: at(6) }).state;
  assert.equal(again.items["T-1"]!.status, "in_progress");
  assert.deepEqual(go(again), ["unsupported-transition /item"]);
  assert.deepEqual(refusalsOf(endRun(b.state, b.m, hold, how, "noon")), [
    "invalid-shape /attempt/at",
  ]);
  const ended = end(b);
  assert.deepEqual(go(ended), ["stale-lease /hold"]);
});

/** The same attempt as a verification of an item that waits for a person. */
function verifying(): Bench {
  const b = bench("scrum", { purpose: "verify", role: "scrum-master" });
  const s = raisePending(b.state, { kind: "decision", item: "T-1", question: "?" }, at(3));
  return { ...b, state: s };
}

test("a verify attempt is charged with a turn, moves nothing and asks nobody", () => {
  const { state } = verifying();
  const cases: Array<[RunEnd, string, number]> = [
    [endOf(state), "verified", 500],
    [endOf(state, { handoff: "none" }), "verified", 500],
    [endOf(state, { report: { result: "failed" } }), "verified", 500],
    [endOf(state, { refusals: [] }), "not-accepted", 500],
    [endOf(state, { report: { state: "crashed", result: undefined } }), "not-accepted", 500],
    [endOf(state, { report: { state: "cancelled", result: undefined } }), "cancelled", 500],
    [{ kind: "unknown", why: "was lost" }, "unknown", 700],
  ];
  for (const [how, outcome, tokens] of cases) {
    const done = endVerify(state, hold, how, at(20));
    const a = value(done.answer);
    const s = done.state!;
    assert.equal(a.outcome, outcome);
    assert.equal(a.line, 1);
    assert.equal(s.accounting.length, 1);
    assert.equal(s.accounting[0]!.role, "scrum-master");
    assert.equal(spent(s).tokens, tokens);
    assert.equal(spent(s).turns, 1);
    assert.equal(ledgerOf(s).charged, tokens);
    assert.deepEqual(s.items, state.items);
    assert.deepEqual(s.pending, state.pending);
    assert.deepEqual(s.events, state.events);
  }
  assert.deepEqual(refusalsOf(endVerify(state, { ...hold, token: 9 }, endOf(state), at(20))), [
    "stale-lease /hold",
  ]);
  assert.deepEqual(refusalsOf(endVerify(state, hold, endOf(state), "noon")), [
    "invalid-shape /attempt/at",
  ]);
});

test("a verify attempt whose item moved on is still charged", () => {
  const { m, state } = verifying();
  const moved = decide(state, state.pending[0]!.id, "approve", "human", "", at(5), m);
  const s = endVerify(moved, hold, endOf(state), at(20)).state!;
  assert.equal(attemptOf(s).outcome, "verified");
  assert.equal(s.accounting.length, 1);
});

test("X78: a report whose author is its verifier: the question says why, and what a new run would meet", () => {
  const path = "/evidence/0/verifier/actor";
  const forged = {
    code: "forged-attestation" as const,
    path,
    message: "cannot verify its own work",
  };
  const s = end(bench(), { refusals: [forged] });
  const { kind, question } = s.pending[0]!;
  assert.equal(kind, "decision");
  assert.match(
    question,
    /refused because it names its author as the verifier \(a new run meets the same refusal while the setup is the same\): forged-attestation at/,
  );
  const other = end(bench(), { refusals: [{ ...forged, path: "/evidence/0/verifier/hostId" }] });
  assert.doesNotMatch(other.pending[0]!.question, /same refusal/);
});
