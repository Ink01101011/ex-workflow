// The run loop (C3-spec sections 6 and 7; cases X31 to X33, X35, X40, X41, X45, X58, X60 and P1): whole jobs
// on the fake host. Time is a clock that jumps to the next thing that waits for it, so nothing sleeps.
import { test } from "node:test";
import assert from "node:assert/strict";
import { sampleReport } from "../common/adlc/fixtures.ts";
import { next } from "../core/brief.ts";
import { complete } from "../core/complete.ts";
import { decide } from "../core/gates.ts";
import { clearBlocker, raiseBlocker } from "../core/items/blockers.ts";
import { dropItem } from "../core/items/drop.ts";
import { moveItem } from "../core/items/move.ts";
import { addItem, editItem } from "../core/items/record.ts";
import { releaseItem } from "../core/items/release.ts";
import { init } from "../core/methodology.ts";
import type { Brief, Methodology, Role, WorkflowState } from "../core/types.ts";
import { openJob } from "../methodologies/drive/fixtures.ts";
import { drive } from "../methodologies/drive/index.ts";
import { kanban } from "../methodologies/kanban/index.ts";
import { scrum } from "../methodologies/scrum/index.ts";
import { heldTokens } from "./admission.ts";
import { answerPending } from "./answer.ts";
import { cancelAttempt, revokeGrant } from "./cancel.ts";
import { authorizeEffect, requestEffect } from "./effect.ts";
import { driveFacts } from "./facts.ts";
import { fakeHost, memoryStore, type FakeHost, type FakeHostOptions } from "./fake-host.ts";
import { at, D, optionsFixture } from "./fixtures.ts";
import type { IntegratedOptions } from "./options.ts";
import type { ClockPort, HostPorts, Receipt, StartOrder, StateStorePort } from "./ports.ts";
import { recoverIntegrated } from "./recover.ts";
import { readRecord, writeRecord, type Answer, type Attempt } from "./record.ts";
import { runIntegrated, type RunResult } from "./run.ts";
import { updateState } from "./update.ts";
import { verifyAgain } from "./verify.ts";

type State = WorkflowState<string>;
type Method = Methodology<unknown, string>;
const T0 = Date.parse(at(0));
const SRM = "service-request-manager";
const COMMIT = "1".repeat(40);
const ARTIFACT = `sha256:${"d".repeat(64)}`;

const value = <T>(r: Answer<T>): T => {
  if (!r.ok) throw new Error(JSON.stringify(r.refusals));
  return r.value;
};

// ---- a clock that never sleeps

interface SimClock extends ClockPort {
  /** something that happens at a time, `ms` from now */
  later(ms: number, what: () => unknown): void;
  /** runs until the promise is settled; time jumps when nobody has anything else to do */
  until<T>(job: Promise<T>): Promise<T>;
  readonly seconds: number;
  /** timers that nobody has cleared */
  readonly open: number;
}
function simClock(start = 1): SimClock {
  let now = T0 + start * 1000;
  const waits = new Set<{ until: number; done: () => unknown }>();
  const wait = (ms: number, signal?: AbortSignal) =>
    new Promise<void>((resolve) => {
      if (signal?.aborted) return resolve();
      const entry = { until: now + Math.max(0, ms), done: () => {} };
      entry.done = () => {
        waits.delete(entry);
        signal?.removeEventListener("abort", entry.done);
        resolve();
      };
      waits.add(entry);
      signal?.addEventListener("abort", entry.done);
    });
  return {
    now: () => new Date(now).toISOString(),
    wait,
    later: (ms, what) => void wait(ms).then(what),
    async until(job) {
      let over = false;
      const end = () => void (over = true);
      job.then(end, end);
      for (let jumps = 0; ; jumps++) {
        await new Promise((r) => setImmediate(r));
        if (over) return job;
        if (jumps > 20_000) throw new Error("the loop does not end");
        const next = [...waits].sort((a, b) => a.until - b.until)[0];
        if (!next) throw new Error("everybody waits, and nothing will ever happen");
        now = Math.max(now, next.until);
        next.done();
      }
    },
    get open() {
      return waits.size;
    },
    get seconds() {
      return (now - T0) / 1000;
    },
  };
}

// ---- a host whose runs take time

/** What a run does: it ends after some seconds with this in its report; `hang` never ends by itself. */
type Act = { after?: number; report?: object; handoff?: object; kinds?: string[] } | "hang";
const receiptOf = (order: StartOrder, now: string, act: Exclude<Act, "hang">): Receipt => {
  const { identity, revisions, issuedAt } = order.envelope;
  const { handoff: _h, ...base } = sampleReport();
  const [{ verifier: _v, ...sample }] = base.evidence as [(typeof base.evidence)[number]];
  const { kinds = ["test-output"] } = act;
  const evidence = kinds.map((kind) => ({
    ...sample,
    kind,
    ref: `ci/${identity.attemptId}/${kind}`,
    attemptId: identity.attemptId,
    commit: COMMIT,
    artifactDigest: ARTIFACT,
    harnessDigest: D,
    at: now,
    // a run of `qa` is its own verifier (C5 D32)
    ...(kinds.includes("review") && identity.role !== "qa"
      ? { verifier: { actor: "agent-9", role: "qa", hostId: "host-1" } }
      : {}),
  }));
  const handoff = {
    item: identity.itemId,
    role: identity.role,
    produced: [{ kind: "code", ref: "a.ts" }],
    notes: "finished",
    do_not: [],
    open_questions: [],
    ...act.handoff,
  };
  const report = {
    ...base,
    identity,
    inputDigest: revisions.inputDigest,
    startedAt: issuedAt,
    endedAt: now,
    observedAt: now,
    evidence,
    usage: { ...base.usage, tokensIn: 300, tokensOut: 200, durationMs: 1000 },
    handoff,
    ...act.report,
  };
  return { report, artifact: { hostId: "host-1", commit: COMMIT, artifactDigest: ARTIFACT } };
};

interface Bench {
  h: FakeHost;
  clock: SimClock;
  store: StateStorePort & { readonly writes: number; failNext(when: "before" | "after"): void };
  ports: HostPorts;
  options: IntegratedOptions;
}
interface Setup {
  options?: Partial<IntegratedOptions>;
  host?: FakeHostOptions;
  /** of the runs, by item, or by item and role; the last one repeats; default: done after 5 s */
  acts?: Record<string, Act[]>;
}
/** After so many loads something spins without ever waiting. */
const MAX_LOADS = 20_000;
function bench(state: State, { options, host, acts = {} }: Setup = {}): Bench {
  const clock = simClock();
  const h = fakeHost(host);
  const memory = memoryStore(state);
  let loads = 0;
  const store = {
    load: async () => {
      if (++loads > MAX_LOADS) throw new Error("the loop spins");
      return memory.load();
    },
    save: memory.save,
    failNext: memory.failNext,
    get writes() {
      return memory.writes;
    },
  };
  const ended = (order: StartOrder) => {
    const { itemId, role, attemptId } = order.envelope.identity;
    const list = acts[`${itemId} ${role}`] ?? acts[itemId] ?? [{}];
    const act = list.length > 1 ? list.shift()! : list[0]!;
    if (act === "hang") return;
    clock.later((act.after ?? 5) * 1000, () => {
      try {
        h.finish(attemptId, receiptOf(order, clock.now(), act));
      } catch {
        // it was stopped before
      }
    });
  };
  const start: HostPorts["runner"]["start"] = async (order) => {
    const before = h.starts.length;
    try {
      return await h.runner.start(order);
    } finally {
      // also when its answer was lost
      if (h.starts.length > before) ended(order);
    }
  };
  const ports = { ...h, clock, store, runner: { ...h.runner, start } };
  return { h, clock, store, ports, options: optionsFixture(options) };
}
const load = async ({ store }: Pick<Bench, "store">): Promise<State> => (await store.load()).state;
const recordIn = (s: State) => value(readRecord(s))!;
const attempts = (s: State): Attempt[] => Object.values(readRecordOr(s));
const readRecordOr = (s: State) => {
  const read = readRecord(s);
  return read.ok && read.value ? read.value.attempts : {};
};
const outcomes = (s: State) => attempts(s).map((a) => a.outcome ?? a.state);
const run = (b: Bench, signal?: AbortSignal, ports = b.ports): Promise<RunResult> =>
  b.clock.until(runIntegrated(ports, b.options, signal));
const codes = (r: RunResult) => r.problems.map((p) => `${p.code} ${p.path}`);
const change = (b: Bench, make: (s: State) => State) =>
  updateState(b.store, (s) => ({ state: make(s), answer: { ok: true, value: undefined } }));

/** What has to hold after any loop that ended: one charge for each run, and nothing left behind. */
function invariants(b: Bench, s: State, { left = 0 } = {}): void {
  const list = attempts(s);
  const ids = b.h.starts.map((o) => o.envelope.identity.attemptId);
  assert.equal(new Set(ids).size, ids.length, "one start for each attempt");
  const open = list.filter((a) => !a.outcome);
  assert.equal(open.length, left);
  if (!left && list.length) assert.equal(heldTokens(recordIn(s)), 0, "a reservation is left");
  const lines = s.accounting.reduce((n, a) => n + a.tokensIn + a.tokensOut, 0);
  const spent = s.iterations.reduce((n, it) => n + it.spent.tokens, 0);
  if (s.iterations.length) assert.equal(spent, lines, "the budget is the sum of the lines");
  const ran = list.filter((a) => a.line !== undefined);
  assert.equal(ran.length, s.accounting.length, "one line for each run");
  const { lines: ledger } = list.length ? recordIn(s).ledger : { lines: {} };
  const charged = Object.values(ledger).reduce((n, l) => n + l.charged, 0);
  assert.equal(charged, lines, "the ledger agrees");
  for (const a of open)
    assert.equal(a.lease?.until ?? "1970-01-01T00:00:00.000Z", "1970-01-01T00:00:00.000Z");
}

// ---- jobs

function board(ids = ["T-1"], weight = 1): State {
  const m = kanban() as unknown as Method;
  let s = init({ methodology: m, config: {}, now: at(0) }).state;
  for (const id of ids) s = addItem(s, { id, title: id, weight, acceptance: ["A"] }, SRM, at(0));
  return m.ceremonies["replenishment"]!(s, { by: SRM, now: at(0), items: ids }).state;
}

const human = { by: "human", note: "" };
/** A person who answers every open question; `false` leaves the job. */
type Person = (b: Bench, question: State["pending"][number]) => Promise<unknown>;
const approves: Person = (b, { id }) =>
  answerPending(b.ports, b.options, {
    ...human,
    pendingId: id,
    decision: "approve",
    expiresAt: new Date(Date.parse(b.clock.now()) + 900_000).toISOString(),
  }).then(value);
/** Runs the loop, answers, and runs it again: that is how a job is resumed. */
async function work(
  b: Bench,
  person: Person = approves,
): Promise<{ result: RunResult; asked: string[] }> {
  const asked: string[] = [];
  for (let n = 0; n < 30; n++) {
    const result = await run(b);
    if (result.status !== "waiting") return { result, asked };
    const [question] = result.pending;
    asked.push(question!.gate ?? (/Grant/.test(question!.question) ? "grant" : "decision"));
    await b.clock.until(person(b, question!));
  }
  throw new Error("a person is asked for ever");
}
const grantFor = (...roles: string[]): Partial<IntegratedOptions> => ({
  startGrant: ({ role }: Brief) =>
    roles.includes(role.id) ? { action: "run.start", resource: "repo:o/r" } : undefined,
  policy: { actions: { "run.start": { issuer: "human", use: "once", maxTtlMs: 3_600_000 } } },
});
const stagesOf = (s: State) => Object.values(s.items).map((i) => `${i.id} ${i.stage} ${i.status}`);

// ---- P1: from the first item to done

