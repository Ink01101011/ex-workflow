// The calls of #53 in the order of `callPlan`, each fed with what the preregistration says.
// The driver and the report both go through here.

import type { CallSpec, CallState } from "./pilot-store.ts";
import { callPlan, type PlannedCall } from "./plan.ts";
import { cleanNote, plantError, type Planted } from "./plant.ts";
import { stageCall } from "./prompts.ts";
import { TASKS, type Task } from "./tasks.ts";

export type Step = { planned: PlannedCall; task: Task } & (
  | { call: CallState }
  /** `blocked`: an earlier call gave nothing. `excluded`: the stage-1 note was wrong. */
  | { call: null; why: "blocked" | "excluded" }
);

export interface Walked {
  steps: Step[];
  planted: ({ task: string } & Extract<Planted, { ok: true }>)[];
  /** Tasks whose stage-1 note cannot carry the planted error. */
  excluded: { task: string; reason: string }[];
}

export async function walk(
  get: (spec: CallSpec, sofar: Walked) => Promise<CallState>,
): Promise<Walked> {
  const out: Walked = { steps: [], planted: [], excluded: [] };
  const outputs = new Map<string, string>();
  const handoffs = new Map<string, { clean: string; error: string }>();
  for (const planned of callPlan()) {
    const task = TASKS.find((t) => t.id === planned.task) as Task;
    const { id, stage, arm, variant } = planned;
    if (out.excluded.some((e) => e.task === task.id)) {
      out.steps.push({ planned, task, call: null, why: "excluded" });
      continue;
    }
    let note = "";
    if (stage !== "stage1") {
      const earlier = stage === "stage3" ? "stage2" : "check";
      const fromCall = stage === "stage3" || (stage === "stage2" && variant === "check");
      const fed = fromCall
        ? outputs.get(`${task.id}.${arm}.${variant}.${earlier}`)
        : handoffs.get(task.id)?.[arm as "clean" | "error"];
      if (fed === undefined) {
        out.steps.push({ planned, task, call: null, why: "blocked" });
        continue;
      }
      note = fed;
    }
    const spec = { key: id, variant: variant ?? "shared", scenario: id };
    const call = await get({ ...spec, ...stageCall(task, stage, note) }, out);
    out.steps.push({ planned, task, call });
    if (call.state !== "done") continue;
    outputs.set(id, call.output);
    if (stage !== "stage1") continue;
    const clean = cleanNote(task, call.output);
    const planted = plantError(task, call.output);
    if (clean.ok && planted.ok) {
      handoffs.set(task.id, { clean: clean.note, error: planted.note });
      out.planted.push({ task: task.id, ...planted });
    } else if (!clean.ok) out.excluded.push({ task: task.id, reason: clean.reason });
  }
  return out;
}
