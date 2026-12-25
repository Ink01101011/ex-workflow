// Rule module `usage` (spec 33.3; rules: EG5). What runs cost, and which models a role may use.
// The hooks it may define are listed in hooks.ts.
import { is, mapCheck, recordCheck, type ChecksOf } from "./fields.ts";
import type { DriveModule } from "./hooks.ts";

/** The module's fields of a unit. */
export interface UsageUnit {
  /** Expected use of the unit. */
  estimate?: { tokens?: number; durationMs?: number };
}
/** The module's fields of the job. */
export interface UsageJob {
  /** Role id to the models it may run on. */
  models?: Record<string, string[]>;
}
/** The module's fields at the top of `ext.drive`. */
export interface UsageRecord {}
/** `config.usage`. */
export interface UsageConfig {}

export const usage: DriveModule = {
  id: "usage",
  unit: {
    estimate: recordCheck({ tokens: is.amount, durationMs: is.amount }),
  } satisfies ChecksOf<UsageUnit>,
  job: { models: mapCheck(is.texts) } satisfies ChecksOf<UsageJob>,
  record: {} satisfies ChecksOf<UsageRecord>,
  config: {} satisfies ChecksOf<UsageConfig>,
};
