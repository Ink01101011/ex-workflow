// Races of ADLC C3 (ex-workflow #62, docs/adlc/specs/C3-spec.md sections 8, 9 and 11): a world whose every
// port call and save waits until a scheduler lets it go. The host is the fake one: this proves
// decisions, never enforcement.
import { sampleReport } from "../../src/common/adlc/fixtures.ts";
import type { WorkflowState } from "../../src/core/types.ts";
import { answerPending } from "../../src/integration/answer.ts";
import { fakeHost, memoryStore, type FakeHost } from "../../src/integration/fake-host.ts";
import { optionsFixture } from "../../src/integration/fixtures.ts";
import type { IntegratedOptions } from "../../src/integration/options.ts";
import type {
  CapabilityFacts,
  ClockPort,
  HostPorts,
  Receipt,
  StartOrder,
  StateStorePort,
} from "../../src/integration/ports.ts";
import { runIntegrated, type RunResult } from "../../src/integration/run.ts";
import { endInvariants, recordIn, RUN_TOKENS, stepInvariants } from "./adlc-invariants.ts";

export type State = WorkflowState<string>;

const COMMIT = "1".repeat(40);
const ARTIFACT = `sha256:${"d".repeat(64)}`;

/** What the host stores when a run ends: by default the finished work. `over` replaces report fields. */
export function receiptOf({ envelope }: StartOrder, now: string, over: object = {}): Receipt {
  const { identity, revisions, issuedAt } = envelope;
  const { handoff: _h, ...base } = sampleReport();
  const evidence = base.evidence.map(({ verifier: _v, ...e }) => ({
    ...e,
    kind: "test-output",
    ref: `ci/${identity.attemptId}`,
    attemptId: identity.attemptId,
    commit: COMMIT,
    artifactDigest: ARTIFACT,
    at: now,
  }));
  const handoff = {
    item: identity.itemId,
    role: identity.role,
    produced: [{ kind: "code", ref: "a.ts" }],
    notes: "finished",
    do_not: [],
    open_questions: [],
  };
  const report = {
    ...base,
    identity,
    inputDigest: revisions.inputDigest,
    startedAt: issuedAt,
    endedAt: now,
    observedAt: now,
    evidence,
    usage: { ...base.usage, tokensIn: 300, tokensOut: RUN_TOKENS - 300, durationMs: 1000 },
    handoff,
    ...over,
  };
  return { report, artifact: { hostId: "host-1", commit: COMMIT, artifactDigest: ARTIFACT } };
}

const rule = { issuer: "human" as const, use: "once" as const, maxTtlMs: 3_600_000 };
/** Kanban; `start`: each run of a worker needs a grant. An effect needs one in any case. */
export const optionsFor = (start: boolean, over: Partial<IntegratedOptions> = {}) =>
  optionsFixture({
    policy: { actions: { "run.start": rule, "git.push": rule } },
    startGrant: ({ role }) =>
      start && role.id === "worker" ? { action: "run.start", resource: "repo:o/r" } : undefined,
    pollMs: 10_000,
    ...over,
  });

// ---- the world

