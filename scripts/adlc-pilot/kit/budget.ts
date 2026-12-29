import { totalTokens } from "./meter.ts";
import type { Checked, KeptRun } from "./types.ts";

export const STOP_FACTOR = 1.5;

export interface Budget {
  estimateTokens: number;
  unknownRunTokens?: number;
}

const no = (reason: string): Checked<number> => ({ ok: false, reason });
const isAmount = (v: unknown): v is number => Number.isFinite(v) && (v as number) > 0;

/**
 * May another run start? No once the kept runs have cost 1.5 times the estimate. A run of
 * unknown cost stops the pilot until a person says what to charge for it.
 */
export function checkBudget(budget: Budget, runs: readonly KeptRun[]): Checked<number> {
  const { estimateTokens, unknownRunTokens } = budget;
  if (!isAmount(estimateTokens)) return no("estimateTokens is not a positive number");
  if (unknownRunTokens !== undefined && !isAmount(unknownRunTokens))
    return no("unknownRunTokens is not a positive number");
  let spent = 0;
  for (const { manifest } of runs) {
    const cost = totalTokens(manifest.meter);
    if ("value" in cost) spent += cost.value;
    else if (unknownRunTokens !== undefined) spent += unknownRunTokens;
    else return no(`the cost of ${manifest.runId} is unknown (${cost.unknown})`);
  }
  const limit = STOP_FACTOR * estimateTokens;
  if (!(spent < limit)) return no(`${spent} tokens spent, the stop is at ${limit}`);
  return { ok: true, value: spent };
}