const onFail = { action: "block" as const };
const release = { id: "release", requires: ["human" as const], evidence: [], onFail };
const REWORK: Act = { handoff: { verdict: "rework" }, report: { result: "failed" } };

test("P1: kanban: two items, a grant for each start, a rework and a gate; each run is charged once", async () => {
  const s0 = board(["T-1", "T-2"]);
  const stages = s0.stages.map((x) => (x.review ? { ...x, gate: release } : x));
  const b = bench(
    { ...s0, stages },
    {
      options: { ...grantFor("worker"), maxParallel: 2 },
      acts: { "T-1": [REWORK, {}] },
    },
  );
  const { result, asked } = await work(b);
  const s = await load(b);
  assert.deepEqual(result, { status: "done", pending: [], skipped: [], problems: [] });
  assert.deepEqual(stagesOf(s), ["T-1 done done", "T-2 done done"]);
  assert.equal(asked.filter((a) => a === "release").length, 2);
  assert.equal(asked.filter((a) => a === "grant").length, attempts(s).length);
  assert.ok(attempts(s).length >= 5, "the rework is a run of its own");
  assert.equal(b.h.starts.length, attempts(s).length);
  assert.ok(attempts(s).every((a) => a.outcome === "accepted"));
  invariants(b, s);
});

test("P1: drive: a rework, a grant for each start, reviews between the units", async () => {
  const units = [
    { item: { id: "U-1", title: "one", acceptance: ["ok"] }, unit: { touches: ["a"] } },
    {
      item: { id: "U-2", title: "two", acceptance: ["ok"], dependsOn: ["U-1"] },
      unit: { touches: ["b"] },
    },
  ];
  const job = openJob(units, { config: { review: { everyMerges: 1 } } });
  const b = bench(job as unknown as State, {
    options: {
      methodologyAt: () => drive(),
      facts: driveFacts as never,
      ...grantFor("implementer"),
    },
    acts: { "U-1": [REWORK, {}] },
  });
  const { result, asked } = await work(b);
  const s = await load(b);
  assert.deepEqual(result, { status: "done", pending: [], skipped: [], problems: [] });
  assert.deepEqual(asked, ["grant", "grant", "grant"]);
  assert.deepEqual(
    attempts(s).map((a) => `${a.ref.itemId} ${a.outcome}`),
    ["U-1", "U-1", "review-1", "U-2", "review-2"].map((id) => `${id} accepted`),
  );
  assert.ok(Object.values(s.items).every((i) => i.status === "done"));
  invariants(b, s);
});

const role = (id: string, capabilities: Role["capabilities"]): Role => ({
  id,
  name: id,
  modelTier: "small",
  capabilities,
  canApprove: [],
  inputs: [],
  outputs: [],
  do_not: [],
});
/** Scrum with a gate at the end of the work that asks for trusted evidence. */
function sprint(ids = ["T-1"]): { state: State; options: Partial<IntegratedOptions> } {
  const m = scrum();
  const config = {
    sprintBudget: { tokens: 100_000 },
    productGoal: "v1",
    definitionOfDone: [{ kind: "evidence" as const, evidenceKind: "test-output" }],
    fallbackTokensPerWeight: 700,
  };
  const PO = "product-owner";
  let s = init({ methodology: m, config, now: at(0) }).state;
  for (const id of ids) s = addItem(s, { id, title: id, weight: 1, acceptance: ["A"] }, PO, at(0));
  const plan = { by: "scrum-master", now: at(0), goal: "g", items: ids };
  const state = m.ceremonies["plan"]!(s, plan).state as State;
  return {
    state: {
      ...state,
      stages: state.stages.map((x) => (x.id === "in_progress" ? { ...x, gate: release } : x)),
      roles: { ...state.roles, qa: role("qa", ["review"]) },
    },
    options: {
      methodologyAt: () => scrum(),
      evidence: {
        gates: ["release"],
        checks: [{ kind: "test-run", harness: [D] }],
        review: { kind: "review" },
      },
      actorFor: (_item, r) => (r.id === "developer" ? "agent-7" : "agent-9"),
    },
  };
}
const EVIDENCE = { kinds: ["test-run", "test-output", "review"] };

test("P1, X45: scrum: rework, a grant, a gate whose evidence is stale, verified again, then done", async () => {
  const { state, options } = sprint();
  const b = bench(state, {
    options: { ...options, ...grantFor("developer") },
    acts: { "T-1": [{ ...REWORK, ...EVIDENCE }, EVIDENCE] },
  });
  let refusedOnce = false;
  const person: Person = async (x, question) => {
    if (question.gate && !refusedOnce) {
      refusedOnce = true;
      const edit = { acceptance: ["B"] };
      await change(x, (s) => editItem(s, "T-1", edit, "product-owner", x.clock.now()));
      const { id: pendingId } = question;
      const no = await answerPending(x.ports, x.options, {
        ...human,
        pendingId,
        decision: "approve",
      });
      assert.equal(no.ok, false);
      return value(await verifyAgain(x.ports, x.options, { item: "T-1", role: "qa", by: "human" }));
    }
    return approves(x, question);
  };
  const { result, asked } = await work(b, person);
  const s = await load(b);
  assert.deepEqual([result.status, result.problems, stagesOf(s)], ["done", [], ["T-1 done done"]]);
  assert.equal(asked.filter((a) => a === "release").length, 2);
  assert.equal(attempts(s).filter((a) => a.outcome === "verified").length, 1);
  assert.equal(s.events.filter((e) => e.type === "gate.passed").length, 1);
  assert.equal(s.iterations[0]!.spent.turns, attempts(s).length);
  invariants(b, s);
});

/** Ports whose methods need their `this`, as those of a host that is written with classes. */
class ClassPorts implements HostPorts {
  store: HostPorts["store"];
  clock: HostPorts["clock"];
  ids: HostPorts["ids"];
  digest: HostPorts["digest"];
  runner: HostPorts["runner"];
  receipts: HostPorts["receipts"];
  #of: HostPorts;
  constructor(of: HostPorts) {
    this.#of = of;
    this.store = new (class {
      #p = of.store;
      load() {
        return this.#p.load();
      }
      save(...a: Parameters<HostPorts["store"]["save"]>) {
        return this.#p.save(...a);
      }
    })();
    this.clock = new (class {
      #p = of.clock;
      now() {
        return this.#p.now();
      }
      wait(...a: Parameters<ClockPort["wait"]>) {
        return this.#p.wait(...a);
      }
    })();
    this.ids = new (class {
      #p = of.ids;
      next(...a: Parameters<HostPorts["ids"]["next"]>) {
        return this.#p.next(...a);
      }
    })();
    this.digest = new (class {
      #p = of.digest;
      sha256(text: string) {
        return this.#p.sha256(text);
      }
    })();
    this.runner = new (class {
      #p = of.runner;
      capacity() {
        return this.#p.capacity();
      }
      start(...a: Parameters<HostPorts["runner"]["start"]>) {
        return this.#p.start(...a);
      }
      status(...a: Parameters<HostPorts["runner"]["status"]>) {
        return this.#p.status(...a);
      }
      cancel(...a: Parameters<HostPorts["runner"]["cancel"]>) {
        return this.#p.cancel(...a);
      }
    })();
    this.receipts = new (class {
      #p = of.receipts;
      pending(...a: Parameters<HostPorts["receipts"]["pending"]>) {
        return this.#p.pending(...a);
      }
      read(...a: Parameters<HostPorts["receipts"]["read"]>) {
        return this.#p.read(...a);
      }
      acknowledge(...a: Parameters<HostPorts["receipts"]["acknowledge"]>) {
        return this.#p.acknowledge(...a);
      }
    })();
  }
  facts() {
    return this.#of.facts();
  }
}

test("ports written as classes: a job with grants, an effect, a cancel, a gate and a verification", async () => {
  const { state, options } = sprint();
  const rule = { issuer: "human" as const, use: "once" as const, maxTtlMs: 3_600_000 };
  const policy = { actions: { "run.start": rule, "git.push": rule } };
  const plain = bench(state, {
    options: { ...options, ...grantFor("developer"), policy },
    acts: { "T-1": ["hang", { ...EVIDENCE, after: 60 }, EVIDENCE] },
  });
  const b: Bench = { ...plain, store: plain.store, ports: new ClassPorts(plain.ports) };
  const running = async () => attempts(await load(b)).find((a) => a.state === "running")!;
  let permit: unknown;
  const effectOf = async () => {
    const { ref, lease, actor, inputDigest, profileRevision } = await running();
    const what = { action: "git.push", resource: "git:o/r#main" };
    const ask = { ...what, attemptId: ref.attemptId, by: "host" };
    const { grantId } = value(await requestEffect(b.ports, b.options, ask));
    await approves(b, (await load(b)).pending.at(-1)!);
    const request = { ...what, actor, attempt: ref, inputDigest, profileRevision };
    const use = { grantId, request, effectKey: "push-1", fence: lease!.token };
    permit = await authorizeEffect(b.ports, b.options, use);
  };
  const stopIt = async () => {
    const { ref } = await running();
    value(await cancelAttempt(b.ports, b.options, ref.attemptId, byHand));
    const [order] = b.h.starts;
    b.h.finish(ref.attemptId, receiptOf(order!, b.clock.now(), stopped as object));
  };
  let verified = false;
  let starts = 0;
  const person: Person = async (x, question) => {
    if (question.gate && !verified) {
      verified = true;
      return value(await verifyAgain(x.ports, x.options, { item: "T-1", role: "qa", by: "human" }));
    }
    await approves(x, question);
    if (/Grant/.test(question.question)) {
      const step = [stopIt, effectOf][starts++];
      if (step) b.clock.later(5000, step);
    }
  };
  const { result } = await work(b, person);
  const s = await load(b);
  assert.deepEqual([result.status, stagesOf(s)], ["done", ["T-1 done done"]]);
  assert.equal((permit as Answer<unknown>).ok, true, JSON.stringify(permit));
  const ends = attempts(s).map((a) => a.outcome);
  for (const end of ["cancelled", "accepted", "verified"] as const)
    assert.ok(ends.includes(end), end);
  invariants(b, s);
});

// ---- backpressure and the end of the loop

test("X40: with capacity 0 nothing is dispatched, nobody is asked and nothing is written", async () => {
  for (const [setup, path] of [
    [{ host: { capacity: 0 } }, "/capacity"],
    [{ options: { maxParallel: 0 } }, "/maxParallel"],
  ] as Array<[Setup, string]>) {
    const b = bench(board(), { ...setup, options: { ...grantFor("worker"), ...setup.options } });
    const r = await run(b);
    assert.deepEqual([r.status, codes(r), r.pending], ["idle", [`over-budget ${path}`], []]);
    assert.deepEqual([b.store.writes, b.h.starts.length], [0, 0]);
  }
});

test("X40: a host that is full is asked again while a run may free a place", async () => {
  const b = bench(board(["T-1", "T-2", "T-3"]), {
    host: { capacity: 1 },
    options: { maxParallel: 3 },
  });
  const { result } = await work(b);
  assert.equal(result.status, "done");
  const s = await load(b);
  assert.ok(attempts(s).every((a) => a.outcome === "accepted"));
  invariants(b, s);
});

test("no more than maxParallel at one time, over two loops on one store", async () => {
  const ids = ["T-1", "T-2", "T-3", "T-4"];
  const b = bench(board(ids), { options: { maxParallel: 2 } });
  let most = 0;
  const save: StateStorePort["save"] = (state, revision) => {
    most = Math.max(most, attempts(state).filter((a) => !a.outcome).length);
    return b.store.save(state, revision);
  };
  const ports = { ...b.ports, store: { load: b.store.load, save } };
  const both = Promise.all([runIntegrated(ports, b.options), runIntegrated(ports, b.options)]);
  const results = await b.clock.until(both);
  assert.deepEqual(
    results.map((r) => [r.status, r.problems]),
    [
      ["done", []],
      ["done", []],
    ],
  );
  assert.equal(most, 2);
  invariants(b, await load(b));
});

