// ADLC C3 (ex-workflow #62, docs/adlc/specs/C3-spec.md section 4): who may supervise an attempt. A
// lease is that right, not a sign of life: nothing here starts, stops or ends a run (D6).
import type { ContractId, Timestamp } from "../common/adlc/types.ts";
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

const ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
/** The end of a lease that was given up: over on every clock, whatever the skew. */
const GIVEN_UP = "1970-01-01T00:00:00.000Z";

const attemptOf = (record: IntegratedRecord, id: ContractId): Attempt | undefined =>
  Object.hasOwn(record.attempts, id) ? record.attempts[id] : undefined;
const put = (record: IntegratedRecord, attempt: Attempt): IntegratedRecord => ({
  ...record,
  attempts: { ...record.attempts, [attempt.ref.attemptId]: attempt },
});

/** The attempt, when the caller still holds its lease. The clock is not asked: only a takeover ends a lease. */
export function checkLease(record: IntegratedRecord, hold: Hold): Answer<Attempt> {
  const attempt = attemptOf(record, hold?.attemptId);
  if (!attempt)
    return refused("unknown-attempt", "/attemptId", "the record does not know this attempt");
  const { lease } = attempt;
  if (!lease || lease.holder !== hold.holder || lease.token !== hold.token)
    return refused("stale-lease", "/hold", `the hold on "${hold.attemptId}" is over`);
  return { ok: true, value: attempt };
}

/** The next fencing token. No token is ever given twice. */
export function nextFence(record: IntegratedRecord): { record: IntegratedRecord; fence: number } {
  const fence = record.fence + 1;
  return { record: { ...record, fence }, fence };
}

/**
 * By how many ms the clock that wrote the lease was ahead of `now`, at least: no lease ends later than
 * its length from now. Without a stored length it began with the run, or later, so it is not longer.
 */
function aheadBy({ lease, startedAt }: Attempt, now: Timestamp): number {
  const until = Date.parse(lease!.until);
  return until - (lease!.ms ?? until - Date.parse(startedAt!)) - Date.parse(now);
}

/**
 * Takes each lease of another holder that is over, or that a clock ahead has written; `problems` says
 * which ones that were. The record is the given one when there is none.
 */
export function takeOver(
  record: IntegratedRecord,
  holder: ContractId,
  now: Timestamp,
  times: LeaseTimes,
): { record: IntegratedRecord; holds: Hold[]; problems: Refusal[] } {
  const holds: Hold[] = [];
  const problems: Refusal[] = [];
  const until = endOfLease(now, times);
  if (until === undefined || typeof holder !== "string" || !ID.test(holder))
    return { record, holds, problems };
  let next = record;
  for (const attempt of Object.values(record.attempts)) {
    const { lease, ref } = attempt;
    if (!lease || lease.holder === holder) continue;
    const ahead = aheadBy(attempt, now);
    const over = Date.parse(now) >= Date.parse(lease.until) + times.skewMs;
    if (!over && ahead <= times.skewMs) continue;
    const { record: raised, fence } = nextFence(next);
    next = put(raised, { ...attempt, lease: { holder, token: fence, until, ms: times.leaseMs } });
    holds.push({ attemptId: ref.attemptId, holder, token: fence });
    if (over) continue;
    const by = `at least ${Math.floor(ahead / 1000)} s ahead of the one of "${holder}"`;
    problems.push({
      code: "unsupported-host",
      path: `/attempts/${ref.attemptId}/lease`,
      message: `the clocks of runners differ: the one of "${lease.holder}" was ${by}`,
    });
  }
  return { record: next, holds, problems };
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

/**
 * A new fence for an ended attempt, stored as its `sealToken`. Only for one that nobody saw end: it
 * was launched, no receipt of it was ever read, and it is not sealed yet.
 */
export function nextSeal(
  record: IntegratedRecord,
  attemptId: ContractId,
): Answer<{ record: IntegratedRecord; fence: number }> {
  const attempt = attemptOf(record, attemptId);
  if (!attempt)
    return refused("unknown-attempt", "/attemptId", "the record does not know this attempt");
  const { outcome, startedAt, sealed, receipt, late } = attempt;
  const unseen = (outcome === "unknown" || outcome === "left") && startedAt !== undefined;
  if (!unseen || sealed || receipt !== undefined || late !== undefined)
    return refused(
      "unsupported-transition",
      "/attemptId",
      `there is nothing to seal in attempt "${attemptId}"`,
    );
  const { record: raised, fence } = nextFence(record);
  return {
    ok: true,
    value: { record: put(raised, { ...attempt, sealToken: fence }), fence },
  };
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
