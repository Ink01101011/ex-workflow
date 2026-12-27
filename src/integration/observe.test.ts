// One look at a running attempt (C3-spec section 3; cases X4, X5, X8 to X11, X50, X53, X54, X56), on the
// real engine, with the fake host.
import { test } from "node:test";
import assert from "node:assert/strict";
import { sampleReport } from "../common/adlc/fixtures.ts";
import { addItem } from "../core/items/record.ts";
import { releaseItem } from "../core/items/release.ts";
import { init } from "../core/methodology.ts";
import type { Methodology, WorkflowState } from "../core/types.ts";
import { kanban } from "../methodologies/kanban/index.ts";
import { dispatchReady } from "./dispatch.ts";
import { fakeHost, memoryStore, type FakeHostOptions } from "./fake-host.ts";
import { at, optionsFixture } from "./fixtures.ts";
import { observeAttempt } from "./observe.ts";
import type { IntegratedOptions } from "./options.ts";
import type { HostPorts, Receipt, StartOrder } from "./ports.ts";
import { readRecord, writeRecord, type Answer, type Attempt, type Hold } from "./record.ts";

type State = WorkflowState<string>;
const SRM = "service-request-manager";
const m = kanban() as unknown as Methodology<unknown, string>;
const options = optionsFixture();

const fail = async (): Promise<never> => {
  throw new Error("down");
};
function value<T>(r: Answer<T>): T {
  if (!r.ok) throw new Error(JSON.stringify(r.refusals));
  return r.value;
}
function board(): State {
  let s = init({ methodology: m, config: {}, now: at(0) }).state;
  s = addItem(s, { id: "T-1", title: "card", acceptance: ["A"] }, SRM, at(0));
  return m.ceremonies["replenishment"]!(s, { by: SRM, now: at(0), items: ["T-1"] }).state;
}
/** The receipt of an accepted run. */
function receiptFor({ envelope }: StartOrder, over: object = {}): Receipt {
  const { identity, revisions } = envelope;
  const { handoff: _h, startedAt: _s, endedAt: _e, ...base } = sampleReport();
  const found = { commit: "1".repeat(40), artifactDigest: `sha256:${"d".repeat(64)}` };
  const report = {
    ...base,
    identity,
    inputDigest: revisions.inputDigest,
    observedAt: at(5),
    evidence: base.evidence.map(({ verifier: _v, ...e }) => ({
      ...e,
      ...found,
      kind: "test-output",
      attemptId: identity.attemptId,
      at: at(4),
    })),
    handoff: {
      item: identity.itemId,
      role: identity.role,
      produced: [],
      notes: "n",
      do_not: [],
      open_questions: [],
    },
    ...over,
  };
  return { report, artifact: { hostId: "host-1", ...found } };
}

async function bench(facts: FakeHostOptions["facts"] = {}, plan?: "late") {
  const h = fakeHost({ now: at(1), facts });
  const store = memoryStore(board());
  const ports: HostPorts = { ...h, store };
  if (plan === "late") h.holdStart();
  const launched = dispatchReady(ports, options, "h-1", 1);
  // a start that is held back does not let the dispatch return
  if (plan === "late") await new Promise((done) => setImmediate(done));
  else value(await launched);
  const stateOf = async () => (await store.load()).state;
  const attemptOf = async (): Promise<Attempt> =>
    Object.values(value(readRecord(await stateOf()))!.attempts)[0]!;
  const { ref, lease } = await attemptOf();
  const hold: Hold = { attemptId: ref.attemptId, holder: "h-1", token: lease!.token };
  return {
    h,
    store,
    ports,
    hold,
    stateOf,
    attemptOf,
    /** `finish` with a receipt made from the order */
    finish: (over: object = {}) => h.finish(ref.attemptId, () => receiptFor(h.starts[0]!, over)),
    look: async (over: Partial<HostPorts> = {}, o: IntegratedOptions = options, held = hold) =>
      value(await observeAttempt({ ...ports, ...over }, o, held)),
    /** outcome, tokens of its lines, open questions, starts, held reservations */
    async sum() {
      const s = await stateOf();
      const { attempts, ledger } = value(readRecord(s))!;
      return [
        Object.values(attempts).map((a) => a.outcome ?? a.state),
        s.accounting.map((a) => a.tokensIn + a.tokensOut),
        s.pending.length,
        h.starts.length,
        Object.values(ledger.lines).filter((l) => l.status === "reserved").length,
      ];
    },
  };
}
type Bench = Awaited<ReturnType<typeof bench>>;
const reserved = async (b: Bench) =>
  Object.values(value(readRecord(await b.stateOf()))!.ledger.lines)[0]!.reserved;
