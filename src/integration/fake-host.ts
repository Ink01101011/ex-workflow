// Test support: a store in memory and a host that can be scripted. Exported by no entry. It is strict
// where section 1 of C3-spec asks a real host to be: a kinder fake would make every later proof
// worthless. It proves decisions, never enforcement.
import { accountingKey } from "../common/adlc/ledger.ts";
import type { AttemptRef, ContractId, Digest } from "../common/adlc/types.ts";
import { canonicalJson } from "../common/adlc/canonical.ts";
import { CONTRACT_VERSION } from "../common/adlc/version.ts";
import type { WorkflowState } from "../core/types.ts";
import { withLegacyMirrors, withoutLegacyMirrors } from "../interface/ext.ts";
import { nodeDigest, revisionOf } from "./node-ports.ts";
import type {
  CapabilityFacts,
  ClockPort,
  HostPorts,
  Receipt,
  RunnerPort,
  StartAnswer,
  StartOrder,
  StateStorePort,
} from "./ports.ts";

export type When = "before" | "after";
export interface MemoryStore<N extends string = string> extends StateStorePort<N> {
  /** the next save throws, with nothing written (`before`) or after it wrote (`after`) */
  failNext(when: When): void;
  readonly writes: number;
}

export function memoryStore<N extends string>(initial: WorkflowState<N>): MemoryStore<N> {
  // kept as text, as a file is: no caller shares an object with the store
  const textOf = (state: WorkflowState<N>) => JSON.stringify(withoutLegacyMirrors(state));
  const stateOf = (text: string) => withLegacyMirrors(JSON.parse(text) as WorkflowState<N>);
  let text = textOf(initial);
  let writes = 0;
  const failures: When[] = [];
  return {
    async load() {
      const state = stateOf(text);
      return { state, revision: revisionOf(state) };
    },
    async save(state, expected) {
      if (failures[0] === "before") {
        failures.shift();
        throw new Error("memory store: the save failed before it wrote");
      }
      if (revisionOf(stateOf(text)) !== expected) return { kind: "conflict" };
      text = textOf(state);
      writes++;
      if (failures[0] === "after") {
        failures.shift();
        throw new Error("memory store: the save failed after it wrote");
      }
      return { kind: "saved", revision: revisionOf(stateOf(text)) };
    },
    failNext: (when) => void failures.push(when),
    get writes() {
      return writes;
    },
  };
}

export type FakeMethod =
  | "capacity"
  | "start"
  | "status"
  | "cancel"
  | "pending"
  | "read"
  | "acknowledge"
  | "facts";
/** A receipt to end the run with, or one made from the order that started it. */
export type FakeReceipt = Receipt | ((order: StartOrder) => Receipt);
/** `hang` runs until `finish`; `lose` ends and nobody knows how; `forget` loses its entry, and the host knows it. */
export type FakePlan = FakeReceipt | "hang" | "lose" | "forget";
export interface FakeHostOptions {
  /** runs at one time; default 8 */
  capacity?: number;
  /** `kind` stays "fake" */
  facts?: Partial<Omit<CapabilityFacts, "kind">>;
  /** the first instant of the clock */
  now?: string;
}
export interface FakeClock extends ClockPort {
  advance(ms: number): void;
}
export interface FakeHost extends Omit<HostPorts, "store"> {
  clock: FakeClock;
  /** what an item's runs do from now on; without a plan a run hangs */
  script(itemId: string, plan: FakePlan): void;
  /** end a run that is running */
  finish(attemptId: ContractId, end: FakeReceipt | "lose"): void;
  /** the privileged effect of a running attempt, performed once for its key */
  effect(attemptId: ContractId, key: string, result?: "done" | "failed" | "unknown"): void;
  failNext(method: FakeMethod, when: When): void;
  /** starts from now on stay on their way until `releaseStart` */
  holdStart(): void;
  releaseStart(): void;
  restart(): void;
  /** loses the whole table: keys, fences, seals, receipts. The new one has a new `tableId`. */
  wipe(): void;
  /** the runs that began */
  readonly starts: StartOrder[];
  readonly effects: Array<{ attemptId: ContractId; key: string }>;
  readonly calls: Array<{ method: FakeMethod; attemptId?: ContractId; fence?: number }>;
}

interface Run {
  order: StartOrder;
  state: "running" | "finished" | "unknown";
  effects: Record<string, "done" | "failed" | "unknown">;
  receipt?: Receipt | "lost" | undefined;
  acknowledged?: boolean;
}
type Refused = Extract<StartAnswer, { kind: "refused" }>;

const refused = (why: Refused["why"]): Refused => ({
  kind: "refused",
  why,
  message: `fake host: ${why}`,
});

const lostEntry = { kind: "unknown" as const, message: "fake host: its entry was lost" };

/** Of the canonical text, as the runtime stores it with the attempt. */
const digestOf = (receipt: Receipt): Digest => {
  const text = canonicalJson(receipt);
  if (!text.ok) throw new Error("fake host: a receipt that cannot be written as JSON");
  return nodeDigest().sha256(text.value);
};

