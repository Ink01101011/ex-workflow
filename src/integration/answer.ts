// ADLC C3 (ex-workflow #62, docs/adlc/specs/C3-spec.md section 6 and D10): the only door for the word of
// a person. It finds out what the question is about: a grant, a gate, a run that ended, anything else.
import type { AuthorizationRecord } from "../common/adlc/authorization.ts";
import { plainCopy } from "../common/adlc/evidence-book.ts";
import type { ContractId, Timestamp } from "../common/adlc/types.ts";
import { decide } from "../core/gates.ts";
import { raiseBlocker } from "../core/items/blockers.ts";
import { waitsSince } from "../core/items/waiting.ts";
import type { PendingHuman, WorkflowState } from "../core/types.ts";
import { authorizationsOf } from "../interface/authorization-current.ts";
import { issueAuthorization } from "../interface/authorization.ts";
import { blockerProblems } from "./blocked.ts";
import { currentOf, setupOf, workersOfItem } from "./current.ts";
import { errorCode } from "./error-code.ts";
import { approveAtGate, workAgain } from "./gate-answer.ts";
import { changedSince } from "./gate-question.ts";
import { guardProblems } from "./guard.ts";
import type { IntegratedOptions, UseInput } from "./options.ts";
import type { HostPorts } from "./ports.ts";
import { personProblems, settleAnswers } from "./questions.ts";
import {
  instantAfter,
  readRecord,
  refused,
  type Answer,
  type Decision,
  type Refusal,
} from "./record.ts";
import { endUnstarted } from "./unstarted.ts";
import { updateState } from "./update.ts";

export { personProblems } from "./questions.ts";

export interface PersonAnswer {
  pendingId: string;
  decision: "approve" | "reject";
  by: string;
  /** who the person is, when the host knows more than `by` */
  actor?: string;
  note: string;
  /**
   * With `approve`, on the question about a run that a guarded gate refused: work again, and pass no
   * gate. Every other question refuses it.
   */
  again?: true;
  /** required to approve a grant */
  expiresAt?: Timestamp;
}

const MAX_NOTE = 500;
type Answered<N extends string> = Decision<{ grantId?: ContractId }, N>;

/** The answer as a checked copy: nothing of it is read twice. */
function readAnswer(given: unknown): Answer<PersonAnswer> {
  const copy = plainCopy(given);
  const v = copy.ok ? copy.value : undefined;
  if (typeof v !== "object" || v === null)
    return refused("invalid-shape", "/", "the answer is not plain data");
  const out: Refusal[] = [];
  const bad = (path: string, message: string) => out.push({ code: "invalid-shape", path, message });
  const { pendingId, decision, note, expiresAt, again } = v as Record<string, unknown>;
  if (typeof pendingId !== "string" || !pendingId) bad("/pendingId", "no question is named");
  if (decision !== "approve" && decision !== "reject")
    bad("/decision", 'the decision is neither "approve" nor "reject"');
  if (typeof note !== "string" || note.length > MAX_NOTE)
    bad("/note", `the note is not a text of at most ${MAX_NOTE} characters`);
  if (again !== undefined && (again !== true || decision !== "approve"))
    bad("/again", 'it is `true`, and goes with "approve" only');
  if (
    expiresAt !== undefined &&
    (typeof expiresAt !== "string" || instantAfter(expiresAt, 0) === undefined)
  )
    bad("/expiresAt", "not a UTC instant");
  return out.length ? { ok: false, refusals: out } : { ok: true, value: v as PersonAnswer };
}

/** Says what became of a question that is not open, so that a repeated answer can be understood. */
function gone(state: WorkflowState<string>, pendingId: string): Answer<never> {
  let what = `there is no question "${pendingId}"`;
  for (const { type, by, payload } of state.events) {
    const p = payload as { id?: unknown; decision?: unknown } | null;
    if (p?.id !== pendingId) continue;
    if (type === "pending.decided")
      what = `question "${pendingId}" was answered: ${String(p.decision)} by "${by}"`;
    if (type === "pending.dropped") what = `question "${pendingId}" was closed by "${by}"`;
  }
  return refused("unsupported-transition", "/pendingId", what);
}

/** The answer about a grant. A rejected start ends its attempt and blocks the item in the same write. */
function answerGrant<N extends string>(
  state: WorkflowState<N>,
  grant: AuthorizationRecord,
  { decision, by, actor, note, expiresAt }: PersonAnswer,
  { options, now, sha256 }: UseInput<N>,
): Answered<N> {
  const { grantId } = grant;
  const { attemptId, itemId } = grant.attempt;
  const read = readRecord(state);
  if (!read.ok) return { answer: read };
  const attempts = read.value?.attempts ?? {};
  const attempt = Object.hasOwn(attempts, attemptId) ? attempts[attemptId] : undefined;
  if (!attempt)
    return {
      answer: refused("unknown-attempt", "/pendingId", `no attempt "${attemptId}" is stored`),
    };
  if (attempt.cancel && decision === "approve")
    return { answer: refused("grant-denied", "/attempt/cancel", "the attempt is to stop") };
  const setup = setupOf(options, now);
  const current = currentOf(state, setup, attempt, now, sha256);
  if (!current.ok) return { answer: { ok: false, refusals: current.rejections } };
  const issued = issueAuthorization(
    state,
    setup,
    {
      grantId,
      decision,
      by,
      ...(actor === undefined ? {} : { actor }),
      note,
      ...(expiresAt === undefined ? {} : { expiresAt }),
      workers: workersOfItem(read.value!, itemId),
    },
    current.value,
  );
  if (!issued.ok) return { answer: { ok: false, refusals: issued.rejections } };
  const answer = { ok: true as const, value: { grantId } };
  // a rejected effect does not stop the run that asked for it
  if (decision === "approve" || attempt.startGrant !== grantId)
    return { state: issued.value, answer };
  const why = `was not allowed to start: "${by}" rejected it`;
  const end = { outcome: "denied" as const, why, ask: false };
  const ended = endUnstarted(issued.value, attemptId, undefined, end, now);
  return ended.answer.ok ? { state: ended.state!, answer } : { answer: ended.answer };
}

