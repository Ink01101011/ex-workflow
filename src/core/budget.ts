import type { Accounting, Budget, WorkflowState } from "./types.ts";
import { validWeight } from "./weight.ts";

/** Frozen: shared by every caller; copy it (`{ ...ZERO_SPENT }`) to get a mutable record. */
export const ZERO_SPENT: Required<Budget> = /* @__PURE__ */ Object.freeze({
  tokens: 0,
  turns: 0,
  wallclockMs: 0,
});

type Usage = Pick<Accounting, "tokensIn" | "tokensOut" | "durationMs">;

export function addSpent(spent: Required<Budget>, acc: Usage): Required<Budget> {
  return {
    tokens: spent.tokens + acc.tokensIn + acc.tokensOut,
    turns: spent.turns + 1,
    wallclockMs: spent.wallclockMs + acc.durationMs,
  };
}

export function remaining(budget: Budget, spent: Required<Budget>): Budget {
  const out: Budget = {};
  if (budget.tokens !== undefined) out.tokens = Math.max(0, budget.tokens - spent.tokens);
  if (budget.turns !== undefined) out.turns = Math.max(0, budget.turns - spent.turns);
  if (budget.wallclockMs !== undefined)
    out.wallclockMs = Math.max(0, budget.wallclockMs - spent.wallclockMs);
  return out;
}

export function isExhausted(budget: Budget, spent: Required<Budget>): boolean {
  return (
    (budget.tokens !== undefined && spent.tokens >= budget.tokens) ||
    (budget.turns !== undefined && spent.turns >= budget.turns) ||
    (budget.wallclockMs !== undefined && spent.wallclockMs >= budget.wallclockMs)
  );
}

export type EstimateMode = "per-weight" | "per-call";

export function estimateTokens(
  state: WorkflowState<string>,
  weight: number | undefined,
  fallbackPerWeight?: number,
  mode?: EstimateMode,
): number;
export function estimateTokens(
  state: WorkflowState,
  weight: number | undefined,
  fallbackPerWeight?: number,
  mode?: EstimateMode,
): number;
export function estimateTokens(
  state: WorkflowState<string>,
  weight: number | undefined,
  fallbackPerWeight = 20000,
  mode: EstimateMode = "per-weight",
): number {
  const w = validWeight(weight) ?? 1;
  const samples: number[] = [];
  for (const a of state.accounting) {
    if (a.estimate === true) continue;
    const total = a.tokensIn + a.tokensOut;
    if (mode === "per-call") {
      samples.push(total);
      continue;
    }
    const iw = validWeight(state.items[a.item]?.weight);
    if (iw === undefined) continue;
    samples.push(total / iw);
  }
  if (samples.length === 0) return mode === "per-call" ? fallbackPerWeight : fallbackPerWeight * w;
  samples.sort((x, y) => x - y);
  const mid = Math.floor(samples.length / 2);
  const median = samples.length % 2 ? samples[mid]! : (samples[mid - 1]! + samples[mid]!) / 2;
  return Math.round(mode === "per-call" ? median : median * w);
}
