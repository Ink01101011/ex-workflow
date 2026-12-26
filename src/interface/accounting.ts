import { correctAccounting as correct, type AccountingPatch } from "../core/accounting.ts";
import { fail } from "../core/errors.ts";
import type { WorkflowState } from "../core/types.ts";
import { readExt } from "./ext.ts";

/** Refuses a model that the job of `drive` does not allow for the role (`job.models`, spec 33.5). */
export function assertModel(
  state: WorkflowState<string>,
  role: string | undefined,
  model: string,
): void {
  const models =
    readExt<{ job?: { models?: Record<string, string[]> } }>(state, "drive")?.job?.models ?? {};
  if (role === undefined || !Object.hasOwn(models, role) || models[role]!.includes(model)) return;
  fail(
    "accounting-invalid",
    `role "${role}" may not run on model "${model}"; allowed: ${models[role]!.join(", ")}`,
    "name the model that ran; if it is right, allow it with the ceremony update (job.models)",
  );
}

/** `correctAccounting` of the core, which cannot read the job's model list: a new model must be in it. */
export function correctAccounting<N extends string>(
  state: WorkflowState<N>,
  itemId: string,
  patch: AccountingPatch,
  by: string,
  now?: string,
  line?: number,
): WorkflowState<N>;
export function correctAccounting(
  state: WorkflowState,
  itemId: string,
  patch: AccountingPatch,
  by: string,
  now?: string,
  line?: number,
): WorkflowState;
export function correctAccounting<N extends string>(
  state: WorkflowState<N>,
  itemId: string,
  patch: AccountingPatch,
  by: string,
  now?: string,
  line?: number,
): WorkflowState<N> {
  const next = correct(state, itemId, patch, by, now, line);
  const { line: n } = next.events.at(-1)!.payload as { line: number };
  const corrected = next.accounting.filter((a) => a.item === itemId)[n - 1]!;
  if (patch.model !== undefined) assertModel(state, corrected.role, corrected.model);
  return next;
}
