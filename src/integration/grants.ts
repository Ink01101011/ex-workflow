// ADLC C3 (ex-workflow #62, docs/adlc/specs/C3-spec.md section 3, step E, and section 6): the grants of
// an attempt while it lives: asked for, and closed when the texts of the item no longer fit.
import { accountingKey } from "../common/adlc/ledger.ts";
import type { ContractId, Rejection, Timestamp } from "../common/adlc/types.ts";
import type { WorkflowState } from "../core/types.ts";
import {
  authorizationsOf,
  type AuthorizationSetup,
  type Current,
} from "../interface/authorization-current.ts";
import {
  requestAuthorization,
  supersedeStale,
  type SupersededGrant,
} from "../interface/authorization.ts";
import { attemptsOf } from "./attempts.ts";
import { currentOf } from "./current.ts";
import type { DigestPort } from "./ports.ts";
import {
  readRecord,
  refused,
  writeRecord,
  type Answer,
  type Attempt,
  type IntegratedRecord,
} from "./record.ts";

interface Clocked {
  now: Timestamp;
  sha256: DigestPort["sha256"];
}

/** The reason that `supersedeStale` writes for a grant with which nothing is wrong but its time. */
/** Why a grant was closed that nobody took back and that still fitted. */
export const RAN_OUT = "no longer current: /expiresAt";

const from = (rejections: Rejection[]) => ({ ok: false as const, refusals: rejections });
export const attemptIn = (record: IntegratedRecord | undefined, id: unknown): Attempt | undefined =>
  record && typeof id === "string" && Object.hasOwn(record.attempts, id)
    ? record.attempts[id]
    : undefined;
export const put = (record: IntegratedRecord, attempt: Attempt): IntegratedRecord => ({
  ...record,
  attempts: { ...record.attempts, [attempt.ref.attemptId]: attempt },
});

/**
 * A grant that ended after its use is a revoke that came late: its run is asked to stop (C5 D18). One
 * that only ran out was good when it was used, and nobody took it back.
 */
function cancelStarted<N extends string>(
  state: WorkflowState<N>,
  ended: SupersededGrant[],
  now: Timestamp,
): WorkflowState<N> {
  const book = authorizationsOf(state);
  const read = readRecord(state);
  if (!book.ok || !read.ok || !read.value) return state;
  let record = read.value;
  for (const { grantId, started } of ended) {
    if (!started) continue;
    const grant = book.value.find((r) => r.grantId === grantId);
    if (grant?.ended?.reason === RAN_OUT) continue;
    const attempt = attemptIn(record, grant?.attempt.attemptId);
    if (attempt?.state !== "running" || attempt.cancel) continue;
    const reason = `grant ${grantId} was used and is no longer valid`;
    record = put(record, { ...attempt, cancel: { by: "system", reason, at: now } });
  }
  return record === read.value ? state : writeRecord(state, record);
}

/**
 * Closes the grants of the item that its present texts no longer fit, and asks for the cancel of a run
 * that has used one. The state is the given one when nothing is stale, or when that cannot be told:
 * each use checks the grant again.
 */
export function closeStale<N extends string>(
  state: WorkflowState<N>,
  setup: AuthorizationSetup<N>,
  itemId: string,
  { now, sha256 }: Clocked,
): WorkflowState<N> {
  const read = readRecord(state);
  const attempt =
    read.ok && read.value
      ? attemptsOf(read.value, itemId)
          .filter((a) => a.purpose === "work")
          .at(-1)
      : undefined;
  if (!attempt) return state;
  const made = currentOf(state, setup, attempt, now, sha256);
  const none = { text: "", digest: "" };
  // an item that has left its run may have no brief any more; its grants are over without one
  const current: Current = made.ok
    ? made.value
    : {
        attempt: { ref: attempt.ref, state: attempt.state, at: attempt.at },
        brief: none,
        profile: none,
        now,
      };
  const closed = supersedeStale(state, setup, itemId, current);
  return closed.ok ? cancelStarted(closed.value.state, closed.value.superseded, now) : state;
}

const OTHER_TEXT =
  "the item or its setup was changed after this run began, so it takes no new effect and has to end; the next run begins on the present text";

/** The text on which the attempt began, when it is not the present one: an approval of that is no approval of this work. */
const textChanged = (attempt: Attempt, { brief, profile }: Current) =>
  attempt.inputDigest !== brief.digest
    ? "inputDigest"
    : attempt.profileRevision !== profile.digest
      ? "profileRevision"
      : undefined;

/** Asks for a grant for the attempt. Its id counts the grants of the attempt: no two are equal. */
export function askGrant<N extends string>(
  state: WorkflowState<N>,
  setup: AuthorizationSetup<N>,
  attempt: Attempt,
  ask: { action: string; resource: string; by: string },
  { now, sha256 }: Clocked,
): Answer<{ state: WorkflowState<N>; grantId: ContractId; pending: string }> {
  const { ref, role, actor } = attempt;
  const book = authorizationsOf(state, ref.itemId);
  if (!book.ok) return from(book.rejections);
  const current = currentOf(state, setup, attempt, now, sha256);
  if (!current.ok) return from(current.rejections);
  const old = attempt.state === "running" ? textChanged(attempt, current.value) : undefined;
  if (old) return refused("grant-denied", `/attempt/${old}`, OTHER_TEXT);
  const key = accountingKey(ref);
  const grantId = `${ref.attemptId}.g${book.value.filter((r) => accountingKey(r.attempt) === key).length + 1}`;
  const { action, resource, by } = ask;
  const asked = requestAuthorization(
    state,
    setup,
    {
      grantId,
      action,
      resource,
      identity: { ...ref, role, actor },
      // the texts are those of this state: the dispatch itself moved the item to another stage
      workflowRevision: `seq:${state.events.at(-1)?.seq ?? 0}`,
      by,
    },
    current.value,
  );
  if (!asked.ok) return from(asked.rejections);
  const s = cancelStarted(asked.value.state, asked.value.superseded, now);
  return { ok: true, value: { state: s, grantId, pending: s.pending.at(-1)!.id } };
}
