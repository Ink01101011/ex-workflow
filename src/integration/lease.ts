// ADLC C3 (ex-workflow #62, docs/adlc/specs/C3-spec.md section 4): who may supervise an attempt. A
// lease is that right, not a sign of life: nothing here starts, stops or ends a run (D6).
import type { ContractId, Timestamp } from "../common/adlc/types.ts";
import { nextFence } from "./fence.ts";
import {
  instantAfter,
  refused,
  type Answer,
  type Attempt,
  type Hold,
  type IntegratedRecord,
  type Lease,
  type Refusal,
} from "./record.ts";

export interface LeaseTimes {
  leaseMs: number;
  skewMs: number;
}

/** A lease of a clock ahead, as this process saw it first, by its own clock. */
export interface SeenLease {
  holder: ContractId;
  token: number;
  until: Timestamp;
  since: Timestamp;
}
/** By attempt. The run loop keeps it between two takeovers; it is not in the state. */
export type SeenLeases = Readonly<Record<ContractId, SeenLease>>;

const ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const isName = (v: unknown): v is ContractId => typeof v === "string" && ID.test(v);
/** Why nothing can be supervised under this name; undefined when it is one. */
export const badHolder = (holder: unknown): Answer<never> | undefined =>
  isName(holder)
    ? undefined
    : refused("invalid-shape", "/holder", "not a name that a lease can keep");

/** The end of a lease that was given up: over on every clock, whatever the skew. */
const GIVEN_UP = "1970-01-01T00:00:00.000Z";

const put = (record: IntegratedRecord, attempt: Attempt): IntegratedRecord => ({
  ...record,
  attempts: { ...record.attempts, [attempt.ref.attemptId]: attempt },
});

/** The length of the lease. Without a stored one it began with the run, or later, so it is not longer. */
const lengthOf = ({ lease, startedAt }: Attempt): number =>
  lease!.ms ?? Date.parse(lease!.until) - Date.parse(startedAt!);

/** Since when this process has seen the lease unchanged, by its own clock. */
function seenSince(lease: Lease, seen: SeenLease | undefined, now: Timestamp): Timestamp {
  const same =
    seen?.holder === lease.holder && seen.token === lease.token && seen.until === lease.until;
  return same && Date.parse(seen.since) <= Date.parse(now) ? seen.since : now;
}

/**
 * What a clock ahead wrote never comes on this one: a run that hangs would not be stopped. So the
 * deadline is at most `attemptMs` from now, and the cancel was asked by now. The attempt is the given one
 * when nothing in it is later. For its holder only.
 */
export function onThisClock(attempt: Attempt, now: Timestamp, attemptMs: number): Attempt {
  const { deadlineAt, cancel } = attempt;
  const latest = attemptMs > 0 ? instantAfter(now, attemptMs) : undefined;
  const isLater = (a: Timestamp, b: Timestamp) => Date.parse(a) > Date.parse(b);
  const later = {
    ...(deadlineAt && latest && isLater(deadlineAt, latest) ? { deadlineAt: latest } : {}),
    ...(cancel && isLater(cancel.at, now) ? { cancel: { ...cancel, at: now } } : {}),
  };
  return Object.keys(later).length ? { ...attempt, ...later } : attempt;
}

/**
 * Takes each lease of another holder that is over. One that ends later than its length and the skew
 * from now is of a clock ahead: a live holder renews it, so it is taken only when this process has
 * `seen` it unchanged for that long, and never by a caller without that memory. `problems` names each
 * such lease; the answer's `seen` is for the next call.
 */
export function takeOver(
  record: IntegratedRecord,
  holder: ContractId,
  now: Timestamp,
  times: LeaseTimes,
  own: { attemptMs: number; seen?: SeenLeases },
): { record: IntegratedRecord; holds: Hold[]; problems: Refusal[]; seen: SeenLeases } {
  const holds: Hold[] = [];
  const problems: Refusal[] = [];
  const seen: Record<ContractId, SeenLease> = {};
  const until = endOfLease(now, times);
  if (until === undefined || !isName(holder))
    return { record, holds, problems, seen: own.seen ?? seen };
  let next = record;
  for (const attempt of Object.values(record.attempts)) {
    const { lease, ref } = attempt;
    if (!lease || lease.holder === holder) continue;
    const { attemptId } = ref;
    const clock = Date.parse(now);
    const length = lengthOf(attempt);
    const ahead = Date.parse(lease.until) - length - clock;
    const over = clock >= Date.parse(lease.until) + times.skewMs;
    if (!over && ahead <= times.skewMs) continue;
    if (!over) {
      const by = `at least ${Math.floor(ahead / 1000)} s ahead of the one of "${holder}"`;
      problems.push({
        code: "unsupported-host",
        path: `/attempts/${attemptId}/lease`,
        message: `the clocks of runners differ: the one of "${lease.holder}" was ${by}`,
      });
      if (!own.seen) continue;
      const since = seenSince(lease, own.seen[attemptId], now);
      if (clock < Date.parse(since) + length + times.skewMs) {
        seen[attemptId] = { holder: lease.holder, token: lease.token, until: lease.until, since };
        continue;
      }
    }
    // a runner whose clock is ahead may also have given its lease up
    const isLate = !over || Date.parse(attempt.startedAt!) > clock + times.skewMs;
    const mine = isLate ? onThisClock(attempt, now, own.attemptMs) : attempt;
    const { record: raised, fence } = nextFence(next);
    next = put(raised, { ...mine, lease: { holder, token: fence, until, ms: times.leaseMs } });
    holds.push({ attemptId, holder, token: fence });
  }
  return { record: next, holds, problems, seen };
}

/**
 * Moves the end of all leases of the holder once a third of one has passed. The record is the given
 * one when nothing is due. A lease that was given up stays so.
 */
export function renewLeases(
  record: IntegratedRecord,
  holder: ContractId,
  now: Timestamp,
  times: LeaseTimes,
): IntegratedRecord {
  const until = endOfLease(now, times);
  if (until === undefined) return record;
  const mine = heldBy(record, holder);
  const left = (a: Attempt) => Date.parse(a.lease!.until) - Date.parse(now);
  if (!mine.some((a) => left(a) * 3 <= times.leaseMs * 2)) return record;
  return withEnd(record, mine, { until, ms: times.leaseMs });
}

/** Lets go of all leases of the holder: the next runner takes them over at once (D14). */
export function giveUpLeases(record: IntegratedRecord, holder: ContractId): IntegratedRecord {
  return withEnd(record, heldBy(record, holder), { until: GIVEN_UP });
}

/** Undefined, and then no lease moves, when the clock or the times are malformed. */
function endOfLease(now: Timestamp, times: LeaseTimes): Timestamp | undefined {
  if (!times || !(times.leaseMs > 0) || instantAfter(now, times.skewMs) === undefined)
    return undefined;
  return instantAfter(now, times.leaseMs);
}

const heldBy = (record: IntegratedRecord, holder: ContractId): Attempt[] =>
  Object.values(record.attempts).filter(
    (a) => a.lease?.holder === holder && a.lease.until !== GIVEN_UP,
  );

const withEnd = (
  record: IntegratedRecord,
  held: Attempt[],
  end: Pick<Lease, "until" | "ms">,
): IntegratedRecord =>
  held.reduce((r, a) => put(r, { ...a, lease: { ...a.lease!, ...end } }), record);
