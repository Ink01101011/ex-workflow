import { fail } from "../../core/errors.ts";
import type { Brief, WorkItem } from "../../core/types.ts";
import type { DriveEngine } from "./engine.ts";
import type { DriveContext, DriveWorkflow } from "./hooks.ts";
import { MODULES } from "./modules.ts";
import { driveReader, unitOf } from "./record.ts";
import type { DriveJob, DriveUnit } from "./state.ts";

/** A brief with the job's and the unit's facts as data. */
export interface DriveBrief extends Brief {
  drive: { job: DriveJob; unit: DriveUnit };
}

const line = (label: string, value: string | undefined) =>
  value === undefined ? [] : [`${label}: ${value}`];

/** The lines every brief carries, so that a plain `Brief` is enough to do the unit. */
export function driveInvariants(engine: DriveEngine, ctx: DriveContext, item: WorkItem): string[] {
  const { job } = ctx.drive;
  const unit = unitOf(ctx.drive, item.id);
  return [
    `Job ${job.id}: ${job.goal}`,
    ...line("The job is done when", job.done),
    ...(job.constraints ?? []),
    ...(job.do_not ?? []).map((x) => `Do not: ${x}`),
    ...line("Job notes", job.notes),
    ...line("Read the full brief first", unit.brief_path),
    ...line("Run this before you finish", unit.verify),
    ...(unit.irreversible ? ["This unit cannot be undone."] : []),
    ...line("Prove first", unit.prove),
    ...engine.modules.flatMap((m) => m.brief?.(ctx, item) ?? []),
  ];
}

/** Adds the job and the unit to a brief `next()` or `synthesizeBrief()` made from `state`. */
export function driveBrief(state: DriveWorkflow, brief: Brief): DriveBrief {
  const drive = driveReader(MODULES)(state);
  if (!drive) fail("invalid-input", "no job is open", 'run the ceremony "open" first');
  return {
    ...brief,
    do_not: [...new Set([...brief.do_not, ...(drive.job.do_not ?? [])])],
    drive: structuredClone({ job: drive.job, unit: unitOf(drive, brief.item.id) }),
  };
}
