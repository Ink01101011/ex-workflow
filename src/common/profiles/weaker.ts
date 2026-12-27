// ADLC D1 (ex-workflow #63, spec section 5, D15): what a new plan asks less strictly than the plan it
// replaces. The order is that of I1: a row holds when joining the old one to it changes nothing.
import { canonicalJson } from "../adlc/canonical.ts";
import { join } from "./combine.ts";
import type { Requirement, ResolvedPlan } from "./types.ts";

type Rows = Pick<ResolvedPlan, "requirements">;

/** The rows of `before` that `after` lacks or loosens, as they were. Guidance is checked by nobody. */
export function weakened(before: Rows, after: Rows): Requirement[] {
  return before.requirements.filter((was) => {
    const now = after.requirements.find((r) => r.key === was.key);
    return now === undefined || !samePractice(join(was, now), now);
  });
}

function samePractice(a: Requirement, b: Requirement): boolean {
  const x = canonicalJson(a.practice);
  const y = canonicalJson(b.practice);
  return x.ok && y.ok && x.value === y.value;
}