const stale = (message: string) => ({
  answer: refused("unsupported-transition", "/pendingId", message),
});

const NOT_AGAIN = refused(
  "unsupported-transition",
  "/again",
  "the question is not about a run that a guarded gate refused",
);

/** The answer to every other question, by the one function of the engine that takes it. */
function answerEntry<N extends string>(
  state: WorkflowState<N>,
  entry: PendingHuman,
  { decision, by, note, again }: PersonAnswer,
  { options, now }: UseInput<N>,
): Answered<N> {
  const { id, item: itemId, kind } = entry;
  const read = readRecord(state);
  if (!read.ok) return { answer: read };
  const item =
    itemId !== undefined && Object.hasOwn(state.items, itemId) ? state.items[itemId] : undefined;
  if (itemId !== undefined && !item) return stale(`there is no item "${itemId}"`);
  // an item that went on without the answer stays where it is, and the answer only closes the question
  const about = item !== undefined && waitsSince(state, item, id);
  if (item && !about && kind === "gate" && decision === "approve")
    return stale(`"${itemId}" went on without it; reject closes the question`);
  const attempts = Object.values(read.value?.attempts ?? {});
  const attempt = attempts.find((a) => a.pending === id);
  if (kind === "gate" && by !== "human")
    return { answer: refused("engine-refused", "/by", 'a gate takes the word of "human"') };
  const ofRun = kind === "gate" && item && about ? attempt : undefined;
  if (again && !ofRun) return { answer: NOT_AGAIN };
  // the engine refuses it too, without the reason of the blocker
  if (item && about && kind === "gate" && decision === "approve" && !again) {
    const held = blockerProblems(item);
    if (held.length) return { answer: { ok: false, refusals: held } };
  }
  const { methodology } = setupOf(options, now);
  if (ofRun && decision === "approve") {
    const word = { id, by, note };
    const open = attempts.find((a) => a.ref.itemId === ofRun.ref.itemId && a.outcome === undefined);
    if (again && open)
      return stale(`attempt "${open.ref.attemptId}" of "${itemId}" has not ended; answer then`);
    const change = again ? undefined : changedSince(state, ofRun.ref.itemId, id);
    if (change)
      return stale(
        `"${itemId}" is not what the question showed (${change}); plan the job for a new question, approve with "again", or reject`,
      );
    const said = again
      ? workAgain(state, methodology, ofRun.ref.itemId, word, now)
      : approveAtGate(state, methodology, ofRun, word, now);
    return { state: settleAnswers(said, now), answer: { ok: true, value: {} } };
  }
  // stores the answer about an ended attempt, and its rejection raises the blocker if it is the last one
  let s = settleAnswers(decide(state, id, decision, by, note, now, methodology), now);
  if (item && about && kind !== "gate" && decision === "reject" && !attempt) {
    const reason = note.trim() || `question "${id}" was rejected without a reason`;
    s = raiseBlocker(s, item.id, reason, by, "system", now);
  }
  return { state: s, answer: { ok: true, value: {} } };
}

/** What the word of a person does to the state. Every refusal leaves it as it is. */
export function decideAnswer<N extends string>(
  state: WorkflowState<N>,
  answer: PersonAnswer,
  input: UseInput<N>,
): Answered<N> {
  if (instantAfter(input.now, 0) === undefined)
    return { answer: refused("invalid-shape", "/now", "the clock gave no UTC instant") };
  const wrong = guardProblems(state, input.options);
  if (wrong.length) return { answer: { ok: false, refusals: wrong } };
  const read = readAnswer(answer);
  if (!read.ok) return { answer: read };
  const { pendingId } = read.value;
  const grants = authorizationsOf(state);
  if (!grants.ok) return { answer: { ok: false, refusals: grants.rejections } };
  const grant = grants.value.find((r) => r.pendingId === pendingId);
  const entry = state.pending.find((p) => p.id === pendingId);
  const problems = personProblems(state, read.value, grant?.attempt.itemId ?? entry?.item);
  if (problems.length) return { answer: { ok: false, refusals: problems } };
  if (!entry) return { answer: gone(state, pendingId) };
  if (grant && read.value.again) return { answer: NOT_AGAIN };
  try {
    return grant
      ? answerGrant(state, grant, read.value, input)
      : answerEntry(state, entry, read.value, input);
  } catch (error) {
    if (errorCode(error) === undefined) throw error;
    return { answer: refused("engine-refused", "/decision", (error as Error).message) };
  }
}

/** Stores the word of a person. The host vouches for the name (section 13). */
export function answerPending<N extends string>(
  ports: HostPorts<N>,
  options: IntegratedOptions<N>,
  answer: PersonAnswer,
): Promise<Answer<{ grantId?: ContractId }>> {
  const { store, clock, digest } = ports;
  return updateState(store, (state) =>
    decideAnswer(state, answer, {
      options,
      now: clock.now(),
      sha256: (text) => digest.sha256(text),
    }),
  );
}
