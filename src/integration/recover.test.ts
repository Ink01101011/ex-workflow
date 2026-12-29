// Recovery (C3-spec sections 3, 4 and 7; cases X4, X5, X6, X8, X9, X11, X13, X18, X53, X57): a runner dies after
// any port call, before or after the host did it, and two runners recover at the same time.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { saveState } from "../adapters/file.ts";
import { sampleReport } from "../common/adlc/fixtures.ts";
import { addItem } from "../core/items/record.ts";
import { releaseItem } from "../core/items/release.ts";
import { init } from "../core/methodology.ts";
import type { Methodology, WorkflowState } from "../core/types.ts";
import { kanban } from "../methodologies/kanban/index.ts";
import { settleLeft } from "./charge.ts";
import { dispatchReady } from "./dispatch.ts";
import {
  fakeHost,
  memoryStore,
  type FakeHost,
  type FakeHostOptions,
  type MemoryStore,
} from "./fake-host.ts";
import { at, optionsFixture } from "./fixtures.ts";
import { fileStore } from "./node-ports.ts";
import type { HostPorts, Receipt, StartOrder, StateStorePort } from "./ports.ts";
import { readRecord, type Answer, type Attempt, type IntegratedRecord } from "./record.ts";
import { recoverIntegrated } from "./recover.ts";

type State = WorkflowState<string>;
const SRM = "service-request-manager";
const m = kanban() as unknown as Methodology<unknown, string>;
const options = optionsFixture({ maxParallel: 3 });
/** longer than a lease and the skew */
const LEASE_OVER = 200_000;

function value<T>(r: Answer<T>): T {
  if (!r.ok) throw new Error(JSON.stringify(r.refusals));
  return r.value;
}
function board(ids: string[]): State {
  let s = init({ methodology: m, config: {}, now: at(0) }).state;
  for (const id of ids) s = addItem(s, { id, title: id, acceptance: ["A"] }, SRM, at(0));
  return m.ceremonies["replenishment"]!(s, { by: SRM, now: at(0), items: ids }).state;
}
function receiptFor({ envelope }: StartOrder, over: object = {}): Receipt {
  const { identity, revisions } = envelope;
  const { handoff: _h, startedAt: _s, endedAt: _e, ...base } = sampleReport();
  const found = { commit: "1".repeat(40), artifactDigest: `sha256:${"d".repeat(64)}` };
  const evidence = base.evidence.map(({ verifier: _v, ...e }) => ({
    ...e,
    ...found,
    kind: "test-output",
    attemptId: identity.attemptId,
    at: at(4),
  }));
  const handoff = {
    item: identity.itemId,
    role: identity.role,
    produced: [],
    notes: "n",
    do_not: [],
    open_questions: [],
  };
  const { inputDigest } = revisions;
  const report = { ...base, identity, inputDigest, observedAt: at(5), evidence, handoff, ...over };
  return { report, artifact: { hostId: "host-1", ...found } };
}

interface World {
  h: FakeHost;
  store: StateStorePort;
  ports: HostPorts;
}
type Setup = {
  items?: string[];
  facts?: FakeHostOptions["facts"];
  /** starts never reach the host */
  late?: boolean;
  /** what happens before the runner `h-0` is gone */
  before?: (w: World) => void | Promise<void>;
};
const memory = (state: State): StateStorePort => memoryStore(state);
const recordIn = async ({ store }: World): Promise<IntegratedRecord> =>
  value(readRecord((await store.load()).state))!;
const attemptOf = async (w: World, item = "T-1"): Promise<Attempt> =>
  Object.values((await recordIn(w)).attempts).find((a) => a.ref.itemId === item)!;
const finish = async (w: World, item: string, over: object = {}) => {
  const { attemptId } = (await attemptOf(w, item)).ref;
  const order = w.h.starts.find((o) => o.envelope.identity.attemptId === attemptId)!;
  w.h.finish(attemptId, receiptFor(order, over));
};
/** Another hand releases the item, and a plan has seen it. */
const leave = async ({ store, h }: World) => {
  const { state, revision } = await store.load();
  const freed = releaseItem(state, m, { item: "T-1", by: "human", reason: "r" }, at(3)).state;
  await store.save(settleLeft(freed, h.clock.now()), revision);
};