/** What a run does: it ends after `after` ms (0: at once) with these report fields, or never by itself. */
export type Act = { after: number; over?: object } | "hang";
/** Everything that is left when a process has died: the state, the runs that began, and the time. */
export interface Snapshot {
  state: State;
  now: number;
  orders: StartOrder[];
}
/** The ports of one actor, and what else it can do in one step. */
export interface ActorPorts extends HostPorts {
  /** the privileged effect itself: only with a permit that is stored, and once for its key */
  effect(attemptId: string, key: string): Promise<void>;
  /** load, change and save under the state lock, as `exwf` does */
  byHand(make: (state: State, now: string) => State): Promise<void>;
  /** the host loses its table of keys */
  wipe(): Promise<void>;
}
export interface World {
  h: FakeHost;
  options: IntegratedOptions;
  store: StateStorePort;
  now(): number;
  /** `ahead`: how many ms the clock of this actor is ahead */
  portsOf(actor: string, ahead?: number): ActorPorts;
  /** each start that was sent, and the answer of the host */
  sent: Array<{ by: string; order: StartOrder; answer?: string }>;
  /** the answers of the host to `status` and `cancel` */
  heard: string[];
  /** the attempts that a write has ended */
  ended: string[];
  /** which invariants were broken, and how */
  broken: string[];
  /** something that happens `ms` from now */
  after(ms: number, what: () => void): void;
  /** the run of the attempt ends with its work done, if it is still alive */
  end(attemptId: string): void;
  /** makes the next timer go off; false when there is none */
  tick(): boolean;
  /** what is wrong in the end, together with `broken` */
  check(): Promise<string[]>;
  snapshot(): Promise<Snapshot>;
}
export interface WorldSetup {
  options: IntegratedOptions;
  /** of the runs in the order in which they begin; the last one repeats; default: done after 5 s */
  acts?: Act[];
  facts?: Partial<Omit<CapabilityFacts, "kind">>;
  /** ms the clock is ahead that stamps the receipts: no runner may be ahead of it (section 1) */
  hostAhead?: number;
  /** default: in memory */
  open?: (state: State) => Promise<StateStorePort>;
}

/** A clock that stands still until nobody has anything to do. */
function simClock(start: number) {
  let now = start;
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
    now: () => now,
    wait,
    tick(): boolean {
      const until = Math.min(...[...waits].map((w) => w.until));
      if (!Number.isFinite(until)) return false;
      now = Math.max(now, until);
      for (const w of waits) if (w.until <= now) w.done();
      return true;
    },
  };
}

