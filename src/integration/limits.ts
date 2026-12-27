// ADLC C3 (ex-workflow #62, docs/adlc/specs/C3-spec.md section 7): how much the run loop may start, and
// how long it waits for a host. All time goes through the clock port.
import type { ClockPort, HostPorts } from "./ports.ts";
import type { IntegratedRecord } from "./record.ts";

/** What is no number, or below 0, gives no place. */
const whole = (n: number): number => (n > 0 ? Math.floor(n) : 0);

/** How many new attempts may be made. Each open attempt has a place, also one that is queued. */
export function freePlaces(
  record: IntegratedRecord | undefined,
  capacity: number,
  maxParallel: number,
): number {
  const open = Object.values(record?.attempts ?? {}).filter((a) => !a.outcome).length;
  return Math.max(0, Math.min(whole(capacity), whole(maxParallel) - open));
}

/** So long a run may take when the operator says nothing. */
export const ATTEMPT_MS = 3_600_000;
/** Thrown by bounded ports once their signal is aborted. */
export const INTERRUPTED = new Error("the runner was interrupted");

/** `clock.wait` for a clock that rejects when its signal is aborted: then the wait has just ended. */
export async function waited(clock: ClockPort, ms: number, signal?: AbortSignal): Promise<void> {
  try {
    await clock.wait(ms, signal);
  } catch (error) {
    if (!signal?.aborted) throw error;
  }
}

/** The answer of the host, or an error when it does not come in time or the signal is aborted. */
function within<T>(
  clock: ClockPort,
  limitMs: number,
  signal: AbortSignal | undefined,
  call: () => Promise<T>,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = new AbortController();
    const end = (settle: () => void) => {
      timer.abort();
      signal?.removeEventListener("abort", cut);
      settle();
    };
    const cut = () => end(() => reject(INTERRUPTED));
    signal?.addEventListener("abort", cut);
    // sent at once, also when nobody waits for its answer any more
    const answer = (async () => call())();
    answer.then(
      (value) => end(() => resolve(value)),
      (error) => end(() => reject(error)),
    );
    if (signal?.aborted) return cut();
    clock.wait(limitMs, timer.signal).then(() => {
      end(() => reject(new Error(`the host gave no answer in ${limitMs} ms`)));
    }, reject);
  });
}

export interface BoundPorts<N extends string> {
  ports: HostPorts<N>;
  /** did the store throw it */
  ofStore(error: unknown): boolean;
}

/**
 * The same ports, but no host call takes longer than `limitMs`. After the signal nothing is asked and
 * nothing is saved, except the start of an attempt whose launch is saved already.
 */
export function boundPorts<N extends string>(
  given: HostPorts<N>,
  limitMs: number,
  signal?: AbortSignal,
): BoundPorts<N> {
  // one by one: the ports of a host class may be getters
  const { store, clock, ids, digest, runner, receipts } = given;
  const thrown = new Set<unknown>();
  const check = () => {
    if (signal?.aborted) throw INTERRUPTED;
  };
  const host = async <T>(call: () => Promise<T>): Promise<T> => {
    check();
    return within(clock, limitMs, signal, call);
  };
  const stored = async <T>(call: () => Promise<T>): Promise<T> => {
    check();
    try {
      return await call();
    } catch (error) {
      thrown.add(error);
      throw error;
    }
  };
  const ports: HostPorts<N> = {
    clock,
    ids,
    digest,
    store: {
      load: () => stored(() => store.load()),
      save: (state, expected) => stored(() => store.save(state, expected)),
    },
    runner: {
      capacity: () => host(() => runner.capacity()),
      start: (order) => within(clock, limitMs, signal, () => runner.start(order)),
      status: (ref, fence) => host(() => runner.status(ref, fence)),
      cancel: (ref, fence, reason) => host(() => runner.cancel(ref, fence, reason)),
    },
    receipts: {
      pending: (runId) => host(() => receipts.pending(runId)),
      read: (ref) => host(() => receipts.read(ref)),
      acknowledge: (ref, digest) => host(() => receipts.acknowledge(ref, digest)),
    },
    facts: () => host(() => given.facts()),
  };
  return { ports, ofStore: (error) => thrown.has(error) };
}
