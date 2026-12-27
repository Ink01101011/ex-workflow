// ADLC C3 (ex-workflow #62, docs/adlc/specs/C3-spec.md section 3, D5): the end of an attempt that never
// ran. Nothing is charged and its item goes back to its queue, at most 3 times in a row by itself.
import type { ContractId, Timestamp } from "../common/adlc/types.ts";
import { raiseBlocker } from "../core/items/blockers.ts";
import { returnToQueue, runOf } from "../core/items/requeue.ts";
import { atWork } from "../core/items/running.ts";
import type { WorkflowState } from "../core/types.ts";
import { authorizationsOf } from "../interface/authorization-current.ts";
import { revokeAuthorization } from "../interface/authorization.ts";
import { attemptsOf, endAttempt } from "./attempts.ts";
import { askPerson } from "./questions.ts";
import {
  readRecord,
  refused,
  writeRecord,
  type Attempt,
  type Decision,
  type Hold,
  type IntegratedRecord,
} from "./record.ts";

/** So many attempts of an item in a row may end unstarted before a person is asked. */
const MAX_UNSTARTED = 3;

/**
 * Who rejected the start grant of the attempt, by whichever way: `issueAuthorization` closes the
 * question with `decide()` too, so the event is there for both.
 */
export function rejectionOf(
  state: WorkflowState<string>,
  attempt: Attempt,
): { by: string; note: string } | undefined {
  const book = authorizationsOf(state, attempt.ref.itemId);
  const grant = book.ok && book.value.find((r) => r.grantId === attempt.startGrant);
  if (!grant) return undefined;
  for (let i = state.events.length - 1; i >= 0; i--) {
    const { type, by, payload } = state.events[i]!;
    const p = payload as { id?: unknown; decision?: unknown; note?: unknown } | null;
    if (type !== "pending.decided" || p?.id !== grant.pendingId) continue;
    if (p.decision !== "reject") return undefined;
    return { by, note: typeof p.note === "string" ? p.note.trim() : "" };
  }
  return undefined;
}

/** Attempts of the item before this one that ended unstarted, back to the last word of a person. */
function unstartedBefore(
  state: WorkflowState<string>,
  record: IntegratedRecord,
  attempt: Attempt,
): number {
  const earlier = attemptsOf(record, attempt.ref.itemId).filter(
    (a) => a.purpose === "work" && a.ref.attemptId !== attempt.ref.attemptId,
  );
  let count = 0;
  // no Array#toReversed: the tests run on Node 18
  // oxlint-disable-next-line unicorn/no-array-reverse
  for (const a of earlier.reverse()) {
    const unstarted = a.outcome === "never-started" || a.outcome === "denied";
    if (!unstarted || a.pending !== undefined || rejectionOf(state, a)) break;
    count++;
  }
  return count;
}

/**
 * Ends an attempt that the host has sealed (with `hold`), or that is still `issued` (without). Its open
 * grants are closed. A rejected start grant blocks the item with the note of the person; the fourth
 * unstarted attempt in a row asks one, also when `ask` is false.
 */
export function endUnstarted<N extends string>(
  state: WorkflowState<N>,
  attemptId: ContractId,
  hold: Hold | undefined,
  end: { outcome: "never-started" | "denied" | "cancelled"; why: string; ask: boolean },
  now: Timestamp,
): Decision<Attempt, N> {
  const read = readRecord(state);
  if (!read.ok) return { answer: read };
  const record = read.value;
  const attempt =
    record && Object.hasOwn(record.attempts, attemptId) ? record.attempts[attemptId] : undefined;
  if (!record || !attempt)
    return {
      answer: refused("unknown-attempt", "/attemptId", "the record does not know this attempt"),
    };
  const { itemId } = attempt.ref;
  const rejection = end.outcome === "denied" ? rejectionOf(state, attempt) : undefined;
  const tooMany =
    !rejection &&
    end.outcome !== "cancelled" &&
    unstartedBefore(state, record, attempt) >= MAX_UNSTARTED;
  const ended = endAttempt(record, attemptId, {
    ...(hold ? { hold } : {}),
    state: end.outcome === "never-started" ? "crashed" : "cancelled",
    outcome: end.outcome,
    why: tooMany
      ? `is number ${MAX_UNSTARTED + 1} in a row that never started: ${end.why}`
      : end.why,
    usage: "none",
    now,
  });
  if (!ended.ok) return { answer: ended };
  let s = writeRecord(state, ended.value);

  const book = authorizationsOf(s, itemId);
  if (!book.ok) return { answer: { ok: false, refusals: book.rejections } };
  for (const { grantId, status, attempt: of } of book.value) {
    if (of.attemptId !== attemptId || (status !== "requested" && status !== "issued")) continue;
    const reason = `attempt ${attemptId} never started`;
    const closed = revokeAuthorization(s, { grantId, by: "system", reason }, now);
    if (!closed.ok) return { answer: { ok: false, refusals: closed.rejections } };
    s = closed.value.state;
  }

  const item = s.items[itemId]!;
  // an item that is in no run or in another one is not this attempt's to move; a verify attempt has none
  if (attempt.purpose === "work" && atWork(item) && runOf(item) === attempt.run) {
    // first back to the queue: a question about an item in progress would charge it a turn
    s = returnToQueue(s, itemId, "system", now);
    if (rejection) {
      const reason = rejection.note || `the start of attempt ${attemptId} was rejected`;
      s = raiseBlocker(s, itemId, reason, rejection.by, "system", now);
    }
    if (end.ask || tooMany) s = askPerson(s, attemptId, now);
  }
  const after = readRecord(s);
  if (!after.ok) return { answer: after };
  return { state: s, answer: { ok: true, value: after.value!.attempts[attemptId]! } };
}
