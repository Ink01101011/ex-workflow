import { accept, refuse, rejection } from "./checked.ts";
import type {
  AttemptRef,
  AttemptResult,
  AttemptState,
  Checked,
  TerminalAttemptState,
  Timestamp,
} from "./types.ts";

/** The engine's view of one attempt. */
export interface AttemptRecord {
  ref: AttemptRef;
  state: AttemptState;
  /** set only when `state` is `completed` */
  result?: AttemptResult;
  /** when the record last changed */
  at: Timestamp;
}

const TERMINAL: readonly TerminalAttemptState[] = [
  "completed",
  "timed-out",
  "cancelled",
  "crashed",
];
/** Allowed successors of each state. A terminal state has none. */
const NEXT: Readonly<Record<AttemptState, readonly AttemptState[]>> = {
  issued: ["running", "cancelled", "timed-out"],
  running: ["completed", "timed-out", "cancelled", "crashed"],
  completed: [],
  "timed-out": [],
  cancelled: [],
  crashed: [],
};
/** Terminal states after which the same dispatch may run again under a new attempt id. */
const RETRYABLE: readonly AttemptState[] = ["timed-out", "crashed"];

export const isTerminal = (state: AttemptState): state is TerminalAttemptState =>
  (TERMINAL as readonly string[]).includes(state);

/** A new attempt of a dispatch, in state `issued`. */
export const issueAttempt = (ref: AttemptRef, at: Timestamp): AttemptRecord => ({
  ref: { ...ref },
  state: "issued",
  at,
});

/**
 * Moves an attempt to `to`. `completed` needs a `result`; any other state refuses one. A move that the
 * table does not allow (from a terminal state, or backwards) is `unsupported-transition`.
 */
export function transitionAttempt(
  record: AttemptRecord,
  to: AttemptState,
  at: Timestamp,
  result?: AttemptResult,
): Checked<AttemptRecord> {
  if (!Object.hasOwn(NEXT, record.state) || !NEXT[record.state].includes(to))
    return refuse([
      rejection(
        "unsupported-transition",
        "/state",
        `attempt "${record.ref.attemptId}" cannot move from ${record.state} to ${to}`,
      ),
    ]);
  if ((to === "completed") !== (result !== undefined))
    return refuse([
      rejection(
        "invalid-shape",
        "/result",
        to === "completed"
          ? `completing attempt "${record.ref.attemptId}" needs a result`
          : `a ${to} attempt carries no result`,
      ),
    ]);
  return accept({ ref: record.ref, state: to, ...(result ? { result } : {}), at });
}

/** Times a pending attempt out once `now` reaches `deadlineAt`; otherwise returns it unchanged. Pure: `now` is injected. */
export function expireAttempt(
  record: AttemptRecord,
  deadlineAt: Timestamp | undefined,
  now: Timestamp,
): AttemptRecord {
  if (deadlineAt === undefined || isTerminal(record.state) || now < deadlineAt) return record;
  return { ref: record.ref, state: "timed-out", at: now };
}

/**
 * The next attempt of the same dispatch after a timeout or a crash. A cancelled dispatch stays
 * cancelled, a completed one is reworked through a new dispatch, and a pending one cannot be retried.
 */
export function retryAttempt(
  previous: AttemptRecord,
  attemptId: string,
  at: Timestamp,
): Checked<AttemptRecord> {
  if (!RETRYABLE.includes(previous.state))
    return refuse([
      rejection(
        "unsupported-transition",
        "/state",
        `attempt "${previous.ref.attemptId}" is ${previous.state}; only a timed-out or crashed attempt is retried`,
      ),
    ]);
  if (attemptId === previous.ref.attemptId)
    return refuse([
      rejection(
        "wrong-attempt",
        "/attemptId",
        `a retry needs a new attempt id, not "${attemptId}"`,
      ),
    ]);
  return accept(issueAttempt({ ...previous.ref, attemptId }, at));
}
