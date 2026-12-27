// ADLC C3 (ex-workflow #62, docs/adlc/specs/C3-spec.md section 3, step E, and section 6): the grants of
// an attempt while it lives, and the one write that permits a privileged effect (D15). The effect may
// start only after that write is saved.
import { accountingKey } from "../common/adlc/ledger.ts";
import { plainCopy } from "../common/adlc/evidence-book.ts";
import type {
  AuthorizationRequest,
  ContractId,
  Rejection,
  Timestamp,
} from "../common/adlc/types.ts";
import type { WorkflowState } from "../core/types.ts";
import {
  authorizationsOf,
  type AuthorizationSetup,
  type Current,
} from "../interface/authorization-current.ts";
import {
  consumeAuthorization,
  requestAuthorization,
  supersedeStale,
  type SupersededGrant,
} from "../interface/authorization.ts";
import { attemptsOf, noteRefused } from "./attempts.ts";
import { currentOf, setupOf, workersOfItem } from "./current.ts";
import type { IntegratedOptions, UseInput } from "./options.ts";
import { boundPorts } from "./limits.ts";
import type { CapabilityFacts, DigestPort, HostPorts } from "./ports.ts";
import {
  readRecord,
  refused,
  writeRecord,
  type Answer,
  type Attempt,
  type Decision,
  type IntegratedRecord,
  type Refusal,
} from "./record.ts";
import { updateState } from "./update.ts";

/** Built by the host from the real call, never from the agent's text (C5 section 5). */
export interface EffectRequest {
  grantId: ContractId;
  request: AuthorizationRequest;
  effectKey: string;
  fence: number;
}
export interface EffectPermit {
  grantId: ContractId;
  effectKey: string;
  expiresAt: Timestamp;
  /** `advisory`: nothing but the good will of the host keeps the effect behind this permit */
  lane: Attempt["lane"];
}
export interface AskedEffect {
  grantId: ContractId;
  pending: string;
  lane: Attempt["lane"];
}
/** `facts`: what the host says of itself now */
export type EffectInput<N extends string> = UseInput<N> & { facts: CapabilityFacts };
interface Clocked {
  now: Timestamp;
  sha256: DigestPort["sha256"];
}

const MAX_KEY = 512;
const LEASE_MS = 120_000;
/** The reason that `supersedeStale` writes for a grant with which nothing is wrong but its time. */
/** Why a grant was closed that nobody took back and that still fitted. */
export const RAN_OUT = "no longer current: /expiresAt";

const from = (rejections: Rejection[]) => ({ ok: false as const, refusals: rejections });
const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const attemptIn = (record: IntegratedRecord | undefined, id: unknown): Attempt | undefined =>
  record && typeof id === "string" && Object.hasOwn(record.attempts, id)
    ? record.attempts[id]
    : undefined;
