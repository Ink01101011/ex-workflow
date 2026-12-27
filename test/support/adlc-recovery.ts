// Test support for test/adlc-recovery.e2e.test.ts (ex-workflow #62): a clock that never sleeps, a host
// whose runs take time, three jobs, and a runner that dies before or after one of its port calls.
// Run as a program it is the runner that is killed with SIGKILL around a rename of the state file.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import fsp from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { sampleReport } from "../../src/common/adlc/fixtures.ts";
import { statePath } from "../../src/adapters/file.ts";
import { addItem } from "../../src/core/items/record.ts";
import { init } from "../../src/core/methodology.ts";
import type { Brief, Methodology, Role, WorkflowState } from "../../src/core/types.ts";
import { answerPending } from "../../src/integration/answer.ts";
import { driveFacts } from "../../src/integration/facts.ts";
import { fakeHost, memoryStore, type FakeHostOptions } from "../../src/integration/fake-host.ts";
import { at, D, optionsFixture } from "../../src/integration/fixtures.ts";
import { fileStore } from "../../src/integration/node-ports.ts";
import type { IntegratedOptions } from "../../src/integration/options.ts";
import type {
  ClockPort,
  HostPorts,
  Receipt,
  RunStatus,
  StartOrder,
  StateStorePort,
} from "../../src/integration/ports.ts";
import { readRecord, type Attempt } from "../../src/integration/record.ts";
import { runIntegrated, type RunResult } from "../../src/integration/run.ts";
import { updateState } from "../../src/integration/update.ts";
import { withoutLegacyMirrors } from "../../src/interface/ext.ts";
import { openJob } from "../../src/methodologies/drive/fixtures.ts";
import { drive } from "../../src/methodologies/drive/index.ts";
import { kanban } from "../../src/methodologies/kanban/index.ts";
import { scrum } from "../../src/methodologies/scrum/index.ts";

export type State = WorkflowState<string>;
type Method = Methodology<unknown, string>;
const COMMIT = "1".repeat(40);
const ARTIFACT = `sha256:${"d".repeat(64)}`;

// ---- a clock that never sleeps

export type SimClock = ReturnType<typeof simClock>;
function simClock(from = 1) {
  let busy = 0;
  let now = Date.parse(at(from));
  const waits = new Set<{ until: number; done: () => void }>();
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
    /** work on real files: the clock does not jump while it is on its way */
    async hold<T>(work: () => Promise<T>): Promise<T> {
      busy++;
      try {
        return await work();
      } finally {
        busy--;
      }
    },
    later: (ms: number, what: () => unknown) => void wait(ms).then(what),
    /** runs until the promise is settled; time jumps when nobody has anything else to do */
    async until<T>(job: Promise<T>): Promise<T> {
      let over = false;
      const end = () => void (over = true);
      job.then(end, end);
      for (let jumps = 0; ; jumps++) {
        await new Promise((r) => setImmediate(r));
        while (busy && !over) await new Promise((r) => setTimeout(r, 1));
        if (over) return job;
        assert.ok(jumps < 20_000, "the loop does not end");
        const next = [...waits].sort((a, b) => a.until - b.until)[0];
        assert.ok(next, "everybody waits, and nothing will ever happen");
        now = Math.max(now, next.until);
        next.done();
      }
    },
  };
}

// ---- a host whose runs take time

/** What a run does: it ends after some seconds with this in its report; `hang` never ends by itself. */
export type Act = { after?: number; report?: object; handoff?: object; kinds?: string[] } | "hang";
export function receiptOf(order: StartOrder, now: string, act: Exclude<Act, "hang"> = {}): Receipt {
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
}

// ---- jobs

export interface Job {
  state(): State;
  options: Partial<IntegratedOptions>;
  acts: Record<string, Act[]>;
}
const REWORK = { handoff: { verdict: "rework" }, report: { result: "failed" } };
const grantFor = (...roles: string[]): Partial<IntegratedOptions> => ({
  startGrant: ({ role }: Brief) =>
    roles.includes(role.id) ? { action: "run.start", resource: "repo:o/r" } : undefined,
  policy: { actions: { "run.start": { issuer: "human", use: "once", maxTtlMs: 3_600_000 } } },
});
const onFail = { action: "block" as const };
const release = { id: "release", requires: ["human" as const], evidence: [], onFail };

