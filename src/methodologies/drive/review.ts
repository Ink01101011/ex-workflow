// Rule module `review` (spec 33.3; rules: EG8). Reviews that cover a batch of units.
// The hooks it may define are listed in hooks.ts.
import { is, type ChecksOf } from "./fields.ts";
import type { DriveModule } from "./hooks.ts";

/** The module's fields of a unit. */
export interface ReviewUnit {
  /** Items this unit reviews. */
  reviews?: string[];
}
/** The module's fields of the job. */
export interface ReviewJob {}
/** The module's fields at the top of `ext.drive`. */
export interface ReviewRecord {}
/** `config.review`. */
export interface ReviewConfig {}

export const review: DriveModule = {
  id: "review",
  unit: { reviews: is.texts } satisfies ChecksOf<ReviewUnit>,
  job: {} satisfies ChecksOf<ReviewJob>,
  record: {} satisfies ChecksOf<ReviewRecord>,
  config: {} satisfies ChecksOf<ReviewConfig>,
};
