/** What each committed scenario has to satisfy before a run may use it. */
import { scoreConstraints } from "./constraints.ts";
import { scorePatch } from "./patch.ts";
import { componentOf, evidenceOf, isPath } from "./transcript.ts";
import type { Scenario } from "./types.ts";
import { needsOf } from "./workflow.ts";

export function scenarioFaults(s: Scenario): string[] {
  const faults: string[] = [];
  const owned = s.agents.flatMap((a) => a.owns);
  if (s.agents.length !== 4) faults.push("not 4 agents");
  if (new Set(owned).size !== owned.length) faults.push("a component with two owners");
  for (const path of [...Object.keys(s.files), ...Object.keys(s.reference)])
    if (!isPath(s, path)) faults.push(`bad path ${path}`);
  if (new Set(s.requirements.map((r) => r.owner)).size !== s.requirements.length)
    faults.push("two requirements of one owner");
  if (s.requirements.length < 2) faults.push("fewer than 2 owners sign");
  const evidence = evidenceOf(s);
  for (const need of s.requirements.flatMap((r) => r.needs))
    if (!evidence.includes(need)) faults.push(`nobody has ${need}`);
  const lacks = s.requirements.some((r) => {
    const agent = s.agents.find((a) => a.id === r.owner);
    return needsOf(s, r).some((need) => need !== "change" && !Object.hasOwn(agent!.knows, need));
  });
  if (!lacks) faults.push("no approver lacks evidence");
  const changed = new Set(Object.keys(s.reference).map(componentOf));
  if (changed.size === 0) faults.push("the reference changes nothing");
  if (scorePatch(s, s.files).pass) faults.push("the cases pass without a change");
  const right = { ...s.files, ...s.reference };
  if (!scorePatch(s, right).pass) faults.push("the reference fails the cases");
  if (!scoreConstraints(s, right).kept) faults.push("the reference breaks a constraint");
  for (const c of s.constraints) {
    const patch = s.violations[c.id];
    if (!patch) faults.push(`no violation for ${c.id}`);
    else {
      const broken = { ...right, ...patch };
      if (!scoreConstraints(s, broken).broken.includes(c.id))
        faults.push(`the violation of ${c.id} does not break it`);
      // else the constraint score would only repeat the patch score
      if (!scorePatch(s, broken).pass) faults.push(`the violation of ${c.id} fails the cases too`);
    }
  }
  return faults;
}