function board(ids: string[]): State {
  const m = kanban() as unknown as Method;
  let s = init({ methodology: m, config: {}, now: at(0) }).state;
  const SRM = "service-request-manager";
  for (const id of ids) s = addItem(s, { id, title: id, weight: 1, acceptance: ["A"] }, SRM, at(0));
  return m.ceremonies["replenishment"]!(s, { by: SRM, now: at(0), items: ids }).state;
}

function sprint(): State {
  const m = scrum();
  const config = {
    sprintBudget: { tokens: 100_000 },
    productGoal: "v1",
    definitionOfDone: [{ kind: "evidence" as const, evidenceKind: "test-output" }],
    fallbackTokensPerWeight: 700,
  };
  let s = init({ methodology: m, config, now: at(0) }).state;
  const item = { id: "T-1", title: "T-1", weight: 1, acceptance: ["A"] };
  s = addItem(s, item, "product-owner", at(0));
  const plan = { by: "scrum-master", now: at(0), goal: "g", items: ["T-1"] };
  const state = m.ceremonies["plan"]!(s, plan).state as State;
  const qa: Role = {
    id: "qa",
    name: "qa",
    modelTier: "small",
    capabilities: ["review"],
    canApprove: [],
    inputs: [],
    outputs: [],
    do_not: [],
  };
  return {
    ...state,
    stages: state.stages.map((x) => (x.id === "in_progress" ? { ...x, gate: release } : x)),
    roles: { ...state.roles, qa },
  };
}

const EVIDENCE = { kinds: ["test-run", "test-output", "review"] };
const units = [
  { item: { id: "U-1", title: "one", acceptance: ["ok"] }, unit: { touches: ["a"] } },
  {
    item: { id: "U-2", title: "two", acceptance: ["ok"], dependsOn: ["U-1"] },
    unit: { touches: ["b"] },
  },
];

export const JOBS: Record<"kanban" | "one" | "scrum" | "drive", Job> = {
  one: { state: () => board(["T-1"]), options: {}, acts: {} },
  kanban: {
    state: () => board(["T-1", "T-2"]),
    options: { maxParallel: 2, ...grantFor("worker") },
    acts: { "T-1": [REWORK, {}] },
  },
  scrum: {
    state: sprint,
    options: {
      methodologyAt: () => scrum() as unknown as Method,
      evidence: {
        gates: ["release"],
        checks: [{ kind: "test-run", harness: [D] }],
        review: { kind: "review" },
      },
      actorFor: (_item, r) => (r.id === "developer" ? "agent-7" : "agent-9"),
      ...grantFor("developer"),
    },
    acts: { "T-1": [{ ...REWORK, ...EVIDENCE }, EVIDENCE] },
  },
  drive: {
    state: () => openJob(units, { config: { review: { everyMerges: 1 } } }) as unknown as State,
    options: {
      methodologyAt: () => drive() as unknown as Method,
      facts: driveFacts as never,
      ...grantFor("implementer"),
    },
    acts: { "U-1": [REWORK, {}] },
  },
};

// ---- the bench: the host, the store, and what is watched at each call

export const attempts = (s: State): Attempt[] => {
  const read = readRecord(s);
  return read.ok && read.value ? Object.values(read.value.attempts) : [];
};
const tokens = (s: State) => s.accounting.reduce((n, a) => n + a.tokensIn + a.tokensOut, 0);

/** What has to hold in every state that is written: step, charge and reservation in one. */
function broken(s: State): string[] {
  const read = readRecord(s);
  if (!read.ok) return ["the record is invalid"];
  if (!read.value) return [];
  const lines = Object.values(read.value.ledger.lines);
  const open = attempts(s).filter((a) => !a.outcome).length;
  const out: string[] = [];
  if (lines.filter((l) => l.status === "reserved").length !== open)
    out.push("a reservation without an open attempt, or the other way");
  const charged = lines.reduce((n, l) => n + l.charged, 0);
  if (charged !== tokens(s)) out.push(`ledger ${charged}, lines ${tokens(s)}`);
  const spent = s.iterations.reduce((n, it) => n + it.spent.tokens, 0);
  if (s.iterations.length && spent !== tokens(s)) out.push(`spent ${spent}, lines ${tokens(s)}`);
  return out;
}

