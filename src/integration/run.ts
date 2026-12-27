// ADLC C3 (ex-workflow #62, docs/adlc/specs/C3-spec.md sections 6 and 7): the run loop. Whatever it knows
// it reads from the record in each round, so a runner that dies leaves nothing behind that is missed.
import type { ContractId, Timestamp } from "../common/adlc/types.ts";
import { isOpen } from "../core/items/dependents.ts";
import type { PlanReason, Skipped } from "../core/planner.ts";
import type { PendingHuman, WorkflowState } from "../core/types.ts";
import { authorizationsOf } from "../interface/authorization-current.ts";
import { requestCancel } from "./cancel.ts";
import { settleLeft } from "./charge.ts";
import { planLaunch } from "./launch.ts";
import {
  giveUpLeases,
  nextSeal,
  onThisClock,
  renewLeases,
  takeOver,
  type LeaseTimes,
  type SeenLeases,
} from "./lease.ts";
import {
  ATTEMPT_MS,
  boundPorts,
  freePlaces,
  INTERRUPTED,
  waited,
  type BoundPorts,
} from "./limits.ts";
import { askCancel, isLetGo, observeAttempt, readAndIngest } from "./observe.ts";
import type { IntegratedOptions } from "./options.ts";
import type { CapabilityFacts, HostPorts } from "./ports.ts";
import {
  readRecord,
  refused,
  writeRecord,
  type Answer,
  type Attempt,
  type IntegratedRecord,
  type Refusal,
} from "./record.ts";
import { recoverIntegrated } from "./recover.ts";
import { updateState } from "./update.ts";

export interface RunResult {
  /** `waiting`: for the word of a person; `idle`: nothing can start, `skipped` and `problems` say why */
  status: "done" | "waiting" | "idle" | "stopped";
  pending: PendingHuman[];
  skipped: Skipped[];
  /** what a person has to look at, each once */
  problems: Refusal[];
}

const LEASE_MS = 120_000;
const SKEW_MS = 30_000;
const POLL_MS = 1_000;
/** So long an interrupted runner waits for the runs that it asked to stop. */
const CANCEL_MS = 60_000;
/**
 * A seal that the host could not hear is asked for again after this time: each try costs a write. So is
 * the cancel of a run that goes on: the host may have lost it after its answer.
 */
const RETRY_MS = 60_000;
const UNREACHABLE_MS = 900_000;
const MAX_PROBLEMS = 100;

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** By code and path: each is told once. */
type Problems = Map<string, Refusal>;
function note(problems: Problems, refusals: readonly Refusal[], at = ""): void {
  for (const { code, path, message } of refusals) {
    const key = `${code} ${at}${path}`;
    if (problems.size < MAX_PROBLEMS && !problems.has(key))
      problems.set(key, { code, path: at + path, message });
  }
}

/** What one runner keeps while it runs. None of it is needed by the next one. */
interface Runner<N extends string> extends BoundPorts<N> {
  options: IntegratedOptions<N>;
  holder: ContractId;
  times: LeaseTimes;
  /** leases of a clock ahead, as this process has seen them */
  seen: SeenLeases;
  /** ended attempts that this process has asked the host to seal, and when to ask again (`isDue`) */
  sealed: Map<ContractId, number>;
  /** requested cancels that the host has answered, and when to ask again (`isDue`) */
  told: Map<ContractId, number>;
  /** so long a run may go on after its cancel was asked, until a person is told */
  unreachableMs: number;
  /** problems that a later round does not see again: a report that no attempt could use */
  lasting: Problems;
}
interface Round<N extends string> {
  state: WorkflowState<N>;
  /** something runs, or starts in a moment, and may still change by itself */
  moving: boolean;
  /** this round took a step */
  moved: boolean;
  skipped: Skipped[];
  problems: Problems;
}

const recordOf = (state: WorkflowState<string>): IntegratedRecord | undefined => {
  const read = readRecord(state);
  return read.ok ? read.value : undefined;
};
const attemptsIn = (state: WorkflowState<string>): Attempt[] =>
  Object.values(recordOf(state)?.attempts ?? {});
const loaded = async <N extends string>({ ports }: Runner<N>) => (await ports.store.load()).state;

/** The steps of the job. Leases, counters and refused reports are none, or a round could go on for ever. */
const stepsOf = (state: WorkflowState<string>): string =>
  JSON.stringify([
    Object.values(state.items).map((i) => [i.id, i.status, i.transitions.length]),
    state.pending.map((p) => p.id),
    attemptsIn(state).map((a) => [a.ref.attemptId, a.state, a.outcome, a.startGrant]),
  ]);

