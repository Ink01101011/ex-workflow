// Rule module `workspace` (spec 33.3; rules: EG6). What a unit leaves on disk, and the room it needs.
// The hooks it may define are listed in hooks.ts.
import { is, listCheck, recordCheck, type ChecksOf } from "./fields.ts";
import type { DriveModule } from "./hooks.ts";

/** The module's fields of a unit. */
export interface WorkspaceUnit {
  /** Paths the unit creates outside the change itself. */
  workspace?: Array<{ path: string; kind: "temp" | "build" | "worktree" | "evidence" }>;
}
/** The module's fields of the job. */
export interface WorkspaceJob {}
/** The module's fields at the top of `ext.drive`. */
export interface WorkspaceRecord {}
/** `config.workspace`. */
export interface WorkspaceConfig {}

export const workspace: DriveModule = {
  id: "workspace",
  unit: {
    workspace: listCheck(
      recordCheck({ path: is.text, kind: is.oneOf("temp", "build", "worktree", "evidence") }, [
        "path",
        "kind",
      ]),
    ),
  } satisfies ChecksOf<WorkspaceUnit>,
  job: {} satisfies ChecksOf<WorkspaceJob>,
  record: {} satisfies ChecksOf<WorkspaceRecord>,
  config: {} satisfies ChecksOf<WorkspaceConfig>,
};
