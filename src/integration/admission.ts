// ADLC C3 (ex-workflow #62, docs/adlc/specs/C3-spec.md section 5): what the planner is told about
// tokens that are held, what a new attempt reserves, and which host and actor may not take one.
import { readEvidenceBook } from "../common/adlc/evidence-book.ts";
import { accountingKey, ledgerTotals } from "../common/adlc/ledger.ts";
import type { AttemptRef, BudgetReservation } from "../common/adlc/types.ts";
import { negotiateContractVersion } from "../common/adlc/version.ts";
import { estimateTokens } from "../core/budget.ts";
import { getItem } from "../core/items/record.ts";
import type { Methodology, WorkflowState } from "../core/types.ts";
import { EVIDENCE_KEY } from "../interface/evidence-state.ts";
import { readExt } from "../interface/ext.ts";
import { attemptsOf } from "./attempts.ts";
import { guardOf } from "./guard.ts";
import type { IntegratedOptions } from "./options.ts";
import type { CapabilityFacts } from "./ports.ts";
import { refused, type IntegratedRecord, type Refusal } from "./record.ts";

const ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/** Tokens held for every attempt that has not ended: queued, running and verify attempts. */
export function heldTokens(record: IntegratedRecord | undefined): number {
  return record ? ledgerTotals(record.ledger).held : 0;
}

/**
 * The methodology with the held tokens taken off the budget. The larger number counts, not the sum:
 * a methodology that reserves by itself counts the same runs.
 */
export function withHeldTokens<N extends string>(
  methodology: Methodology<unknown, N>,
  held: number,
): Methodology<unknown, N> {
  return {
    ...methodology,
    plannerOptions(state) {
      const options = methodology.plannerOptions(state);
      return { ...options, reservedTokens: Math.max(options.reservedTokens ?? 0, held) };
    },
  };
}

/** The number the planner admits the item with, as whole tokens. */
export function reservationFor<N extends string>(
  state: WorkflowState<N>,
  methodology: Methodology<unknown, N>,
  itemId: string,
  ref: AttemptRef,
  attemptMs: number,
): BudgetReservation {
  const item = getItem(state, itemId);
  const options = methodology.plannerOptions(state);
  const tokens =
    options.tokensOf?.(item) ??
    estimateTokens(state, item.weight, options.fallbackTokensPerWeight, options.estimateMode);
  // the planner counts an estimate below 0 as 0
  return {
    key: accountingKey(ref),
    tokens: Math.max(0, Math.ceil(tokens)),
    wallclockMs: attemptMs,
  };
}

/** What the host must be able to do before anything is launched on it (section 1, "Required facts"). */
export function hostProblems<N extends string>(
  facts: CapabilityFacts | undefined,
  options: IntegratedOptions<N>,
): Refusal[] {
  const out: Refusal[] = [];
  const bad = (path: string, message: string) =>
    out.push({ code: "unsupported-host", path, message });
  if (!facts) {
    bad("/facts", "the host gave no facts");
    return out;
  }
  for (const key of ["idempotentStart", "fencing", "durableReceipts"] as const)
    if (facts[key] !== true) bad(`/facts/${key}`, `the host does not have ${key}`);
  if (typeof facts.tableId !== "string" || !ID.test(facts.tableId))
    bad("/facts/tableId", "the host names no table of keys");
  const version = negotiateContractVersion(facts.contractVersions);
  // a guard may name more actions than the operator
  const policy = guardOf(options)?.policy(options.policy) ?? options.policy;
  if (!version.ok) bad("/facts/contractVersions", version.rejections[0]!.message);
  if (
    Object.keys(policy?.actions ?? {}).length &&
    facts.grants !== "enforced" &&
    options.advisory !== true
  )
    bad("/facts/grants", "the policy names actions, and the host does not enforce grants");
  return out;
}

/**
 * An actor with the name of a person, of the engine or of a role; or one who did other work on the
 * item in an attempt that the evidence book does not hold: C5 computes who is independent from that
 * book and could not see it.
 */
export function actorProblem(
  state: WorkflowState<string>,
  record: IntegratedRecord,
  itemId: string,
  worker: { actor: string; role: string },
): Refusal[] {
  const { actor } = worker;
  // the worker would be asked about its own run, or nobody could answer (C5 keeps persons and workers apart)
  if (actor === "human" || actor === "system" || Object.hasOwn(state.roles, actor))
    return refused("actor-conflict", "/actor", `"${actor}" is no name of an actor`).refusals;
  const others = attemptsOf(record, itemId).filter(
    (a) =>
      a.actor === worker.actor && a.role !== worker.role && a.startedAt !== undefined && !a.sealed,
  );
  const book = readEvidenceBook(readExt(state, EVIDENCE_KEY), state.events);
  if (!book.ok) return book.rejections;
  const entry = Object.hasOwn(book.value.items, itemId) ? book.value.items[itemId] : undefined;
  const unseen = others.find((a) => !entry?.reports.some((r) => r.id === accountingKey(a.ref)));
  if (!unseen) return [];
  const message = `"${worker.actor}" worked on "${itemId}" as ${unseen.role} in attempt "${unseen.ref.attemptId}", which gave no accepted report`;
  return refused("actor-conflict", "/actor", message).refusals;
}