test("a job that waits or is idle writes nothing; a run that goes on costs only its renewals", async () => {
  const b = bench(board(), { options: grantFor("worker") });
  assert.equal((await run(b)).status, "waiting");
  const { writes } = b.store;
  const again = await run(b);
  assert.deepEqual([again.status, again.pending.length, b.store.writes], ["waiting", 1, writes]);

  const c = bench(board(), { acts: { "T-1": [{ after: 600 }, {}] } });
  const taps: string[] = [];
  const save: StateStorePort["save"] = async (state, revision) => {
    const before = await b.store.load().then(() => load(c));
    const same =
      JSON.stringify([before.items, before.events]) === JSON.stringify([state.items, state.events]);
    if (same) taps.push(state.ext ? (attempts(state).at(-1)!.lease?.until ?? "") : "");
    return c.store.save(state, revision);
  };
  assert.equal(
    (await run(c, undefined, { ...c.ports, store: { ...c.store, save } })).status,
    "done",
  );
  // 600 s with a lease of 120 s that is renewed after 40 s at the earliest and 60 s at the latest
  assert.ok(taps.length >= 9 && taps.length <= 16, String(taps.length));
  assert.equal(new Set(taps).size, taps.length);
  // and it asked once a second, not in a circle
  const asked = c.h.calls.filter((x) => x.method === "status").length;
  assert.ok(asked >= 500 && asked <= 700, String(asked));
});

test("a job without work, or with work that nobody planned, is idle and says why", async () => {
  const m = kanban() as unknown as Method;
  const empty = init({ methodology: m, config: {}, now: at(0) }).state;
  const planner = ["over-budget /plan"];
  const none = await run(bench(empty));
  assert.deepEqual([none.status, codes(none)], ["idle", planner]);
  const unplanned = addItem(empty, { id: "T-1", title: "one", acceptance: ["A"] }, SRM, at(0));
  const b = bench(unplanned);
  assert.deepEqual([(await run(b)).status, b.store.writes], ["idle", 0]);
  const bad = bench({ ...board(), ext: { integrated: { v: 2 } } } as State);
  const r = await run(bad);
  assert.deepEqual(
    [r.status, codes(r)[0]!.split(" ")[0], bad.store.writes],
    ["idle", "invalid-record", 0],
  );
});

test("a grant from a clock that is ahead is waited for, and then used", async () => {
  const b = bench(board(), { options: grantFor("worker") });
  const [question] = (await run(b)).pending;
  const ahead = { ...b, ports: { ...b.ports, clock: { ...b.clock, now: () => at(30) } } };
  const expiresAt = at(900);
  const answer = { ...human, pendingId: question!.id, decision: "approve" as const, expiresAt };
  value(await answerPending(ahead.ports, b.options, answer));
  await run(b);
  const s = await load(b);
  assert.equal(attempts(s)[0]!.outcome, "accepted");
  assert.equal(attempts(s)[0]!.startedAt! >= at(30), true);
});

// ---- cancel

const only = async (b: Bench) => attempts(await load(b))[0]!;
const stopped: Act = { report: { state: "cancelled", result: undefined } };
const byHand = { by: "human", reason: "wrong way" };

test("X31: a cancel meets a run that has finished: the result is accepted, the request stays", async () => {
  const b = bench(board());
  b.clock.later(5000, async () => {
    // the host has the receipt, and this loop has not read it yet
    value(await cancelAttempt(b.ports, b.options, (await only(b)).ref.attemptId, byHand));
  });
  assert.equal((await run(b)).status, "done");
  const s = await load(b);
  assert.deepEqual([attempts(s)[0]!.outcome, attempts(s)[0]!.cancel?.by], ["accepted", "human"]);
  invariants(b, s);
});

test("X32: a cancel after real work: charged for it, and a person is asked", async () => {
  const b = bench(board(), { acts: { "T-1": ["hang"] } });
  b.clock.later(10_000, async () => {
    const { attemptId } = (await only(b)).ref;
    value(await cancelAttempt(b.ports, b.options, attemptId, byHand));
    const [order] = b.h.starts;
    b.clock.later(3000, () =>
      b.h.finish(attemptId, receiptOf(order!, b.clock.now(), stopped as object)),
    );
  });
  const r = await run(b);
  const s = await load(b);
  assert.deepEqual([r.status, r.pending.map((p) => p.item)], ["waiting", ["T-1"]]);
  assert.equal(attempts(s)[0]!.outcome, "cancelled");
  assert.equal(s.accounting[0]!.tokensIn + s.accounting[0]!.tokensOut, 500);
  invariants(b, s);
});

const cancels = (b: Bench) => b.h.calls.filter((c) => c.method === "cancel").length;
test("X33: a request that the host never heard is passed on once, by the runner that is there or the next", async () => {
  for (const dies of [false, true]) {
    const b = bench(board(), { acts: { "T-1": ["hang"] } });
    const stop = new AbortController();
    b.clock.later(10_000, async () => {
      b.h.failNext("cancel", "before");
      value(await cancelAttempt(b.ports, b.options, (await only(b)).ref.attemptId, byHand));
      assert.equal(cancels(b), 1);
      if (dies) stop.abort();
    });
    const finish = async () => {
      const [order] = b.h.starts;
      const { attemptId } = order!.envelope.identity;
      // it takes its time, and is not told again and again
      b.h.finish(attemptId, receiptOf(order!, b.clock.now(), stopped as object));
    };
    if (dies) {
      assert.equal((await run(b, stop.signal)).status, "stopped");
      assert.equal(cancels(b), 1);
    }
    b.clock.later(30_000, finish);
    assert.equal((await run(b)).status, "waiting");
    assert.equal(cancels(b), 2);
    assert.equal((await only(b)).outcome, "cancelled");
    invariants(b, await load(b));
  }
});

test("a request that the host could not hear is sent again until it does", async () => {
  const b = bench(board(), { acts: { "T-1": ["hang"] } });
  b.clock.later(10_000, async () => {
    for (let i = 0; i < 4; i++) b.h.failNext("cancel", "before");
    value(await cancelAttempt(b.ports, b.options, (await only(b)).ref.attemptId, byHand));
  });
  b.clock.later(30_000, () => {
    const [order] = b.h.starts;
    b.h.finish(
      order!.envelope.identity.attemptId,
      receiptOf(order!, b.clock.now(), stopped as object),
    );
  });
  await run(b);
  assert.equal(cancels(b), 5);
});

test("at its deadline a run is asked to stop by the runtime, once, and not declared dead", async () => {
  const b = bench(board(), { options: { attemptMs: 60_000 }, acts: { "T-1": ["hang"] } });
  b.clock.later(90_000, () => {
    const [order] = b.h.starts;
    b.h.finish(
      order!.envelope.identity.attemptId,
      receiptOf(order!, b.clock.now(), stopped as object),
    );
  });
  const r = await run(b);
  const a = await only(b);
  assert.deepEqual(
    [r.status, a.outcome, a.cancel!.by, cancels(b)],
    ["waiting", "cancelled", "system", 1],
  );
  assert.equal(a.cancel!.at >= a.deadlineAt!, true);
  assert.ok(Date.parse(a.cancel!.at) - Date.parse(a.deadlineAt!) < 2000);
});

test("X35: a role that answers the question of a lost run does not start it: it is asked again", async () => {
  const b = bench(board(), { acts: { "T-1": ["hang"] } });
  b.clock.later(3000, async () => b.h.finish((await only(b)).ref.attemptId, "lose"));
  const first = await run(b);
  assert.deepEqual([first.status, (await only(b)).outcome], ["waiting", "unknown"]);
  const [question] = first.pending;
  const m = kanban() as unknown as Method;
  await change(b, (s) => decide(s, question!.id, "approve", SRM, "", b.clock.now(), m));
  const second = await run(b);
  assert.equal(second.status, "waiting");
  assert.notEqual(second.pending[0]!.id, question!.id);
  assert.equal(b.h.starts.length, 1);
});

test("X37: an item that another hand releases: its live run is stopped, charged once, and asked about", async () => {
  const b = bench(board(), { acts: { "T-1": ["hang"] } });
  b.clock.later(10_000, () =>
    change(b, (s) => {
      const m = kanban() as unknown as Method;
      return releaseItem(s, m, { item: "T-1", by: "human", reason: "r" }, b.clock.now()).state;
    }),
  );
  // also when nothing can be planned, because the host gives no facts while the run is not settled
  const facts = async () => {
    if (b.clock.seconds > 10.5 && (await only(b)).outcome === undefined) throw new Error("none");
    return b.h.facts();
  };
  const r = await run(b, undefined, { ...b.ports, facts });
  const s = await load(b);
  assert.deepEqual([r.status, attempts(s)[0]!.outcome, cancels(b)], ["waiting", "left", 1]);
  assert.equal(b.h.starts.length, 1);
  invariants(b, s);
});

test("a run that ends as unknown is sealed once by this process, not in each round", async () => {
  const b = bench(board(["T-1", "T-2"]), {
    options: { maxParallel: 2 },
    acts: { "T-1": ["hang"], "T-2": [{ after: 60 }, {}] },
  });
  b.clock.later(3000, async () => b.h.finish((await only(b)).ref.attemptId, "lose"));
  await run(b);
  assert.equal(cancels(b), 1);
  await run(b);
  assert.equal(cancels(b), 2);
});

test("a seal that the host could not hear is asked for again after a while, not in each round", async () => {
  for (const [method, tries] of [
    ["cancel", 2],
    ["facts", 1],
  ] as const) {
    const b = bench(board(["T-1", "T-2"]), {
      options: { maxParallel: 2 },
      acts: { "T-1": ["hang"], "T-2": [{ after: 300 }, {}] },
    });
    b.clock.later(3000, async () => {
      b.h.finish((await only(b)).ref.attemptId, "lose");
      if (method === "cancel") b.h.failNext("cancel", "before");
    });
    let failed = 0;
    const facts = async () => {
      const lost = attempts(await load(b))[0]?.outcome === "unknown";
      if (method === "facts" && lost && failed++ === 0) throw new Error("no facts");
      return b.h.facts();
    };
    const r = await run(b, undefined, { ...b.ports, facts });
    // a host that has lost the run seals nothing: it is named, and only that
    const named = [`unsupported-host /attempts/${attempts(await load(b))[0]!.ref.attemptId}`];
    assert.deepEqual([r.status, codes(r), cancels(b)], ["waiting", named, tries]);
  }
});

test("revokeGrant after the run has ended: it was used, and nothing is asked to stop", async () => {
  const b = bench(board(), { options: grantFor("worker") });
  await work(b);
  const { startGrant } = await only(b);
  assert.deepEqual(value(await revokeGrant(b.ports, b.options, startGrant!, byHand)), {
    started: true,
  });
  assert.deepEqual([(await only(b)).cancel, cancels(b)], [undefined, 0]);
});

test("revokeGrant: a used grant stops its run in the loop, and the effect is asked about", async () => {
  const rule = { issuer: "human" as const, use: "once" as const, maxTtlMs: 3_600_000 };
  const b = bench(board(), {
    options: { ...grantFor("worker"), policy: { actions: { "run.start": rule } } },
    acts: { "T-1": ["hang"] },
  });
  const [question] = (await run(b)).pending;
  await approves(b, question!);
  const grantId = (await only(b)).startGrant!;
  b.clock.later(10_000, async () => {
    assert.deepEqual(value(await revokeGrant(b.ports, b.options, grantId, byHand)), {
      started: true,
    });
    const [order] = b.h.starts;
    b.h.finish(
      order!.envelope.identity.attemptId,
      receiptOf(order!, b.clock.now(), stopped as object),
    );
  });
  assert.equal((await run(b)).status, "waiting");
  assert.equal((await only(b)).outcome, "cancelled");
});

