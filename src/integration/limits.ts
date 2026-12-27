// ADLC C3 (ex-workflow #62, docs/adlc/specs/C3-spec.md section 7): how much the run loop may start.
import type { IntegratedRecord } from "./record.ts";

/** What is no number, or below 0, gives no place. */
const whole = (n: number): number => (n > 0 ? Math.floor(n) : 0);

/** How many new attempts may be made. Each open attempt has a place, also one that is queued. */
export function freePlaces(
  record: IntegratedRecord | undefined,
  capacity: number,
  maxParallel: number,
): number {
  const open = Object.values(record?.attempts ?? {}).filter((a) => !a.outcome).length;
  return Math.max(0, Math.min(whole(capacity), whole(maxParallel) - open));
}

/** So long a run may take when the operator says nothing. */
export const ATTEMPT_MS = 3_600_000;