const runnerWith = ({ h }: Bench, over: Partial<HostPorts["runner"]>): Partial<HostPorts> => ({
  runner: { ...h.runner, ...over },
});
const methods = ({ h }: Bench) => h.calls.map((c) => c.method);

test("X8: a run that is alive is left alone, and nothing is written", async () => {
  const b = await bench();
  const { writes } = b.store;
  assert.equal(await b.look(), "running");
  assert.deepEqual(await b.sum(), [["running"], [], 0, 1, 1]);
  assert.equal(b.store.writes, writes);
});

test("X4: an attempt the host does not know is sealed: nothing charged, nobody asked", async () => {
  const b = await bench({}, "late");
  assert.equal(await b.look(), "ended");
  assert.deepEqual(await b.sum(), [["never-started"], [], 0, 0, 0]);
  const { items } = await b.stateOf();
  assert.equal(items["T-1"]!.status, "todo");
  // the facts vouch for each of the two answers, so they come after it
  assert.deepEqual(methods(b).slice(-4), ["status", "facts", "cancel", "facts"]);
  // the start that was on its way finds the seal
  b.h.releaseStart();
  assert.equal(b.h.starts.length, 0);
});

test("X5: without seals or on another table it is unknown: charged and asked", async () => {
  const other = await bench({}, "late");
  other.h.wipe();
  for (const b of [await bench({ seals: false }, "late"), other]) {
    assert.equal(await b.look(), "ended");
    assert.deepEqual(await b.sum(), [["unknown"], [await reserved(b)], 1, 0, 0]);
    assert.ok(!methods(b).includes("cancel"));
    assert.match((await b.stateOf()).pending[0]!.question, /cannot prove that it never ran/);
  }
});

test("X53, X54: a table lost after the answer proves nothing; facts that throw mean wait", async () => {
  const cancelled = await bench({}, "late");
  const cancel: HostPorts["runner"]["cancel"] = async (...given) => {
    const answer = await cancelled.h.runner.cancel(...given);
    cancelled.h.wipe();
    return answer;
  };
  assert.equal(await cancelled.look(runnerWith(cancelled, { cancel })), "ended");
  assert.deepEqual((await cancelled.sum())[0], ["unknown"]);

  const running = await bench();
  running.h.wipe();
  assert.equal(await running.look(), "ended");
  assert.deepEqual(await running.sum(), [["unknown"], [await reserved(running)], 1, 1, 0]);

  for (const calls of [1, 2]) {
    const b = await bench({}, "late");
    let n = 0;
    const facts = async () => {
      if (++n === calls) throw new Error("facts");
      return b.h.facts();
    };
    assert.equal(await b.look({ facts }), "waiting");
    assert.deepEqual((await b.sum())[0], ["running"]);
    assert.equal(await b.look(), "ended");
    assert.deepEqual((await b.sum())[0], ["never-started"]);
  }
});