function fakeClock(start: string): FakeClock {
  let at = Date.parse(start);
  const waits = new Set<{ until: number; done: () => void }>();
  return {
    now: () => new Date(at).toISOString(),
    wait: (ms, signal) =>
      new Promise((resolve) => {
        if (signal?.aborted || !(ms > 0)) return resolve();
        const wait = { until: at + ms, done: () => {} };
        wait.done = () => {
          waits.delete(wait);
          signal?.removeEventListener("abort", wait.done);
          resolve();
        };
        waits.add(wait);
        signal?.addEventListener("abort", wait.done);
      }),
    advance(ms) {
      if (!(ms >= 0 && Number.isFinite(ms))) throw new Error(`fake clock: cannot advance ${ms}`);
      at += ms;
      for (const wait of waits) if (wait.until <= at) wait.done();
    },
  };
}

export function fakeHost(options: FakeHostOptions = {}): FakeHost {
  const { capacity = 8, now = "2026-12-27T00:00:00.000Z" } = options;
  const facts: CapabilityFacts = {
    hostId: "fake-host",
    tableId: "table-fake-1",
    contractVersions: [CONTRACT_VERSION],
    idempotentStart: true,
    fencing: true,
    seals: true,
    durableReceipts: true,
    grants: "enforced",
    isolation: "unsupported",
    usage: "actual",
    ...options.facts,
    kind: "fake",
  };
  // the host's table, by idempotency key
  const runs = new Map<string, Run>();
  const fences = new Map<string, number>();
  const seals = new Map<string, Refused["why"]>();
  /** keys whose entry was lost */
  const forgotten = new Set<string>();
  let tables = 1;
  const plans = new Map<string, FakePlan>();
  const failures = new Map<FakeMethod, When[]>();
  let held: Array<{ arrive: () => void; drop: () => void }> | undefined;
  let ids = 0;
  const starts: StartOrder[] = [];
  const effects: FakeHost["effects"] = [];
  const calls: FakeHost["calls"] = [];

  /** Records the call; the result of `body` is lost or never reached as `failNext` says. */
  function call<T>(method: FakeMethod, body: () => T, of?: AttemptRef, fence?: number): () => T {
    calls.push({
      method,
      ...(of && { attemptId: of.attemptId }),
      ...(fence !== undefined && { fence }),
    });
    const when = failures.get(method)?.shift();
    return () => {
      if (when === "before") throw new Error(`fake host: ${method} failed before it was done`);
      const result = body();
      if (when === "after") throw new Error(`fake host: ${method} failed after it was done`);
      return result;
    };
  }

  /** False when the caller's fence is older than one the host has seen for the key. */
  function seen(key: string, fence: number): boolean {
    const highest = fences.get(key) ?? fence;
    if (facts.fencing && fence < highest) return false;
    fences.set(key, Math.max(highest, fence));
    return true;
  }

  const running = () => [...runs.values()].filter((r) => r.state === "running").length;
  const runOf = (attemptId: ContractId) =>
    [...runs].find(([, r]) => r.order.envelope.identity.attemptId === attemptId);
  const runningRun = (attemptId: ContractId) => {
    const found = runOf(attemptId);
    if (found?.[1].state !== "running")
      throw new Error(`fake host: attempt ${attemptId} is not running`);
    return found;
  };

  function end(key: string, run: Run, plan: FakePlan): void {
    if (plan === "hang") return;
    if (plan === "forget") {
      forgotten.add(key);
      return void runs.delete(key);
    }
    run.state = "finished";
    if (plan === "lose") {
      run.receipt = "lost";
      return;
    }
    const receipt = structuredClone(typeof plan === "function" ? plan(run.order) : plan);
    if (Object.keys(run.effects).length) receipt.effects = { ...run.effects, ...receipt.effects };
    run.receipt = receipt;
  }

  function arrive(order: StartOrder): StartAnswer {
    const { key, envelope } = order;
    // a cancel knows only the attempt: any other key would escape its seal
    if (key !== accountingKey(envelope.identity)) return refused("key-conflict");
    // an order for a table that is gone: nobody knows whether that one had started or sealed the key
    if (order.tableId !== facts.tableId) return refused("fenced");
    if (!seen(key, order.fence)) return refused("fenced");
    if (forgotten.has(key)) return refused("fenced");
    const sealed = seals.get(key);
    if (sealed) return refused(sealed);
    const known = runs.get(key);
    if (known && facts.idempotentStart)
      return known.order.envelope.revisions.inputDigest === envelope.revisions.inputDigest
        ? { kind: "exists" }
        : refused("key-conflict");
    if (running() >= capacity) {
      seals.set(key, "busy");
      return refused("busy");
    }
    const run: Run = { order, state: "running", effects: {} };
    runs.set(key, run);
    starts.push(order);
    end(key, run, plans.get(envelope.identity.itemId) ?? "hang");
    return { kind: "started" };
  }

  const runner: RunnerPort = {
    capacity: async () => call("capacity", () => Math.max(0, capacity - running()))(),
    start(given) {
      const order = structuredClone(given);
      const done = call("start", () => arrive(order), order.envelope.identity, order.fence);
      const answer = held
        ? new Promise<StartAnswer>((resolve, reject) => {
            held!.push({
              arrive: () => {
                try {
                  resolve(done());
                } catch (e) {
                  reject(e);
                }
              },
              drop: () => reject(new Error("fake host: the start was lost in a restart")),
            });
          })
        : new Promise<StartAnswer>((resolve) => resolve(done()));
      // a runner that died never reads its answer
      answer.catch(() => {});
      return answer;
    },
    async status(ref, fence) {
      return call(
        "status",
        () => {
          const key = accountingKey(ref);
          if (!seen(key, fence)) return { kind: "fenced" as const };
          if (forgotten.has(key)) return lostEntry;
          const run = runs.get(key);
          if (!run) return { kind: "absent" as const };
          if (run.state === "unknown")
            return { kind: "unknown" as const, message: "fake host: restarted during the run" };
          return { kind: run.state };
        },
        ref,
        fence,
      )();
    },
    async cancel(ref, fence) {
      return call(
        "cancel",
        () => {
          const key = accountingKey(ref);
          if (!seen(key, fence)) return { kind: "fenced" as const };
          if (forgotten.has(key)) return lostEntry;
          const run = runs.get(key);
          if (run?.state === "running") return { kind: "stopping" as const };
          if (run?.state === "finished") return { kind: "finished" as const };
          if (run) return { kind: "unknown" as const, message: "fake host: state not known" };
          if (seals.has(key)) return { kind: "never-started" as const };
          if (!facts.seals)
            return { kind: "unknown" as const, message: "fake host: cannot seal a key" };
          seals.set(key, "fenced");
          return { kind: "never-started" as const };
        },
        ref,
        fence,
      )();
    },
  };

  const found = (ref: AttemptRef) => {
    const run = runs.get(accountingKey(ref));
    const id = run?.order.envelope.identity;
    return id?.itemId === ref.itemId && id.attemptId === ref.attemptId ? run : undefined;
  };
  return {
    clock: fakeClock(now),
    ids: { next: (kind) => `${kind}-fake-${++ids}` },
    digest: nodeDigest(),
    runner,
    receipts: {
      async pending(runId) {
        return call("pending", () =>
          [...runs.values()]
            .filter((r) => r.receipt !== undefined && !r.acknowledged)
            .map((r) => r.order.envelope.identity)
            .filter((id) => id.runId === runId)
            .map(({ dispatchId, itemId, attemptId }) => ({
              runId,
              dispatchId,
              itemId,
              attemptId,
            })),
        )();
      },
      async read(ref) {
        return call(
          "read",
          () => {
            const run = found(ref);
            if (!run?.receipt || run.acknowledged) return { kind: "none" as const };
            return run.receipt === "lost"
              ? { kind: "lost" as const, message: "fake host: the run ended, nobody knows how" }
              : { kind: "receipt" as const, receipt: structuredClone(run.receipt) };
          },
          ref,
        )();
      },
      async acknowledge(ref, digest) {
        call(
          "acknowledge",
          () => {
            const run = found(ref);
            if (!run?.receipt) throw new Error("fake host: there is no receipt to acknowledge");
            if (run.receipt !== "lost" && digest !== digestOf(run.receipt))
              throw new Error("fake host: the digest is not the one of the receipt");
            run.acknowledged = true;
          },
          ref,
        )();
      },
    },
    facts: async () => call("facts", () => structuredClone(facts))(),
    script: (itemId, plan) => void plans.set(itemId, plan),
    finish(attemptId, plan) {
      const [key, run] = runningRun(attemptId);
      end(key, run, plan);
    },
    effect(attemptId, key, result = "done") {
      const [, run] = runningRun(attemptId);
      if (Object.hasOwn(run.effects, key)) return;
      run.effects[key] = result;
      effects.push({ attemptId, key });
    },
    failNext: (method, when) => void failures.set(method, [...(failures.get(method) ?? []), when]),
    holdStart: () => void (held ??= []),
    releaseStart() {
      const waiting = held ?? [];
      held = undefined;
      for (const start of waiting) start.arrive();
    },
    // keys, fences, seals and durable receipts stay; processes and requests on their way do not
    restart() {
      for (const run of runs.values()) {
        if (run.state === "running") run.state = "unknown";
        if (!facts.durableReceipts) run.receipt = undefined;
      }
      for (const start of held ?? []) start.drop();
      if (held) held = [];
    },
    wipe() {
      for (const table of [runs, fences, seals, forgotten]) table.clear();
      facts.tableId = `table-fake-${++tables}`;
    },
    starts,
    effects,
    calls,
  };
}