export async function openWorld(from: Snapshot, setup: WorldSetup): Promise<World> {
  const { options, acts = [], facts = {}, hostAhead = 0, open } = setup;
  const clock = simClock(from.now);
  const iso = (ahead = 0) => new Date(clock.now() + ahead).toISOString();
  const h = fakeHost({ facts });
  const inner = open ? await open(from.state) : memoryStore(from.state);
  const broken: string[] = [];
  const sent: World["sent"] = [];
  const heard: string[] = [];
  const invariants = stepInvariants(from, options, broken);
  const list = [...acts];
  const ids = new Map<string, number>();

  const finish = (order: StartOrder, over?: object) => {
    try {
      h.finish(order.envelope.identity.attemptId, receiptOf(order, iso(hostAhead), over));
    } catch {
      // it has ended before
    }
  };
  const began = (order: StartOrder) => {
    const act = (list.length > 1 ? list.shift() : list[0]) ?? { after: 5000 };
    if (act === "hang") return;
    if (act.after === 0) finish(order, act.over);
    else void clock.wait(act.after).then(() => finish(order, act.over));
  };
  const start = async (order: StartOrder) => {
    const before = h.starts.length;
    const answer = await h.runner.start(order);
    if (h.starts.length > before) began(order);
    return answer;
  };
  for (const order of from.orders) await start(order);

  const save =
    (actor: string): StateStorePort["save"] =>
    async (state, expected) => {
      const before = (await inner.load()).state;
      const answer = await inner.save(state, expected);
      if (answer.kind === "saved") invariants.saved(actor, before, (await inner.load()).state);
      return answer;
    };
  // an id does not say in which order the actors came
  const idOf = (kind: string, actor: string) => {
    const n = (ids.get(actor) ?? 0) + 1;
    ids.set(actor, n);
    return `${kind}-${actor}-${n}`;
  };
  const portsOf = (actor: string, ahead = 0): ActorPorts => ({
    store: { load: () => inner.load(), save: save(actor) },
    clock: { now: () => iso(ahead), wait: clock.wait } satisfies ClockPort,
    ids: { next: (kind) => idOf(kind, actor) },
    digest: h.digest,
    facts: h.facts,
    runner: {
      capacity: h.runner.capacity,
      async start(order) {
        invariants.start(order);
        const entry: World["sent"][number] = { by: actor, order };
        sent.push(entry);
        const answer = await start(order);
        entry.answer = answer.kind === "refused" ? answer.why : answer.kind;
        return answer;
      },
      async status(ref, fence) {
        const answer = await h.runner.status(ref, fence);
        heard.push(`${actor} status ${answer.kind}`);
        return answer;
      },
      async cancel(ref, fence, reason) {
        const answer = await h.runner.cancel(ref, fence, reason);
        heard.push(`${actor} cancel ${answer.kind}`);
        const order = h.starts.find((o) => o.envelope.identity.attemptId === ref.attemptId);
        // the host stops the run, and then it has a receipt
        if (answer.kind === "stopping" && order)
          void clock
            .wait(1000)
            .then(() => finish(order, { state: "cancelled", result: undefined, evidence: [] }));
        return answer;
      },
    },
    receipts: {
      pending: h.receipts.pending,
      read: h.receipts.read,
      async acknowledge(ref, digest) {
        const kept = recordIn((await inner.load()).state)?.attempts[ref.attemptId];
        const known = [kept?.receipt, kept?.late, ...(kept?.refused?.digests ?? [])];
        if (!known.includes(digest)) broken.push("I10: acknowledged before the commit");
        return h.receipts.acknowledge(ref, digest);
      },
    },
    async effect(attemptId, key) {
      if (!invariants.permits.has(`${attemptId} ${key}`))
        broken.push(`I5: effect ${key} without a stored permit`);
      if (h.effects.some((e) => e.key === key)) broken.push(`I5: effect ${key} twice`);
      try {
        h.effect(attemptId, key);
      } catch {
        // the run is over: the host gives the effect up, and the grant stays spent
      }
    },
    async byHand(make) {
      const { state, revision } = await inner.load();
      await save(actor)(make(state, iso(ahead)), revision);
    },
    wipe: async () => h.wipe(),
  });

  return {
    h,
    options,
    store: inner,
    now: clock.now,
    portsOf,
    sent,
    heard,
    ended: invariants.ended,
    broken,
    after: (ms, what) => void clock.wait(ms).then(what),
    end(attemptId) {
      const order = h.starts.find((o) => o.envelope.identity.attemptId === attemptId);
      if (order) finish(order);
    },
    tick: clock.tick,
    async check() {
      const { state } = await inner.load();
      const out = [...broken, ...endInvariants(state)];
      const runId = recordIn(state)?.runId;
      const waiting = runId ? await h.receipts.pending(runId) : [];
      for (const { attemptId } of waiting) {
        const kept = recordIn(state)!.attempts[attemptId]!;
        const read = await h.receipts.read(kept.ref);
        if (read.kind === "none") out.push(`I10: the receipt of ${attemptId} is gone`);
      }
      for (const { envelope } of h.starts) {
        const { attemptId } = envelope.identity;
        const kept = recordIn(state)?.attempts[attemptId];
        if (waiting.some((r) => r.attemptId === attemptId)) continue;
        const read = kept && (await h.receipts.read(kept.ref));
        const acknowledged = h.calls.some(
          (c) => c.method === "acknowledge" && c.attemptId === attemptId,
        );
        if (acknowledged && read?.kind !== "none") out.push(`I10: ${attemptId} is not readable`);
        if (acknowledged && !kept?.receipt && !kept?.late)
          out.push(`I10: the receipt of ${attemptId} was not committed`);
      }
      return out;
    },
    async snapshot() {
      return { state: (await inner.load()).state, now: clock.now(), orders: [...h.starts] };
    },
  };
}

// ---- the scheduler

const MODE = process.env["ADLC_SWEEP"];
if (MODE !== undefined && MODE !== "full")
  throw new Error(`ADLC_SWEEP=${MODE}: only "full" is known`);
/** `ADLC_SWEEP=full` runs every order; without it the suite of each commit runs a part of them. */
export const FULL = MODE === "full";

