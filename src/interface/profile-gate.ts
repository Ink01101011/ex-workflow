// ADLC D1 (ex-workflow #63, docs/adlc/specs/D1-spec.md section 6): the guard of one item, which is
// `withTrustedEvidence` with the settings of its plan, and what a plan adds to a decision.
import type { Rejection } from "../common/adlc/types.ts";
import type { ResolvedPlan } from "../common/profiles/types.ts";
import type { RiskLevel } from "../common/risk/escalation.ts";
import { checkGate } from "../core/gates.ts";
import type { Gate, Methodology, Violation, WorkItem, WorkflowState } from "../core/types.ts";
import { violation } from "../core/violation.ts";
import { planFits, type ProfileBinding } from "./profile-binding.ts";
import { planOf, planProblems } from "./profile-plan.ts";
import { gateLevel, gateRows, itemViolations } from "./profile-rows.ts";
import { closedSettings, evidenceSettings } from "./profile-settings.ts";
import { withTrustedEvidence } from "./trusted-evidence.ts";
import { payloadOf } from "./untrusted-passes.ts";

type State = WorkflowState<string>;

/** The plan of an item when it still holds, else why not. */
export type Standing =
  | { plan: ResolvedPlan; problems?: undefined }
  | { plan?: undefined; problems: Rejection[] };

export function standingOf(state: State, item: WorkItem, binding: ProfileBinding): Standing {
  const problems = planProblems(state, item, binding);
  const stored = planOf(state, item.id);
  if (problems.length || !stored.ok || !stored.value) return { problems };
  const { plan } = stored.value;
  const misfits = planFits(binding, state)(plan);
  return misfits.length ? { problems: misfits } : { plan };
}

/** The guard for a standing; without a plan it is one that opens for nobody. */
export function guards<C, N extends string>(
  methodology: Methodology<C, N>,
  binding: ProfileBinding,
): (standing: Standing) => Methodology<C, N> {
  const closed = withTrustedEvidence(methodology, closedSettings(binding));
  const built = new Map<string, Methodology<C, N>>();
  return ({ plan }) => {
    if (!plan) return closed;
    const settings = evidenceSettings(plan, binding);
    // the lists of a plan are sorted and the keys are written in one order
    const key = JSON.stringify(settings);
    let guard = built.get(key);
    if (!guard) built.set(key, (guard = withTrustedEvidence(methodology, settings)));
    return guard;
  };
}

export function levelAt<C, N extends string>(
  guard: Methodology<C, N>,
  state: WorkflowState<N>,
  item: WorkItem,
  gate: Gate,
): RiskLevel {
  return gateLevel(guard.escalateGate!(state, item, gate)!.reason);
}

/**
 * The guarded gates an approval lets the item pass: the one core recorded, and the one of the stage
 * the item left, because a question may name any gate. The guard knows more ways and refuses those.
 */
export function decidedGates(state: State, itemId: string, binding: ProfileBinding): string[] {
  const { events } = state;
  let i = events.length - 1;
  while (i >= 0 && events[i]!.type !== "pending.decided") i--;
  const after = events.slice(i + 1);
  const move = after.find((e) => e.type === "item.transition" && payloadOf(e).id === itemId);
  const left = (payloadOf(move).from as { stage?: unknown } | undefined)?.stage;
  const pass = after.find((e) => e.type === "gate.passed" && payloadOf(e).item === itemId);
  return binding.gates
    .filter((g) => g.stage === left || g.id === payloadOf(pass).gate)
    .map((g) => g.id);
}

/**
 * What the plan still asks of an approval. A question raised by hand carries no escalation, and the
 * level may have risen since it was asked, so the rows are asked again here.
 */
export function decisionViolations(
  state: State,
  item: WorkItem,
  plan: ResolvedPlan,
  gate: string,
  level: RiskLevel,
  by: string,
): Violation[] {
  const { requires, evidence } = gateRows(plan, level);
  const asked: Gate = {
    id: gate,
    // a person may stand for every role, as in decide()
    requires: by === "human" ? [] : requires,
    evidence,
    onFail: { action: "block" },
  };
  const res = checkGate(state, item, asked, by);
  const why: Violation[] =
    res.outcome === "fail"
      ? res.violations
      : res.outcome === "human"
        ? [
            violation(
              "gate:human",
              `"${by}" may not approve gate "${gate}" on "${item.id}"`,
              "let a person decide",
              item.id,
            ),
          ]
        : [];
  return [...itemViolations(state, item, plan, level, "gate"), ...why];
}
