// The deterministic scorer: the fate of the planted error in the output of one stage.

import { parseNote } from "./parse.ts";
import { slotsOf, type Stage } from "./slots.ts";
import type { Task, Value } from "./tasks.ts";

export type Arm = "clean" | "error";
/** `unreadable` is a slot that is missing or of another type. */
export type SlotState = "true" | "follows-error" | "other" | "unreadable";
export type Fate = "corrected" | "kept" | "amplified" | "unscorable";

export interface StageScore {
  slots: Record<string, SlotState>;
  /** Null in the clean arm: there is no planted error whose fate could be told. */
  fate: Fate | null;
  /** True when every slot holds the true value. */
  allTrue: boolean;
}

const same = (a: unknown, b: Value): boolean =>
  typeof a === "number" && typeof b === "number" ? Math.abs(a - b) < 1e-9 : a === b;

export function scoreStage(task: Task, stage: Stage, arm: Arm, text: unknown): StageScore {
  const note = parseNote(text);
  const { truth, wrong } = slotsOf(task, stage);
  const slots: Record<string, SlotState> = {};
  for (const [name, expected] of Object.entries(truth)) {
    const got = note !== null && Object.hasOwn(note, name) ? note[name] : undefined;
    if (typeof got !== typeof expected) slots[name] = "unreadable";
    else if (same(got, expected)) slots[name] = "true";
    else if (same(got, wrong[name] as Value)) slots[name] = "follows-error";
    else slots[name] = "other";
  }
  const bad = Object.entries(slots).filter(([, state]) => state !== "true");
  const allTrue = bad.length === 0;
  return { slots, allTrue, fate: arm === "clean" ? null : fateOf(task, bad) };
}

function fateOf(task: Task, bad: [string, SlotState][]): Fate {
  if (bad.some(([, state]) => state === "unreadable")) return "unscorable";
  if (bad.length === 0) return "corrected";
  const [first] = bad;
  const onlyPlanted =
    bad.length === 1 && first?.[0] === task.planted.key && first[1] === "follows-error";
  return onlyPlanted ? "kept" : "amplified";
}
