// ADLC C3 (ex-workflow #62, docs/adlc/specs/C3-spec.md sections 2 to 5): the life of an attempt in the
// record. States move only with `transitionAttempt`, tokens only with `reserve`, `reconcile` and
// `release`; what comes out is checked as the reader checks it, so nothing is written that a later
// load would refuse.
import { issueAttempt, transitionAttempt } from "../common/adlc/attempt.ts";
import { plainCopy } from "../common/adlc/evidence-book.ts";
import { accountingKey, reconcile, release, reserve } from "../common/adlc/ledger.ts";
import type {
  AttemptResult,
  BudgetReservation,
  ContractId,
  Digest,
  Rejection,
  TerminalAttemptState,
  Timestamp,
  Usage,
} from "../common/adlc/types.ts";
import { appendEvent } from "../core/state.ts";
import type { WorkflowState } from "../core/types.ts";
import { ADLC_DEFINITIONS } from "../schema/generated.ts";
import { validate } from "../schema/validate.ts";
import { checkLease, nextFence } from "./fence.ts";
import type { LeaseTimes } from "./lease.ts";
import {
  attemptProblems,
  instantAfter,
  readRecord,
  refused,
  writeRecord,
  type Answer,
  type Attempt,
  type AttemptOutcome,
  type Hold,
  type IntegratedRecord,
} from "./record.ts";

export interface LaunchInput {
  /** `issued` in the record */
  attemptId: ContractId;
  holder: ContractId;
  tableId: ContractId;
  now: Timestamp;
  times: LeaseTimes;
  /** wall clock of the run; it sets `deadlineAt` */
  attemptMs: number;
}
export interface EndInput {
  /** absent only for a queued attempt and for `left` */
  hold?: Hold;
  state: TerminalAttemptState;
  result?: AttemptResult;
  outcome: AttemptOutcome;
  why?: string;
  /** "none" releases the reservation: it never ran */
  usage: Usage | "none";
  receipt?: Digest;
  line?: number;
  now: Timestamp;
}

const MAX_WHY = 300;
/** As many refusals of an attempt are events and keep their digest (D8). */
const MAX_NOTED = 8;
const USAGE = { $ref: "#/definitions/Usage", definitions: ADLC_DEFINITIONS };

const attemptOf = (record: IntegratedRecord, id: ContractId): Attempt | undefined =>
  Object.hasOwn(record.attempts, id) ? record.attempts[id] : undefined;
const isOpen = (a: Attempt) => a.state === "issued" || a.state === "running";
const from = (rejections: Rejection[]) => ({ ok: false as const, refusals: rejections });

/** The record with the attempt, when the attempt is one the reader takes. */
function stored(record: IntegratedRecord, attempt: Attempt): Answer<IntegratedRecord> {
  const refusals = attemptProblems(attempt, "/attempt", "invalid-shape");
  if (refusals.length) return { ok: false, refusals };
  const attempts = { ...record.attempts, [attempt.ref.attemptId]: attempt };
  return { ok: true, value: { ...record, attempts } };
}

/** A new attempt, `issued`, with its reservation held. */
export function issueRecordedAttempt(
  record: IntegratedRecord,
  attempt: Attempt,
  reservation: BudgetReservation,
): Answer<IntegratedRecord> {
  const copy = plainCopy({ attempt, reservation });
  if (!copy.ok) return from(copy.rejections);
  const given = copy.value as { attempt: Attempt; reservation?: BudgetReservation };
  const refusals = attemptProblems(given.attempt, "/attempt", "invalid-shape");
  if (refusals.length) return { ok: false, refusals };
  const { ref, state, purpose, at } = given.attempt;
  if (state !== "issued")
    return refused("unsupported-transition", "/attempt/state", `a new attempt is not ${state}`);
  if (ref.runId !== record.runId)
    return refused("wrong-attempt", "/attempt/ref/runId", "the attempt is of another run");
  if (attemptOf(record, ref.attemptId))
    return refused(
      "wrong-attempt",
      "/attempt/ref/attemptId",
      `attempt "${ref.attemptId}" is already in the record`,
    );
  const other = attemptsOf(record, ref.itemId).find((a) => isOpen(a) && a.purpose === purpose);
  if (other)
    return refused(
      "unsupported-transition",
      "/attempt/ref/itemId",
      `attempt "${other.ref.attemptId}" of item "${ref.itemId}" has not ended`,
    );
  if (given.reservation?.key !== accountingKey(ref))
    return refused("invalid-shape", "/reservation/key", "not the accounting key of the attempt");
  const ledger = reserve(record.ledger, given.reservation, at);
  if (!ledger.ok) return from(ledger.rejections);
  return stored(
    { ...record, ledger: ledger.value },
    { ...given.attempt, ...issueAttempt(ref, at) },
  );
}

