// ADLC C3 (ex-workflow #62, docs/adlc/specs/C3-spec.md section 4): fencing tokens. They only rise, and
// whoever ends, renews or seals an attempt shows the one that is stored.
import type { ContractId } from "../common/adlc/types.ts";
import { refused, type Answer, type Attempt, type Hold, type IntegratedRecord } from "./record.ts";

const attemptOf = (record: IntegratedRecord, id: ContractId): Attempt | undefined =>
  Object.hasOwn(record.attempts, id) ? record.attempts[id] : undefined;

/** The next fencing token. No token is ever given twice. */
export function nextFence(record: IntegratedRecord): { record: IntegratedRecord; fence: number } {
  const fence = record.fence + 1;
  return { record: { ...record, fence }, fence };
}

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
  const attempts = { ...raised.attempts, [attemptId]: { ...attempt, sealToken: fence } };
  return { ok: true, value: { record: { ...raised, attempts }, fence } };
}