// ---- a runner that goes away

const GIVEN_UP = "1970-01-01T00:00:00.000Z";
test("X41: an interrupt lets the runs go on, and the next runner takes over at once", async () => {
  const b = bench(board(["T-1", "T-2"]), {
    options: { maxParallel: 1 },
    acts: { "T-1": [{ after: 20 }, {}] },
  });
  const stop = new AbortController();
  b.clock.later(5000, () => stop.abort());
  const r = await run(b, stop.signal);
  const before = await load(b);
  assert.deepEqual([r.status, r.problems, outcomes(before)], ["stopped", [], ["running"]]);
  assert.equal(attempts(before)[0]!.lease!.until, GIVEN_UP);
  assert.equal(cancels(b), 0);
  assert.ok(b.clock.seconds < 7);
  assert.equal((await run(b)).status, "done");
  // it did not wait for a lease of 120 s
  assert.ok(b.clock.seconds < 60, String(b.clock.seconds));
  invariants(b, await load(b));
});

test("X41: a signal that is aborted already launches nothing and touches nothing", async () => {
  for (const onInterrupt of ["detach", "cancel"] as const) {
    const b = bench(board(), { options: { onInterrupt } });
    const r = await run(b, AbortSignal.abort());
    assert.deepEqual([r.status, b.store.writes, b.h.calls.length], ["stopped", 0, 0]);
  }
});

test("X41: with onInterrupt cancel each run is asked to stop, and the runner waits for its end", async () => {
  const b = bench(board(["T-1", "T-2"]), {
    options: { maxParallel: 2, onInterrupt: "cancel" },
    acts: { "T-1": ["hang"], "T-2": ["hang"] },
  });
  const stop = new AbortController();
  b.clock.later(5000, () => {
    stop.abort();
    b.clock.later(10_000, () => {
      for (const order of b.h.starts)
        b.h.finish(
          order.envelope.identity.attemptId,
          receiptOf(order, b.clock.now(), stopped as object),
        );
    });
  });
  const r = await run(b, stop.signal);
  const s = await load(b);
  assert.deepEqual([r.status, outcomes(s)], ["stopped", ["cancelled", "cancelled"]]);
  assert.deepEqual([r.pending.length, cancels(b), attempts(s)[0]!.cancel!.by], [2, 2, "system"]);
  assert.ok(b.clock.seconds < 20);
  assert.equal(b.clock.open, 0, "a timer is left");
  invariants(b, s);
});

test("X41: a run that does not stop ends the wait after its own limit, also when the host hangs", async () => {
  for (const hangs of [false, true]) {
    const b = bench(board(), { options: { onInterrupt: "cancel" }, acts: { "T-1": ["hang"] } });
    const stop = new AbortController();
    let dead = false;
    b.clock.later(5000, () => {
      dead = hangs;
      stop.abort();
    });
    const { status, cancel } = b.ports.runner;
    const never = new Promise<never>(() => {});
    const runner = {
      ...b.ports.runner,
      status: (...a: Parameters<typeof status>) => (dead ? never : status(...a)),
      cancel: (...a: Parameters<typeof cancel>) => (dead ? never : cancel(...a)),
    };
    const r = await run(b, stop.signal, { ...b.ports, runner });
    const a = await only(b);
    assert.deepEqual([r.status, a.state, a.lease!.until], ["stopped", "running", GIVEN_UP]);
    assert.deepEqual([r.problems, b.clock.open], [[], 0]);
    assert.equal(a.cancel!.by, "system");
    assert.ok(b.clock.seconds >= 65 && b.clock.seconds <= 70, String(b.clock.seconds));
  }
});

test("X60: a runner that died is followed by one that is in its loop, without a restart", async () => {
  const b = bench(board(["T-1", "T-2"]), {
    options: { maxParallel: 2 },
    acts: { "T-1": [{ after: 400 }, {}], "T-2": [{ after: 400 }, {}] },
  });
  // it launches both and is never heard of again: its clock stops
  const dead: HostPorts = { ...b.ports, clock: { ...b.clock, wait: () => new Promise(() => {}) } };
  void runIntegrated(dead, b.options);
  b.clock.later(1000, () => {});
  await b.clock.until(b.clock.wait(2000));
  const [first] = attempts(await load(b));
  assert.equal(first!.state, "running");
  const { holder } = first!.lease!;
  let taken = 0;
  b.clock.later(200_000, async () => {
    for (const a of attempts(await load(b))) if (a.lease!.holder !== holder) taken++;
  });
  assert.equal((await run(b)).status, "done");
  assert.equal(taken, 2);
  invariants(b, await load(b));
});

test("X58: the save of a launch throws after it wrote: the same runner seals it and plans again", async () => {
  const b = bench(board());
  b.store.failNext("after");
  const r = await run(b);
  const s = await load(b);
  assert.equal(r.status, "done");
  assert.deepEqual(outcomes(s), ["never-started", "accepted", "accepted"]);
  assert.equal(b.h.starts.length, 2);
  assert.ok(b.clock.seconds < 60, "it did not wait for its own lease");
  invariants(b, s);
});

/** Ports that call `hook` before each call and after it, with its number. */
function watched(ports: HostPorts, hook: (n: number, name: string) => void): HostPorts {
  let n = 0;
  const wrap = <T extends object>(name: string, group: T): T =>
    Object.fromEntries(
      Object.entries(group).map(([key, f]) => [
        key,
        async (...args: unknown[]) => {
          hook(n++, `${name}.${key}`);
          const answer = await (f as (...a: unknown[]) => unknown)(...args);
          hook(n++, `${name}.${key} done`);
          return answer;
        },
      ]),
    ) as T;
  const { clock } = ports;
  const wait: ClockPort["wait"] = async (ms, signal) => {
    hook(n++, "wait");
    await clock.wait(ms, signal);
  };
  return {
    ...ports,
    clock: { ...clock, now: () => clock.now(), wait },
    store: wrap("store", { load: ports.store.load, save: ports.store.save }),
    runner: wrap("runner", ports.runner),
    receipts: wrap("receipts", ports.receipts),
    facts: wrap("host", { facts: ports.facts }).facts,
  };
}

for (const [onInterrupt, items] of [
  ["detach", ["T-1", "T-2"]],
  ["cancel", ["T-1"]],
] as const)
  test(`a signal at every call of a job, ${onInterrupt}: nothing new is launched, and the next runner ends the job`, async () => {
    for (let k = 0; ; k++) {
      const b = bench(board([...items]), { options: { maxParallel: 2, onInterrupt } });
      const stop = new AbortController();
      let calls = 0;
      let saving = false;
      const save: StateStorePort["save"] = async (state, revision) => {
        // the save that was on its way when the signal came is the last one that may launch
        const late = stop.signal.aborted && !saving;
        const launched = () => attempts(state).filter((a) => a.startedAt).length;
        const known = attempts(await load(b)).filter((a) => a.startedAt).length;
        assert.ok(!late || launched() <= known, `a launch after the signal at call ${k}`);
        return b.store.save(state, revision);
      };
      const ports = watched({ ...b.ports, store: { load: b.store.load, save } }, (n, name) => {
        calls = n;
        if (n !== k) return;
        saving = name === "store.save";
        stop.abort();
      });
      const r = await run(b, stop.signal, ports);
      if (calls < k) {
        assert.ok(k > 80, String(k));
        break;
      }
      const s = await load(b);
      for (const a of attempts(s))
        if (!a.outcome) assert.equal(a.lease!.until, GIVEN_UP, `call ${k}`);
      if (r.status !== "stopped") assert.equal(r.status, "done");
      const { result } = await work(b);
      assert.deepEqual([result.status, result.problems], ["done", []], `call ${k}`);
      invariants(b, await load(b));
    }
  });

// ---- a host that does not answer, and errors

const METHODS = ["capacity", "start", "status", "cancel"] as const;
const RECEIPTS = ["pending", "read", "acknowledge"] as const;
test("a host call that never answers: the leases of the others are kept, and the job goes on after it", async () => {
  for (const name of [...METHODS, ...RECEIPTS, "facts"] as const) {
    const b = bench(board(["T-1", "T-2"]), {
      options: { maxParallel: 2 },
      acts: { "T-1": [{ after: 300 }, {}], "T-2": [{ after: 300 }, {}] },
    });
    // for 100 s, all calls of this kind hang for ever
    const hangs = () => b.clock.seconds > 3 && b.clock.seconds < 103;
    const slow =
      <A extends unknown[], T>(f: (...a: A) => Promise<T>) =>
      (...a: A): Promise<T> =>
        hangs() ? new Promise<never>(() => {}) : f(...a);
    const { runner, receipts, facts } = b.ports;
    const ports: HostPorts = {
      ...b.ports,
      ...(name === "facts" ? { facts: slow(facts) } : {}),
      runner: name in runner ? { ...runner, [name]: slow((runner as never)[name]) } : runner,
      receipts:
        name in receipts ? { ...receipts, [name]: slow((receipts as never)[name]) } : receipts,
    };
    let least = Infinity;
    for (let t = 5; t < 290; t += 1)
      b.clock.later(t * 1000, async () => {
        for (const a of attempts(await load(b)))
          if (a.lease)
            least = Math.min(least, Date.parse(a.lease.until) - Date.parse(b.clock.now()));
      });
    const r = await run(b, undefined, ports);
    const s = await load(b);
    assert.deepEqual([r.status, r.problems], ["done", []], name);
    assert.deepEqual([...new Set(outcomes(s))], ["accepted"], name);
    // the 100 s, one limit of 40 s, and the runs
    assert.ok(b.clock.seconds < 700, `${name}: ${b.clock.seconds}`);
    assert.ok(least >= 50_000, `${name}: a lease of 120 s had only ${least} ms left`);
    invariants(b, s);
  }
});

test("a launch step whose host call never answers ends after the limit, and the job goes on", async () => {
  for (const name of ["facts", "capacity", "start"] as const) {
    const b = bench(board(), {});
    let hung = 0;
    const once =
      <A extends unknown[], T>(f: (...a: A) => Promise<T>) =>
      (...a: A): Promise<T> =>
        hung++ === 0 ? new Promise<never>(() => {}) : f(...a);
    const { runner, facts } = b.ports;
    const ports: HostPorts = {
      ...b.ports,
      ...(name === "facts"
        ? { facts: once(facts) }
        : { runner: { ...runner, [name]: once((runner as never)[name]) } }),
    };
    // facts and capacity: nothing runs yet, so the loop ends and says why
    let r = await run(b, undefined, ports);
    assert.equal(hung > 0, true, name);
    if (name !== "start") {
      const why = { facts: "unsupported-host /facts", capacity: "over-budget /capacity" }[name];
      assert.deepEqual([r.status, codes(r)], ["idle", [why]], name);
      assert.ok(b.clock.seconds >= 40 && b.clock.seconds < 50, `${name}: ${b.clock.seconds}`);
      r = await run(b, undefined, ports);
    }
    assert.deepEqual([r.status, r.problems], ["done", []], name);
    assert.ok(b.clock.seconds < 200, `${name}: ${b.clock.seconds}`);
    invariants(b, await load(b));
  }
});

test("one call that fails, before or after the host did it, costs no run and is no problem at the end", async () => {
  for (const name of [...METHODS, ...RECEIPTS, "facts"] as const)
    for (const when of ["before", "after"] as const) {
      const b = bench(board(), {});
      // with a run alive, so that the loop is there to ask again
      b.clock.later(2500, () => b.h.failNext(name, when));
      const r = await run(b);
      assert.deepEqual([r.status, r.problems], ["done", []], `${name} ${when}`);
      invariants(b, await load(b));
    }
});