test("X9, X56: lost, forgotten or not known any more: charged once, asked once", async () => {
  const ends: Array<[(b: Bench) => void, RegExp]> = [
    [(b) => b.h.finish(b.hold.attemptId, "lose"), /ended, and its host lost the result/],
    [(b) => b.h.restart(), /was lost by its host/],
  ];
  for (const [end, why] of ends) {
    const b = await bench();
    end(b);
    assert.equal(await b.look(), "ended");
    assert.deepEqual(await b.sum(), [["unknown"], [await reserved(b)], 1, 1, 0]);
    assert.match((await b.stateOf()).pending[0]!.question, why);
    assert.equal(await b.look(), "let-go");
    assert.deepEqual(await b.sum(), [["unknown"], [await reserved(b)], 1, 1, 0]);
  }
  const h = fakeHost({ now: at(1) });
  h.script("T-1", "forget");
  const store = memoryStore(board());
  const ports = { ...h, store };
  const [hold] = value(await dispatchReady(ports, options, "h-1", 1)).holds;
  assert.equal(value(await observeAttempt(ports, options, hold!)), "ended");
  const [a] = Object.values(value(readRecord((await store.load()).state))!.attempts);
  assert.equal(a!.outcome, "unknown");
});

test("X11: a receipt that is there is committed, also when the host knows nothing else", async () => {
  const unknown = async () => ({ kind: "unknown" as const, message: "m" });
  for (const status of [undefined, unknown, fail]) {
    const b = await bench();
    b.finish();
    const ports = status ? runnerWith(b, { status }) : {};
    const o = { ...options, unreachableMs: 0 };
    assert.equal(await b.look(ports, o), "ended");
    assert.deepEqual((await b.sum()).slice(0, 1), [["accepted"]]);
    assert.equal(methods(b).at(-1), "acknowledge");
  }
});

test("X11: a receipt does not wait for facts that it does not need", async () => {
  const b = await bench();
  b.finish();
  const facts = fail;
  assert.equal(await b.look({ facts }), "ended");
  assert.deepEqual((await b.sum())[0], ["accepted"]);
});

test("X10: a host out of reach is waited for, then the attempt is unknown", async () => {
  const down = async (b: Bench, which: string): Promise<Partial<HostPorts>> => {
    if (which === "receipts") {
      b.finish();
      return { receipts: { ...b.h.receipts, read: fail } };
    }
    return runnerWith(b, { [which]: fail });
  };
  for (const which of ["status", "receipts"]) {
    const b = await bench();
    const over = await down(b, which);
    // the same port objects, as a real caller has
    const look = () => b.look(over);
    assert.equal(await look(), "waiting", which);
    b.h.clock.advance(899_999);
    assert.equal(await look(), "waiting", which);
    b.h.clock.advance(1);
    assert.equal(await look(), "ended", which);
    assert.deepEqual(await b.sum(), [["unknown"], [await reserved(b)], 1, 1, 0], which);
    assert.match((await b.stateOf()).pending[0]!.question, /out of reach for too long/);
  }
  const b = await bench({}, "late");
  const over = runnerWith(b, { cancel: fail });
  assert.equal(await b.look(over), "waiting");
  b.h.clock.advance(900_000);
  assert.equal(await b.look(over), "ended");
  assert.deepEqual((await b.sum())[0], ["unknown"]);
});

test("X10: the wait starts again after the host was reached", async () => {
  const b = await bench();
  let up = false;
  const status: HostPorts["runner"]["status"] = async (...given) => {
    if (!up) throw new Error("down");
    return b.h.runner.status(...given);
  };
  const over = runnerWith(b, { status });
  await b.look(over);
  b.h.clock.advance(800_000);
  up = true;
  assert.equal(await b.look(over), "running");
  up = false;
  b.h.clock.advance(200_000);
  assert.equal(await b.look(over), "waiting");
  b.h.clock.advance(899_999);
  assert.equal(await b.look(over), "waiting");
  b.h.clock.advance(1);
  assert.equal(await b.look(over), "ended");
});

test("X10: a status that answers does not renew the wait for a receipt out of reach", async () => {
  const b = await bench();
  b.h.restart();
  const read = fail;
  const over = { receipts: { ...b.h.receipts, read } };
  assert.equal(await b.look(over), "waiting", "a receipt may be there");
  b.h.clock.advance(500_000);
  assert.equal(await b.look(over), "waiting");
  b.h.clock.advance(400_000);
  assert.equal(await b.look(over), "ended");
});