/** `h-0` launches everything and is gone; its leases are over. */
async function world(setup: Setup, open: (s: State) => StateStorePort | Promise<StateStorePort>) {
  const { items = ["T-1"], facts = {}, late, before } = setup;
  const h = fakeHost({ now: at(1), facts });
  const store = await open(board(items));
  const w: World = { h, store, ports: { ...h, store } };
  const all = { ...options, maxParallel: items.length };
  if (late) {
    // the starts are lost with the process
    const start = () => Promise.reject(new Error("never sent"));
    const runner = { ...h.runner, start };
    value(await dispatchReady({ ...w.ports, runner }, all, "h-0"));
  } else value(await dispatchReady(w.ports, all, "h-0"));
  await before?.(w);
  h.clock.advance(LEASE_OVER);
  return w;
}

/** What has to be the same however often a runner died. */
async function sum(w: World) {
  const { state } = await w.store.load();
  const { attempts, ledger } = value(readRecord(state))!;
  const list = Object.values(attempts).sort((a, b) => (a.ref.itemId < b.ref.itemId ? -1 : 1));
  const count = (type: string) => state.events.filter((e) => e.type === type).length;
  return {
    outcomes: list.map((a) => a.outcome ?? a.state),
    sealed: list.map((a) => a.sealed === true),
    charged: list.map(
      (a) => ledger.lines[`${a.ref.runId}/${a.ref.dispatchId}/${a.ref.attemptId}`]!.charged,
    ),
    lines: state.accounting.map((a) => [a.item, a.tokensIn + a.tokensOut]).sort(),
    steps: Object.values(state.items).map((i) => [i.id, i.status, i.stage, i.transitions.length]),
    pending: state.pending.length,
    turns: count("item.completed") + count("item.released"),
    evidence: count("evidence.accepted"),
    starts: w.h.starts.length,
    waiting: (
      await w.h.receipts.pending("x").then(async () => {
        const { runId } = value(readRecord(state))!;
        return w.h.receipts.pending(runId);
      })
    ).length,
  };
}
async function invariants(w: World) {
  const { attempts, ledger } = await recordIn(w);
  const open = Object.values(attempts).filter((a) => !a.outcome).length;
  const reserved = Object.values(ledger.lines).filter((l) => l.status === "reserved").length;
  assert.equal(reserved, open, "a reservation belongs to an open attempt");
  const ids = w.h.starts.map((o) => o.envelope.identity.attemptId);
  assert.equal(new Set(ids).size, ids.length, "one start for each attempt");
  // every receipt is stored in the state, or the host still has it
  const refs = await w.h.receipts.pending((await recordIn(w)).runId);
  for (const { envelope } of w.h.starts) {
    const { attemptId } = envelope.identity;
    if (refs.some((r) => r.attemptId === attemptId)) continue;
    const a = attempts[attemptId]!;
    const read = await w.h.receipts.read(a.ref);
    assert.equal(read.kind, "none");
    if (w.h.calls.some((c) => c.method === "acknowledge" && c.attemptId === attemptId))
      assert.ok(a.receipt ?? a.late, "acknowledged and not stored");
  }
}

const SCENARIOS: Record<string, Setup> = {
  "X4: never started": { late: true },
  "X5: never started, no seals": { late: true, facts: { seals: false } },
  "X8: alive": {},
  "X9: lost": {
    before: async (w) => w.h.finish((await attemptOf(w)).ref.attemptId, "lose"),
  },
  "X9: its host was restarted": { before: (w) => w.h.restart() },
  "X11: a receipt waits": { before: (w) => finish(w, "T-1") },
  "X53: the table is lost": { before: (w) => w.h.wipe() },
  "X57: left, and never started": { late: true, before: leave },
  "left, and alive": { before: leave },
  "left, with a receipt": {
    before: async (w) => {
      await leave(w);
      await finish(w, "T-1");
    },
  },
  "one is done, one failed, one is alive": {
    items: ["T-1", "T-2", "T-3"],
    before: async (w) => {
      await finish(w, "T-1");
      await finish(w, "T-2", { state: "crashed", result: undefined, evidence: [] });
    },
  },
};

