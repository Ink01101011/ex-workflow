// ADLC D1 (ex-workflow #63, docs/adlc/specs/D1-spec.md section 6): the options of
// `withTrustedEvidence` that a plan stands for. A pass is confirmed by comparing them, so they do not
// depend on the risk level and one plan always gives the same ones.
import { SECURITY_REVIEW } from "../common/profiles/practices.ts";
import type { Guardrail, ResolvedPlan } from "../common/profiles/types.ts";
import type { ProfileBinding } from "./profile-binding.ts";
import type { TrustedEvidenceOptions } from "./trusted-evidence-options.ts";

type Row<K extends Guardrail["kind"]> = Extract<Guardrail, { kind: K }>;
export const rowsOf = <K extends Guardrail["kind"]>(plan: ResolvedPlan, kind: K): Row<K>[] =>
  plan.requirements.map((r) => r.practice).filter((p): p is Row<K> => p.kind === kind);

function site({ gates, trustedHosts }: ProfileBinding) {
  const integrated = gates.filter((g) => g.integrated).map((g) => g.id);
  return {
    gates: gates.map((g) => g.id),
    trustedHosts: [...trustedHosts],
    ...(integrated.length ? { integratedGates: integrated } : {}),
  };
}

/** `highRisk` is never set: its defaults are the floor (D5). */
export function evidenceSettings(
  plan: ResolvedPlan,
  binding: ProfileBinding,
): TrustedEvidenceOptions {
  const { harness } = binding;
  const reviews = rowsOf(plan, "review").map(({ evidence, from }) => ({ kind: evidence, from }));
  const main = reviews.find((r) => r.kind === SECURITY_REVIEW);
  const further = reviews.filter((r) => r !== main);
  return {
    ...site(binding),
    checks: rowsOf(plan, "check").map(({ evidence, from }) => ({
      kind: evidence,
      harness: Object.hasOwn(harness, evidence) ? [...harness[evidence]!] : [],
      from,
    })),
    review: main ?? { kind: SECURITY_REVIEW },
    ...(further.length ? { reviews: further } : {}),
  };
}

/** No binding can name this host: a name has no control character. */
const NOBODY = "\u0000nobody";

/** Settings that no evidence meets: for an item without a good plan. */
export function closedSettings(binding: ProfileBinding): TrustedEvidenceOptions {
  return {
    ...site(binding),
    checks: [{ kind: "profile-plan", harness: [`sha256:${"0".repeat(64)}`] }],
    review: { kind: SECURITY_REVIEW },
    trustedHosts: [NOBODY],
  };
}
