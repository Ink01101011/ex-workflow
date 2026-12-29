import type { Rule } from "./case.ts";

/** Steps that change nothing. A plan may list one twice, such as a measurement before and after. */
const CHECKS = new Set(["run-tests", "measure-query", "verify-copy", "check-invalid-index"]);

/** The faults of a plan in which each step stands at one place. */
function faultsAt(rules: readonly Rule[], at: ReadonlyMap<string, number>): string[] {
  const faults: string[] = [];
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

/**
 * The reasons a plan is not feasible; an empty list means feasible. Of a check that is listed more
 * than once, one place has to satisfy all rules together.
 */
export function checkPlan(
  steps: Readonly<Record<string, string>>,
  rules: readonly Rule[],
  plan: readonly string[],
): string[] {
  if (plan.length === 0) return ["the plan is empty"];
  const faults: string[] = [];
  const places = new Map<string, number[]>();
  plan.forEach((step, i) => {
    const seen = places.get(step);
    if (!Object.hasOwn(steps, step)) faults.push(`unknown step "${step}"`);
    else if (!seen) places.set(step, [i]);
    else if (CHECKS.has(step) && seen.length < 3) seen.push(i);
    else faults.push(`step "${step}" is listed twice`);
  });
  let choices: Map<string, number>[] = [new Map()];
  for (const [step, at] of places)
    choices = choices.flatMap((c) => at.map((i) => new Map(c).set(step, i)));
  const found = choices.map((at) => faultsAt(rules, at));
  return [...faults, ...found.reduce((a, b) => (b.length < a.length ? b : a))];
}
