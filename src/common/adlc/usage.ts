import type { Accounting } from "../../core/types.ts";
import type { AttemptIdentity, Timestamp, Usage } from "./types.ts";

/**
 * The `Accounting` line `complete()` records for an attempt's usage, or `undefined` for `unknown`
 * usage: an unknown figure is never written as 0 tokens.
 */
export function usageToAccounting(
  identity: AttemptIdentity,
  usage: Usage,
  startedAt: Timestamp,
  endedAt: Timestamp,
): Accounting | undefined {
  if (usage.kind === "unknown") return undefined;
  return {
    item: identity.itemId,
    role: identity.role,
    model: usage.model,
    tokensIn: usage.tokensIn,
    tokensOut: usage.tokensOut,
    durationMs: usage.durationMs,
    startedAt,
    endedAt,
    ...(usage.kind === "estimated" ? { estimate: true } : {}),
  };
}

/** Reads a line written before this contract: `legacy` provenance, never host attestation. */
export function usageFromAccounting(line: Accounting): Usage {
  const figures = {
    tokensIn: line.tokensIn,
    tokensOut: line.tokensOut,
    durationMs: line.durationMs,
    model: line.model,
    provenance: { source: "legacy" as const },
  };
  return line.estimate === true
    ? { kind: "estimated", ...figures, basis: "legacy estimate (Accounting.estimate)" }
    : { kind: "actual", ...figures };
}
