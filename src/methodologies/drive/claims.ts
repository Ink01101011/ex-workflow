// Rule module `claims` (spec 33.3; rules: EG4). What a unit claims: paths and machine slots.
// The hooks it may define are listed in hooks.ts.
import { is, type ChecksOf } from "./fields.ts";
import type { DriveModule } from "./hooks.ts";

/** The module's fields of a unit. */
export interface ClaimsUnit {
  /** Repository paths the unit will change. */
  touches?: string[];
}
/** The module's fields of the job. */
export interface ClaimsJob {}
/** The module's fields at the top of `ext.drive`. */
export interface ClaimsRecord {}
/** `config.claims`. */
export interface ClaimsConfig {}

export const claims: DriveModule = {
  id: "claims",
  unit: { touches: is.texts } satisfies ChecksOf<ClaimsUnit>,
  job: {} satisfies ChecksOf<ClaimsJob>,
  record: {} satisfies ChecksOf<ClaimsRecord>,
  config: {} satisfies ChecksOf<ClaimsConfig>,
};
