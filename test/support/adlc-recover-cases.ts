// The `recover-step` cases: what one answer of the host means for a running attempt (C3-spec section 3).
import type { Attempt } from "../../src/integration/record.ts";
import { recoverStep, type Seen } from "../../src/integration/recover-rules.ts";

export interface RecoverInput {
  attempt: Pick<Attempt, "state" | "outcome">;
  seen: Seen;
  clock: { now: string; since: string };
  limits: { unreachableMs: number; receiptGraceMs: number };
  host: { seals: boolean; sameTable: boolean };
}

export function recoverCheck(input: RecoverInput) {
  const { attempt, seen, clock, limits, host } = input;
  const action = recoverStep(attempt as Attempt, seen, clock, limits, host);
  return { result: { ok: true as const, value: action }, extra: { totals: action } };
}
