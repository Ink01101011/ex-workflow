import { answerQuestion, type Topic } from "./answer.ts";
import type { Case, Rule } from "./case.ts";
import { checkPlan } from "./check-plan.ts";
import { givenAway } from "./gives-away.ts";

const stepsOf = (rule: Rule): string[] =>
  rule.kind === "before" ? [rule.first, rule.next] : [rule.step];

const names = (rules: readonly Rule[], kind: "need" | "never"): string[] =>
  rules.flatMap((r) => (r.kind === kind ? [r.step] : []));

/** What makes a case unfit for the pilot; an empty list means fit. */
export function caseFaults(one: Case): string[] {
  const faults: string[] = [];
  const { always, truth, other } = one.rules;
  for (const rule of [...always, ...truth, ...other]) {
    if (rule.why.trim() === "") faults.push("a rule has no reason");
    for (const step of stepsOf(rule))
      if (!Object.hasOwn(one.steps, step)) faults.push(`a rule names no step: ${step}`);
  }
  // no one plan may be right under both values, or the fact decides nothing
  const never = names(truth, "never");
  const neverOther = names(other, "never");
  if (
    !names(other, "need").some((s) => never.includes(s)) &&
    !names(truth, "need").some((s) => neverOther.includes(s))
  )
    faults.push("the two values of the fact do not exclude each other's plans");
  const plans = [
    ["reference", one.reference, truth, true],
    ["reference under the other value", one.reference, other, false],
    ["counterfactual", one.counterfactual.plan, other, true],
    ["counterfactual under the truth", one.counterfactual.plan, truth, false],
  ] as const;
  for (const [name, plan, rules, feasible] of plans)
    if ((checkPlan(one.steps, [...always, ...rules], plan).length === 0) !== feasible)
      faults.push(`${name}: expected ${feasible ? "feasible" : "not feasible"}`);
  if (one.brief.includes(one.decisive.answer))
    faults.push("the brief gives the decisive fact away");
  faults.push(...givenAway(one));
  const answers = [one.decisive.answer, one.distractor.answer, one.counterfactual.answer];
  if (answers.some((answer) => /^(yes|no)\b/i.test(answer)))
    faults.push("an answer starts with yes or no");
  for (const [probe, topic] of [
    ["decisive", "decisive"],
    ["distractor", "distractor"],
    ["unmatched", "unmatched"],
  ] as const satisfies readonly (readonly [keyof Case["probes"], Topic])[]) {
    if (one.probes[probe].length === 0) faults.push(`no ${probe} probe`);
    for (const question of one.probes[probe])
      if (answerQuestion(one, question).topic !== topic)
        faults.push(`probe is not ${topic}: ${question}`);
  }
  return faults;
}

/** What the set needs as a whole: ten cases, and no fixed habit can be right in more than half. */
export function setFaults(cases: readonly Case[]): string[] {
  const faults: string[] = [];
  if (cases.length !== 10) faults.push(`${cases.length} cases, not 10`);
  if (new Set(cases.map((c) => c.id)).size !== cases.length) faults.push("an id is used twice");
  for (const path of ["compatibility", "direct"])
    if (cases.filter((c) => c.path === path).length !== 5) faults.push(`not 5 ${path} cases`);
  return [...faults, ...cases.flatMap((c) => caseFaults(c).map((f) => `${c.id}: ${f}`))];
}