export interface Bench {
  h: ReturnType<typeof fakeHost>;
  clock: SimClock;
  store: StateStorePort & { failNext(when: "before" | "after"): void };
  ports: HostPorts;
  options: IntegratedOptions;
  /** what was wrong at a call, whenever it was */
  wrong: string[];
}
export interface Setup {
  options?: Partial<IntegratedOptions>;
  host?: FakeHostOptions;
  /** of the runs, by item; the last one repeats; default: done after 5 s */
  acts?: Record<string, Act[]>;
  /** default: a store in memory */
  root?: string;
  from?: number;
}

export function bench(job: Job, setup: Setup = {}, state = job.state()): Bench {
  const clock = simClock(setup.from);
  const h = fakeHost({ now: clock.now(), ...setup.host });
  const acts = structuredClone({ ...job.acts, ...setup.acts });
  const wrong: string[] = [];
  if (setup.root && !existsSync(statePath(setup.root))) {
    mkdirSync(path.dirname(statePath(setup.root)), { recursive: true });
    writeFileSync(statePath(setup.root), JSON.stringify(withoutLegacyMirrors(state)));
  }
  const memory = setup.root ? undefined : memoryStore(state);
  const inner: StateStorePort = memory ?? fileStore(setup.root!, driveStore(state));
  // every read of real files holds the clock, or it jumps meanwhile and no two runs are the same
  const read = () => (memory ? inner.load() : clock.hold(() => inner.load()));
  let loads = 0;
  const store: Bench["store"] = {
    load: async () => {
      assert.ok(++loads < 20_000, "the loop spins");
      return read();
    },
    async save(next, revision) {
      const write = () => inner.save(next, revision);
      const saved = await (memory ? write() : clock.hold(write));
      if (saved.kind === "saved") wrong.push(...broken(next));
      return saved;
    },
    failNext: (when) => {
      assert.ok(memory, "only the memory store fails on demand");
      memory.failNext(when);
    },
  };
  const ended = (order: StartOrder) => {
    const { itemId, attemptId } = order.envelope.identity;
    const list = acts[itemId] ?? [{}];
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
    // the launch of this attempt is written before its start is sent
    const { attemptId } = order.envelope.identity;
    const stored = attempts((await read()).state).find((a) => a.ref.attemptId === attemptId);
    if (stored?.state !== "running" || !stored.lease) wrong.push(`start of ${attemptId} unsaved`);
    const before = h.starts.length;
    try {
      return await h.runner.start(order);
    } finally {
      if (h.starts.length > before) ended(order);
    }
  };
  const acknowledge: HostPorts["receipts"]["acknowledge"] = async (ref, digest) => {
    const a = attempts((await read()).state).find((x) => x.ref.attemptId === ref.attemptId);
    if (a?.receipt !== digest && a?.late !== digest)
      wrong.push(`receipt of ${ref.attemptId} acknowledged before it was committed`);
    return h.receipts.acknowledge(ref, digest);
  };
  const ports: HostPorts = {
    ...h,
    clock,
    store,
    runner: { ...h.runner, start },
    receipts: { ...h.receipts, acknowledge },
  };
  const options = optionsFixture({ pollMs: 5000, ...job.options, ...setup.options });
  return { h, clock, store, ports, options, wrong };
}
const driveStore = (s: State) =>
  s.methodology === "drive" ? { methodology: "drive" as const } : {};

export const load = async ({ store }: Pick<Bench, "store">): Promise<State> =>
  (await store.load()).state;

// ---- a runner that dies

export interface Call {
  /** 0, 1, 2 ... over all runners of the job that are not dead */
  n: number;
  name: string;
  when: "before" | "after";
  /** what a save is about to write, or has written */
  state?: State;
}

/**
 * Ports that die at the first call that `at` picks, before the host gets it or after it did it: nothing
 * that the dead runner asks for later is ever answered or done. `calls` collects every call.
 */