test("X10: a clock that goes back ends nothing early and does not stop the wait", async () => {
  const b = await bench();
  let now = 1_000_000;
  const status = fail;
  const over = { ...runnerWith(b, { status }), clock: { ...b.h.clock, now: () => at(now) } };
  assert.equal(await b.look(over), "waiting");
  now = 10_000;
  assert.equal(await b.look(over), "waiting");
  now += 899;
  assert.equal(await b.look(over), "waiting");
  now += 1;
  assert.equal(await b.look(over), "ended");
});

test("X50: a report that cannot be read is noted; unknown after the grace time", async () => {
  const b = await bench();
  b.finish({ contractVersion: 99 });
  assert.equal(await b.look(), "waiting");
  assert.equal((await b.attemptOf()).refused?.count, 1);
  b.h.clock.advance(59_999);
  assert.equal(await b.look(), "waiting");
  // a moment out of reach does not give it more time
  const read = fail;
  assert.equal(await b.look({ receipts: { ...b.h.receipts, read } }), "waiting");
  b.h.clock.advance(1);
  assert.equal(await b.look(), "ended");
  assert.equal((await b.attemptOf()).refused?.count, 1);
  assert.deepEqual(await b.sum(), [["unknown"], [await reserved(b)], 1, 1, 0]);
  assert.match((await b.stateOf()).pending[0]!.question, /ended without a receipt/);
  assert.ok(!methods(b).includes("acknowledge"));
});

test("X50: a run that is seen alive again starts the wait for its receipt again", async () => {
  const b = await bench();
  b.finish();
  let alive = false;
  const status: HostPorts["runner"]["status"] = async (...given) =>
    alive ? { kind: "running" } : b.h.runner.status(...given);
  const receipts = { ...b.h.receipts, read: async () => ({ kind: "none" as const }) };
  const over = { ...runnerWith(b, { status }), receipts };
  assert.equal(await b.look(over), "waiting");
  alive = true;
  assert.equal(await b.look(over), "running");
  alive = false;
  b.h.clock.advance(60_000);
  assert.equal(await b.look(over), "waiting");
});

test("the limits are the operator's; one that is no time is the default", async () => {
  const none = async () => ({ kind: "none" as const });
  for (const [ms, want] of [
    [0, "ended"],
    [Number.NaN, "waiting"],
    [-1, "waiting"],
    ["0", "waiting"],
  ] as const) {
    const b = await bench();
    b.finish();
    const o = { ...options, receiptGraceMs: ms as number };
    assert.equal(await b.look({ receipts: { ...b.h.receipts, read: none } }, o), want, `${ms}`);
  }
});

test("two supervisors in one process wait each for themselves", async () => {
  const b = await bench();
  const status = fail;
  const over = runnerWith(b, { status });
  await b.look(over);
  b.h.clock.advance(900_000);
  const state = await b.stateOf();
  const record = value(readRecord(state))!;
  const [a] = Object.values(record.attempts);
  const lease = { ...a!.lease!, holder: "h-2" };
  const next = writeRecord(state, {
    ...record,
    attempts: { [b.hold.attemptId]: { ...a!, lease } },
  });
  await b.store.save(next, (await b.store.load()).revision);
  const mine = { ...b.hold, holder: "h-2" };
  assert.equal(await b.look(over, options, mine), "waiting");
});