/** The engine refuses every end of a run of T-1. */
const refusing = (): Method => {
  const m = kanban() as unknown as Method;
  const rule = {
    id: "never",
    severity: "error" as const,
    check: (_s: State, a: { type: string }) =>
      a.type === "item.complete" && JSON.stringify(a).includes("T-1")
        ? [{ rule: "never", severity: "error" as const, message: "no", fix: "none" }]
        : [],
  };
  return { ...m, rules: [...m.rules, rule] } as unknown as Method;
};
test("an attempt that the engine does not let end is told once; the others go on, and the loop ends", async () => {
  const b = bench(board(["T-1", "T-2"]), {
    options: { maxParallel: 2, methodologyAt: refusing },
  });
  const r = await run(b);
  const s = await load(b);
  const [stuck] = attempts(s);
  const { attemptId } = stuck!.ref;
  assert.deepEqual(
    [r.status, codes(r)],
    ["idle", [`engine-refused /attempts/${attemptId}/handoff`]],
  );
  assert.equal(s.items["T-2"]!.status, "done");
  assert.deepEqual([stuck!.state, stuck!.lease!.until], ["running", GIVEN_UP]);
  assert.ok(heldTokens(recordIn(s)) > 0);
  // when the operator has put it right, the next loop ends it
  b.options = { ...b.options, methodologyAt: () => kanban() };
  assert.equal((await run(b)).status, "done");
  invariants(b, await load(b));
});

test("the interrupt of a runner that has such an attempt ends too", async () => {
  const b = bench(board(["T-1", "T-2"]), {
    options: { maxParallel: 2, methodologyAt: refusing, onInterrupt: "cancel" },
    acts: { "T-2": ["hang"] },
  });
  const stop = new AbortController();
  b.clock.later(20_000, () => {
    stop.abort();
    b.clock.later(3000, () => {
      const order = b.h.starts.find((o) => o.envelope.identity.itemId === "T-2")!;
      b.h.finish(
        order.envelope.identity.attemptId,
        receiptOf(order, b.clock.now(), stopped as object),
      );
    });
  });
  const r = await run(b, stop.signal);
  assert.equal(r.status, "stopped");
  assert.equal(r.problems.length, 1);
  assert.ok(b.clock.seconds < 30, String(b.clock.seconds));
});

const DAY = 86_400_000;
/** A runner whose clock is a day ahead. It does what it can without waiting, and is never heard of again. */
async function diesAhead(b: Bench): Promise<void> {
  const now = () => new Date(Date.parse(b.clock.now()) + DAY).toISOString();
  const clock = { now, wait: () => new Promise<void>(() => {}) };
  void runIntegrated({ ...b.ports, clock }, b.options);
  b.clock.later(1000, () => {});
  await b.clock.until(b.clock.wait(1000));
}

test("the lease of a dead runner with a clock ahead is taken after its length, told once, and its run is stopped", async () => {
  const b = bench(board(), { options: { attemptMs: 600_000 }, acts: { "T-1": ["hang"] } });
  await diesAhead(b);
  const { ref, lease, deadlineAt } = await only(b);
  let early: Attempt | undefined;
  b.clock.later(149_000, async () => (early = await only(b)));
  const from = Date.parse(b.clock.now());
  b.clock.later(800_000, () => {
    const [order] = b.h.starts;
    b.h.finish(ref.attemptId, receiptOf(order!, b.clock.now(), stopped as object));
  });
  const r = await run(b);
  assert.deepEqual(early!.lease, lease);
  assert.deepEqual(codes(r), [`unsupported-host /attempts/${ref.attemptId}/lease`]);
  const end = await only(b);
  assert.deepEqual([r.status, end.outcome], ["waiting", "cancelled"]);
  const late = (Date.parse(end.deadlineAt!) - from) / 1000;
  assert.ok(end.deadlineAt! < deadlineAt! && late >= 750 && late < 760, `after ${late} s`);
  assert.equal(b.h.starts.length, 1);
});

test("the deadline of a runner whose clock was ahead comes back, also when it gave its lease up", async () => {
  for (const next of ["loop", "recovery"]) {
    const b = bench(board(), { acts: { "T-1": ["hang"] } });
    // the default of an hour
    const { attemptMs: _a, ...options } = b.options;
    const now = () => new Date(Date.parse(b.clock.now()) + DAY).toISOString();
    const visit = async (clock: ClockPort) => {
      const stop = new AbortController();
      b.clock.later(5000, () => stop.abort());
      await b.clock.until(runIntegrated({ ...b.ports, clock }, options, stop.signal));
    };
    await visit({ ...b.clock, now });
    const from = Date.parse(b.clock.now());
    if (next === "loop") await visit(b.clock);
    else value(await b.clock.until(recoverIntegrated(b.ports, options, "h-9")));
    const { deadlineAt, state } = await only(b);
    assert.deepEqual([state, Date.parse(deadlineAt!) - from], ["running", 3_600_000], next);
  }
});

test("a lease of a clock ahead does not make the loop ask for a seal again", async () => {
  const b = bench(board(["T-1", "T-2"]), {
    options: { maxParallel: 2 },
    acts: { "T-1": ["hang"], "T-2": [{ after: 1000 }] },
  });
  b.h.script("T-1", "lose");
  await diesAhead(b);
  const [lost] = attempts(await load(b));
  assert.deepEqual(outcomes(await load(b)), ["unknown", "running"]);
  const asked = () =>
    b.h.calls.filter((c) => c.method === "cancel" && c.attemptId === lost!.ref.attemptId).length;
  const before = asked();
  await run(b);
  assert.equal(asked() - before, 1);
});

test("a receipt of an attempt that this state never started is told once, and stays with the host", async () => {
  const b = bench(board(), { options: grantFor("worker") });
  await run(b);
  const old = await load(b);
  await b.clock.until(approves(b, old.pending[0]!));
  await run(b);
  const [first] = b.h.starts;
  const receipt = receiptOf(first!, b.clock.now(), {});
  const { attemptId, runId, dispatchId, itemId } = first!.envelope.identity;
  const ref = { attemptId, runId, dispatchId, itemId };
  const taken: string[] = [];
  const receipts: HostPorts["receipts"] = {
    pending: async () => [ref],
    read: async () => ({ kind: "receipt", receipt }),
    acknowledge: async (of) => void taken.push(of.attemptId),
  };
  await b.store.save(old, (await b.store.load()).revision);
  const same = [`unsupported-transition /attempts/${attemptId}/receipt`];
  const ports = { ...b.ports, receipts };
  const looks = async (state: string, status: string, held: string[] = []) => {
    const before = await load(b);
    const r = await run(b, undefined, ports);
    assert.deepEqual([r.status, codes(r)], [status, [...same, ...held]]);
    const again = await b.clock.until(recoverIntegrated(ports, b.options, "h-9"));
    const told = again.ok ? [] : again.refusals.map((x) => `${x.code} ${x.path}`);
    assert.deepEqual(told, same);
    const after = await load(b);
    assert.deepEqual([outcomes(after), after.accounting], [[state], []]);
    assert.deepEqual(after, before);
  };
  // the grant is still asked for; then a person refuses it
  await looks("issued", "waiting");
  const no = { ...human, pendingId: old.pending[0]!.id, decision: "reject" as const };
  value(await b.clock.until(answerPending(ports, b.options, no)));
  await looks("denied", "idle", ["unsupported-transition /items/T-1/blockers/T-1-b1"]);
  assert.deepEqual(taken, []);
});

test("a report that no attempt can use, and a receipt of an unknown one, are told once", async () => {
  const b = bench(board(), {
    options: { receiptGraceMs: 20_000 },
    acts: { "T-1": [{ report: { inputDigest: ARTIFACT } }] },
  });
  const r = await run(b);
  const { attemptId } = (await only(b)).ref;
  assert.deepEqual(
    [r.status, codes(r)],
    ["waiting", [`invalid-shape /attempts/${attemptId}/receipt`]],
  );
  assert.equal((await only(b)).outcome, "unknown");

  const c = bench(board());
  const ghost = { runId: "r", dispatchId: "d", itemId: "T-1", attemptId: "ghost" };
  const { pending } = c.ports.receipts;
  const receipts = {
    ...c.ports.receipts,
    pending: async (id: string) => [ghost, { junk: 1 }, null, ...(await pending(id))] as never,
  };
  const q = await run(c, undefined, { ...c.ports, receipts });
  assert.deepEqual([q.status, codes(q)], ["done", ["unknown-attempt /receipts/ghost"]]);
  assert.equal(
    c.h.calls.some((x) => x.attemptId === "ghost"),
    false,
  );
});

test("a host whose receipt is another one each time cannot keep the loop busy", async () => {
  const b = bench(board(), { options: { receiptGraceMs: 60_000 }, acts: { "T-1": ["hang"] } });
  let n = 0;
  const receipts = {
    ...b.ports.receipts,
    pending: async () => [(await only(b)).ref],
    read: async () => ({ kind: "receipt" as const, receipt: { report: n++ } }),
  };
  b.clock.later(200_000, async () => b.h.finish((await only(b)).ref.attemptId, "lose"));
  const r = await run(b, undefined, { ...b.ports, receipts });
  assert.equal(r.status, "waiting");
  assert.ok(n > 100 && n < 1000, String(n));
});