export function mortal(ports: HostPorts, at?: (call: Call) => boolean) {
  let dead = false;
  let die: () => void;
  const died = new Promise<"died">((resolve) => (die = () => resolve("died")));
  const calls: Call[] = [];
  const never = () => new Promise<never>(() => {});
  const gate = (name: string, when: Call["when"], state?: State) => {
    const call: Call = { n: calls.length, name, when, ...(state && { state }) };
    calls.push(call);
    if (!at?.(call)) return false;
    dead = true;
    die();
    return true;
  };
  const wrap = <T extends object>(group: string, of: T): T =>
    Object.fromEntries(
      Object.entries(of).map(([key, f]) => [
        key,
        async (...args: unknown[]) => {
          const name = `${group}.${key}`;
          const state = name === "store.save" ? (args[0] as State) : undefined;
          if (dead || gate(name, "before", state)) return never();
          const answer = await (f as (...a: unknown[]) => unknown)(...args);
          if (dead || gate(name, "after", state)) return never();
          return answer;
        },
      ]),
    ) as T;
  const { clock } = ports;
  const wait: ClockPort["wait"] = (ms, signal) => (dead ? never() : clock.wait(ms, signal));
  const wrapped: HostPorts = {
    ...ports,
    clock: { now: () => clock.now(), wait },
    store: wrap("store", { load: ports.store.load, save: ports.store.save }),
    runner: wrap("runner", ports.runner),
    receipts: wrap("receipts", ports.receipts),
    facts: wrap("host", { facts: ports.facts }).facts,
  };
  return { ports: wrapped, died, calls, dead: () => dead };
}

export const run = (b: Bench, ports = b.ports): Promise<RunResult> =>
  b.clock.until(runIntegrated(ports, b.options));

export const approve = (b: Bench, pendingId: string) =>
  b.clock.until(
    answerPending(b.ports, b.options, {
      by: "human",
      note: "",
      pendingId,
      decision: "approve",
      expiresAt: new Date(Date.parse(b.clock.now()) + 900_000).toISOString(),
    }),
  );

export interface Worked {
  result: RunResult;
  /** the gate, "grant" or "decision" of each question that a person answered */
  asked: string[];
  questions: string[];
  calls: Call[];
  died: boolean;
}
/**
 * Runs the job to its end as a person would: runs, answers, runs again. With `at` the runner dies at
 * that call, and a new one takes its place.
 */
export async function work(b: Bench, at?: (call: Call) => boolean): Promise<Worked> {
  const m = mortal(b.ports, at);
  const asked: string[] = [];
  const questions: string[] = [];
  for (let n = 0; n < 30; n++) {
    // asked before the run: it can die in the very call that starts it
    const dead = m.dead();
    const job = runIntegrated(dead ? b.ports : m.ports, b.options);
    const result = await b.clock.until(dead ? job : Promise.race([job, m.died]));
    if (result === "died") continue;
    if (result.status !== "waiting")
      return { result, asked, questions, calls: m.calls, died: m.dead() };
    const question = result.pending[0]!;
    asked.push(question.gate ?? (/Grant/.test(question.question) ? "grant" : "decision"));
    questions.push(question.question);
    const answered = await approve(b, question.id);
    // an answer whose save threw after it wrote is decided again, and finds itself given
    const given =
      !answered.ok && /was answered: approve by "human"/.test(answered.refusals[0]!.message);
    assert.ok(answered.ok || given, JSON.stringify(answered));
  }
  throw new Error("a person is asked for ever");
}

/** Every receipt of a run that began is committed, or the host still has it. */
async function receiptsKept(b: Bench): Promise<void> {
  const stored = attempts(await load(b));
  for (const { envelope } of b.h.starts) {
    const { runId, attemptId } = envelope.identity;
    const a = stored.find((x) => x.ref.attemptId === attemptId);
    assert.ok(a, `${attemptId} started and is not in the state`);
    if (a.receipt !== undefined || a.late !== undefined) continue;
    const pending = await b.h.receipts.pending(runId);
    // a run that was lost gives no receipt to store
    if (a.outcome === "unknown") continue;
    assert.ok(
      pending.some((r) => r.attemptId === attemptId),
      `the receipt of ${attemptId} is gone`,
    );
  }
}

// ---- what a job comes to