test("junk from the host is no proof: unknown, and never a throw", async () => {
  const throws = Object.defineProperty({}, "kind", {
    get() {
      throw new Error("getter");
    },
  });
  const junk: unknown[] = [
    undefined,
    null,
    7,
    "absent",
    {},
    [],
    { kind: "ok" },
    { kind: ["absent"] },
  ];
  for (const bad of junk) {
    const status = await bench({}, "late");
    assert.equal(
      await status.look(runnerWith(status, { status: async () => bad as never })),
      "ended",
    );
    assert.deepEqual((await status.sum())[0], ["unknown"]);
    const cancel = await bench({}, "late");
    assert.equal(
      await cancel.look(runnerWith(cancel, { cancel: async () => bad as never })),
      "ended",
    );
    assert.deepEqual((await cancel.sum())[0], ["unknown"]);
    const read = await bench();
    read.finish();
    const receipts = { ...read.h.receipts, read: async () => bad as never };
    assert.equal(await read.look({ receipts }), "ended");
    assert.deepEqual((await read.sum())[0], ["unknown"]);
    const facts = await bench({}, "late");
    assert.equal(await facts.look({ facts: async () => bad as never }), "ended");
    assert.deepEqual((await facts.sum())[0], ["unknown"]);
  }
  const b = await bench();
  assert.equal(await b.look(runnerWith(b, { status: async () => throws as never })), "waiting");
  b.finish();
  const receipts = { ...b.h.receipts, read: async () => ({ kind: "receipt" }) as never };
  assert.equal(await b.look({ receipts }), "ended");
  assert.deepEqual((await b.sum())[0], ["unknown"]);
  // a method that throws at once is a host out of reach too
  const sync = await bench();
  const status = () => {
    throw new Error("sync");
  };
  assert.equal(await sync.look(runnerWith(sync, { status })), "waiting");
});

test("a start that arrives while it is being sealed is stopped, not ended", async () => {
  const b = await bench({}, "late");
  const cancel: HostPorts["runner"]["cancel"] = async (...given) => {
    b.h.releaseStart();
    return b.h.runner.cancel(...given);
  };
  assert.equal(await b.look(runnerWith(b, { cancel })), "waiting");
  assert.deepEqual(await b.sum(), [["running"], [], 0, 1, 1]);
  b.finish();
  assert.equal(await b.look(), "ended");
  assert.deepEqual((await b.sum())[0], ["accepted"]);
});

test("an attempt that never started is asked about when a cancel was requested", async () => {
  const b = await bench({}, "late");
  const { state, revision } = await b.store.load();
  const record = value(readRecord(state))!;
  const a = record.attempts[b.hold.attemptId]!;
  const cancel = { by: "human", reason: "not now", at: at(2) };
  const attempts = { [b.hold.attemptId]: { ...a, cancel } };
  await b.store.save(writeRecord(state, { ...record, attempts }), revision);
  assert.equal(await b.look(), "ended");
  assert.deepEqual(await b.sum(), [["never-started"], [], 1, 0, 0]);
});

test("an item that left its run: unknown ends as left, charged once; sealed costs nothing", async () => {
  const release = async (b: Bench) => {
    const { state, revision } = await b.store.load();
    const freed = releaseItem(state, m, { item: "T-1", by: "human", reason: "r" }, at(3)).state;
    await b.store.save(freed, revision);
  };
  const lost = await bench();
  await release(lost);
  lost.h.restart();
  assert.equal(await lost.look(), "ended");
  assert.deepEqual(await lost.sum(), [["left"], [await reserved(lost)], 1, 1, 0]);
  const never = await bench({}, "late");
  await release(never);
  assert.equal(await never.look(), "ended");
  assert.deepEqual(await never.sum(), [["never-started"], [], 0, 0, 0]);
});

test("a verify attempt whose end is unknown is charged and moves nothing", async () => {
  const b = await bench();
  const { state, revision } = await b.store.load();
  const record = value(readRecord(state))!;
  const verify = { ...record.attempts[b.hold.attemptId]!, purpose: "verify" as const };
  const attempts = { [b.hold.attemptId]: verify };
  await b.store.save(writeRecord(state, { ...record, attempts }), revision);
  b.h.restart();
  assert.equal(await b.look(), "ended");
  assert.deepEqual(await b.sum(), [["unknown"], [await reserved(b)], 0, 1, 0]);
  assert.deepEqual((await b.stateOf()).items, state.items);
});