export interface Actor {
  name: string;
  /** ms its clock is ahead */
  ahead?: number;
  /** it dies after so many calls */
  dies?: number;
  run(ports: ActorPorts): Promise<unknown>;
}
export interface Order {
  /** Who goes next; asked only when more than one can. */
  pick(able: readonly number[], current: number): number;
  /** Told before each call what has happened so far; it throws when that needs no second look. */
  seen?(history: string, current: number): void;
}

const MAX_CALLS = 5000;
/** What a call reads or changes. Two calls that share nothing, or only read it, can change places. */
type Shared = "store" | "host" | "table";
const READS: Record<string, Shared> = {
  load: "store",
  capacity: "host",
  pending: "host",
  read: "host",
  facts: "table",
};
const CHANGES: Record<string, Shared[]> = {
  // `status` raises the fence that the host has seen
  status: ["host"],
  start: ["host"],
  cancel: ["host"],
  acknowledge: ["host"],
  effect: ["host"],
  save: ["store"],
  byHand: ["store"],
  wipe: ["host", "table"],
};
/** A call that is in no list could make two orders look the same that are not. */
export function touches(name: string): { reads: Shared[]; changes: Shared[] } {
  if (Object.hasOwn(READS, name)) return { reads: [READS[name]!], changes: [] };
  if (Object.hasOwn(CHANGES, name)) return { reads: [], changes: CHANGES[name]! };
  throw new Error(`nobody has said what the call "${name}" reads or changes`);
}
interface Call {
  name: string;
  /** gives the answer to the actor, and to the scheduler when there was one */
  go(): Promise<unknown>;
}

/**
 * Runs the actors so that one call is made at a time. The order is open until all of them wait for the
 * clock for the first time, or `closed` says so; after that an actor goes on until it has to wait. Gives
 * their results.
 */
export async function race(
  w: World,
  actors: readonly Actor[],
  order: Order,
  closed = () => false,
): Promise<unknown[]> {
  const waiting: Call[][] = actors.map(() => []);
  const made: string[][] = actors.map(() => []);
  const over = actors.map(() => false);
  const versions = { store: 0, host: 0, table: 0 };
  const gateOf =
    (i: number): Gate =>
    (name, what) =>
      new Promise((resolve, reject) => {
        const go = async () => {
          try {
            const answer = await what();
            resolve(answer);
            return answer;
          } catch (error) {
            return void reject(error);
          }
        };
        waiting[i]!.push({ name, go });
      });
  const results = actors.map(({ name, ahead, run }, i) => {
    const job = run(gated(w.portsOf(name, ahead), gateOf(i)));
    const end = () => void (over[i] = true);
    job.then(end, end);
    return job;
  });
  const dead = (i: number) => made[i]!.length >= (actors[i]!.dies ?? Infinity);
  let current = 0;
  let free = true;
  for (let calls = 0; ; ) {
    // whatever follows from the last call without another one is done now
    await new Promise((done) => setImmediate(done));
    if (closed()) free = false;
    if (free) order.seen?.(JSON.stringify(made), current);
    if (actors.every((_, i) => over[i] || dead(i))) break;
    const able = actors.flatMap((_, i) => (waiting[i]!.length && !dead(i) ? [i] : []));
    if (!able.length) {
      free = false;
      if (!w.tick()) throw new Error("everybody waits, and nothing will ever happen");
      continue;
    }
    if (++calls > MAX_CALLS) throw new Error("the actors do not come to an end");
    if (able.length > 1 && free) current = order.pick(able, current);
    else if (!able.includes(current)) current = able[0]!;
    const { name, go } = waiting[current]!.shift()!;
    const { reads, changes } = touches(name);
    const at = [...reads, ...changes].map((x) => versions[x]);
    made[current]!.push(`${name}@${at.join()}`);
    const answer = (await go()) as { kind?: string } | undefined;
    if (answer?.kind !== "conflict") for (const x of changes) versions[x]++;
  }
  return Promise.all(results.map((job, i) => (over[i] ? job : undefined)));
}