const put = (record: IntegratedRecord, attempt: Attempt): IntegratedRecord => ({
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

/** Why a grant means nothing for this attempt: the host does not ask before each effect. */
function laneProblems(
  attempt: Attempt,
  facts: CapabilityFacts,
  { advisory }: { advisory?: boolean },
): Refusal[] {
  if (advisory === true) return [];
  if (facts?.grants !== "enforced")
    return refused("unsupported-host", "/facts/grants", "the host does not enforce grants")
      .refusals;
  if (attempt.lane === "enforced") return [];
  const message = "the attempt was launched on a host that did not enforce grants";
  return refused("unsupported-host", "/attempt/lane", message).refusals;
}
const laneNow = (attempt: Attempt, facts: CapabilityFacts): Attempt["lane"] =>
  facts?.grants === "enforced" ? attempt.lane : "advisory";

/** The request as a checked copy. What it says is compared later; here it only has to be data. */
function readRequest(given: unknown): Answer<EffectRequest> {
  const copy = plainCopy(given);
  const v = copy.ok ? copy.value : undefined;
  if (!isObject(v)) return refused("invalid-shape", "/", "the effect request is not plain data");
  const out: Refusal[] = [];
  const bad = (path: string, message: string) => out.push({ code: "invalid-shape", path, message });
  const { grantId, request, effectKey, fence } = v;
  if (typeof grantId !== "string" || !grantId) bad("/grantId", "no grant is named");
  // a record with the key "__proto__" could not be read again
  if (
    typeof effectKey !== "string" ||
    !effectKey ||
    effectKey.length > MAX_KEY ||
    effectKey === "__proto__"
  )
    bad("/effectKey", `the effect key is not a text of 1 to ${MAX_KEY} characters`);
  if (!Number.isSafeInteger(fence)) bad("/fence", "the fence is not a whole number");
  if (!isObject(request) || !isObject(request.attempt))
    bad("/request/attempt", "the request names no attempt");
  if (out.length) return { ok: false, refusals: out };
  return { ok: true, value: v as unknown as EffectRequest };
}

/**
 * One permit for one effect key: the grant is consumed and the key stored in one write. A denied use is
 * noted; a wrong fence is not, for the host may just not know of a takeover yet.
 */
export function decideEffect<N extends string>(
  state: WorkflowState<N>,
  request: EffectRequest,
  { options, now, sha256, facts }: EffectInput<N>,
): Decision<EffectPermit, N> {
  const given = readRequest(request);
  if (!given.ok) return { answer: given };
  const { grantId, effectKey, fence, request: use } = given.value;
  const read = readRecord(state);
  if (!read.ok) return { answer: read };
  const attempt = attemptIn(read.value, use.attempt.attemptId);
  if (!attempt)
    return {
      answer: refused("unknown-attempt", "/request/attempt/attemptId", "no such attempt is stored"),
    };
  const { attemptId, itemId } = attempt.ref;
  const deny = (refusals: Refusal[]): Decision<EffectPermit, N> => {
    const codes = refusals.map((r) => r.code);
    const s = noteRefused(state, attemptId, { type: "authorization.denied", codes }, now);
    return { ...(s === state ? {} : { state: s }), answer: { ok: false, refusals } };
  };
  if (attempt.state !== "running")
    return deny(
      refused("grant-denied", "/attempt/state", `the attempt is ${attempt.state}, not running`)
        .refusals,
    );
  if (attempt.lease!.token !== fence)
    return { answer: refused("stale-lease", "/fence", "the fence is not the one of the lease") };
  if (attempt.cancel)
    return deny(refused("grant-denied", "/attempt/cancel", "the attempt is to stop").refusals);
  if (attempt.effects && Object.hasOwn(attempt.effects, effectKey))
    return deny(
      refused("effect-replayed", "/effectKey", "this effect was permitted before").refusals,
    );
  const lane = laneProblems(attempt, facts, options);
  if (lane.length) return deny(lane);
  const setup = setupOf(options, now);
  const current = currentOf(state, setup, attempt, now, sha256);
  if (!current.ok) return deny(current.rejections);
  const used = consumeAuthorization(
    state,
    setup,
    { grantId, request: use, purpose: "effect", workers: workersOfItem(read.value!, itemId) },
    current.value,
  );
  if (!used.ok) return deny(used.rejections);
  const effects = { ...attempt.effects, [effectKey]: { grantId, at: now } };
  return {
    state: writeRecord(used.value.state, put(read.value!, { ...attempt, effects })),
    answer: {
      ok: true,
      value: {
        grantId,
        effectKey,
        expiresAt: used.value.grant.expiresAt,
        lane: laneNow(attempt, facts),
      },
    },
  };
}

function decideRequest<N extends string>(
  state: WorkflowState<N>,
  given: unknown,
  { options, now, sha256, facts }: EffectInput<N>,
): Decision<AskedEffect, N> {
  const copy = plainCopy(given);
  const ask = copy.ok && isObject(copy.value) ? copy.value : {};
  const read = readRecord(state);
  if (!read.ok) return { answer: read };
  const known = attemptIn(read.value, ask.attemptId);
  if (!known)
    return { answer: refused("unknown-attempt", "/attemptId", "no such attempt is stored") };
  if (known.state !== "running")
    return {
      answer: refused(
        "grant-denied",
        "/attempt/state",
        `the attempt is ${known.state}, not running`,
      ),
    };
  // its item waits at a gate, or has gone on into a run that is not this attempt's
  if (known.purpose !== "work")
    return {
      answer: refused("grant-denied", "/attempt/purpose", "a verify attempt gets no grant"),
    };
  const refusals = laneProblems(known, facts, options);
  if (refusals.length) return { answer: { ok: false, refusals } };
  const lane = laneNow(known, facts);
  const setup = setupOf(options, now);
  const s = closeStale(state, setup, known.ref.itemId, { now, sha256 });
  const after = readRecord(s);
  const attempt = after.ok ? attemptIn(after.value, known.ref.attemptId)! : known;
  const write = s === state ? {} : { state: s };
  if (attempt.cancel)
    return {
      ...write,
      answer: refused("grant-denied", "/attempt/cancel", "the attempt is to stop"),
    };
  const { action, resource, by } = ask as { action: string; resource: string; by: string };
  const book = authorizationsOf(s, known.ref.itemId);
  // asked again, or a save whose answer was lost: a new request would end the grant that is there
  const same =
    book.ok &&
    book.value.find(
      (r) =>
        r.attempt.attemptId === known.ref.attemptId &&
        r.action === action &&
        r.resource === resource &&
        (r.status === "issued" ||
          (r.status === "requested" && s.pending.some((p) => p.id === r.pendingId))),
    );
  if (same)
    return {
      ...write,
      answer: { ok: true, value: { grantId: same.grantId, pending: same.pendingId, lane } },
    };
  const asked = askGrant(s, setup, attempt, { action, resource, by }, { now, sha256 });
  if (!asked.ok) return { ...write, answer: asked };
  const { state: next, grantId, pending } = asked.value;
  return { state: next, answer: { ok: true, value: { grantId, pending, lane } } };
}

/** The facts are read for each use, before the state: a host may lose what it could do at the launch. */
async function withFacts<N extends string, T>(
  ports: HostPorts<N>,
  { leaseMs = LEASE_MS }: IntegratedOptions<N>,
  use: (facts: CapabilityFacts) => Promise<Answer<T>>,
): Promise<Answer<T>> {
  let facts: CapabilityFacts;
  try {
    facts = await boundPorts(ports, leaseMs / 3).ports.facts();
  } catch (error) {
    return refused("unsupported-host", "/facts", `the host gave no facts: ${String(error)}`);
  }
  return use(facts);
}

/** Asks a person or a role for an effect grant for a running attempt; the run goes on meanwhile. */
export function requestEffect<N extends string>(
  ports: HostPorts<N>,
  options: IntegratedOptions<N>,
  ask: { attemptId: ContractId; action: string; resource: string; by: string },
): Promise<Answer<AskedEffect>> {
  const { store, clock, digest } = ports;
  const sha256 = (text: string) => digest.sha256(text);
  return withFacts(ports, options, (facts) =>
    updateState(store, (state) =>
      decideRequest(state, ask, { options, now: clock.now(), sha256, facts }),
    ),
  );
}

/**
 * The host asks this immediately before a privileged effect. Only an accepted answer permits it: a
 * refusal, an error or a timeout means that it must not start.
 */
export function authorizeEffect<N extends string>(
  ports: HostPorts<N>,
  options: IntegratedOptions<N>,
  request: EffectRequest,
): Promise<Answer<EffectPermit>> {
  const { store, clock, digest } = ports;
  const sha256 = (text: string) => digest.sha256(text);
  return withFacts(ports, options, (facts) =>
    updateState(store, (state) =>
      decideEffect(state, request, { options, now: clock.now(), sha256, facts }),
    ),
  );
}