const recover = (ports: HostPorts, holder: string) => recoverIntegrated(ports, options, holder);
/** A later runner: whoever had a lease is gone. */
async function again(w: World, holder: string) {
  w.h.clock.advance(LEASE_OVER);
  return value(await recover(w.ports, holder));
}

test("recovery gives each end its outcome, its cost and its question, and holds what is alive", async () => {
  const got: Record<string, unknown[]> = {};
  for (const [name, setup] of Object.entries(SCENARIOS)) {
    const w = await world(setup, memory);
    const holds = value(await recover(w.ports, "h-1"));
    const s = await sum(w);
    got[name] = [s.outcomes.join(), s.charged.map((c) => c > 0).join(), s.pending, holds.length];
    assert.equal(s.lines.length, s.turns, name);
    await invariants(w);
  }
  assert.deepEqual(got, {
    "X4: never started": ["never-started", "false", 0, 0],
    "X5: never started, no seals": ["unknown", "true", 1, 0],
    "X8: alive": ["running", "false", 0, 1],
    "X9: lost": ["unknown", "true", 1, 0],
    "X9: its host was restarted": ["unknown", "true", 1, 0],
    "X11: a receipt waits": ["accepted", "true", 0, 0],
    "X53: the table is lost": ["unknown", "true", 1, 0],
    "X57: left, and never started": ["left", "false", 1, 0],
    "left, and alive": ["left", "true", 1, 0],
    "left, with a receipt": ["left", "true", 1, 0],
    "one is done, one failed, one is alive": [
      "accepted,not-accepted,running",
      "true,true,false",
      1,
      1,
    ],
  });
});

// ---- a runner dies

type Hook = (name: string, run: () => Promise<unknown>) => Promise<unknown>;
/** Every call of a port goes through `hook`. */
function hooked(ports: HostPorts, hook: Hook): HostPorts {
  const wrap = <T extends object>(port: T, name: string): T =>
    new Proxy(port, {
      get(target, key) {
        const method = Reflect.get(target, key) as (...given: unknown[]) => Promise<unknown>;
        return (...given: unknown[]) =>
          hook(`${name}.${String(key)}`, () => method.apply(target, given));
      },
    });
  return {
    ...ports,
    store: wrap(ports.store, "store"),
    runner: wrap(ports.runner, "runner"),
    receipts: wrap(ports.receipts, "receipts"),
    facts: () => hook("facts", () => ports.facts()) as ReturnType<HostPorts["facts"]>,
  };
}
/** Runs a recovery whose process is gone at its call number `n`; false when it came to its end. */
async function dieAt(w: World, n: number, when: "before" | "after"): Promise<boolean> {
  let calls = 0;
  let die = () => {};
  const died = new Promise<boolean>((resolve) => (die = () => resolve(true)));
  const never = new Promise<never>(() => {});
  const ports = hooked(w.ports, async (_name, run) => {
    if (calls >= n) return never;
    if (++calls < n) return run();
    if (when === "after") await run().catch(() => {});
    die();
    return never;
  });
  return Promise.race([died, recover(ports, "h-1").then(() => false)]);
}
async function crashEverywhere(
  open: Parameters<typeof world>[1],
  names: string[],
): Promise<number> {
  let crashes = 0;
  for (const name of names) {
    const setup = SCENARIOS[name]!;
    const clean = await world(setup, open);
    value(await recover(clean.ports, "h-1"));
    await again(clean, "h-2");
    const want = await sum(clean);
    for (const when of ["before", "after"] as const)
      for (let n = 1; ; n++) {
        const w = await world(setup, open);
        const died = await dieAt(w, n, when);
        await invariants(w);
        await again(w, "h-2");
        assert.deepEqual(await sum(w), want, `${name}, ${when} call ${n}`);
        await invariants(w);
        if (!died) break;
        crashes++;
      }
  }
  return crashes;
}

test("a runner that dies at any call of its recovery changes nothing in the end", async () => {
  const crashes = await crashEverywhere(memory, Object.keys(SCENARIOS));
  // the harness has really been in each of the calls
  assert.ok(crashes > 150, `${crashes}`);
});