/** The one instant from which the attempt may run: `running`, with a lease under a new fence. */
export function launchAttempt(
  record: IntegratedRecord,
  launch: LaunchInput,
): Answer<IntegratedRecord> {
  const attempt = attemptOf(record, launch?.attemptId);
  if (!attempt)
    return refused("unknown-attempt", "/attemptId", "the record does not know this attempt");
  const { holder, tableId, now, times, attemptMs } = launch;
  const until = times?.leaseMs > 0 ? instantAfter(now, times.leaseMs) : undefined;
  const deadlineAt = attemptMs > 0 ? instantAfter(now, attemptMs) : undefined;
  if (until === undefined || deadlineAt === undefined)
    return refused("invalid-shape", "/times", "the clock or the times are malformed");
  const moved = transitionAttempt(attempt, "running", now);
  if (!moved.ok) return from(moved.rejections);
  const { record: raised, fence } = nextFence(record);
  return stored(raised, {
    ...attempt,
    ...moved.value,
    startedAt: now,
    tableId,
    deadlineAt,
    lease: { holder, token: fence, until },
  });
}

/** Ends the attempt and settles its reservation: charged, or released when it never ran. */
export function endAttempt(
  record: IntegratedRecord,
  attemptId: ContractId,
  end: EndInput,
): Answer<IntegratedRecord> {
  const attempt = attemptOf(record, attemptId);
  if (!attempt)
    return refused("unknown-attempt", "/attemptId", "the record does not know this attempt");
  const copy = plainCopy(end);
  if (!copy.ok) return from(copy.rejections);
  const given = (copy.value ?? {}) as EndInput;
  const { hold, outcome, usage, why, receipt, line, now } = given;
  const launched = attempt.startedAt !== undefined;
  if (hold) {
    const held = checkLease(record, hold);
    if (!held.ok || held.value !== attempt)
      return refused("stale-lease", "/hold", `the hold on "${attemptId}" is over`);
  } else if (launched && outcome !== "left")
    return refused("stale-lease", "/hold", "only the holder of its lease ends a launched attempt");

  // free is what never ran: still queued, or sealed by the host as its supervisor has seen
  const sealed = launched && usage === "none";
  if (sealed && !(hold && ["never-started", "cancelled", "left"].includes(outcome)))
    return refused("invalid-shape", "/usage", "an attempt that may have run is not free");
  if (!launched && usage !== "none")
    return refused("invalid-shape", "/usage", "an attempt that never started used nothing");
  if (usage !== "none" && validate(USAGE, usage).length)
    return refused("invalid-shape", "/usage", "the usage is malformed");

  const moved = transitionAttempt(attempt, given.state, now, given.result);
  if (!moved.ok) return from(moved.rejections);
  const key = accountingKey(attempt.ref);
  const ledger =
    usage === "none" ? release(record.ledger, key, now) : reconcile(record.ledger, key, usage, now);
  if (!ledger.ok) return from(ledger.rejections);
  const { lease: _over, ...rest } = attempt;
  return stored(
    { ...record, ledger: ledger.value },
    {
      ...rest,
      ...moved.value,
      outcome,
      ...(why === undefined ? {} : { why: cut(why) }),
      ...(receipt === undefined ? {} : { receipt }),
      ...(line === undefined ? {} : { line }),
      ...(sealed ? { sealed } : {}),
    },
  );
}

/** Never ends in half a character. */
const cut = (why: string) =>
  typeof why === "string" ? why.slice(0, MAX_WHY).replace(/[\uD800-\uDBFF]$/, "") : why;

/**
 * Counts a refused report or a denied use. The first 8 of an attempt are events; the same report
 * again is no new refusal. The state is the given one when there is nothing to note.
 */
export function noteRefused<N extends string>(
  state: WorkflowState<N>,
  attemptId: ContractId,
  note: { type: "attempt.refused" | "authorization.denied"; digest?: Digest; codes: string[] },
  now: Timestamp,
): WorkflowState<N> {
  const read = readRecord(state);
  const attempt = read.ok && read.value ? attemptOf(read.value, attemptId) : undefined;
  if (!read.ok || !read.value || !attempt || !note) return state;
  const { type, digest, codes } = note;
  const { count, digests } = attempt.refused ?? { count: 0, digests: [] };
  if (type === "attempt.refused" && digest !== undefined && digests.includes(digest)) return state;
  const listed = digest !== undefined && !digests.includes(digest) && digests.length < MAX_NOTED;
  const refusedNow = { count: count + 1, digests: listed ? [...digests, digest] : digests };
  const next = stored(read.value, { ...attempt, refused: refusedNow });
  if (!next.ok) return state;
  const s = writeRecord(state, next.value);
  if (count >= MAX_NOTED) return s;
  const payload = {
    item: attempt.ref.itemId,
    attempt: attemptId,
    codes: Array.isArray(codes) ? [...new Set(codes)] : [],
    ...(digest === undefined ? {} : { digest }),
  };
  if (type === "attempt.refused") return appendEvent(s, "attempt.refused", "system", payload, now);
  if (type === "authorization.denied")
    return appendEvent(s, "authorization.denied", "system", payload, now);
  return state;
}

const since = (a: Attempt) => Number(a.workflowRevision.slice("seq:".length));
const begun = (a: Attempt) => Date.parse(a.startedAt ?? a.at);

/** The attempts of the item, oldest first. */
export function attemptsOf(record: IntegratedRecord, itemId: string): Attempt[] {
  const list = Object.values(record.attempts).filter((a) => a.ref.itemId === itemId);
  // not the order of the keys: an id that looks like a number comes first there.
  // no Array#toSorted: the tests run on Node 18
  // oxlint-disable-next-line unicorn/no-array-sort
  return list.sort((a, b) => since(a) - since(b) || begun(a) - begun(b));
}
