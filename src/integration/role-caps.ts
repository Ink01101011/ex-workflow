// ADLC C3 (ex-workflow #62, docs/adlc/specs/C3-spec.md D21): the places of a role. A check that is under
// way takes one, though its item stands at a gate and the planner does not see it at work.
import { atWork } from "../core/items/running.ts";
import { resourceCapsFor } from "../core/planner.ts";
import { roleOf } from "../core/roles/lookup.ts";
import type { Role, WorkflowState } from "../core/types.ts";
import type { IntegratedRecord } from "./record.ts";

const classOf = (r: Role): string => r.resourceClass ?? r.id;

const checksIn = (record: IntegratedRecord | undefined) =>
  Object.values(record?.attempts ?? {}).filter(
    (a) => a.purpose === "verify" && (a.state === "issued" || a.state === "running"),
  );

/**
 * Why no run of the role may start beside those that are under way. `later`: items that a plan has put to
 * work already, but that have to wait for this one.
 */
export function capProblem(
  state: WorkflowState<string>,
  record: IntegratedRecord | undefined,
  role: Role,
  later: readonly string[] = [],
): string | undefined {
  const own = classOf(role);
  const caps = resourceCapsFor(state);
  const cap = Object.hasOwn(caps, own) ? caps[own]! : undefined;
  if (cap === undefined) return undefined;
  const items = Object.values(state.items).filter((i) => atWork(i) && !later.includes(i.id));
  const busy = [...items, ...checksIn(record)].filter((x) => {
    const r = x.role === undefined ? undefined : roleOf(state, x.role);
    return r !== undefined && classOf(r) === own;
  }).length;
  return busy >= cap ? `resource class "${own}" is at its cap of ${cap}` : undefined;
}
