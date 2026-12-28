// ADLC C3 (ex-workflow #62, docs/adlc/specs/C3-spec.md section 3, step E, and section 6): the one write that
// permits a privileged effect (D15). The effect may start only after that write is saved.
import { plainCopy } from "../common/adlc/evidence-book.ts";
import type { AuthorizationRequest, ContractId, Timestamp } from "../common/adlc/types.ts";
import type { WorkflowState } from "../core/types.ts";
import { authorizationsOf } from "../interface/authorization-current.ts";
import { consumeAuthorization } from "../interface/authorization.ts";
import { noteRefused } from "./attempts.ts";
import { currentOf, setupOf, workersOfItem } from "./current.ts";
import { askGrant, attemptIn, closeStale, put } from "./grants.ts";
import { guardProblems } from "./guard.ts";
import type { UseInput } from "./options.ts";
import type { CapabilityFacts } from "./ports.ts";
import {
  readRecord,
  refused,
  writeRecord,
  type Answer,
  type Attempt,
  type Decision,
  type Refusal,
} from "./record.ts";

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

const MAX_KEY = 512;

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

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
  const wrong = guardProblems(state, options);
  if (wrong.length) return { answer: { ok: false, refusals: wrong } };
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

/** A new request for an effect grant, or the one that is open or issued already. */
export function decideRequest<N extends string>(
  state: WorkflowState<N>,
  given: unknown,
  { options, now, sha256, facts }: EffectInput<N>,
): Decision<AskedEffect, N> {
  const wrong = guardProblems(state, options);
  if (wrong.length) return { answer: { ok: false, refusals: wrong } };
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