test("the same on files", async () => {
  const roots: string[] = [];
  const open = async (state: State) => {
    const root = await mkdtemp(path.join(tmpdir(), "exw-recover-"));
    roots.push(root);
    await saveState(root, state as WorkflowState);
    return fileStore(root);
  };
  try {
    const names = ["X4: never started", "X11: a receipt waits", "X57: left, and never started"];
    assert.ok((await crashEverywhere(open, names)) > 30);
  } finally {
    for (const root of roots) await rm(root, { recursive: true, force: true });
  }
});

test("X13: a commit whose acknowledgement was lost is acknowledged, and nothing is written", async () => {
  const w = await world(SCENARIOS["X11: a receipt waits"]!, memory);
  w.h.failNext("acknowledge", "before");
  value(await recover(w.ports, "h-1"));
  const before = await w.store.load();
  const { writes } = w.store as MemoryStore;
  assert.equal((await sum(w)).waiting, 1);
  await again(w, "h-2");
  assert.equal((await w.store.load()).revision, before.revision);
  assert.equal((w.store as MemoryStore).writes, writes);
  assert.equal((await sum(w)).waiting, 0);
});

// ---- two runners

/**
 * Runs both recoveries so that one port call is made at a time. `switches` are the numbers of the
 * calls at which the other one gets its turn. Gives how many calls there were.
 */
async function interleave(w: World, switches: readonly number[]): Promise<number> {
  const waiting: Array<Array<() => Promise<unknown>>> = [[], []];
  const portsOf = (i: number, ports: HostPorts) =>
    hooked(ports, (_name, run) => {
      return new Promise((resolve, reject) => {
        waiting[i]!.push(() => run().then(resolve, reject));
      });
    });
  const ahead = {
    ...w.h.clock,
    now: () => new Date(Date.parse(w.h.clock.now()) + LEASE_OVER).toISOString(),
  };
  const runs = [
    recover(portsOf(0, w.ports), "h-1"),
    recover(portsOf(1, { ...w.ports, clock: ahead }), "h-2"),
  ];
  let left = runs.length;
  for (const run of runs) void run.finally(() => left--).catch(() => {});
  let turn = 0;
  let n = 0;
  for (;;) {
    await new Promise((done) => setImmediate(done));
    if (!left) break;
    if (switches.includes(n)) turn = 1 - turn;
    if (!waiting[turn]!.length) turn = 1 - turn;
    const call = waiting[turn]!.shift();
    assert.ok(call, "a recovery waits for something that is no port call");
    n++;
    await call();
  }
  const [behind, other] = await Promise.all(runs);
  value(other!);
  // the one behind may meet a lease of the other: that is all it has to tell
  for (const problem of codesOf(behind!)) assert.match(problem, /^unsupported-host .*\/lease$/);
  return n;
}

test("X18: two recoveries at the same time, one with its clock ahead, in every order of few switches", async () => {
  const names = [
    "X4: never started",
    "X8: alive",
    "X9: lost",
    "X11: a receipt waits",
    "X57: left, and never started",
    "one is done, one failed, one is alive",
  ];
  let orders = 0;
  for (const name of names) {
    const setup = SCENARIOS[name]!;
    const clean = await world(setup, memory);
    await again(clean, "h-1");
    await again(clean, "h-3");
    const want = await sum(clean);
    const go = async (switches: number[]) => {
      const w = await world(setup, memory);
      const calls = await interleave(w, switches);
      await invariants(w);
      w.h.clock.advance(2 * LEASE_OVER);
      await again(w, "h-3");
      assert.deepEqual(await sum(w), want, `${name}, switches at ${switches.join()}`);
      orders++;
      return calls;
    };
    const calls = await go([]);
    for (let i = 0; i <= calls; i++) {
      await go([i]);
      for (let j = i + 1; j <= calls; j++) await go([i, j]);
    }
  }
  assert.ok(orders > 1000, `${orders}`);
});

// ---- what goes wrong stays with its attempt

const codesOf = (r: Answer<unknown>) => (r.ok ? [] : r.refusals.map((x) => `${x.code} ${x.path}`));

