// ADLC D1 (ex-workflow #63, docs/adlc/specs/D1-spec.md sections 5 and 8): `recordPlan` of the entry.
import type { Checked, Timestamp } from "../common/adlc/types.ts";
import type { ResolvedPlan } from "../common/profiles/types.ts";
import type { WorkflowState } from "../core/types.ts";
import { planFits, profileBinding, type ProfileBinding } from "../interface/profile-binding.ts";
import { recordPlan as record, type PlanInput } from "../interface/profile-plan.ts";

/**
 * Resolves the plan of an item from the active profiles of the binding and stores it. A plan that this
 * site cannot ask for is refused here, before any work starts. The same plan again changes nothing.
 */
export function recordPlan<N extends string>(
  state: WorkflowState<N>,
  input: PlanInput,
  binding: ProfileBinding,
  now: Timestamp,
): Checked<{ state: WorkflowState<N>; plan: ResolvedPlan }> {
  const b = profileBinding(binding);
  return record(state, input, b, planFits(b, state), now);
}
