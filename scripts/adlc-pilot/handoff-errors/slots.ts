// The named values a stage must write down, with their true values and the values that follow
// from the planted error.

import type { Task, Values } from "./tasks.ts";

/** `stage1` and `check` write a note of facts; `stage2` adds middle results; `stage3` the answer. */
export type Stage = "stage1" | "check" | "stage2" | "stage3";

export function slotsOf(task: Task, stage: Stage): { truth: Values; wrong: Values } {
  const wrongFacts: Values = { ...task.truth, [task.planted.key]: task.planted.value };
  const build = (facts: Values): Values => {
    const solved = task.solve(facts);
    if (stage === "stage1" || stage === "check") return { ...facts };
    if (stage === "stage2") return { ...facts, ...solved.middle };
    return { ...facts, ...solved.middle, answer: solved.answer };
  };
  return { truth: build(task.truth), wrong: build(wrongFacts) };
}
