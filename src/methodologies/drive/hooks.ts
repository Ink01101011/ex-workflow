// The contract between `drive` and its rule modules (spec 33.3, "Hook points"). A module is one
// file of this directory: its types, its field checks and one `DriveModule` object. Types only.
import type { Capability, Handoff, Violation, WorkItem, WorkflowState } from "../../core/types.ts";
import type { ResolvedDriveConfig } from "./config.ts";
import type { FieldChecks } from "./fields.ts";
import type { DriveState } from "./state.ts";

export type DriveWorkflow = WorkflowState<"drive">;

/**
 * What the host measured before the call. The engine measures nothing and stores none of it; a fact
 * the host did not pass is absent, and the module that needs it decides what that means.
 */
export interface DriveFacts {
  /** ISO 8601 time of the call. */
  now?: string;
  freeDiskBytes?: number;
  freeMemoryBytes?: number;
  /** 0 to 100. */
  idleCpuPercent?: number;
}

/** What every hook receives. Read only: a hook returns a new state, it never changes this one. */
export interface DriveContext {
  state: DriveWorkflow;
  /** `ext.drive` of `state`, checked. */
  drive: DriveState;
  config: ResolvedDriveConfig;
  facts: DriveFacts;
}

/** Why an item may not start now. */
export interface DriveHold {
  reason: string;
  fix: string;
  /** The item it waits for. */
  by?: string;
}

export interface DriveCeremonyResult {
  state: DriveWorkflow;
  /** Recorded in the `drive.changed` event. */
  data?: Record<string, unknown>;
}
export interface DriveCeremony {
  /** The caller must be `human` or hold this capability. */
  capability: Capability;
  /** `input` is the module's own copy, without `by` and `now`; its fields are not checked yet. */
  run(
    ctx: DriveContext,
    input: Record<string, unknown>,
    call: { by: string; at: string },
  ): DriveCeremonyResult;
}

export interface DriveModule {
  id: "claims" | "usage" | "workspace" | "checks" | "review";
  /** Checks of the module's own keys in a unit, in the job, at the top of `ext.drive` and in `config.<id>`. */
  unit: FieldChecks;
  job: FieldChecks;
  record: FieldChecks;
  config: FieldChecks;
  /** Values of missing `config.<id>` keys. */
  defaults?: Record<string, unknown>;
  /** May this item start now? Asked for each ready item that is not a question. */
  hold?(ctx: DriveContext, item: WorkItem): DriveHold | undefined;
  /** Lines for the item's brief. */
  brief?(ctx: DriveContext, item: WorkItem): string[];
  /** Role for an item that names none; the first module that answers wins. */
  roleFor?(ctx: DriveContext, item: WorkItem): string | undefined;
  /** Tokens to keep back for running units; the modules' answers are added. */
  reservedTokens?(ctx: DriveContext): number;
  /** Checks a completion before it is accepted; an error refuses it. Sees no accounting. */
  complete?(ctx: DriveContext, item: WorkItem, handoff: Handoff): Violation[];
  /**
   * Brings the module's records in step: after a completion (`completed` is its item), after a
   * ceremony and before `close` is checked. Repeatable: a second call changes nothing. It may
   * refuse the whole call by failing.
   */
  settle?(ctx: DriveContext, call: { at: string; completed?: string }): DriveWorkflow;
  /** What must be answered before the job closes; an error refuses to close. */
  close?(ctx: DriveContext): Violation[];
  ceremonies?: Record<string, DriveCeremony>;
  /** The module's section of `report()`. */
  report?(ctx: DriveContext): Record<string, unknown>;
}