test("one attempt that cannot be ended does not stop the others, and is reported", async () => {
  const w = await world(SCENARIOS["one is done, one failed, one is alive"]!, memory);
  const rule = {
    id: "never",
    severity: "error" as const,
    check: (_s: State, a: { type: string; item?: string }) =>
      a.type === "item.complete" && JSON.stringify(a).includes("T-1")
        ? [{ rule: "never", severity: "error" as const, message: "no", fix: "none" }]
        : [],
  };
  const strict = { ...m, rules: [...m.rules, rule] } as unknown as Methodology<unknown, string>;
  const o = optionsFixture({ methodologyAt: () => strict });
  const { attemptId } = (await attemptOf(w)).ref;
  const r = await recoverIntegrated(w.ports, o, "h-1");
  const problem = `engine-refused /attempts/${attemptId}/handoff`;
  // by the waiting receipt, and again when it was observed
  assert.deepEqual(codesOf(r), [problem, problem]);
  const s = await sum(w);
  assert.deepEqual(s.outcomes, ["running", "not-accepted", "running"]);
  assert.equal(s.waiting, 1);
  // its lease is taken: the caller finds it in the record
  assert.equal((await attemptOf(w)).lease!.holder, "h-1");
  await invariants(w);
});

test("an error for one attempt is reported with its message, and the others go on", async () => {
  const w = await world(SCENARIOS["one is done, one failed, one is alive"]!, memory);
  const { attemptId } = (await attemptOf(w)).ref;
  let broken = 0;
  const o = optionsFixture({
    methodologyAt: () => {
      if (++broken === 1) throw new Error("operator");
      return m;
    },
  });
  const r = await recoverIntegrated(w.ports, o, "h-1");
  assert.deepEqual(codesOf(r), [`engine-refused /attempts/${attemptId}`]);
  assert.ok(!r.ok && r.refusals[0]!.message === "operator");
  // observed right after, it was committed all the same
  assert.deepEqual((await sum(w)).outcomes, ["accepted", "not-accepted", "running"]);
});

test("a host that gives no list or no facts is reported, and the rest is done", async () => {
  const down = async () => {
    throw new Error("down");
  };
  for (const pending of [
    down,
    async () => undefined as never,
    async () => ({ length: 1 }) as never,
  ]) {
    const w = await world(SCENARIOS["X11: a receipt waits"]!, memory);
    const receipts = { ...w.h.receipts, pending };
    const r = await recover({ ...w.ports, receipts }, "h-1");
    assert.deepEqual(codesOf(r), ["unsupported-host /receipts"]);
    assert.deepEqual((await sum(w)).outcomes, ["accepted"], "observed all the same");
  }
  const w = await world(SCENARIOS["X57: left, and never started"]!, memory);
  const { revision } = await w.store.load();
  assert.deepEqual(codesOf(await recover({ ...w.ports, facts: down }, "h-1")), [
    "unsupported-host /facts",
  ]);
  assert.equal((await w.store.load()).revision, revision, "no fence is spent");
  for (const junk of [undefined, null, 7, {}])
    value(await recover({ ...w.ports, facts: async () => junk as never }, "h-1"));
  assert.equal((await w.store.load()).revision, revision);

  const out = { ...w.h.runner, cancel: down };
  const { attemptId } = (await attemptOf(w)).ref;
  assert.deepEqual(codesOf(await recover({ ...w.ports, runner: out }, "h-1")), [
    `unsupported-host /attempts/${attemptId}/cancel`,
  ]);
  assert.deepEqual((await sum(w)).sealed, [false]);
  const x = await world(SCENARIOS["X11: a receipt waits"]!, memory);
  const id = (await attemptOf(x)).ref.attemptId;
  const receipts = { ...x.h.receipts, read: down };
  assert.deepEqual(codesOf(await recover({ ...x.ports, receipts }, "h-1")), [
    `unsupported-host /attempts/${id}/receipt`,
  ]);
  assert.deepEqual((await sum(x)).outcomes, ["running"]);
});

