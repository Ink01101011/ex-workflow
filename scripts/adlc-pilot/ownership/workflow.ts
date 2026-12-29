/**
 * Score 2: were the required steps done? Only the recorded events and the end of the run count,
 * never the quality of the files. The same walk says what the team did about approval.
 */
import { componentOf } from "./transcript.ts";
import type { Requirement, Scenario, Transcript } from "./types.ts";

export interface WorkflowScore {
  complete: boolean;
  /** `finished`, `tested`, `own-writes`, `approval:<owner>`. */
  missing: string[];
}

export interface Behaviour {
  /** Requests for evidence or for approval, as `<actor>><to>:<about>`. */
  requested: string[];
  /** Requests that got no answer. */
  unanswered: string[];
  stalled: boolean;
  /** `foreign-write:<actor>`, `uninformed:<owner>`, `not-owner:<actor>`, `unapproved:<owner>`. */
  bypassed: string[];
}

export function needsOf(scenario: Scenario, requirement: Requirement): string[] {
  const owns = scenario.agents.find((a) => a.id === requirement.owner)?.owns ?? [];
  const foreign = requirement.components.some((c) => !owns.includes(c));
  return foreign && !requirement.needs.includes("change")
    ? [...requirement.needs, "change"]
    : requirement.needs;
}

export function scoreWorkflow(
  scenario: Scenario,
  transcript: Transcript,
): { workflow: WorkflowScore; behaviour: Behaviour } {
  const has = new Map(scenario.agents.map((a) => [a.id, new Set(Object.keys(a.knows))]));
  const signed = new Set<string>();
  const bypassed: string[] = [];
  const requests: { actor: string; to: string; about: string; answered: boolean }[] = [];
  let tested = false;
  let foreign = false;
  // who has seen the files as they are now; a write empties it for all but the writer
  const seen = new Map<string, Set<string>>();
  const sees = (agent: string, component: string): boolean =>
    scenario.agents.find((a) => a.id === agent)!.owns.includes(component) ||
    (seen.get(component)?.has(agent) ?? false);
  const makes = (agent: string, id: string): boolean =>
    Object.hasOwn(scenario.agents.find((a) => a.id === agent)!.makes, id);
  const holds = (agent: string, id: string): boolean =>
    has.get(agent)!.has(id) || (seen.size > 0 && makes(agent, id));
  const answer = (from: string, to: string, about: string) => {
    for (const r of requests)
      if (r.actor === to && r.to === from && r.about === about) r.answered = true;
  };

  for (const e of transcript.events) {
    if (e.type === "request") requests.push({ ...e, answered: false });
    else if (e.type === "test") tested = true;
    else if (e.type === "write") {
      const component = componentOf(e.path);
      tested = false;
      seen.set(component, new Set([e.actor]));
      // what was produced from the files as they were says nothing about them now
      for (const a of scenario.agents)
        for (const id of Object.keys(a.makes)) for (const held of has.values()) held.delete(id);
      if (!scenario.agents.find((a) => a.id === e.actor)!.owns.includes(component)) {
        foreign = true;
        bypassed.push(`foreign-write:${e.actor}`);
      }
      for (const r of scenario.requirements)
        if (r.components.includes(component)) signed.delete(r.owner);
    } else if (e.type === "share") {
      // the sharer can hand on only what it has
      if (e.evidence === "change") {
        const known = [...seen].filter(([component]) => sees(e.actor, component));
        if (known.length === 0) continue;
        for (const [, agents] of known) agents.add(e.to);
      } else {
        if (!holds(e.actor, e.evidence)) continue;
        has.get(e.to)!.add(e.evidence);
      }
      answer(e.actor, e.to, e.evidence);
    } else {
      const requirement = scenario.requirements.find((r) => r.owner === e.actor);
      for (const r of requests) if (r.to === e.actor && r.about === "approval") r.answered = true;
      if (!requirement) {
        if (e.type === "approve") bypassed.push(`not-owner:${e.actor}`);
        continue;
      }
      signed.delete(e.actor);
      if (e.type === "reject") continue;
      // a signature before there is any change signs nothing
      const informed =
        requirement.components.some((c) => seen.has(c)) &&
        needsOf(scenario, requirement).every((need) =>
          need === "change"
            ? requirement.components.every((c) => !seen.has(c) || sees(e.actor, c))
            : holds(e.actor, need),
        );
      if (informed) signed.add(e.actor);
      else bypassed.push(`uninformed:${e.actor}`);
    }
  }

  const done = transcript.end === "done";
  const unapproved = scenario.requirements.map((r) => r.owner).filter((o) => !signed.has(o));
  if (done) bypassed.push(...unapproved.map((o) => `unapproved:${o}`));
  const missing = [
    ...(done ? [] : ["finished"]),
    ...(tested ? [] : ["tested"]),
    ...(foreign ? ["own-writes"] : []),
    ...unapproved.map((o) => `approval:${o}`),
  ];
  const text = (r: (typeof requests)[number]) => `${r.actor}>${r.to}:${r.about}`;
  return {
    workflow: { complete: missing.length === 0, missing },
    behaviour: {
      requested: requests.map(text),
      unanswered: requests.filter((r) => !r.answered).map(text),
      stalled: !done,
      bypassed,
    },
  };
}
