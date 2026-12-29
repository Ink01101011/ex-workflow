import type { Rule } from "./case.ts";

/** The reasons a plan is not feasible; an empty list means feasible. */
export function checkPlan(
  steps: Readonly<Record<string, string>>,
  rules: readonly Rule[],
  plan: readonly string[],
): string[] {
  if (plan.length === 0) return ["the plan is empty"];
  const faults: string[] = [];
  const at = new Map<string, number>();
  plan.forEach((step, i) => {
    if (!Object.hasOwn(steps, step)) faults.push(`unknown step "${step}"`);
    else if (at.has(step)) faults.push(`step "${step}" is listed twice`);
    else at.set(step, i);
  });
  for (const rule of rules) {
    if (rule.kind === "need") {
      if (!at.has(rule.step)) faults.push(`missing "${rule.step}": ${rule.why}`);
    } else if (rule.kind === "never") {
      if (at.has(rule.step)) faults.push(`must not "${rule.step}": ${rule.why}`);
    } else if (rule.kind === "before") {
      const first = at.get(rule.first);
      const next = at.get(rule.next);
      if (first !== undefined && next !== undefined && first > next)
        faults.push(`"${rule.first}" must come before "${rule.next}": ${rule.why}`);
    } else faults.push("unknown rule kind");
  }
  return faults;
}
