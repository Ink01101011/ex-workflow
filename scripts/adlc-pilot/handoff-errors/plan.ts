// The 110 calls and their fixed order.

import type { Arm } from "./score.ts";
import type { Stage } from "./slots.ts";
import { TASKS } from "./tasks.ts";

export interface PlannedCall {
  id: string;
  task: string;
  stage: Stage;
  /** Stage 1 runs once for both arms and both variants. */
  arm: Arm | null;
  variant: "baseline" | "check" | null;
}

export const SEED = 53;

/** mulberry32: a small seeded generator, so that the order is the same on every machine. */
function random(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffle<T>(items: readonly T[], next: () => number): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(next() * (i + 1));
    [out[i], out[j]] = [out[j] as T, out[i] as T];
  }
  return out;
}

/**
 * All of stage 1 first. Then one chain per task, arm and variant, the chains in seeded order, so
 * that neither arm and neither variant always runs first. A chain is never split.
 */
export function callPlan(seed: number = SEED): PlannedCall[] {
  const first: PlannedCall[] = TASKS.map((task) => ({
    id: `${task.id}.stage1`,
    task: task.id,
    stage: "stage1",
    arm: null,
    variant: null,
  }));
  const chains = TASKS.flatMap((task) =>
    (["clean", "error"] as const).flatMap((arm) =>
      (["baseline", "check"] as const).map((variant) => {
        const stages: Stage[] =
          variant === "check" ? ["check", "stage2", "stage3"] : ["stage2", "stage3"];
        return stages.map((stage) => ({
          id: `${task.id}.${arm}.${variant}.${stage}`,
          task: task.id,
          stage,
          arm,
          variant,
        }));
      }),
    ),
  );
  return [...first, ...shuffle(chains, random(seed)).flat()];
}
