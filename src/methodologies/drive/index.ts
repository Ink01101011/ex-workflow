import type { Methodology } from "../../core/types.ts";
import type { ResolvedDriveConfig } from "./config.ts";
import type { DriveFacts } from "./hooks.ts";
import { composeDrive } from "./methodology.ts";
import { MODULES } from "./modules.ts";

export { validateDriveConfig } from "./config.ts";
export { driveBrief } from "./brief.ts";
export { importDrive } from "./import.ts";
export type { DriveBrief } from "./brief.ts";
export type { DriveConfig, ResolvedDriveConfig } from "./config.ts";
export type { DriveFacts, DriveWorkflow } from "./hooks.ts";
export type { DriveJob, DriveState, DriveUnit } from "./state.ts";
export type { NewDriveUnit } from "./units.ts";
export type { DriveAccounting, DriveRun, RunFacts } from "./usage-runs.ts";
export type {
  DriveImport,
  ImportedHandoff,
  ImportedLesson,
  ImportedQuestion,
  ImportedRun,
  ImportedUnit,
} from "./import-input.ts";

/**
 * The `drive` methodology: one job of many units (design spec section 33). `facts` is what the host
 * measured for this call; build a new `drive(facts)` for each call that needs fresh ones.
 */
export function drive(facts?: DriveFacts): Methodology<ResolvedDriveConfig, "drive"> {
  return composeDrive(MODULES, facts);
}
