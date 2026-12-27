// ADLC D1 (ex-workflow #63, docs/adlc/specs/D1-spec.md): practice profiles as data. Experimental.
// The JSON Schema in src/schema/generated.ts (PROFILES_DEFINITIONS) is generated from this file.
import type { Count, Timestamp } from "../adlc/types.ts";
import type { RiskLevel } from "../risk/escalation.ts";

export type TaskClass =
  | "bug-fix"
  | "feature"
  | "refactor"
  | "investigation"
  | "performance"
  | "experiment"
  | "release";

/** Whole number, at least 1. */
export type ProfileVersion = Count;
/** "<id>@<version>" */
export type ProfileRef = string;

export type Practice =
  | { kind: "acceptance"; optional?: boolean }
  | { kind: "grounding"; optional?: boolean }
  | { kind: "check"; evidence: string; from?: RiskLevel; optional?: boolean }
  | { kind: "review"; evidence: string; from?: RiskLevel; optional?: boolean }
  | { kind: "record"; evidence: string; from?: RiskLevel; optional?: boolean }
  | {
      kind: "approval";
      by: "human" | { capability: string };
      from?: RiskLevel;
      optional?: boolean;
    }
  | {
      kind: "action";
      action: string;
      issuer: "human" | { capability: string };
      use: "once" | "attempt";
      maxTtlMs: number;
    }
  | { kind: "choice"; topic: string; value: string }
  | { kind: "constraint"; text: string }
  | { kind: "advice"; text: string };

export interface Profile {
  id: string;
  version: ProfileVersion;
  title: string;
  /** `from`: lowest level at which the guardrails of this profile are asked. Default "low". */
  applies: { classes: TaskClass[]; from?: RiskLevel };
  practices: Practice[];
}

/** A practice the engine checks, with its level and whether it may be dropped filled in. */
export type Guardrail = Exclude<Practice, { kind: "choice" | "constraint" | "advice" }> & {
  from: RiskLevel;
  optional: boolean;
};

/** One guardrail after combining. */
export interface Requirement {
  key: string;
  practice: Guardrail;
  /** Who asks: "floor", "operator" or profile refs; sorted, no doubles. */
  sources: string[];
}
/** Text for the worker; nothing checks it. */
export interface Guidance {
  kind: "choice" | "constraint" | "advice";
  text: string;
  sources: string[];
}

export interface OperatorWord {
  by: string;
  reason: string;
  class?: TaskClass;
  /** This level is taken as reached, whatever the assessment says. */
  atLeast?: RiskLevel;
  /** Ids of offered profiles to use beside those of the class. */
  add?: string[];
  /** Keys of requirements that every source calls optional. */
  drop?: string[];
}

export interface ResolvedPlan {
  v: 1;
  item: string;
  class: TaskClass;
  /** The classes the item itself names, sorted. */
  named: TaskClass[];
  profiles: ProfileRef[];
  requirements: Requirement[];
  guidance: Guidance[];
  operator?: OperatorWord;
}

export interface PlanRecord {
  plan: ResolvedPlan;
  by: string;
  /** What was known then; for the reader, never compared. */
  found: { level: RiskLevel; assessment: string | null };
  /** The rows of the plan before that this one lacks or loosens, as they were; the operator let them go. */
  gone?: Requirement[];
  seq: number;
  at: Timestamp;
}
/** state.ext["adlc-profiles"]; the last record of an item is its plan, the others stay for audit. */
export interface PlanBook {
  version: 1;
  items: Record<string, PlanRecord[]>;
}