const sorted = (list: string[]) => [...list].sort();
/** What a job did, without the attempts that never ran and without the order of parallel runs. */
export function summary(b: Bench, s: State) {
  const counted = attempts(s).filter(
    (a) => a.outcome !== "never-started" && a.outcome !== "denied",
  );
  return {
    items: Object.values(s.items).map((i) => `${i.id} ${i.stage} ${i.status}`),
    runs: sorted(counted.map((a) => `${a.ref.itemId} ${a.role} ${a.outcome}`)),
    lines: sorted(s.accounting.map((a) => `${a.item} ${a.role} ${a.tokensIn + a.tokensOut}`)),
    spent: s.iterations.map((it) => `${it.spent.tokens} tokens, ${it.spent.turns} turns`),
    starts: sorted(
      b.h.starts.map((o) => o.envelope.identity).map((id) => `${id.itemId} ${id.role}`),
    ),
  };
}
export const gates = ({ asked }: Worked) => asked.filter((a) => a !== "grant" && a !== "decision");

/** What holds after every job, whatever happened in it. */
export async function settled(b: Bench, note: string): Promise<State> {
  const s = await load(b);
  assert.deepEqual(b.wrong, [], note);
  const ids = b.h.starts.map((o) => o.envelope.identity.attemptId);
  assert.equal(new Set(ids).size, ids.length, `${note}: one start for each attempt`);
  const all = attempts(s);
  assert.deepEqual(
    all.filter((a) => !a.outcome).map((a) => a.ref.attemptId),
    [],
    note,
  );
  const booked = all.filter((a) => a.line !== undefined);
  assert.equal(booked.length, s.accounting.length, `${note}: one line for each run`);
  for (const it of s.iterations)
    assert.equal(it.spent.turns, s.accounting.length, `${note}: turns`);
  await receiptsKept(b);
  return s;
}

export async function cleanRun(job: Job, setup: Setup) {
  const b = bench(job, setup);
  const worked = await work(b);
  assert.deepEqual([worked.result.status, worked.result.problems], ["done", []]);
  return { worked, summary: summary(b, await settled(b, "clean")) };
}

export const byHand = { by: "human", reason: "wrong way" };
const cancelled = { report: { state: "cancelled", result: undefined } };
export function stop(b: Bench): void {
  const [order] = b.h.starts;
  const { attemptId } = order!.envelope.identity;
  b.h.finish(attemptId, receiptOf(order!, b.clock.now(), cancelled));
}
/** `status` of the host says `unknown` for the first attempt it is asked about, from now on. */
export function unsure(b: Bench): void {
  const { status } = b.ports.runner;
  let first: string | undefined;
  const answer = async (...[ref, fence]: Parameters<typeof status>): Promise<RunStatus> => {
    first ??= ref.attemptId;
    return ref.attemptId === first ? { kind: "unknown", message: "?" } : status(ref, fence);
  };
  b.ports = { ...b.ports, runner: { ...b.ports.runner, status: answer } };
}
export const change = (b: Bench, make: (s: State) => State) =>
  updateState(b.store, (s) => ({ state: make(s), answer: { ok: true, value: undefined } }));

// ---- the runner of the SIGKILL cases

/** What the parent needs to give a new host the runs that the killed one had. */
export type Recorded = StartOrder[];

/**
 * A runner over the state files of `root` that kills itself at the rename which puts the launch, or
 * the commit of the first run, in place: before it or after it.
 */
async function killedRunner(root: string, write: "launch" | "commit", when: string, out: string) {
  const rename = fsp.rename.bind(fsp);
  fsp.rename = async (from, to) => {
    let hit = false;
    if (String(to).endsWith("state.json")) {
      const s = JSON.parse(readFileSync(from as string, "utf8")) as State;
      const all = attempts(s);
      hit =
        write === "launch"
          ? all.some((a) => a.startedAt !== undefined) && !s.accounting.length
          : s.accounting.length > 0;
    }
    if (hit && when === "before") process.kill(process.pid, "SIGKILL");
    await rename(from, to);
    if (hit) process.kill(process.pid, "SIGKILL");
  };
  syncBuiltinESMExports();
  const b = bench(JOBS.one, { root });
  const started: Recorded = [];
  const start: HostPorts["runner"]["start"] = async (order) => {
    const answer = await b.ports.runner.start(order);
    started.push(order);
    writeFileSync(out, JSON.stringify(started));
    return answer;
  };
  await work({ ...b, ports: { ...b.ports, runner: { ...b.ports.runner, start } } });
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const [root, write, when, out] = process.argv.slice(2);
  await killedRunner(root!, write as "launch" | "commit", when!, out!);
}
