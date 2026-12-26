import { assertId, fail, failInput, isReserved } from "../errors.ts";
import type { Capability, Role, WorkflowState } from "../types.ts";
import { roleOf, rolesWith } from "./lookup.ts";

/** A role id is an id, and not a name under which a person or the engine acts: gates trust those. */
export function assertRoleId(id: string): void {
  assertId(id, "role id");
  if (isReserved(id))
    failInput(
      `role id "${id}" is reserved`,
      `use another id; if the state holds the role, move its items to another one, then retireRole("${id}")`,
    );
}

/** The role, or a refusal that lists the registered ones. */
export function requireRole(state: WorkflowState<string>, id: string): Role {
  return (
    roleOf(state, id) ??
    fail("unknown-role", `role "${id}" does not exist`, `registered roles: ${roleIds(state)}`)
  );
}

/** The ids of the registered roles, for a message. */
export const roleIds = (state: WorkflowState<string>): string =>
  Object.keys(state.roles).join(", ") || "(none)";

/** The first role that can do it; `purpose` ends the refusal when there is none. */
export function firstWith(
  state: WorkflowState<string>,
  cap: Capability,
  purpose: string,
  item: string,
): Role {
  return (
    rolesWith(state, cap)[0] ??
    fail(
      "missing-capability",
      `no role has capability "${cap}" ${purpose} "${item}"`,
      `register a role with capability ${cap}`,
      { items: [item] },
    )
  );
}
