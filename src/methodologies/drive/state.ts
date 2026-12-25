import type { ChecksJob, ChecksRecord, ChecksUnit } from "./checks.ts";
import type { ClaimsJob, ClaimsRecord, ClaimsUnit } from "./claims.ts";
import type { ReviewJob, ReviewRecord, ReviewUnit } from "./review.ts";
import type { UsageJob, UsageRecord, UsageUnit } from "./usage.ts";
import type { WorkspaceJob, WorkspaceRecord, WorkspaceUnit } from "./workspace.ts";

/** What `drive` knows about one item beside the item itself. */
export interface DriveUnit extends ClaimsUnit, UsageUnit, WorkspaceUnit, ChecksUnit, ReviewUnit {
  /** File that holds the full brief. */
  brief_path?: string;
  /** Command that shows the unit is finished. */
  verify?: string;
  /** Recorded and shown in the brief; a gate enforces it, this flag does not. */
  irreversible?: boolean;
  /** What must be proven before an irreversible step. */
  prove?: string;
}

export interface DriveJob extends ClaimsJob, UsageJob, WorkspaceJob, ChecksJob, ReviewJob {
  /** Also the id of the job's iteration. */
  id: string;
  goal: string;
  /** Definition of done. */
  done?: string;
  constraints?: string[];
  repo?: string;
  files?: string[];
  next?: string;
  notes?: string;
  do_not?: string[];
}

/** `ext.drive`. */
export interface DriveState
  extends ClaimsRecord, UsageRecord, WorkspaceRecord, ChecksRecord, ReviewRecord {
  job: DriveJob;
  /** Sequence number of the last event whose exits the modules have settled. */
  settled: number;
  /** Keyed by item id; an item without an entry has no extra facts. */
  units: Record<string, DriveUnit>;
}