/** Work on one attempt or one call: its error is a problem and stops nothing else; one of the store does. */
async function guarded<N extends string>(
  runner: Runner<N>,
  problems: Problems,
  at: string,
  work: () => Promise<Answer<unknown>>,
): Promise<boolean> {
  let answer: Answer<unknown>;
  try {
    answer = await work();
  } catch (error) {
    if (error === INTERRUPTED || runner.ofStore(error)) throw error;
    answer = refused("engine-refused", "", messageOf(error));
  }
  if (answer.ok || isLetGo(answer.refusals)) return true;
  note(problems, answer.refusals, at);
  return false;
}

/** Takes over what nobody supervises, and commits every receipt that waits. */
async function gather<N extends string>(runner: Runner<N>, problems: Problems): Promise<void> {
  const { ports, options, holder, times, lasting } = runner;
  const { attemptMs = ATTEMPT_MS } = options;
  const own = { attemptMs, seen: runner.seen };
  const taken = await updateState<IntegratedRecord | undefined, N>(ports.store, (state) => {
    const read = readRecord(state);
    if (!read.ok || !read.value) return { answer: read };
    const over = takeOver(read.value, holder, ports.clock.now(), times, own);
    const { record } = over;
    runner.seen = over.seen;
    note(lasting, over.problems);
    const next = record === read.value ? {} : { state: writeRecord(state, record) };
    return { ...next, answer: { ok: true, value: record } };
  });
  // a record that cannot be read is told by the plan
  const record = taken.ok ? taken.value : undefined;
  if (!record) return;
  await guarded(runner, problems, "", async () => {
    const refs: unknown = await ports.receipts.pending(record.runId).catch(() => undefined);
    if (!Array.isArray(refs))
      return refused("unsupported-host", "/receipts", "the host did not say which receipts wait");
    for (const ref of refs) {
      const id: unknown = ref?.attemptId;
      if (typeof id !== "string") continue;
      if (!Object.hasOwn(record.attempts, id)) {
        const message = "a receipt waits for an attempt that this state does not know";
        note(problems, refused("unknown-attempt", `/receipts/${id}`, message).refusals);
        continue;
      }
      await guarded(runner, problems, `/attempts/${id}`, async () => {
        const { lease } = record.attempts[id]!;
        // a token that another holder has got is refused
        const hold = lease && { attemptId: id, holder, token: lease.token };
        const read = await readAndIngest(ports, options, hold, ref);
        if (read.ok && read.value.kind === "ignored") {
          const message = "its report cannot be read, or is not about this attempt";
          note(lasting, refused("invalid-shape", `/attempts/${id}/receipt`, message).refusals);
        }
        return read;
      });
    }
    return { ok: true, value: undefined };
  });
}

/** Ended attempts that nobody saw stop. */
/** Is it time to ask again? A moment later than a wait from now was set by this clock when it was ahead. */
function isDue(next: number | undefined, now: Timestamp): boolean {
  if (next === undefined) return true;
  const wait = next - Date.parse(now);
  return wait <= 0 || (wait > RETRY_MS && next !== Infinity);
}

function unseen(state: WorkflowState<string>): ContractId[] {
  const record = recordOf(state);
  return Object.keys(record?.attempts ?? {}).filter((id) => nextSeal(record!, id).ok);
}
/** Those that the host has to be asked to seal now. */
const unsealed = (sealed: Runner<string>["sealed"], state: WorkflowState<string>, now: Timestamp) =>
  unseen(state).filter((id) => isDue(sealed.get(id), now));

/** They may still run, and only a further call books what they really used: also a job that is done says so. */
function noteUnseen(problems: Problems, state: WorkflowState<string>): void {
  const message = "it may still run; call again to book its result";
  for (const id of unseen(state))
    note(problems, refused("unsupported-host", `/attempts/${id}`, message).refusals);
}

async function recover<N extends string>(runner: Runner<N>, problems: Problems): Promise<void> {
  const { ports, options, holder, sealed } = runner;
  const answer = await recoverIntegrated(ports, options, holder);
  if (!answer.ok) note(problems, answer.refusals);
  const now = ports.clock.now();
  // a lease of a clock ahead says nothing about the host
  const isDeaf = (r: Refusal) => r.code === "unsupported-host" && !r.path.endsWith("/lease");
  const deaf = !answer.ok && answer.refusals.some(isDeaf);
  const again = deaf ? Date.parse(now) + RETRY_MS : Infinity;
  for (const id of unsealed(sealed, await loaded(runner), now)) sealed.set(id, again);
}

