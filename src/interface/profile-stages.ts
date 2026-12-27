// ADLC D1 (ex-workflow #63, docs/adlc/specs/D1-spec.md sections 6 and 7): the places in the stages
// where a plan is asked for. They are put there at `init`; a state without them is refused (D11).
import { failInput } from "../core/errors.ts";
import type { Policy, Stage, Violation, WorkflowState } from "../core/types.ts";
import { violation } from "../core/violation.ts";
import type { ProfileBinding } from "./profile-binding.ts";

export const PLAN_POLICY = "profile-plan";
const POLICY: Policy = {
  kind: "custom",
  id: PLAN_POLICY,
  description: "a plan of practices that still holds",
};

const asks = (s: Stage): boolean =>
  s.entryPolicy.some((p) => p.kind === "custom" && p.id === PLAN_POLICY);
const withPolicy = (s: Stage): Stage =>
  asks(s) ? s : { ...s, entryPolicy: [...s.entryPolicy, POLICY] };
const names = (stages: readonly Stage[]) => stages.map((s) => s.id).join(", ");

const isObj = (x: unknown): x is Record<string, unknown> =>
  typeof x === "object" && x !== null && !Array.isArray(x);
/** Ids of the gates that belong to a phase of the config and not to a stage (waterfall). */
function phaseGates(config: unknown): unknown[] {
  const phases = isObj(config) && Array.isArray(config.phases) ? config.phases : [];
  return phases.map((p: unknown) => (isObj(p) && isObj(p.gate) ? p.gate.id : undefined));
}

/** Gates in front of a stage where work starts: what passes them has no plan yet. */
function early(stages: readonly Stage[], { start, gates }: ProfileBinding): string | undefined {
  const at = (id: string) => stages.findIndex((s) => s.id === id);
  const last = Math.max(...start.map(at));
  return gates.find((g) => at(g.stage) < last)?.id;
}

/** The stages of a new workflow with the start policy and the guarded gates. */
export function planStages(stages: Stage[], config: unknown, binding: ProfileBinding): Stage[] {
  const bad = (what: string, fix: string): never => failInput(`withProfiles: ${what}`, fix);
  const { start, gates } = binding;
  for (const id of [...start, ...gates.map((g) => g.stage)])
    if (!stages.some((s) => s.id === id)) bad(`unknown stage "${id}"`, `stages: ${names(stages)}`);
  for (const { id, stage } of gates) {
    if (phaseGates(config).includes(id))
      bad(
        `"${id}" is the gate of a phase, not of an item`,
        "give the gate of the stage another id",
      );
    const other = stages.find((s) => (s.id === stage) !== (s.gate?.id === id) && s.gate);
    if (other && (other.id === stage || other.gate!.id === id))
      bad(
        `stage "${other.id}" has the gate "${other.gate!.id}" already`,
        "guard that gate on its stage, or use a stage without a gate",
      );
  }
  const first = early(stages, binding);
  if (first !== undefined)
    bad(`gate "${first}" comes before a stage where work starts`, "put the gate behind the start");
  return stages.map((s) => {
    const own = gates.find((g) => g.stage === s.id);
    const next = start.includes(s.id) ? withPolicy(s) : s;
    return own && !s.gate
      ? { ...next, gate: { id: own.id, requires: [], evidence: [], onFail: { action: "block" } } }
      : next;
  });
}

/** What of it a state lacks. Nothing adds it later: a new workflow is needed. */
export function missingPlaces(
  state: WorkflowState<string>,
  binding: ProfileBinding,
  rule: string,
): Violation[] {
  const { stages } = state;
  const no = (what: string) =>
    violation(rule, what, "start a new workflow with init() and the methodology of withProfiles");
  const out: Violation[] = [];
  for (const id of binding.start)
    if (!stages.some((s) => s.id === id && asks(s)))
      out.push(no(`stage "${id}" does not ask for a plan before the start`));
  for (const { id, stage } of binding.gates)
    if (!stages.some((s) => s.id === stage && s.gate?.id === id))
      out.push(no(`stage "${stage}" does not have the guarded gate "${id}"`));
  if (out.length) return out;
  const first = early(stages, binding);
  return first === undefined ? [] : [no(`gate "${first}" comes before a stage where work starts`)];
}

/**
 * A ceremony may write the policies of a stage anew, as the service delivery review of Kanban does
 * for the column after the commitment point. What asked for a plan before asks for one after it.
 */
export function keepPlaces<N extends string>(
  before: WorkflowState<N>,
  after: WorkflowState<N>,
): WorkflowState<N> {
  const asked = new Set(before.stages.filter(asks).map((s) => s.id));
  if (after.stages.every((s) => !asked.has(s.id) || asks(s))) return after;
  return { ...after, stages: after.stages.map((s) => (asked.has(s.id) ? withPolicy(s) : s)) };
}