test("items that are refused and passes that nobody can explain are told, and the rest goes on", async () => {
  const b = bench(board(["T-1", "T-2"]), {
    options: { actorFor: (item) => (item.id === "T-1" ? "" : "agent-7") },
  });
  const r = await run(b);
  assert.equal(r.status, "idle");
  assert.equal(r.problems.length, 1);
  assert.match(codes(r)[0]!, / \/items\/T-1\//);
  assert.equal((await load(b)).items["T-2"]!.status, "done");

  const { state, options } = sprint();
  const seq = state.events.at(-1)!.seq + 1;
  const payload = { item: "T-1", gate: "release" };
  const pass = { seq, at: at(0), type: "gate.passed", by: "human", payload };
  const c = bench({ ...state, events: [...state.events, pass] }, { options });
  const q = await run(c);
  assert.deepEqual(
    [q.status, codes(q), c.store.writes],
    ["idle", [`untrusted-pass /events/${seq}`], 0],
  );
});

test("the list of problems is bounded", async () => {
  const b = bench(board());
  const receipts = {
    ...b.ports.receipts,
    pending: async () =>
      Array.from({ length: 300 }, (_, i) => ({
        runId: "r",
        dispatchId: "d",
        itemId: "i",
        attemptId: `g${i}`,
      })),
  };
  const stop = new AbortController();
  b.clock.later(20_000, () => stop.abort());
  const r = await run(b, stop.signal, { ...b.ports, receipts });
  assert.equal(r.problems.length, 100);
});

test("a host without facts starts nothing and says so; its runs are still ended", async () => {
  const b = bench(board());
  const facts = async () => {
    if (b.clock.seconds > 3) throw new Error("no facts today");
    return b.h.facts();
  };
  const r = await run(b, undefined, { ...b.ports, facts });
  assert.deepEqual([r.status, codes(r)], ["idle", ["unsupported-host /facts"]]);
  assert.match(r.problems[0]!.message, /no facts today/);
  assert.deepEqual(outcomes(await load(b)), ["accepted"]);
  const silent = { ...b.ports.receipts, pending: async () => "none" as never };
  const q = await run(b, undefined, { ...b.ports, facts, receipts: silent });
  assert.ok(codes(q).includes("unsupported-host /receipts"));
  // the run is ended by what is read of it, and the problem stays to be seen
  const c = bench(board());
  const w = await run(c, undefined, {
    ...c.ports,
    receipts: { ...c.ports.receipts, pending: async () => "none" as never },
  });
  assert.deepEqual([w.status, codes(w)], ["done", ["unsupported-host /receipts"]]);
});

test("code of the operator that throws is a problem of the plan, not the end of the runs", async () => {
  const b = bench(board(["T-1", "T-2"]), {
    options: {
      maxParallel: 2,
      modelFor: () => {
        if (b.clock.seconds > 3) throw new Error("no such model");
        return "model-x";
      },
    },
  });
  const r = await run(b);
  assert.deepEqual(
    [r.status, codes(r), r.problems[0]!.message],
    ["idle", ["engine-refused /items/T-1", "engine-refused /items/T-2"], "no such model"],
  );
  assert.deepEqual(outcomes(await load(b)), ["accepted", "accepted"]);
});

test("an error of the store goes to the caller, and leaves a state that the next loop ends", async () => {
  for (const method of ["load", "save"] as const) {
    const b = bench(board(["T-1", "T-2"]), {
      options: { maxParallel: 2 },
      acts: { "T-1": [{ after: 20 }, {}] },
    });
    let broken = false;
    b.clock.later(4000, () => (broken = true));
    const store = {
      load: async () => {
        if (broken && method === "load") throw new Error("no disk");
        return b.store.load();
      },
      save: (async (state, revision) => {
        if (broken && method === "save") throw new Error("no disk");
        return b.store.save(state, revision);
      }) as StateStorePort["save"],
    };
    await assert.rejects(run(b, undefined, { ...b.ports, store }), /no disk/);
    assert.equal((await run(b)).status, "done");
    invariants(b, await load(b));
  }
});

test("a store that fails for the renewals only is an error too; one that recovers gives the leases back", async () => {
  const b = bench(board(), { acts: { "T-1": [{ after: 300 }, {}] } });
  let failures = 0;
  const save: StateStorePort["save"] = async (state, revision) => {
    // the renewal after 41 s, four times: then `updateState` gives up
    if (b.clock.seconds > 20 && failures < 4) {
      failures++;
      throw new Error("no disk");
    }
    return b.store.save(state, revision);
  };
  await assert.rejects(run(b, undefined, { ...b.ports, store: { ...b.store, save } }), /no disk/);
  assert.equal((await only(b)).lease!.until, GIVEN_UP);
});

test("options that are no time fall back to the default", async () => {
  for (const pollMs of [0, -1, Number.NaN]) {
    const b = bench(board(), { options: { pollMs } });
    assert.equal((await run(b)).status, "done");
    assert.ok(b.h.calls.filter((c) => c.method === "status").length < 40);
  }
});

/** The store of a bench in which something happens to one load or save. */
const storeWith = (b: Bench, on: Partial<StateStorePort>): HostPorts => ({
  ...b.ports,
  store: { load: b.store.load, save: b.store.save, ...on },
});

test("an error of a single load, wherever it comes, goes to the caller", async () => {
  for (const interrupted of [false, true])
    for (let k = 0; ; k++) {
      const b = bench(board(), {
        options: { onInterrupt: "cancel" },
        acts: { "T-1": [{ after: 3 }, {}] },
      });
      const stop = new AbortController();
      if (interrupted) b.clock.later(1500, () => stop.abort());
      let n = 0;
      const failing = async () => {
        if ((!interrupted || stop.signal.aborted) && n++ === k) throw new Error("no disk");
        return b.store.load();
      };
      const failed = await run(b, stop.signal, storeWith(b, { load: failing })).then(
        () => false,
        (e: Error) => /no disk/.test(e.message),
      );
      if (n <= k) {
        assert.ok(k > 5, String(k));
        break;
      }
      assert.ok(failed, `load ${k}, interrupted: ${interrupted}`);
      assert.equal((await run(b)).status === "stopped", false);
      invariants(b, await load(b));
    }
});

test("a store that others write all the time delays a step, and does not end the loop", async () => {
  for (const from of [0, 6]) {
    const b = bench(board());
    let conflicts = 0;
    const save: StateStorePort["save"] = async (state, revision) => {
      // `updateState` gives up after 20
      if (b.clock.seconds >= from && conflicts < 50) {
        conflicts++;
        return { kind: "conflict" };
      }
      return b.store.save(state, revision);
    };
    const r = await run(b, undefined, storeWith(b, { save }));
    assert.deepEqual([r.status, r.problems, conflicts], ["done", [], 50], `from ${from}`);
    invariants(b, await load(b));
  }
});

test("only the holder of a run sends its cancel, with two loops on one store", async () => {
  const b = bench(board(), { options: { attemptMs: 60_000 }, acts: { "T-1": ["hang"] } });
  b.clock.later(90_000, () => {
    const [order] = b.h.starts;
    const { attemptId } = order!.envelope.identity;
    b.h.finish(attemptId, receiptOf(order!, b.clock.now(), stopped as object));
  });
  const both = Promise.all([runIntegrated(b.ports, b.options), runIntegrated(b.ports, b.options)]);
  const results = await b.clock.until(both);
  assert.deepEqual(
    results.map((r) => [r.status, r.problems]),
    [
      ["waiting", []],
      ["waiting", []],
    ],
  );
  assert.equal(cancels(b), 1);
});

test("one run at a time when the operator says nothing", async () => {
  const b = bench(board(["T-1", "T-2"]));
  delete b.options.maxParallel;
  let most = 0;
  const save: StateStorePort["save"] = (state, revision) => {
    most = Math.max(most, attempts(state).filter((a) => !a.outcome).length);
    return b.store.save(state, revision);
  };
  assert.equal((await run(b, undefined, storeWith(b, { save }))).status, "done");
  assert.equal(most, 1);
});

test("a queued attempt that cannot be started ends the loop, although its grant is there", async () => {
  const b = bench(board(), { options: grantFor("worker") });
  const [question] = (await run(b)).pending;
  await approves(b, question!);
  await b.clock.until(b.clock.wait(5000));
  const facts = () => Promise.reject(new Error("none"));
  const r = await run(b, undefined, { ...b.ports, facts });
  assert.deepEqual([r.status, codes(r)], ["idle", ["unsupported-host /facts"]]);
  assert.deepEqual(outcomes(await load(b)), ["issued"]);
});

test("a loop that ends by itself stops no run, and a full host is no problem of a runner at work", async () => {
  const b = bench(board(), { options: { onInterrupt: "cancel", methodologyAt: refusing } });
  assert.equal((await run(b)).status, "idle");
  assert.equal(cancels(b), 0);
  const c = bench(board(), { host: { capacity: 1 }, acts: { "T-1": ["hang"] } });
  const stop = new AbortController();
  c.clock.later(5000, () => stop.abort());
  assert.deepEqual((await run(c, stop.signal)).problems, []);
});

test("a host that fails each time it is asked for receipts or places is told as that", async () => {
  const fails = () => Promise.reject(new Error("host down"));
  const b = bench(board());
  const receipts = { ...b.ports.receipts, pending: fails };
  const r = await run(b, undefined, { ...b.ports, receipts });
  assert.deepEqual([r.status, codes(r)], ["done", ["unsupported-host /receipts"]]);
  const c = bench(board());
  const runner = { ...c.ports.runner, capacity: fails };
  const q = await run(c, undefined, { ...c.ports, runner });
  assert.deepEqual([q.status, codes(q), c.store.writes], ["idle", ["over-budget /capacity"], 0]);
});

test("what recovery cannot do is told, also when nothing else happens", async () => {
  const b = bench(board(), { acts: { "T-1": ["hang"] } });
  b.clock.later(3000, async () => b.h.finish((await only(b)).ref.attemptId, "lose"));
  await run(b);
  const receipts = { ...b.ports.receipts, pending: async () => "none" as never };
  const r = await run(b, undefined, { ...b.ports, receipts });
  assert.equal(r.status, "waiting");
  assert.ok(codes(r).includes("unsupported-host /receipts"), codes(r).join());
});

test("a record that breaks while a run goes on is told as that, and is not written over", async () => {
  const b = bench(board(), { acts: { "T-1": ["hang"] } });
  b.clock.later(5000, () =>
    change(b, (s) => ({ ...s, ext: { ...s.ext, integrated: { v: 2 } } }) as State),
  );
  const r = await run(b);
  assert.equal(r.status, "idle");
  assert.ok(r.problems.length > 0 && r.problems.every((p) => p.code === "invalid-record"));
  assert.deepEqual((await load(b)).ext!["integrated"], { v: 2 });
});

/** A run that the host reports as alive, whatever it is asked. */
const stubborn = (b: Bench, answer: "stopping" | "unknown" | "fenced" = "stopping"): HostPorts => ({
  ...b.ports,
  runner: {
    ...b.ports.runner,
    cancel: async (ref, fence, reason) => {
      await b.h.runner.cancel(ref, fence, reason);
      return answer === "unknown" ? { kind: answer, message: "no idea" } : { kind: answer };
    },
  },
});

test("X64: the cancel of a run that goes on is sent again; then a person is told, and the loop ends", async () => {
  for (const answer of ["stopping", "unknown", "fenced"] as const) {
    const b = bench(board(["T-1", "T-2"]), {
      options: { attemptMs: 60_000, maxParallel: 2 },
      acts: { "T-1": ["hang"] },
    });
    const r = await run(b, undefined, stubborn(b, answer));
    const { attemptId } = (await only(b)).ref;
    assert.deepEqual(
      [r.status, codes(r)],
      ["idle", [`unsupported-host /attempts/${attemptId}/cancel`]],
    );
    // the deadline at 60 s, 900 s of patience, and one request in each minute of it
    assert.ok(b.clock.seconds > 960 && b.clock.seconds < 970, String(b.clock.seconds));
    assert.ok(cancels(b) >= 15 && cancels(b) <= 16, String(cancels(b)));
    const a = await only(b);
    assert.deepEqual([a.state, a.lease!.until], ["running", GIVEN_UP], "nobody declared it dead");
    assert.equal((await load(b)).items["T-2"]!.status, "done");
    // the next loop asks again, and ends the run when the host has stopped it
    b.clock.later(0, () => {
      const [order] = b.h.starts;
      b.h.finish(attemptId, receiptOf(order!, b.clock.now(), stopped as object));
    });
    await b.clock.until(b.clock.wait(1000));
    assert.equal((await run(b)).status, "waiting");
    assert.equal((await only(b)).outcome, "cancelled");
  }
});

test("X64: a cancel goes to the host at once, and then once in 60 s until the run has ended", async () => {
  const b = bench(board(), { options: { attemptMs: 60_000 }, acts: { "T-1": ["hang"] } });
  const times: number[] = [];
  const { cancel } = b.ports.runner;
  const runner = {
    ...b.ports.runner,
    cancel: (...given: Parameters<typeof cancel>) => {
      times.push(b.clock.seconds);
      return cancel(...given);
    },
  };
  b.clock.later(200_000, () => {
    const [order] = b.h.starts;
    const { attemptId } = order!.envelope.identity;
    b.h.finish(attemptId, receiptOf(order!, b.clock.now(), stopped as object));
  });
  assert.equal((await run(b, undefined, { ...b.ports, runner })).status, "waiting");
  const start = (Date.parse((await only(b)).deadlineAt!) - T0) / 1000;
  assert.equal(times.length, 3, times.join());
  assert.ok(times[0]! - start <= 2, times.join());
  assert.deepEqual([times[1]! - times[0]!, times[2]! - times[1]!], [60, 60]);
});

test("X64: a run that is out of reach after its cancel is waited for to its own limit", async () => {
  const b = bench(board(), { options: { attemptMs: 60_000 }, acts: { "T-1": ["hang"] } });
  const status: HostPorts["runner"]["status"] = (...given) =>
    b.clock.seconds > 600 ? Promise.reject(new Error("down")) : b.h.runner.status(...given);
  const r = await run(b, undefined, { ...b.ports, runner: { ...b.ports.runner, status } });
  const { ref, outcome } = await only(b);
  assert.deepEqual([r.status, outcome], ["waiting", "unknown"]);
  // out of reach, and not "it still runs": nobody can know that
  assert.ok(codes(r).includes(`unsupported-host /attempts/${ref.attemptId}`), codes(r).join());
  assert.ok(!r.problems.some((p) => p.message.startsWith("it still runs")));
  assert.ok(b.clock.seconds >= 1500, String(b.clock.seconds));
});

test("X62: an attempt grant that runs out while its run works does not stop it", async () => {
  const rule = { issuer: "human" as const, use: "attempt" as const, maxTtlMs: 3_600_000 };
  const b = bench(board(), {
    options: { ...grantFor("worker"), pollMs: 60_000, policy: { actions: { "run.start": rule } } },
    acts: { "T-1": [{ after: 1800 }] },
  });
  const { result } = await work(b);
  assert.equal(result.status, "done");
  assert.deepEqual(
    attempts(await load(b)).map((a) => [a.outcome, a.cancel]),
    [
      ["accepted", undefined],
      ["accepted", undefined],
    ],
  );
  assert.equal(cancels(b), 0);
});

test("X62: after a used grant ran out, an edit does not stop its run; nor does one of a single use before", async () => {
  for (const [use, seconds] of [
    ["attempt", 1200],
    ["once", 300],
    ["once", 1200],
  ] as const) {
    const rule = { issuer: "human" as const, use, maxTtlMs: 3_600_000 };
    const b = bench(board(), {
      options: {
        ...grantFor("worker"),
        pollMs: 30_000,
        policy: { actions: { "run.start": rule } },
      },
      acts: { "T-1": [{ after: 1800 }] },
    });
    await approves(b, (await run(b)).pending[0]!);
    const edit = { acceptance: ["B"] };
    b.clock.later(seconds * 1000, () =>
      change(b, (s) => editItem(s, "T-1", edit, SRM, b.clock.now())),
    );
    await run(b);
    const [first] = attempts(await load(b));
    assert.deepEqual([first!.outcome, first!.cancel], ["accepted", undefined], `${use} ${seconds}`);
  }
});

/** The bench with a clock that is ahead by `ahead()` ms. */
const withClock = (b: Bench, ahead: () => number): HostPorts => ({
  ...b.ports,
  clock: { ...b.clock, now: () => new Date(Date.parse(b.clock.now()) + ahead()).toISOString() },
});

test("the cancel of a person whose clock is ahead gets the time of the runner: its wait ends", async () => {
  const b = bench(board(), { options: { pollMs: 60_000 }, acts: { "T-1": ["hang"] } });
  const { attemptMs: _a, ...options } = b.options;
  b.clock.later(5000, async () => {
    const { attemptId } = (await only(b)).ref;
    value(
      await cancelAttempt(
        withClock(b, () => 30 * DAY),
        options,
        attemptId,
        byHand,
      ),
    );
  });
  const r = await run(b);
  const { cancel, ref } = await only(b);
  assert.deepEqual(codes(r), [`unsupported-host /attempts/${ref.attemptId}/cancel`]);
  assert.equal(cancel!.by, byHand.by);
  assert.ok(Date.parse(cancel!.at) - T0 < 120_000, cancel!.at);
  assert.ok(b.clock.seconds < 1200, `${b.clock.seconds} s`);
});

test("a runner whose own clock was ahead for a while brings the deadline of its run back, once", async () => {
  const b = bench(board(), {
    options: { pollMs: 60_000, attemptMs: 600_000 },
    acts: { "T-1": ["hang"] },
  });
  let ahead = 30 * DAY;
  b.clock.later(30_000, () => (ahead = 0));
  const seen = new Set<string>();
  const save: HostPorts["store"]["save"] = (state, revision) => {
    for (const a of attempts(state)) seen.add(a.deadlineAt!);
    return b.store.save(state, revision);
  };
  const r = await run(b, undefined, { ...withClock(b, () => ahead), store: { ...b.store, save } });
  const { cancel, deadlineAt, ref } = await only(b);
  assert.deepEqual(codes(r), [`unsupported-host /attempts/${ref.attemptId}/cancel`]);
  assert.equal(cancel!.by, "system");
  assert.ok(Date.parse(deadlineAt!) - T0 < 720_000, deadlineAt);
  assert.equal([...seen].filter(Boolean).length, 2);
});

test("the next cancel, and the next seal, wait for no time of a clock that was ahead", async () => {
  for (const ahead of [0, 30 * DAY]) {
    const b = bench(board(), {
      options: { pollMs: 10_000, attemptMs: 60_000, unreachableMs: 7_200_000 },
      acts: { "T-1": ["hang"] },
    });
    let by = 0;
    b.clock.later(20_000, () => (by = ahead));
    b.clock.later(80_000, () => (by = 0));
    const end = () => {
      const [order] = b.h.starts;
      const { attemptId } = order!.envelope.identity;
      b.h.finish(attemptId, receiptOf(order!, b.clock.now(), stopped as object));
    };
    b.clock.later(600_000, end);
    assert.equal(
      (
        await run(
          b,
          undefined,
          withClock(b, () => by),
        )
      ).status,
      "waiting",
    );
    assert.ok(cancels(b) >= 8, `${ahead}: asked ${cancels(b)} times in 10 minutes`);
  }
  for (const ahead of [0, 30 * DAY]) {
    const b = bench(board(["T-1", "T-2"]), {
      options: { maxParallel: 2, pollMs: 10_000 },
      acts: { "T-1": ["hang"], "T-2": [{ after: 600 }, {}] },
    });
    let by = 0;
    b.clock.later(3000, async () => {
      b.h.finish((await only(b)).ref.attemptId, "lose");
      b.h.failNext("cancel", "before");
      by = ahead;
    });
    b.clock.later(60_000, () => (by = 0));
    await run(
      b,
      undefined,
      withClock(b, () => by),
    );
    const [lost] = attempts(await load(b));
    const seals = b.h.calls.filter(
      (c) => c.method === "cancel" && c.attemptId === lost!.ref.attemptId,
    );
    assert.equal(seals.length, 2, `${ahead}: the seal is asked for again, and once`);
  }
});

/** Another hand starts T-1 past what the runtime does, as `exwf next` does. */
const startsByHand = (b: Bench) =>
  change(b, (s) => {
    const free = moveItem(s, "T-1", { status: "todo" }, "human", b.clock.now());
    return next(free, kanban() as unknown as Method, { max: 1, now: b.clock.now() }).state;
  });
const endsByHand = (b: Bench) =>
  change(b, (s) => moveItem(s, "T-1", { status: "todo" }, "human", b.clock.now()));

test('a "no" given while another hand is at work: nothing starts again after that run', async () => {
  const b = bench(board(), { options: { receiptGraceMs: 0 } });
  b.h.script("T-1", "lose");
  const [question] = (await run(b)).pending;
  await startsByHand(b);
  const no = { pendingId: question!.id, decision: "reject" as const, by: "human", note: "no" };
  value(await answerPending(b.ports, b.options, no));
  await run(b);
  assert.deepEqual(stagesOf(await load(b)), ["T-1 dev in_progress"]);
  await endsByHand(b);
  await run(b);
  assert.deepEqual(stagesOf(await load(b)), ["T-1 dev blocked"]);
  assert.equal(b.h.starts.length, 1);
});

test("a run that another hand ended and started again is not stopped by the question about ours", async () => {
  const b = bench(board(), { options: { pollMs: 60_000 }, acts: { "T-1": ["hang"] } });
  const stop = new AbortController();
  b.clock.later(5000, () => stop.abort());
  await run(b, stop.signal);
  await startsByHand(b);
  const during = await run(b);
  assert.deepEqual(stagesOf(await load(b)), ["T-1 dev in_progress"]);
  assert.deepEqual(
    [during.status, during.pending, outcomes(await load(b))],
    ["idle", [], ["left"]],
  );
  assert.ok(during.problems.length > 0, "it does not stop in silence");
  await endsByHand(b);
  const after = await run(b);
  assert.deepEqual([after.status, after.pending.length], ["waiting", 1]);
  assert.match(after.pending[0]!.question, /lost its item/);
  assert.equal(b.h.starts.length, 1);
});

test("X61: a state restored from an older copy: its run is unknown, and the loop ends", async () => {
  const b = bench(board(), { acts: { "T-1": ["hang"] } });
  const visit = () => {
    const stop = new AbortController();
    b.clock.later(5000, () => stop.abort());
    return run(b, stop.signal);
  };
  await visit();
  const old = await load(b);
  await visit();
  await visit();
  await visit();
  await b.store.save(old, (await b.store.load()).revision);
  const r = await run(b);
  assert.deepEqual([r.status, (await only(b)).outcome], ["waiting", "unknown"]);
  assert.match(r.pending[0]!.question, /older copy/);
  assert.deepEqual(codes(r), [`unsupported-host /attempts/${(await only(b)).ref.attemptId}`]);
  assert.equal(b.h.starts.length, 1);
});

test("a clock that rejects on abort is one that ends the wait; one that fails by itself is an error", async () => {
  const lost: unknown[] = [];
  const hear = (e: unknown) => void lost.push(e);
  process.on("unhandledRejection", hear);
  try {
    for (const onInterrupt of ["detach", "cancel"] as const)
      for (const fails of [false, true]) {
        const b = bench(board(), { options: { onInterrupt }, acts: { "T-1": ["hang"] } });
        const wait: ClockPort["wait"] = async (ms, signal) => {
          await b.clock.wait(ms, signal);
          if (signal?.aborted) throw new DOMException("aborted", "AbortError");
          if (fails && b.clock.seconds > 20) throw new Error("clock broken");
        };
        const stop = new AbortController();
        b.clock.later(15_000, () => stop.abort());
        const job = run(b, stop.signal, { ...b.ports, clock: { now: b.clock.now, wait } });
        // after the interrupt only `cancel` still waits
        if (fails && onInterrupt === "cancel") await assert.rejects(job, /clock broken/);
        else assert.equal((await job).status, "stopped");
        assert.equal((await only(b)).lease!.until, GIVEN_UP);
      }
    await new Promise((r) => setImmediate(r));
    assert.deepEqual(lost, []);
  } finally {
    process.off("unhandledRejection", hear);
  }
});

test("the limit of an interrupted runner: its wait may be cut short, and its error is not lost", async () => {
  for (const fails of [false, true]) {
    const b = bench(board(), { options: { onInterrupt: "cancel" }, acts: { "T-1": ["hang"] } });
    const wait: ClockPort["wait"] = async (ms, signal) => {
      if (fails && ms === 60_000) throw new Error("clock broken");
      await b.clock.wait(ms, signal);
      if (signal?.aborted) throw new DOMException("aborted", "AbortError");
    };
    const stop = new AbortController();
    b.clock.later(15_000, () => stop.abort());
    // the run ends long before the limit
    b.clock.later(20_000, async () => {
      const [order] = b.h.starts;
      const { attemptId } = (await only(b)).ref;
      b.h.finish(attemptId, receiptOf(order!, b.clock.now(), stopped as object));
    });
    const job = run(b, stop.signal, { ...b.ports, clock: { now: b.clock.now, wait } });
    if (fails) await assert.rejects(job, /clock broken/);
    else {
      assert.equal((await job).status, "stopped");
      assert.ok(b.clock.seconds < 60, String(b.clock.seconds));
    }
  }
});

test("the deadline is that of the attempt which the write replaces, not of the one read before", async () => {
  for (const [change, cancelled] of [
    [{ deadlineAt: at(7200) }, false],
    [{ lease: { holder: "h-2", token: 9, until: at(7200) } }, false],
    [{}, true],
  ] as const) {
    const b = bench(board(), { options: { attemptMs: 60_000 }, acts: { "T-1": ["hang"] } });
    let changed = 0;
    const store: StateStorePort = {
      load: () => b.store.load(),
      async save(state, expected) {
        // another one writes right before the cancel is saved, which is then decided again
        if (recordIn(state) && attempts(state)[0]?.cancel && changed++ === 0) {
          const now = await b.store.load();
          const record = recordIn(now.state);
          const [a] = Object.values(record.attempts) as [Attempt];
          const next = {
            ...record,
            fence: 9,
            attempts: { [a.ref.attemptId]: { ...a, ...change } },
          };
          await b.store.save(writeRecord(now.state, next), now.revision);
        }
        return b.store.save(state, expected);
      },
    };
    const stop = new AbortController();
    b.clock.later(90_000, () => stop.abort());
    await run(b, stop.signal, { ...b.ports, store });
    assert.ok(changed >= 1);
    assert.equal((await only(b)).cancel !== undefined, cancelled, JSON.stringify(change));
    assert.equal(cancels(b) > 0, cancelled);
  }
});

test("times are brought back in the attempt which the write replaces, and only by its holder", async () => {
  const taken = { holder: "h-2", token: 9, until: at(7200), ms: 7_200_000 };
  for (const [change, late] of [
    [{ lease: taken }, true],
    [{}, false],
    // another write has put it right already: nothing is left to do
    [{ deadlineAt: at(600) }, false],
  ] as const) {
    const b = bench(board(), { options: { attemptMs: 600_000 }, acts: { "T-1": ["hang"] } });
    let ahead = DAY;
    b.clock.later(3000, () => (ahead = 0));
    let changed = 0;
    let writes = 0;
    const store: StateStorePort = {
      load: () => b.store.load(),
      async save(state, expected) {
        const [a] = attempts(state);
        const isBack = a?.deadlineAt !== undefined && Date.parse(a.deadlineAt) < T0 + DAY;
        if (isBack && changed++ === 0) {
          const now = await b.store.load();
          const record = recordIn(now.state);
          const [mine] = Object.values(record.attempts) as [Attempt];
          const attempt = { ...mine, ...change };
          const next = { ...record, fence: 9, attempts: { [mine.ref.attemptId]: attempt } };
          await b.store.save(writeRecord(now.state, next), now.revision);
          writes = b.store.writes;
        }
        return b.store.save(state, expected);
      },
    };
    const stop = new AbortController();
    b.clock.later(10_000, () => stop.abort());
    await run(b, stop.signal, { ...withClock(b, () => ahead), store });
    assert.ok(changed >= 1);
    const { deadlineAt } = await only(b);
    assert.equal(Date.parse(deadlineAt!) >= T0 + DAY, late, JSON.stringify(change));
    // at the end a holder gives its lease up; one that lost it has nothing to write
    const own = { lease: 0, deadlineAt: 1 }[Object.keys(change)[0]!] ?? 2;
    assert.equal(b.store.writes - writes, own, JSON.stringify(change));
  }
});

test("X64: the operator says how long a run may go on after its cancel", async () => {
  const options = { attemptMs: 60_000, unreachableMs: 120_000 };
  const b = bench(board(), { options, acts: { "T-1": ["hang"] } });
  const r = await run(b, undefined, stubborn(b));
  assert.match(r.problems[0]!.message, /still runs/);
  assert.ok(b.clock.seconds > 180 && b.clock.seconds < 190, String(b.clock.seconds));
});

test("X63: the open question about a grant that nobody enforces says so; the stored one is C5's", async () => {
  for (const [grants, says] of [
    ["advisory", true],
    ["enforced", false],
  ] as const) {
    const b = bench(board(), {
      host: { facts: { grants } },
      options: { ...grantFor("worker"), advisory: true },
    });
    const [question] = (await run(b)).pending;
    assert.equal(/Lane: advisory/.test(question!.question), says);
    assert.doesNotMatch((await load(b)).pending[0]!.question, /Lane/);
    await approves(b, question!);
    assert.notEqual((await run(b)).pending[0]?.id, question!.id);
  }
});

test("X63: only the question about the grant names the lane, not one about a run", async () => {
  const b = bench(board(["T-1", "T-2"]), {
    host: { facts: { grants: "advisory" } },
    options: { ...grantFor("worker"), advisory: true },
    acts: { "T-1": ["hang"] },
  });
  await approves(b, (await run(b)).pending[0]!);
  b.options = { ...b.options, maxParallel: 2 };
  b.clock.later(3000, async () => b.h.finish(attempts(await load(b))[0]!.ref.attemptId, "lose"));
  const { pending } = await run(b);
  const lanes = pending.map((p) => [p.item ?? "grant", /Lane: advisory/.test(p.question)]);
  assert.deepEqual(Object.fromEntries(lanes), { "T-1": false, grant: true });
});

test("X65: an approved start goes out although a callback fails for another item", async () => {
  let down = false;
  const actorFor: IntegratedOptions["actorFor"] = ({ id }) => {
    if (down && id === "T-2") throw new Error("directory is down");
    return "agent-7";
  };
  const b = bench(board(["T-1", "T-2"]), { options: { ...grantFor("worker"), actorFor } });
  await approves(b, (await run(b)).pending[0]!);
  down = true;
  b.options = { ...b.options, maxParallel: 2 };
  const r = await run(b);
  assert.equal(b.h.starts[0]!.envelope.identity.itemId, "T-1");
  assert.ok(codes(r).includes("engine-refused /items/T-2"), codes(r).join());
});

test("X67: a job that is done names the attempt that may still run; a second call books it", async () => {
  const b = bench(board(), { acts: { "T-1": ["hang"] } });
  b.clock.later(20_000, () => {
    b.h.failNext("cancel", "before");
    return change(b, (s) => {
      const m = kanban() as unknown as Methodology<unknown, string>;
      const ask = { item: "T-1", by: "human", reason: "not wanted" };
      return dropItem(releaseItem(s, m, ask, b.clock.now()).state, m, ask, b.clock.now()).state;
    });
  });
  const first = await run(b);
  const { attemptId } = (await only(b)).ref;
  const named = `unsupported-host /attempts/${attemptId}`;
  assert.equal(first.status, "done");
  assert.ok(codes(first).includes(named), codes(first).join());
  assert.equal(cancels(b), 1);
  // the cancel that the host did not hear is sent again by each call, and nothing waits for it
  const seconds = b.clock.seconds;
  const second = await run(b);
  assert.deepEqual([second.status, codes(second), cancels(b)], ["done", [named], 2]);
  assert.ok(b.clock.seconds - seconds <= 1);
  b.h.finish(attemptId, receiptOf(b.h.starts[0]!, b.clock.now(), {}));
  const third = await run(b);
  assert.deepEqual([third.status, codes(third), cancels(b)], ["done", [], 2]);
  const [line] = (await load(b)).accounting;
  assert.equal(line!.estimate, undefined, "the real usage");
});

test("X65: callbacks that throw do not make the runtime take back a used grant", async () => {
  const rule = { issuer: "human" as const, use: "attempt" as const, maxTtlMs: 3_600_000 };
  const b = bench(board(), {
    options: {
      ...grantFor("worker"),
      policy: { actions: { "run.start": rule } },
      facts: () => {
        if (b.clock.seconds > 5) throw new Error("no facts");
        return {};
      },
    },
    acts: { "T-1": [{ after: 60 }, {}] },
  });
  await approves(b, (await run(b)).pending[0]!);
  await run(b);
  assert.deepEqual([(await only(b)).outcome, cancels(b)], ["accepted", 0]);
});

test("X68: a person keeps an item stopped: its gate is not approved before that is cleared, and nothing runs", async () => {
  const { state, options } = sprint(["T-1", "T-2"]);
  const b = bench(state, { options: { ...options, evidence: "none", receiptGraceMs: 0 } });
  b.h.script("T-1", "lose");
  const m = scrum() as unknown as Method;
  const now = () => b.clock.now();
  await run(b);
  b.h.script("T-1", "hang");
  // another hand finishes the item up to its gate
  await change(b, (s) => {
    const run = next(moveItem(s, "T-1", { status: "todo" }, "human", now()), m, {
      items: ["T-1"],
      now: now(),
    }).state;
    const produced = [{ kind: "test-output", ref: "a" }];
    const handoff = { item: "T-1", role: "developer", produced, notes: "x" };
    const spent = { tokensIn: 1, tokensOut: 1, durationMs: 0, startedAt: now(), endedAt: now() };
    const line = { item: "T-1", role: "developer", model: "m", ...spent };
    return complete(run, m, { ...handoff, do_not: [], open_questions: [] }, line, now()).state;
  });
  const say = async (kind: string, decision: "approve" | "reject") => {
    const { id: pendingId } = (await load(b)).pending.find(
      (p) => p.kind === kind && p.item === "T-1",
    )!;
    return answerPending(b.ports, b.options, { ...human, pendingId, decision });
  };
  value(await say("decision", "reject"));
  const before = await load(b);
  const refusal = await say("gate", "approve");
  assert.ok(!refusal.ok);
  assert.deepEqual(
    refusal.refusals.map((x) => [x.code, x.path]),
    [["unsupported-transition", "/blockers/T-1-b1"]],
  );
  assert.match(refusal.refusals[0]!.message, /exwf unblock T-1 --blocker T-1-b1/);
  assert.deepEqual(await load(b), before, "the refused answer stores nothing");
  const starts = () => b.h.starts.filter((o) => o.envelope.identity.itemId === "T-1").length;
  // the person answers what is asked about the other item
  for (let q; (q = (await run(b)).pending.find((p) => p.item === "T-2")); ) await approves(b, q);
  const { writes } = b.store;
  const r = await run(b);
  assert.deepEqual(
    [r.status, r.pending.map((p) => [p.item, p.kind])],
    ["waiting", [["T-1", "gate"]]],
  );
  assert.ok(
    codes(r).includes("unsupported-transition /items/T-1/blockers/T-1-b1"),
    codes(r).join(),
  );
  assert.equal(starts(), 1);
  assert.equal((await load(b)).items["T-2"]!.status, "done", "the other item is not held up");
  assert.ok(b.store.writes - writes <= 1, String(b.store.writes - writes));
  await change(b, (s) => clearBlocker(s, "T-1", "T-1-b1", "human", now()));
  value(await say("gate", "approve"));
  await work(b);
  assert.deepEqual([(await load(b)).items["T-1"]!.status, starts() > 1], ["done", true]);
});

test("X68: a blocker of one item does not hide why the others do not start", async () => {
  const s = raiseBlocker(board(["T-1", "T-2"]), "T-1", "stop", "human", "human", at(1));
  const b = bench(s, { host: { capacity: 0 } });
  const r = await run(b);
  assert.deepEqual(
    [r.status, codes(r)],
    ["idle", ["unsupported-transition /items/T-1/blockers/T-1-b1", "over-budget /capacity"]],
  );
  assert.equal(b.store.writes, 0);
});

test("X84: a host that gives no name for the holder: the loop starts, renews and writes nothing", async () => {
  // a person is asked for the start
  const b = bench(board(), { options: grantFor("worker") });
  const { status, pending } = await run(b);
  assert.deepEqual([status, pending.length], ["waiting", 1]);
  const before = await load(b);
  const calls = b.h.calls.length;
  for (const holder of [["h-1"], 7, undefined, "", "a b"]) {
    const next = (kind: "run" | "dispatch" | "attempt" | "holder") =>
      kind === "holder" ? (holder as never) : b.ports.ids.next(kind);
    const r = await run(b, undefined, { ...b.ports, ids: { next } });
    assert.deepEqual([r.status, r.skipped, codes(r)], ["idle", [], ["invalid-shape /holder"]]);
    assert.deepEqual(r.pending, pending);
  }
  assert.deepEqual([await load(b), b.h.calls.length], [before, calls]);
});
