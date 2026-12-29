// Scores the kept calls of #53 with the existing scorer and judge. Starts nothing.

import { costOf } from "./cost.ts";
import { readCall, storeModel, type CallState } from "./pilot-store.ts";
import { scoreStage } from "./score.ts";
import { judge, type Endpoint, type Verdict } from "./verdict.ts";
import { walk, type Step } from "./walk.ts";

export const PILOT = "handoff-errors";

const callsOf = (steps: readonly Step[], variant: string | null): CallState[] =>
  steps.flatMap((s) => (s.call !== null && s.planned.variant === variant ? [s.call] : []));

export async function report(store: string) {
  const model = storeModel(store, PILOT);
  const { steps, planted, excluded } = await walk(async (spec) => readCall(store, spec));
  const stages = [];
  const endpoints: Endpoint[] = [];
  const invalid = [];
  const unfinished: string[] = [];
  for (const step of steps) {
    const { id, stage, arm, variant } = step.planned;
    if (step.call === null) {
      if (step.why === "blocked") unfinished.push(id);
      continue;
    }
    if (step.call.state === "invalid") invalid.push({ call: id, reasons: step.call.reasons });
    if (step.call.state !== "done") {
      unfinished.push(id);
      continue;
    }
    // stage 1 has no arm: its note is scored as the clean one
    const score = scoreStage(step.task, stage, arm ?? "clean", step.call.output);
    const wrong = Object.fromEntries(Object.entries(score.slots).filter(([, s]) => s !== "true"));
    stages.push({ call: id, fate: score.fate, wrong });
    if (stage === "stage3" && arm !== null && variant !== null)
      endpoints.push({
        task: step.task.id,
        arm,
        variant,
        passed: score.slots["answer"] === "true",
      });
  }
  const left = excluded.map((e) => e.task);
  const verdict: Verdict =
    unfinished.length > 0
      ? {
          result: "incomplete",
          won: [],
          lost: [],
          cleanRegressions: [],
          reason: `${unfinished.length} call(s) have no answer, ${invalid.length} of them invalid`,
        }
      : judge(endpoints, left);
  return {
    pilot: PILOT,
    model,
    verdict,
    excluded,
    invalid,
    unfinished,
    planted: planted.map(({ task, key, before, after }) => ({ task, key, before, after })),
    stages,
    endpoints,
    cost: {
      stage1: costOf(callsOf(steps, null)),
      baseline: costOf(callsOf(steps, "baseline")),
      check: costOf(callsOf(steps, "check")),
    },
  };
}
