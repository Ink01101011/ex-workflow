// ADLC D1 (ex-workflow #63, docs/adlc/specs/D1-spec.md section 2): the requirements of a plan that
// `withTrustedEvidence` does not know: acceptance, grounding, record and approval.
import { contextGroundedViolations } from "../common/context/policy.ts";
import { LEVELS } from "../common/profiles/practices.ts";
import type { ResolvedPlan } from "../common/profiles/types.ts";
import { activeAt, planView } from "../common/profiles/view.ts";
import { isRiskData, riskEscalation, type RiskLevel } from "../common/risk/escalation.ts";
import { evaluatePolicies } from "../core/policies.ts";
import type {
  Gate,
  GateEscalation,
  GateRequirement,
  Violation,
  WorkItem,
  WorkflowState,
} from "../core/types.ts";

type State = WorkflowState<string>;
const higher = (a: RiskLevel, b: RiskLevel): RiskLevel =>
  LEVELS.indexOf(a) >= LEVELS.indexOf(b) ? a : b;
const IRREVERSIBLE = "irreversible";

/**
 * The level before the start, where there is no artifact yet: `critical` without an independent
 * assessment. As at the gate, a higher level or a danger counts whoever names it.
 */
export function startLevel(state: State, item: WorkItem): RiskLevel {
  const gate: Gate = { id: "start", requires: [], evidence: [], onFail: { action: "block" } };
  let level = riskEscalation(state, item, gate, { gates: ["start"] })!.reason.level as RiskLevel;
  for (const { kind, data } of item.evidence) {
    if (kind !== "risk-assessment" || !isRiskData(data)) continue;
    level = higher(level, data.level);
    if (data.factors.includes(IRREVERSIBLE)) level = higher(level, "high");
  }
  return level;
}

/** The level a gate found, from the reason `withTrustedEvidence` gives. */
export function gateLevel(reason: GateEscalation["reason"]): RiskLevel {
  const level = reason["trusted-level"] as RiskLevel;
  return reason["trusted-factor"] === null ? level : higher(level, "high");
}

/** Acceptance, and before the start also grounding, where the plan asks for them at this level. */
export function itemViolations(
  state: State,
  item: WorkItem,
  plan: ResolvedPlan,
  level: RiskLevel,
  at: "start" | "gate",
): Violation[] {
  const kinds = activeAt(plan, level).map((r) => r.practice.kind);
  return [
    ...(kinds.includes("acceptance")
      ? evaluatePolicies(state, item, [{ kind: "acceptance-written" }])
      : []),
    ...(at === "start" && kinds.includes("grounding")
      ? contextGroundedViolations(state, item)
      : []),
  ];
}

/** What the plan adds to the gate itself. */
export function gateRows(
  plan: ResolvedPlan,
  level: RiskLevel,
): Pick<GateEscalation, "requires" | "evidence"> {
  const requires: GateRequirement[] = [];
  const evidence: string[] = [];
  for (const { practice } of activeAt(plan, level))
    if (practice.kind === "approval") requires.push(practice.by);
    else if (practice.kind === "record") evidence.push(practice.evidence);
  return { requires, evidence };
}

/** The whole plan as lines for the worker: each requirement with the level that asks for it. */
export function planLines(plan: ResolvedPlan): string[] {
  const bare = { ...plan, requirements: [], guidance: [] };
  const head = planView(bare, "critical").slice(1);
  const only = (part: Partial<ResolvedPlan>) =>
    planView({ ...bare, ...part }, "critical").slice(head.length + 1);
  return [
    `Practices for class ${plan.class}`,
    ...head,
    ...plan.requirements.map(
      (r) => `${only({ requirements: [r] }).join("")}; from risk level ${r.practice.from}`,
    ),
    ...only({ guidance: plan.guidance }),
  ];
}