type Gate = <T>(name: string, what: () => T | Promise<T>) => Promise<T>;
function gated(ports: ActorPorts, gate: Gate): ActorPorts {
  const all = <T extends object>(port: T): T =>
    Object.fromEntries(
      Object.entries(port).map(([key, method]) => [
        key,
        (...given: unknown[]) =>
          gate(key, () => (method as (...a: unknown[]) => unknown)(...given)),
      ]),
    ) as T;
  const { facts, effect, byHand, wipe } = ports;
  return {
    ...ports,
    ...all({ facts, effect, byHand, wipe }),
    store: all(ports.store),
    runner: all(ports.runner),
    receipts: all(ports.receipts),
  };
}

/** Thrown for an order that has come to a point from where another one goes on in the same way. */
const COVERED = new Error("covered by another order");

/**
 * Every order of two actors with at most `most` switches, and either of them first. Of orders that
 * differ only in the places of calls that have nothing to do with each other, one is run to its end.
 * `alike`: both do the same, so it is enough that the first one begins. Gives the number of orders.
 * `cut: false` runs the equal ones too.
 */
export async function everyOrder(
  one: (order: Order) => Promise<void>,
  { most = FULL ? 3 : 2, alike = false, cut = true } = {},
): Promise<number> {
  let orders = 0;
  /** the fewest switches that led to a point; from there every order with the rest of them is run */
  const known = new Map<string, number>();
  const go = async (first: number, at: readonly number[]): Promise<void> => {
    let choices = 0;
    const order: Order = {
      pick(able, current) {
        const turn = choices === 0 ? first : current;
        const change = at.includes(choices++);
        const others = able.filter((i) => i !== turn);
        return change || !able.includes(turn) ? others[0]! : turn;
      },
      seen(history, current) {
        // up to its last switch it repeats the order that it comes from
        if (choices <= (at.at(-1) ?? 0)) return;
        const point = `${current} ${history}`;
        if (cut && (known.get(point) ?? Infinity) <= at.length) throw COVERED;
        known.set(point, at.length);
      },
    };
    try {
      await one(order);
      orders++;
    } catch (error) {
      if (error !== COVERED) {
        const where = `actor ${first} first, switches at ${at.join() || "none"}`;
        throw new Error(`${where}: ${(error as Error).message}`, { cause: error });
      }
    }
    if (at.length === most) return;
    // a switch before the first call is the order in which the other one begins
    const last = choices;
    for (let i = (at.at(-1) ?? 0) + 1; i < last; i++) await go(first, [...at, i]);
  };
  for (const first of alike ? [0] : [0, 1]) await go(first, []);
  return orders;
}

/** Orders of any number of actors, by chance from seeds 1 to `count`; a tenth of them without `FULL`. */
export async function randomOrders(
  full: number,
  one: (order: Order, seed: number) => Promise<void>,
): Promise<number> {
  const count = FULL ? full : Math.ceil(full / 10);
  for (let seed = 1; seed <= count; seed++) {
    let a = seed;
    // mulberry32, as in test/drive-random.test.ts
    const random = () => {
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    try {
      await one({ pick: (able) => able[Math.floor(random() * able.length)]! }, seed);
    } catch (error) {
      throw new Error(`seed ${seed}: ${(error as Error).message}`, { cause: error });
    }
  }
  return count;
}

/** Runners one after the other, and a person who approves everything, until nothing is open. */
export async function settle(w: World): Promise<RunResult> {
  for (let n = 0; n < 30; n++) {
    const run = (ports: ActorPorts) => runIntegrated(ports, w.options);
    const [result] = (await race(w, [{ name: "last", run }], { pick: () => 0 })) as [RunResult];
    if (result.status !== "waiting") return result;
    for (const { id } of result.pending) await approve(w, id);
  }
  throw new Error("a person is asked for ever");
}

/** The person approves a question; a grant is good for 15 minutes. */
export async function approve(w: World, pendingId: string, ports: HostPorts = w.portsOf("person")) {
  const expiresAt = new Date(w.now() + 900_000).toISOString();
  const word = { pendingId, decision: "approve" as const, by: "human", note: "", expiresAt };
  return answerPending(ports, w.options, word);
}
