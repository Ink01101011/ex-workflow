// ADLC C3 (ex-workflow #62, docs/adlc/specs/C3-spec.md section 3, W4 to W8): what one answer of the host
// means for a running attempt. Nothing here starts a run, and only a sealed attempt never ran.
import type { Timestamp } from "../common/adlc/types.ts";
import type { CancelAnswer, RunStatus } from "./ports.ts";
import type { Attempt } from "./record.ts";

export type Seen =
  | { from: "status"; answer: RunStatus | { kind: "unreachable" } }
  | { from: "cancel"; answer: CancelAnswer | { kind: "unreachable" } }
  | { from: "receipt"; answer: { kind: "none" | "lost" | "unreachable" } };
export type RecoverAction =
  | "supervise"
  /** ask for a cancel: it seals what never started */
  | "seal"
  | "read-receipt"
  | "end-unstarted"
  | "end-unknown"
  | "wait"
  | "let-go";

/**
 * `since`: when this process first saw the same bad answer. `host`: from facts read after the answer;
 * `sameTable` when its table is the one the launch was made for.
 */
export function recoverStep(
  attempt: Attempt,
  seen: Seen,
  clock: { now: Timestamp; since: Timestamp },
  limits: { unreachableMs: number; receiptGraceMs: number },
  host: { seals: boolean; sameTable: boolean },
): RecoverAction {
  if (attempt.state !== "running" || attempt.outcome) return "let-go";
  // a clock that went back gives a time below 0
  const passed = Date.parse(clock.now) - Date.parse(clock.since);
  const after = (limit: number) => (passed >= Math.max(0, limit) ? "end-unknown" : "wait");
  const proven = host.seals === true && host.sameTable === true;
  const { kind } = seen.answer;
  if (kind === "unreachable") return after(limits.unreachableMs);
  if (seen.from === "receipt")
    return kind === "none" ? after(limits.receiptGraceMs) : "end-unknown";
  if (kind === "fenced") return "let-go";
  if (kind === "finished") return "read-receipt";
  if (seen.from === "status") {
    if (kind === "running") return "supervise";
    if (kind === "absent" && proven) return "seal";
    return "end-unknown";
  }
  if (kind === "stopping") return "wait";
  return kind === "never-started" && proven ? "end-unstarted" : "end-unknown";
}