/** Looks at one attempt; false when it is stuck: only a person can bring it on. */
async function supervise<N extends string>(
  runner: Runner<N>,
  attempt: Attempt,
  problems: Problems,
): Promise<boolean> {
  const { ports, options, holder, told, unreachableMs } = runner;
  const { store, clock } = ports;
  const { attemptId } = attempt.ref;
  const { token } = attempt.lease!;
  const { cancel } = attempt;
  const { attemptMs = ATTEMPT_MS } = options;
  const hold = { attemptId, holder, token };
  const back = (a: Attempt) => onThisClock(a, clock.now(), attemptMs);
  return guarded(runner, problems, `/attempts/${attemptId}`, async () => {
    // a clock that was ahead wrote them: the one of a person, or this one before it was put right
    if (back(attempt) !== attempt)
      await updateState<undefined, N>(store, (s) => {
        const nothing = { answer: { ok: true as const, value: undefined } };
        const record = recordOf(s);
        // others may have written since: what counts is the attempt that this write replaces
        const now = record?.attempts[attemptId];
        if (!record || now?.lease?.token !== token) return nothing;
        const next = back(now);
        if (next === now) return nothing;
        const attempts = { ...record.attempts, [attemptId]: next };
        return { ...nothing, state: writeRecord(s, { ...record, attempts }) };
      });
    const isLate = (a: Attempt) => Date.parse(clock.now()) >= Date.parse(a.deadlineAt!);
    if (!cancel && isLate(attempt)) {
      // the next round tells the host
      const ask = { by: "system", reason: "it ran past its deadline" };
      await updateState<unknown, N>(store, (s) => {
        // others may have written since: what counts is the attempt that this write replaces
        const now = attemptsIn(s).find((a) => a.ref.attemptId === attemptId);
        if (now?.lease?.token !== token || !isLate(now))
          return { answer: { ok: true, value: undefined } };
        return requestCancel(s, attemptId, ask, clock.now());
      });
    }
    if (cancel && isDue(told.get(attemptId), clock.now())) {
      // what the host makes of it is seen below, and in the next rounds
      const { answer } = await askCancel(ports, attempt, token, cancel.reason);
      if (answer.kind !== "unreachable") told.set(attemptId, Date.parse(clock.now()) + RETRY_MS);
    }
    const seen = await observeAttempt(ports, options, hold);
    const alive = seen.ok && seen.value === "running" && cancel;
    if (!alive || Date.parse(clock.now()) - Date.parse(alive.at) < unreachableMs) return seen;
    // nobody declares it dead by the clock: it stays as it is, and the next loop asks again
    const message = "it still runs, long after it was asked to stop";
    return refused("unsupported-host", "/cancel", message);
  });
}

const heldBy = (state: WorkflowState<string>, holder: ContractId): Attempt[] =>
  attemptsIn(state).filter((a) => a.lease?.holder === holder);

interface Planned {
  skipped: Skipped[];
  reason?: PlanReason;
  capacity: number;
  /** others wrote all the time: nothing was planned */
  contested: boolean;
}
/**
 * Launches what may start and sends each order once. As `dispatchReady`, but the free places are counted
 * in the state that the launch replaces: two loops together keep to `maxParallel`.
 */
async function dispatch<N extends string>(runner: Runner<N>, problems: Problems): Promise<Planned> {
  const { ports, options, holder } = runner;
  const { store, clock, ids, digest } = ports;
  const out: Planned = { skipped: [], capacity: 0, contested: false };
  await guarded(runner, problems, "", async () => {
    let facts: CapabilityFacts;
    try {
      facts = await ports.facts();
    } catch (error) {
      return refused("unsupported-host", "/facts", `the host gave no facts: ${messageOf(error)}`);
    }
    // a host that cannot tell takes nothing
    out.capacity = await ports.runner.capacity().catch(() => 0);
    const plan = await updateState(store, (state) =>
      planLaunch(state, {
        options,
        facts,
        holder,
        places: freePlaces(recordOf(state), out.capacity, options.maxParallel ?? 1),
        capacity: out.capacity,
        now: clock.now(),
        newId: (kind) => ids.next(kind),
        sha256: (text) => digest.sha256(text),
      }),
    );
    if (!plan.ok) {
      out.contested = isLetGo(plan.refusals);
      return plan;
    }
    out.skipped = plan.value.skipped;
    if (plan.value.reason) out.reason = plan.value.reason;
    for (const { item, refusals } of plan.value.refused) note(problems, refusals, `/items/${item}`);
    // `status` and `cancel` find out what became of a start, as after a crash
    await Promise.allSettled(plan.value.orders.map((order) => ports.runner.start(order)));
    return plan;
  });
  return out;
}

