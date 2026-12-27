// ADLC C3 (ex-workflow #62, docs/adlc/specs/C3-spec.md section 7): the word that a run has to stop, or
// that a permission is taken back. It is saved first and then told to the host, whose word decides.
import type { ContractId, Timestamp } from "../common/adlc/types.ts";
import type { WorkflowState } from "../core/types.ts";
import { authorizationsOf } from "../interface/authorization-current.ts";
import { revokeAuthorization } from "../interface/authorization.ts";
import { personProblems } from "./answer.ts";
import { RAN_OUT } from "./effect.ts";
import { boundPorts } from "./limits.ts";
import { askCancel } from "./observe.ts";
import type { IntegratedOptions } from "./options.ts";
import type { HostPorts } from "./ports.ts";
import {
  instantAfter,
  readRecord,
  refused,
  writeRecord,
  type Answer,
  type Attempt,
  type Decision,
} from "./record.ts";
import { quote } from "./questions.ts";
import { endUnstarted } from "./unstarted.ts";
import { updateState } from "./update.ts";

type Ask = { by: string; reason: string };

const LEASE_MS = 120_000;
const MAX_REASON = 500;

const badReason = (reason: unknown): Answer<never> | undefined =>
  typeof reason === "string" && reason.trim() !== "" && reason.length <= MAX_REASON
    ? undefined
    : refused(
        "invalid-shape",
        "/reason",
        `the reason is not a text of 1 to ${MAX_REASON} characters`,
      );

/**
 * Asks for the end of an attempt. One that is queued ends here: its grants are closed, its item is back
 * in its queue, and a person is asked. One that runs keeps the request until its end is known. `by` is
 * a person, or "system" from the runtime itself. The same request again changes nothing.
 */
export function requestCancel<N extends string>(
  state: WorkflowState<N>,
  attemptId: ContractId,
  ask: Ask,
  now: Timestamp,
): Decision<Attempt, N> {
  if (instantAfter(now, 0) === undefined)
    return { answer: refused("invalid-shape", "/now", "the clock gave no UTC instant") };
  const { by, reason } = ask ?? {};
  const bad = badReason(reason);
  if (bad) return { answer: bad };
  const read = readRecord(state);
  if (!read.ok) return { answer: read };
  const record = read.value;
  const attempt =
    record && Object.hasOwn(record.attempts, attemptId) ? record.attempts[attemptId] : undefined;
  if (!record || !attempt)
    return {
      answer: refused("unknown-attempt", "/attemptId", "the record does not know this attempt"),
    };
  if (by !== "system") {
    const problems = personProblems(state, { by }, attempt.ref.itemId);
    if (problems.length) return { answer: { ok: false, refusals: problems } };
  }
  if (attempt.cancel || attempt.outcome === "cancelled")
    return { answer: { ok: true, value: attempt } };
  if (attempt.outcome)
    return {
      answer: refused("unsupported-transition", "/attemptId", `it ended as ${attempt.outcome}`),
    };
  if (attempt.state === "issued") {
    const why = `was cancelled before it started: ${reason}`;
    return endUnstarted(state, attemptId, undefined, { outcome: "cancelled", why, ask: true }, now);
  }
  const stopping: Attempt = { ...attempt, cancel: { by, reason, at: now } };
  const attempts = { ...record.attempts, [attemptId]: stopping };
  return {
    state: writeRecord(state, { ...record, attempts }),
    answer: { ok: true, value: stopping },
  };
}

/** Passes a stored request on to the host. Its holder finds out what came of it, and asks again. */
async function tellHost<N extends string>(
  ports: HostPorts<N>,
  { leaseMs = LEASE_MS }: IntegratedOptions<N>,
  attempt: Attempt | undefined,
): Promise<void> {
  if (!attempt?.cancel || !attempt.lease) return;
  const bound = boundPorts(ports, leaseMs / 3).ports;
  await askCancel(bound, attempt, attempt.lease.token, attempt.cancel.reason);
}

/** A person stops an attempt. Whoever supervises it ends it; a run that has finished wins. */
export async function cancelAttempt<N extends string>(
  ports: HostPorts<N>,
  options: IntegratedOptions<N>,
  attemptId: ContractId,
  ask: Ask,
): Promise<Answer<Attempt>> {
  if (ask?.by === "system") return refused("actor-conflict", "/by", '"system" is not a person');
  const { store, clock } = ports;
  const answer = await updateState(store, (state) =>
    requestCancel(state, attemptId, ask, clock.now()),
  );
  if (answer.ok) await tellHost(ports, options, answer.value);
  return answer;
}

type Revoked = { started: boolean; attempt?: Attempt };

function decideRevoke<N extends string>(
  state: WorkflowState<N>,
  grantId: ContractId,
  ask: Ask,
  now: Timestamp,
): Decision<Revoked, N> {
  if (instantAfter(now, 0) === undefined)
    return { answer: refused("invalid-shape", "/now", "the clock gave no UTC instant") };
  const { by, reason } = ask ?? {};
  const bad = badReason(reason);
  if (bad) return { answer: bad };
  const book = authorizationsOf(state);
  if (!book.ok) return { answer: { ok: false, refusals: book.rejections } };
  const grant = book.value.find((r) => r.grantId === grantId);
  if (!grant) return { answer: refused("grant-denied", "/grantId", "there is no such grant") };
  const { attemptId, itemId } = grant.attempt;
  const problems = personProblems(state, { by }, itemId);
  if (problems.length) return { answer: { ok: false, refusals: problems } };
  const attemptIn = (s: WorkflowState<N>): Attempt | undefined => {
    const read = readRecord(s);
    return read.ok ? read.value?.attempts[attemptId] : undefined;
  };
  const done = (s: WorkflowState<N>, started: boolean): Answer<Revoked> => {
    const attempt = attemptIn(s);
    return { ok: true, value: { started, ...(attempt ? { attempt } : {}) } };
  };
  if (grant.status === "revoked" || grant.revokeAfterUse)
    return { answer: done(state, grant.uses > 0) };
  let closed = state;
  let why = `grant ${grantId} was used and is revoked`;
  // its time is over, but its use was good until now: only its run is left to stop
  const ranOut = grant.uses > 0 && grant.ended?.reason === RAN_OUT;
  if (ranOut) why += `: ${quote(reason)}`;
  else {
    const revoked = revokeAuthorization(state, { grantId, by, reason }, now);
    if (!revoked.ok) return { answer: { ok: false, refusals: revoked.rejections } };
    closed = revoked.value.state;
    if (!revoked.value.started) return { state: closed, answer: done(closed, false) };
  }
  let s = closed;
  if (attemptIn(closed)?.state === "running") {
    const stopping = requestCancel(closed, attemptId, { by, reason: why }, now);
    if (!stopping.answer.ok) return { answer: stopping.answer };
    s = stopping.state ?? closed;
  }
  return { ...(s === state ? {} : { state: s }), answer: done(s, true) };
}

/**
 * A person takes a permission back. `started`: it was used, so its effect may have started; then the same
 * write asks for the end of its run, whose receipt says what became of the effect.
 */
export async function revokeGrant<N extends string>(
  ports: HostPorts<N>,
  options: IntegratedOptions<N>,
  grantId: ContractId,
  ask: Ask,
): Promise<Answer<{ started: boolean }>> {
  const { store, clock } = ports;
  const answer = await updateState(store, (state) =>
    decideRevoke(state, grantId, ask, clock.now()),
  );
  if (!answer.ok) return answer;
  const { started, attempt } = answer.value;
  if (started) await tellHost(ports, options, attempt);
  return { ok: true, value: { started } };
}
