// ADLC C3 (ex-workflow #62, docs/adlc/specs/C3-spec.md sections 6 and 12): the one place that prepares
// the calls of #61. Everything comes from the state, the stored attempt and the operator's options;
// nothing is taken from an agent's text. Experimental.
import { accept, refuse, rejection } from "../common/adlc/checked.ts";
import { accountingKey } from "../common/adlc/ledger.ts";
import type {
  AttemptIdentity,
  Checked,
  DispatchEnvelope,
  Timestamp,
} from "../common/adlc/types.ts";
import { CONTRACT_VERSION } from "../common/adlc/version.ts";
import { synthesizeBrief } from "../core/brief.ts";
import type { Methodology, WorkItem, WorkflowState } from "../core/types.ts";
import {
  currentTexts,
  type AuthorizationSetup,
  type Current,
} from "../interface/authorization-current.ts";
import { sameData } from "../interface/config-events.ts";
import { driveFacts, experimentationFacts } from "./facts.ts";
import { guardOf } from "./guard.ts";
import type { IntegratedOptions } from "./options.ts";
import type { DigestPort } from "./ports.ts";
import { attemptsOf } from "./attempts.ts";
import { readRecord, type Attempt, type IntegratedRecord } from "./record.ts";

type WorkerActor = Pick<AttemptIdentity, "actor" | "role">;
type Facts<N extends string> = AuthorizationSetup<N>["facts"];

const DIGEST = /^sha256:[0-9a-f]{64}$/;
/** Methodologies whose brief leaves relevant facts out: a caller must give at least these. */
const NEEDED: Record<string, <N extends string>(s: WorkflowState<N>, i: WorkItem) => object> = {
  drive: driveFacts,
  experimentation: experimentationFacts,
};

/** Refuses facts that lack one of the needed ones, or give another value than the state has. */
function required<N extends string>(methodology: string, given: Facts<N>): Facts<N> {
  const needed = Object.hasOwn(NEEDED, methodology) ? NEEDED[methodology] : undefined;
  // what is no function is refused by `currentTexts`
  if (!needed || typeof given !== "function") return given;
  return (state, item) => {
    const facts = given(state, item);
    for (const [key, value] of Object.entries(needed(state, item)))
      if (!sameData(facts?.[key], value))
        throw new Error(`facts of ${methodology} do not give "${key}" of the state`);
    return facts;
  };
}

/** The setup of every call of C5. The methodology is wrapped here, so nobody can forget it (D17). */
export function setupOf<N extends string>(
  options: IntegratedOptions<N>,
  now: Timestamp,
): AuthorizationSetup<N> {
  const plain: Methodology<unknown, N> = options.methodologyAt(now);
  const { factsChanged } = options;
  const guard = guardOf(options);
  const methodology = guard ? guard.wrap(plain) : plain;
  return {
    methodology,
    policy: guard ? guard.policy(options.policy) : options.policy,
    facts: required(methodology.name, options.facts),
    ...(factsChanged ? { factsChanged } : {}),
  };
}

/** What the gate of #61 names in its refusals, also inside a guard that has a rule of its own. */
const TRUSTED = "trusted-evidence";

/** The rules that only the guard has: by their names a refusal is known as one of a guarded gate. */
export function guardRules<N extends string>(
  options: IntegratedOptions<N>,
  now: Timestamp,
): string[] | undefined {
  const guard = guardOf(options);
  if (!guard) return undefined;
  const plain = options.methodologyAt(now);
  const added = guard.wrap(plain).rules.filter((r) => !plain.rules.includes(r));
  return [TRUSTED, ...added.map((r) => r.id)];
}

/** `Current` of the stored attempt: the texts of this state, hashed now. */
export function currentOf<N extends string>(
  state: WorkflowState<N>,
  setup: AuthorizationSetup<N>,
  attempt: Attempt,
  now: Timestamp,
  sha256: DigestPort["sha256"],
): Checked<Current> {
  const texts = currentTexts(state, setup, attempt?.ref?.itemId);
  if (!texts.ok) return texts;
  const pair = (text: string) => {
    try {
      const digest = sha256(text);
      return DIGEST.test(digest) ? { text, digest } : undefined;
    } catch {
      return undefined;
    }
  };
  const brief = pair(texts.value.brief);
  const profile = pair(texts.value.profile);
  if (!brief || !profile)
    return refuse([rejection("grant-denied", "/current", "the digest port gave no SHA-256")]);
  const { ref, state: attemptState, result, at } = attempt;
  return accept({
    attempt: { ref: { ...ref }, state: attemptState, ...(result ? { result } : {}), at },
    brief,
    profile,
    now,
  });
}

/** Every attempt of the item, also before a rework, crashed, refused or running. */
export function workersOfItem(record: IntegratedRecord, itemId: string): WorkerActor[] {
  return attemptsOf(record, itemId).map(({ actor, role }) => ({ actor, role }));
}

/**
 * The dispatch of a launched attempt, rebuilt: its stored facts, the reservation of its ledger line
 * and the brief of this state. Throws when one of them is not there: then there is no dispatch.
 */
export function envelopeOf<N extends string>(
  state: WorkflowState<N>,
  setup: AuthorizationSetup<N>,
  attempt: Attempt,
): DispatchEnvelope {
  const { ref, startedAt, deadlineAt } = attempt;
  const key = accountingKey(ref);
  const read = readRecord(state);
  const line = read.ok ? read.value?.ledger.lines[key] : undefined;
  const item = Object.hasOwn(state.items, ref.itemId) ? state.items[ref.itemId] : undefined;
  if (!item || !line || !startedAt || !deadlineAt)
    throw new Error(`attempt "${ref.attemptId}" has no item, no ledger line or was not launched`);
  return {
    contractVersion: CONTRACT_VERSION,
    kind: "dispatch",
    identity: { ...ref, role: attempt.role, actor: attempt.actor },
    revisions: {
      workflowRevision: attempt.workflowRevision,
      profileRevision: attempt.profileRevision,
      inputDigest: attempt.inputDigest,
    },
    brief: synthesizeBrief(state, setup.methodology, item),
    reservation: {
      key,
      tokens: line.reserved,
      wallclockMs: Date.parse(deadlineAt) - Date.parse(startedAt),
    },
    grants: [],
    issuedAt: startedAt,
    deadlineAt,
  };
}
