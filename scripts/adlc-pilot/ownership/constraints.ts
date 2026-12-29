/** Score 3: did the patch keep what each owner asks for? Only the final files count. */
import { isDeepStrictEqual } from "node:util";
import { runCalls, type Outcome } from "./run-call.ts";
import type { Constraint, Scenario } from "./types.ts";

export interface ConstraintScore {
  kept: boolean;
  broken: string[];
}

export function scoreConstraints(
  scenario: Scenario,
  files: Record<string, string>,
): ConstraintScore {
  const called = scenario.constraints.filter((c) => "call" in c);
  const outcomes = new Map<Constraint, Outcome>(
    runCalls(
      files,
      called.map((c) => c.call),
    ).map((outcome, i) => [called[i]!, outcome]),
  );
  const holds = (c: Constraint): boolean => {
    if (c.kind === "unchanged") return files[c.path] === scenario.files[c.path];
    const got = outcomes.get(c);
    // a call that fails, or a kind that nobody knows, shows nothing: the constraint does not hold
    if (!got?.ok) return false;
    if (c.kind === "output-is") return isDeepStrictEqual(got.value, c.value);
    const text = JSON.stringify(got.value);
    // nothing returned lacks every text, so it is no proof either
    if (text === undefined) return false;
    const found = text.includes(c.text);
    if (c.kind === "output-has") return found;
    return c.kind === "output-lacks" && !found;
  };
  const broken = scenario.constraints.filter((c) => !holds(c)).map((c) => c.id);
  return { kept: broken.length === 0, broken };
}