test("X18: whoever lost the lease lets go, before and after the host has answered", async () => {
  const b = await bench();
  assert.equal(await b.look({}, options, { ...b.hold, token: 9 }), "let-go");
  assert.equal(methods(b).filter((x) => x === "status").length, 0);
  // the lease moves on while the host is asked
  for (const plan of [undefined, "late"] as const) {
    const c = await bench({}, plan);
    if (!plan) c.h.restart();
    const move = async () => {
      const { state, revision } = await c.store.load();
      const record = value(readRecord(state))!;
      const a = record.attempts[c.hold.attemptId]!;
      const lease = { ...a.lease!, holder: "h-2", token: 2 };
      const attempts = { [c.hold.attemptId]: { ...a, lease } };
      await c.store.save(writeRecord(state, { ...record, fence: 2, attempts }), revision);
    };
    const over = plan
      ? runnerWith(c, {
          cancel: async (...given) => {
            await move();
            return c.h.runner.cancel(...given);
          },
        })
      : runnerWith(c, {
          status: async (...given) => {
            await move();
            return c.h.runner.status(...given);
          },
        });
    assert.equal(await c.look(over), "let-go");
    assert.deepEqual((await c.sum())[0], ["running"]);
  }
});

test("a state that others keep changing: the attempt is let go for now", async () => {
  const b = await bench();
  b.h.restart();
  const save = async () => ({ kind: "conflict" as const });
  assert.equal(await b.look({ store: { ...b.store, save } as never }), "let-go");
  assert.deepEqual((await b.sum())[0], ["running"]);
});

test("a refusal that no other runner explains goes to the caller, and the attempt stays", async () => {
  const b = await bench();
  const code = async (ports: HostPorts, o: IntegratedOptions, hold: Hold) => {
    const r = await observeAttempt(ports, o, hold);
    return r.ok ? r.value : r.refusals.map((x) => x.code).join();
  };
  assert.equal(await code(b.ports, options, { ...b.hold, attemptId: "b" }), "unknown-attempt");
  const none = memoryStore({ ...(await b.stateOf()), ext: {} } as State);
  assert.equal(await code({ ...b.ports, store: none }, options, b.hold), "unknown-attempt");
  const broken = memoryStore({ ...(await b.stateOf()), ext: { integrated: 1 } } as State);
  assert.equal(await code({ ...b.ports, store: broken }, options, b.hold), "invalid-record");
  const rule = {
    id: "never",
    severity: "error" as const,
    check: (_s: State, a: { type: string }) =>
      a.type === "item.complete"
        ? [{ rule: "never", severity: "error" as const, message: "no", fix: "none" }]
        : [],
  };
  const strict = { ...m, rules: [...m.rules, rule] } as unknown as Methodology<unknown, string>;
  const o = optionsFixture({ methodologyAt: () => strict });
  b.finish();
  assert.equal(await code(b.ports, o, b.hold), "engine-refused");
  assert.deepEqual((await b.sum())[0], ["running"]);
  assert.ok(!methods(b).includes("acknowledge"));
});

test("X61: fenced although the lease of the state is ours: an older copy, so unknown and asked", async () => {
  for (const cancelled of [false, true]) {
    const b = await bench();
    if (cancelled) b.h.restart();
    await b.h.runner.status((await b.attemptOf()).ref, 5);
    assert.equal(await b.look(), "ended");
    const [outcomes, lines, questions, starts, held] = await b.sum();
    assert.deepEqual([outcomes, questions, starts, held], [["unknown"], 1, 1, 0]);
    assert.deepEqual(lines, [await reserved(b)]);
    const [question] = (await b.stateOf()).pending;
    assert.match(question!.question, /this state is an older copy/);
    assert.match(question!.question, /it may still be running/);
  }
});

test("X61: a receipt that is there wins over the older copy", async () => {
  const b = await bench();
  b.finish();
  await b.h.runner.status((await b.attemptOf()).ref, 5);
  assert.equal(await b.look(), "ended");
  assert.deepEqual((await b.sum())[0], ["accepted"]);
});
