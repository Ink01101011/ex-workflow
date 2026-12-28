// ADLC D1 (ex-workflow #63, docs/adlc/specs/D1-spec.md sections 6 and 7): `withProfiles`, a wrapper
// that asks every item for the practices of its own plan: before the start, at a guarded gate and at
// a decision. It only adds: what the wrapped methodology refuses stays refused.
import type { Rejection } from "../common/adlc/types.ts";
import { fail, failInput } from "../core/errors.ts";
import type {
  Action,
  Ceremony,
  GateEscalation,
  Handoff,
  Methodology,
  Violation,
  WorkItem,
  WorkflowState,
} from "../core/types.ts";
import { violation } from "../core/violation.ts";
import { withGroundingHooks } from "./policies.ts";
import { profileBinding, type ProfileBinding } from "./profile-binding.ts";
import { decidedGates, decisionViolations, guards, levelAt, standingOf } from "./profile-gate.ts";
import { planOf } from "./profile-plan.ts";
import { gateLevel, gateRows, itemViolations, planLines, startLevel } from "./profile-rows.ts";
import { keepPlaces, missingPlaces, PLAN_POLICY, planStages } from "./profile-stages.ts";
import { always, itemOf } from "./untrusted-passes.ts";

const RULE = "profiles";
/** The verdicts that do not ask to pass a gate; every other one is judged. */
const STAYS: readonly unknown[] = ["rework", "blocked", "escalate", "partial"];

const noPlan = (item: WorkItem, problems: readonly Rejection[]): Violation[] =>
  problems.map((r) =>
    violation(
      RULE,
      `the plan of "${item.id}" does not hold: ${r.path} ${r.message}`,
      "record a plan for the item as it is now, with profiles the binding has",
      item.id,
    ),
  );

/** `methodology` with the ceremonies that would lose a place in the stages or go around one. */
function guardedCeremonies<C, N extends string>(
  methodology: Methodology<C, N>,
): Record<string, Ceremony<N>> {
  const out: Record<string, Ceremony<N>> = {};
  for (const [name, run] of Object.entries(methodology.ceremonies))
    out[name] = (state, input) => {
      if ((methodology.name as string) === "experimentation" && name === "start")
        fail(
          "rule-violation",
          "the ceremony start would begin a candidate without its plan and end it without its gate",
          "start the candidate with next() and end it with complete()",
          { rule: RULE },
        );
      const done = run(state, input);
      return { ...done, state: keepPlaces(state, done.state) };
    };
  return out;
}

/**
 * `methodology` with the practices of `binding`. An item needs a plan (`recordPlan`) to start and to
 * pass a guarded gate, and the plan must still be the one its profiles and the item give. The
 * unwrapped methodology is not guarded; `profilePasses` finds what went that way.
 */
