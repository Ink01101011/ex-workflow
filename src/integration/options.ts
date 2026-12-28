// ADLC C3 (ex-workflow #62, docs/adlc/specs/C3-spec.md section 12): what the operator sets. Types only.
import type { AuthorizationPolicy } from "../common/adlc/authorization-policy.ts";
import type { Timestamp } from "../common/adlc/types.ts";
import type { Brief, Methodology, Role, WorkItem, WorkflowState } from "../core/types.ts";
import type { AuthorizationSetup } from "../interface/authorization-current.ts";
import type { TrustedEvidenceOptions } from "../interface/trusted-evidence-options.ts";
import type { DigestPort } from "./ports.ts";
import type { MethodologyAt } from "./record.ts";

/**
 * What guards the gates of a job, for a guard that asks more than the settings of `withTrustedEvidence`
 * can say. `profileGuard` of `ex-workflow/profiles` makes one.
 */
export interface EvidenceGuard<N extends string = string> {
  /** Canonical text of all it decides by; a change makes the runtime look at old passes again. */
  text: string;
  /** the same hosts as in the options, or nothing starts */
  trustedHosts: readonly string[];
  wrap(methodology: Methodology<unknown, N>): Methodology<unknown, N>;
  /** the passes after `since` that nobody confirmed */
  passes(state: WorkflowState<N>, since: number): { item: string; gate: string; seq: number }[];
  /**
   * Why no run may start for this item now, empty when one may: what its gate would ask for is not
   * settled any more. Each message says what leads out. Asked at every start, not only the first.
   */
  startProblems(state: WorkflowState<N>, itemId: string): string[];
  /** Kinds that count as a review for this item. */
  reviewKinds(state: WorkflowState<N>, itemId: string): string[];
  policy(base: AuthorizationPolicy): AuthorizationPolicy;
}

export interface IntegratedOptions<N extends string = string> {
  /** not wrapped; the runtime does that (D17) */
  methodologyAt: MethodologyAt<N>;
  trustedHosts: string[];
  /** a job whose items have plans of profiles needs a guard */
  evidence: Omit<TrustedEvidenceOptions, "trustedHosts"> | "none" | { guard: EvidenceGuard<N> };
  /** event position up to which a person has looked at untrusted passes; default 0 */
  trustSince?: number;
  policy: AuthorizationPolicy;
  /** facts of the methodology outside the brief (C5 D10) */
  facts: AuthorizationSetup<N>["facts"];
  /** whether an event may have changed `facts`; give it when they can return to an old value (C5 D11) */
  factsChanged?: AuthorizationSetup<N>["factsChanged"];
  /** the action a run needs a grant for before it starts; undefined when it needs none */
  startGrant(brief: Brief): { action: string; resource: string } | undefined;
  actorFor(item: WorkItem, role: Role): string;
  modelFor(item: WorkItem, role: Role): string;
  /** the evidence kinds a run is started to bring; missing or undefined means every kind (C5 D35a) */
  kindsFor?(item: WorkItem, role: Role): string[] | undefined;
  /** default 1 */
  maxParallel?: number;
  advisory?: boolean;
  /** default 3,600,000 */
  attemptMs?: number;
  /** default 120,000 */
  leaseMs?: number;
  /** default 30,000 */
  skewMs?: number;
  /** default 1,000 */
  pollMs?: number;
  /** default 900,000 */
  unreachableMs?: number;
  /** default 60,000 */
  receiptGraceMs?: number;
  /** default "detach" */
  onInterrupt?: "detach" | "cancel";
}
export interface UseInput<N extends string> {
  options: IntegratedOptions<N>;
  now: Timestamp;
  sha256: DigestPort["sha256"];
}
