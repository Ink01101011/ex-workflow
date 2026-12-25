import { fail } from "../errors.ts";
import type { Role, WorkflowState } from "../types.ts";
import { roleOf } from "./lookup.ts";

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