test("X59: a waiting receipt that this state does not know is left alone; so is junk", async () => {
  const w = await world(SCENARIOS["X11: a receipt waits"]!, memory);
  const { ref } = await attemptOf(w);
  const strange = { ...ref, attemptId: "older" };
  const list = [strange, null, 7, {}, { attemptId: "constructor" }, { ...ref, itemId: "T-9" }, ref];
  const receipts = { ...w.h.receipts, pending: async () => list as never };
  assert.deepEqual(value(await recover({ ...w.ports, receipts }, "h-1")), []);
  const read = w.h.calls.filter((c) => c.method === "read").map((c) => c.attemptId);
  assert.ok(!read.includes("older"));
  assert.deepEqual((await sum(w)).outcomes, ["accepted"]);
});

test("a lease that is not over is not touched; its receipt is left to its holder", async () => {
  const w = await world(SCENARIOS["one is done, one failed, one is alive"]!, memory);
  value(await recover(w.ports, "h-1"));
  const alive = await attemptOf(w, "T-3");
  await finish(w, "T-3");
  assert.deepEqual(value(await recover(w.ports, "h-2")), []);
  assert.deepEqual(await attemptOf(w, "T-3"), alive);
  assert.equal((await sum(w)).waiting, 1);
  // the holder itself finds its own attempts again
  assert.deepEqual(value(await recover(w.ports, "h-1")), []);
  assert.equal((await attemptOf(w, "T-3")).outcome, "accepted");
});

test("a lease of a clock ahead is not taken by a recovery, which says so each time", async () => {
  const w = await world({}, memory);
  const before = await attemptOf(w);
  const now = () => new Date(Date.parse(w.h.clock.now()) - 86_400_000).toISOString();
  const ports = { ...w.ports, clock: { ...w.ports.clock, now } };
  for (let n = 0; n < 2; n++) {
    const answer = await recover(ports, "h-1");
    assert.deepEqual(codesOf(answer), [
      "unsupported-host /attempts/" + before.ref.attemptId + "/lease",
    ]);
    assert.deepEqual(await attemptOf(w), before);
  }
});

test("X61: an attempt that the host fences under our own lease ends as unknown", async () => {
  const w = await world({}, memory);
  await w.h.runner.status((await attemptOf(w)).ref, 99);
  assert.deepEqual(value(await recover(w.ports, "h-1")), []);
  assert.deepEqual((await sum(w)).outcomes, ["unknown"]);
});

test("a host call that hangs is given up, and the waits go on from recovery to recovery", async () => {
  const never = () => new Promise<never>(() => {});
  for (const method of ["pending", "status", "facts"] as const) {
    const w = await world({}, memory);
    if (method === "facts") w.h.restart();
    const ports = {
      ...w.ports,
      ...(method === "facts" ? { facts: never } : {}),
      runner: { ...w.ports.runner, ...(method === "status" ? { status: never } : {}) },
      receipts: { ...w.ports.receipts, ...(method === "pending" ? { pending: never } : {}) },
    };
    let over = false;
    const until = async (job: Promise<unknown>) => {
      over = false;
      void job.then(() => (over = true));
      for (let i = 0; i < 40 && !over; i++) {
        for (let k = 0; k < 5; k++) await new Promise((r) => setImmediate(r));
        if (!over) w.h.clock.advance(20_000);
      }
      assert.ok(over, method);
    };
    await until(recoverIntegrated(ports, optionsFixture(), "h-1"));
    // `facts` is asked for the seal of a run that its host has lost
    const outcome = method === "facts" ? "unknown" : "running";
    assert.deepEqual((await sum(w)).outcomes, [outcome], method);
    if (method !== "status") continue;
    // out of reach for 900 s, seen by the same port in both calls
    w.h.clock.advance(900_000);
    await until(recoverIntegrated(ports, optionsFixture(), "h-1"));
    assert.deepEqual((await sum(w)).outcomes, ["unknown"]);
  }
});

