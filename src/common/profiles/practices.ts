// ADLC D1 (ex-workflow #63, spec section 2): the closed words of a profile and the key of a practice.
import { deepFreeze } from "../deep-freeze.ts";
import type { RiskLevel } from "../risk/escalation.ts";
import type { Practice } from "./types.ts";

/** Lowest first. A test compares it with RISK_LEVELS, which would bring the core into this folder. */
export const LEVELS: readonly RiskLevel[] = /* @__PURE__ */ deepFreeze([
  "low",
  "medium",
  "high",
  "critical",
]);

/** What a `choice` may be about, and its values. */
export const TOPICS: Readonly<Record<string, readonly string[]>> = /* @__PURE__ */ deepFreeze({
  "test-order": ["test-first", "test-after"],
  behaviour: ["keep", "change"],
  prototype: ["throw-away", "keep"],
  design: ["one", "alternatives"],
});

/** Lower case. A profile that names one is refused: it must not depend on a model. */
export const MODEL_NAMES: readonly string[] = /* @__PURE__ */ deepFreeze([
  "claude",
  "gpt",
  "gemini",
  "llama",
  "mistral",
  "opus",
  "sonnet",
  "haiku",
]);

export const SECURITY_REVIEW = "security-review";

/** Two practices with the same key are the same demand. */
export function keyOf(practice: Practice): string {
  switch (practice.kind) {
    case "acceptance":
    case "grounding":
      return practice.kind;
    case "check":
    case "review":
    case "record":
      return `${practice.kind}:${practice.evidence}`;
    case "approval":
      return `approval:${practice.by === "human" ? "human" : practice.by.capability}`;
    case "action":
      return `action:${practice.action}`;
    case "choice":
      return `choice:${practice.topic}`;
    default:
      return practice.text;
  }
}