/** A person approved it by a clock that is ahead of this one: it starts in a moment. */
function startsSoon(state: WorkflowState<string>, now: Timestamp): boolean {
  const book = authorizationsOf(state);
  return attemptsIn(state).some((a) => {
    const grant = book.ok && book.value.find((r) => r.grantId === a.startGrant);
    return grant && Date.parse(grant.issuedAt!) > Date.parse(now);
  });
}

const no = (path: string, message: string) => refused("over-budget", path, message).refusals;
/** Why nothing starts, for a job that has open items and no question. */
function idleReasons({ capacity, reason }: Planned, maxParallel: number): Refusal[] {
  if (!(maxParallel >= 1)) return no("/maxParallel", "the operator allows no run");
  if (!(capacity >= 1)) return no("/capacity", "the host takes no run now");
  return reason ? no("/plan", `the planner starts nothing: ${reason}`) : [];
}

async function oneRound<N extends string>(runner: Runner<N>): Promise<Round<N>> {
  const { ports, options, holder } = runner;
  const { store, clock } = ports;
  const problems: Problems = new Map();
  const first = await loaded(runner);
  const before = stepsOf(first);
  if (unsealed(runner.sealed, first, clock.now()).length) await recover(runner, problems);
  else await gather(runner, problems);
  // after the receipts: one of them may tell how the run of an item that left has ended
  await updateState<undefined, N>(store, (state) => {
    const next = settleLeft(state, clock.now());
    return { ...(next === state ? {} : { state: next }), answer: { ok: true, value: undefined } };
  });
  const stuck = new Set<ContractId>();
  for (const attempt of heldBy(await loaded(runner), holder))
    if (!(await supervise(runner, attempt, problems))) stuck.add(attempt.ref.attemptId);
  const planned = await dispatch(runner, problems);
  const state = await loaded(runner);
  const runs = attemptsIn(state).filter((a) => a.state === "running");
  const moving =
    runs.some((a) => !stuck.has(a.ref.attemptId)) ||
    planned.contested ||
    startsSoon(state, clock.now());
  const moved = stepsOf(state) !== before;
  if (!moving && !moved && statusOf(state) === "idle" && !problems.size)
    note(problems, idleReasons(planned, options.maxParallel ?? 1));
  return { state, moving, moved, skipped: planned.skipped, problems };
}

function statusOf(state: WorkflowState<string>): "done" | "waiting" | "idle" {
  if (state.pending.length) return "waiting";
  const items = Object.values(state.items);
  const open = items.some(isOpen) || attemptsIn(state).some((a) => !a.outcome);
  return items.length && !open ? "done" : "idle";
}

/** Renews the leases beside the loop: no host call that hangs can make this runner lose the others. */
function heartbeat<N extends string>(
  { store, clock }: HostPorts<N>,
  holder: ContractId,
  times: LeaseTimes,
) {
  const off = new AbortController();
  let failed: { error: unknown } | undefined;
  const beat = async () => {
    for (;;) {
      await clock.wait(times.leaseMs / 6, off.signal);
      if (off.signal.aborted) return;
      try {
        await updateState<undefined, N>(store, (state) => {
          const record = recordOf(state);
          const next = record && renewLeases(record, holder, clock.now(), times);
          const changed = next && next !== record ? { state: writeRecord(state, next) } : {};
          return { ...changed, answer: { ok: true, value: undefined } };
        });
      } catch (error) {
        failed = { error };
      }
    }
  };
  // a clock that fails ends the loop as a store that fails does
  const over = beat().catch((error: unknown) => {
    failed = { error };
  });
  return {
    check(): void {
      if (failed) throw failed.error;
    },
    stop(): Promise<void> {
      off.abort();
      return over;
    },
  };
}