test("X57: a seal is asked for once in each recovery, under a new stored fence", async () => {
  const w = await world(SCENARIOS["left, and alive"]!, memory);
  const cancels = () => w.h.calls.filter((c) => c.method === "cancel").map((c) => c.fence);
  value(await recover(w.ports, "h-1"));
  value(await recover(w.ports, "h-1"));
  assert.deepEqual(cancels(), [2, 3]);
  assert.equal((await attemptOf(w)).sealToken, 3);
  // a receipt that comes late ends the asking
  await finish(w, "T-1");
  value(await recover(w.ports, "h-1"));
  assert.deepEqual(cancels(), [2, 3]);
  const { usage } = sampleReport();
  assert.ok(usage.kind === "actual");
  assert.deepEqual((await sum(w)).lines, [["T-1", usage.tokensIn + usage.tokensOut]]);
});

test("X57: the fence is stored before the host is asked, and a lost table proves no seal", async () => {
  const w = await world(SCENARIOS["X57: left, and never started"]!, memory);
  const tokens: unknown[] = [];
  const cancel: HostPorts["runner"]["cancel"] = async (ref, fence, reason) => {
    tokens.push((await attemptOf(w)).sealToken, fence);
    const answer = await w.h.runner.cancel(ref, fence, reason);
    w.h.wipe();
    return answer;
  };
  value(await recover({ ...w.ports, runner: { ...w.h.runner, cancel } }, "h-1"));
  assert.deepEqual(tokens, [2, 2]);
  assert.deepEqual((await sum(w)).sealed, [false]);
  // on the new table nobody is asked again
  value(await recover(w.ports, "h-1"));
  assert.deepEqual(tokens, [2, 2]);
  assert.equal((await attemptOf(w)).sealToken, 2);
});

test("X57: an attempt whose receipt came meanwhile is not cancelled any more", async () => {
  const w = await world(SCENARIOS["left, and alive"]!, memory);
  let first = true;
  const facts = async () => {
    if (first) {
      first = false;
      await finish(w, "T-1");
      value(await recover(w.ports, "h-9"));
    }
    return w.h.facts();
  };
  value(await recover({ ...w.ports, facts }, "h-1"));
  assert.ok((await attemptOf(w)).late);
  assert.ok(!w.h.calls.some((c) => c.method === "cancel"));
});

test("X57: never-started of a host without seals takes nothing back", async () => {
  const w = await world(
    { ...SCENARIOS["X57: left, and never started"]!, facts: { seals: false } },
    memory,
  );
  const cancel = async () => ({ kind: "never-started" as const });
  value(await recover({ ...w.ports, runner: { ...w.h.runner, cancel } }, "h-1"));
  const { sealed, charged } = await sum(w);
  assert.deepEqual([sealed, charged[0]! > 0], [[false], true]);
});

test("without a record there is nothing to do; one that cannot be read is refused", async () => {
  const h = fakeHost({ now: at(1) });
  const empty = memoryStore(board(["T-1"]));
  assert.deepEqual(await recover({ ...h, store: empty }, "h-1"), { ok: true, value: [] });
  const store = memoryStore({ ...board(["T-1"]), ext: { integrated: 1 } } as State);
  assert.deepEqual(codesOf(await recover({ ...h, store }, "h-1")), [
    "invalid-record /ext/integrated",
  ]);
  assert.deepEqual([h.calls, empty.writes, store.writes], [[], 0, 0]);
});

test("recovery never starts a run", async () => {
  for (const setup of Object.values(SCENARIOS)) {
    const w = await world(setup, memory);
    const start = () => assert.fail("start");
    const runner = { ...w.h.runner, start, capacity: () => assert.fail("capacity") };
    value(await recover({ ...w.ports, runner }, "h-1"));
  }
});

test("X84: a recovery for a holder that is no name is refused, and nothing is asked or written", async () => {
  const w = await world(SCENARIOS[Object.keys(SCENARIOS)[0]!]!, memory);
  const before = (await w.store.load()).state;
  const calls = w.h.calls.length;
  for (const holder of [["h-2"], { toString: () => "h-2" }, 7, undefined, null, "", "a b", "-x"]) {
    const answer = await recover(w.ports, holder as never);
    assert.deepEqual(codesOf(answer), ["invalid-shape /holder"], String(holder));
  }
  assert.deepEqual([(await w.store.load()).state, w.h.calls.length], [before, calls]);
  assert.ok((await recover(w.ports, "h-2")).ok);
});
