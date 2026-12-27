// ADLC C3 (ex-workflow #62, C5 D10): what a run is told and `Brief` does not keep for the digest.
// Read from the state only. A state that cannot give them throws, and C5 then refuses (D27).
import { fail } from "../core/errors.ts";
import type { WorkItem, WorkflowState } from "../core/types.ts";
import type { DriveWorkflow } from "../methodologies/drive/hooks.ts";
import { MODULES } from "../methodologies/drive/modules.ts";
import { driveReader, unitOf } from "../methodologies/drive/record.ts";
import { readExperimentation } from "../methodologies/experimentation/record.ts";

const missing = (what: string): never => fail("invalid-input", what, "read them from the state");

/** `drive`: the job (goal, do_not and the rest) and the unit of the item. */
export function driveFacts<N extends string>(
  state: WorkflowState<N>,
  item: WorkItem,
): Record<string, unknown> {
  const drive = driveReader(MODULES)(state as unknown as DriveWorkflow);
  if (!drive) return missing("no job is open");
  return { job: drive.job, unit: unitOf(drive, item.id) };
}

/** `experimentation`: the frozen base commit and harness. */
export function experimentationFacts<N extends string>(
  state: WorkflowState<N>,
): Record<string, unknown> {
  const e = readExperimentation(state as unknown as WorkflowState);
  const baseSha: unknown = e?.baseSha;
  const harness: unknown = e?.harness;
  if (typeof baseSha !== "string" || !baseSha) return missing("no base SHA is frozen");
  if (typeof harness !== "string" || !harness) return missing("no harness is frozen");
  return { baseSha, harness };
}