/** `onInterrupt: "cancel"`: asks for the end of each run that is held, and waits for it for a time. */
async function stopRuns<N extends string>(
  given: HostPorts<N>,
  runner: Runner<N>,
  limitMs: number,
  pollMs: number,
): Promise<void> {
  const { clock } = given;
  const late = new AbortController();
  const timer = new AbortController();
  const end = () => late.abort();
  const limit = clock.wait(CANCEL_MS, timer.signal);
  limit.then(end, end);
  const last: Runner<N> = { ...runner, ...boundPorts(given, limitMs, late.signal) };
  const { store } = last.ports;
  try {
    const ask = { by: "system", reason: "its runner was interrupted" };
    await updateState<undefined, N>(store, (state) => {
      let s = state;
      for (const { ref } of heldBy(state, runner.holder))
        s = requestCancel(s, ref.attemptId, ask, clock.now()).state ?? s;
      return { ...(s === state ? {} : { state: s }), answer: { ok: true, value: undefined } };
    });
    const stuck = new Set<ContractId>();
    for (;;) {
      const runs = heldBy(await loaded(last), runner.holder);
      const open = runs.filter((a) => !stuck.has(a.ref.attemptId));
      if (!open.length) return;
      for (const attempt of open)
        if (!(await supervise(last, attempt, runner.lasting))) stuck.add(attempt.ref.attemptId);
      await waited(clock, pollMs, late.signal);
    }
  } catch (error) {
    if (error !== INTERRUPTED) throw error;
  } finally {
    timer.abort();
  }
  // a clock that failed is an error, as in the loop
  await limit;
}

/**
 * The open questions as a person has to read them: C5 fixes the stored text of a question about a
 * grant, which cannot say that the host does not enforce it.
 */
function questionsWithLane(state: WorkflowState<string>): PendingHuman[] {
  const book = authorizationsOf(state);
  const known = recordOf(state)?.attempts ?? {};
  return state.pending.map((p) => {
    const grant = book.ok && book.value.find((r) => r.pendingId === p.id);
    const attempt = grant ? known[grant.attempt.attemptId] : undefined;
    if (!attempt || attempt.lane === "enforced") return p;
    return {
      ...p,
      question: `${p.question} Lane: advisory, the host does not enforce the answer.`,
    };
  });
}

const positive = (n: number | undefined, otherwise: number) => (n! > 0 ? n! : otherwise);

/**
 * Runs the job until it is done, waits for a person, or can start nothing. After the signal nothing new
 * is launched; its runs go on for the next runner, or are stopped when the operator asked for that. An
 * error of the store goes to the caller.
 */
export async function runIntegrated<N extends string>(
  ports: HostPorts<N>,
  options: IntegratedOptions<N>,
  signal?: AbortSignal,
): Promise<RunResult> {
  const { store, clock, ids } = ports;
  const leaseMs = positive(options.leaseMs, LEASE_MS);
  const pollMs = positive(options.pollMs, POLL_MS);
  const times = { leaseMs, skewMs: options.skewMs ?? SKEW_MS };
  const holder = ids.next("holder");
  const runner: Runner<N> = {
    ...boundPorts(ports, leaseMs / 3, signal),
    options,
    holder,
    times,
    seen: {},
    sealed: new Map(),
    told: new Map(),
    unreachableMs: options.unreachableMs! >= 0 ? options.unreachableMs! : UNREACHABLE_MS,
    lasting: new Map(),
  };
  const heart = heartbeat(ports, holder, times);
  const letGo = async () => {
    await heart.stop();
    await updateState<undefined, N>(store, (state) => {
      const record = recordOf(state);
      const next = record && giveUpLeases(record, holder);
      const changed = next && next !== record ? { state: writeRecord(state, next) } : {};
      return { ...changed, answer: { ok: true, value: undefined } };
    });
  };

  let last: Round<N> | undefined;
  let status: RunResult["status"] | undefined;
  try {
    while (!status) {
      heart.check();
      try {
        last = await oneRound(runner);
      } catch (error) {
        if (error !== INTERRUPTED) throw error;
        break;
      }
      if (last.moved) continue;
      if (last.moving) await waited(clock, pollMs, signal);
      else status = statusOf(last.state);
    }
    if (!status && options.onInterrupt === "cancel")
      await stopRuns(ports, runner, leaseMs / 3, pollMs);
  } catch (error) {
    // the next runner need not wait for these leases, if the store still takes that
    await letGo().catch(() => {});
    throw error;
  }
  await letGo();
  const state = status ? last!.state : (await store.load()).state;
  const problems: Problems = new Map(last?.problems);
  note(problems, [...runner.lasting.values()]);
  noteUnseen(problems, state);
  return {
    status: status ?? "stopped",
    pending: questionsWithLane(state),
    skipped: last?.skipped ?? [],
    problems: [...problems.values()],
  };
}
