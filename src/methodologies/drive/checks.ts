// Rule module `checks` (spec 33.3; rules: EG7). Named checks, their results and what the job must answer before it closes.
// The hooks it may define are listed in hooks.ts.
import { is, type ChecksOf } from "./fields.ts";
import type { DriveModule } from "./hooks.ts";

/** The module's fields of a unit. */
export interface ChecksUnit {
  /** Names of the checks the unit must pass. */
  checks?: string[];
}
/** The module's fields of the job. */
export interface ChecksJob {}
/** The module's fields at the top of `ext.drive`. */
export interface ChecksRecord {}
/** `config.checks`. */
export interface ChecksConfig {}

export const checks: DriveModule = {
  id: "checks",
  unit: { checks: is.texts } satisfies ChecksOf<ChecksUnit>,
  job: {} satisfies ChecksOf<ChecksJob>,
  record: {} satisfies ChecksOf<ChecksRecord>,
  config: {} satisfies ChecksOf<ChecksConfig>,
};