export function withProfiles<C, N extends string>(
  methodology: Methodology<C, N>,
  binding: ProfileBinding,
): Methodology<C, N> {
  const b = profileBinding(binding);
  if (methodology.rules.some((r) => r.id === RULE))
    failInput(
      "withProfiles: this methodology has profiles already",
      "wrap it once, with one binding that has every profile",
    );
  const inner = withGroundingHooks(methodology);
  const guardFor = guards(methodology, b);
  const closed = guardFor({ problems: [] });
  const gateIn = (state: WorkflowState<N>, stage: string) => {
    const id = b.gates.find((g) => g.stage === stage)?.id;
    return state.stages.find((s) => s.id === stage && s.gate?.id === id)?.gate;
  };
  /** The policy of the guard alone, without the rules of the methodology. */
  const judge = (guard: Methodology<C, N>, state: WorkflowState<N>, action: Action) =>
    guard.rules.at(-1)!.check(state, action);

  function check(state: WorkflowState<N>, action: Action): Violation[] {
    if (action.type !== "init" && action.type !== "item.complete") return [];
    const missing = missingPlaces(state, b, RULE);
    if (missing.length) return missing;
    const { handoff } = (action.payload ?? {}) as { handoff?: Handoff };
    if (STAYS.includes(handoff?.verdict)) return [];
    const item = itemOf(state, handoff?.item);
    const gate = item && item.type !== "question" ? gateIn(state, item.stage) : undefined;
    // it knows an item that was made a question, and lets go what is at no guarded gate
    if (!item || !gate) return judge(closed, state, action);
    const standing = standingOf(state, item, b);
    if (!standing.plan) return noPlan(item, standing.problems);
    const guard = guardFor(standing);
    const level = levelAt(guard, state, item, gate);
    return [
      ...itemViolations(state, item, standing.plan, level, "gate"),
      ...judge(guard, state, action),
    ];
  }

  return {
    ...inner,
    ceremonies: guardedCeremonies(methodology),
    rules: [...methodology.rules, { id: RULE, severity: "error", check }],
    defaultStages(config) {
      return planStages(methodology.defaultStages(config), config, b);
    },
    candidates(state) {
      const [missing] = missingPlaces(state, b, RULE);
      if (missing) failInput(`withProfiles: ${missing.message}`, missing.fix);
      return methodology.candidates(state);
    },
    invariants(state, item) {
      const lines = methodology.invariants(state, item);
      const stored = planOf(state, item.id);
      return stored.ok && stored.value ? [...lines, ...planLines(stored.value.plan)] : lines;
    },
    customPolicy(state, item, policy) {
      if (policy.id !== PLAN_POLICY) return inner.customPolicy!(state, item, policy);
      if (always(state, item, "question")) return [];
      const { plan, problems } = standingOf(state, item, b);
      return plan
        ? itemViolations(state, item, plan, startLevel(state, item), "start")
        : noPlan(item, problems);
    },
    escalateGate(state, item, gate) {
      if (!b.gates.some((g) => g.id === gate.id))
        return methodology.escalateGate?.(state, item, gate);
      const standing = standingOf(state, item, b);
      const x = guardFor(standing).escalateGate!(state, item, gate)!;
      const { plan } = standing;
      const rows = plan
        ? gateRows(plan, gateLevel(x.reason))
        : { requires: ["human" as const], evidence: [] };
      return {
        requires: [...x.requires, ...rows.requires],
        evidence: [...x.evidence, ...rows.evidence],
        reason: { ...x.reason, "profile-plan": plan ? plan.profiles.join(", ") : null },
      } satisfies GateEscalation;
    },
    afterComplete(state, itemId, now) {
      const item = itemOf(state, itemId);
      const guard = item ? guardFor(standingOf(state, item, b)) : closed;
      return guard.afterComplete!(state, itemId, now);
    },
    afterDecide(state, entry, decision, by, note, now) {
      const item = itemOf(state, entry.item);
      if (decision !== "approve" || (item && always(state, item, "question")))
        return methodology.afterDecide
          ? methodology.afterDecide(state, entry, decision, by, note, now)
          : state;
      const standing: ReturnType<typeof standingOf> = item
        ? standingOf(state, item, b)
        : { problems: [] };
      const guard = guardFor(standing);
      const gates = item ? decidedGates(state, item.id, b) : [];
      if (item && gates.length) {
        const { plan } = standing;
        const found = plan
          ? gates.flatMap((id) => {
              const gate = { id, requires: [], evidence: [], onFail: { action: "block" as const } };
              const level = levelAt(guard, state, item, gate);
              return decisionViolations(state, item, plan, id, level, by);
            })
          : noPlan(item, standing.problems!);
        if (found.length)
          fail(
            "gate-unmet",
            found.map((v) => v.message).join("; "),
            found.map((v) => v.fix).join("; "),
            { items: [item.id], rule: RULE },
          );
      }
      return guard.afterDecide!(state, entry, decision, by, note, now);
    },
  };
}
