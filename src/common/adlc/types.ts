// ADLC B2 (ex-workflow #60): the canonical execution, evidence and accounting contract between the
// pure engine and a trusted host. Experimental and internal: no entry point exports it (spec §32).
// The JSON Schema in src/schema/generated.ts (ADLC_DEFINITIONS) is generated from this file.
import type { Brief, Evidence, Handoff } from "../../core/types.ts";

/**
 * A content digest computed by the trusted host; the engine compares digests, it never hashes.
 * @pattern ^sha256:[0-9a-f]{64}$
 */
export type Digest = string;
/**
 * An exact Git commit: 40 hex (SHA-1) or 64 hex (SHA-256).
 * @pattern ^([0-9a-f]{40}|[0-9a-f]{64})$
 */
export type CommitId = string;
/**
 * A UTC timestamp, ISO 8601 with milliseconds, as `nowOf` writes it.
 * @pattern ^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$
 */
export type Timestamp = string;
/**
 * An id as `assertId` accepts it (letters, digits, `.`, `_`, `-`); never contains `/`.
 * @pattern ^[A-Za-z0-9][A-Za-z0-9._-]*$
 */
export type ContractId = string;

/**
 * A non-negative whole measured or reserved quantity (tokens, milliseconds); scripts/gen-schema.mjs emits it as an integer.
 * @minimum 0
 */
export type Count = number;

/**
 * The last event position when a dispatch was decided. It is kept for audit and as the lower bound
 * for "what happened since"; it is never compared for equality.
 * @pattern ^seq:\d+$
 */
export type WorkflowRevision = string;

/** Which execution a document is about. A retry is a new `attemptId` under the same `dispatchId`. */
export interface AttemptRef {
  /** One workflow run (one state lineage). */
  runId: ContractId;
  /** One engine decision to hand `itemId` to a role; rework issues a new dispatch. */
  dispatchId: ContractId;
  itemId: ContractId;
  /** One host execution of the dispatch. */
  attemptId: ContractId;
}
/** An attempt and who runs it. */
export interface AttemptIdentity extends AttemptRef {
  role: ContractId;
  /** The executing agent, as the host identifies it. */
  actor: string;
}
/** What the dispatch was decided against. */
export interface ContractRevisions {
  /** The engine state the dispatch was decided on. */
  workflowRevision: WorkflowRevision;
  /** The methodology/profile configuration revision. */
  profileRevision: string;
  /** The host's digest of the canonical brief. */
  inputDigest: Digest;
}

/** Who stated a fact. Only `host` from a trusted host id is attestation; `agent` is a self-report. */
export type Provenance =
  | { source: "host"; hostId: string }
  | { source: "agent"; actor: string }
  /** recorded by a release before this contract; history, never attestation */
  | { source: "legacy" };

/** Resource use of one attempt. `unknown` has no figures at all: it is never read as 0. */
export type Usage =
  | {
      kind: "actual";
      tokensIn: Count;
      tokensOut: Count;
      durationMs: Count;
      model: string;
      provenance: Provenance;
    }
  | {
      kind: "estimated";
      tokensIn: Count;
      tokensOut: Count;
      durationMs: Count;
      model: string;
      provenance: Provenance;
      /** how the estimate was made */
      basis: string;
    }
  | { kind: "unknown"; reason: string; model?: string; provenance: Provenance };

/** The classified outcome of a completed attempt or of one evidence check. Inconclusive never passes. */
export type AttemptResult = "succeeded" | "failed" | "inconclusive";
/** Attempt states before an outcome is known. */
export type PendingAttemptState = "issued" | "running";
/** Attempt states that end the attempt; none has a successor. */
export type TerminalAttemptState = "completed" | "timed-out" | "cancelled" | "crashed";
export type AttemptState = PendingAttemptState | TerminalAttemptState;

export type ErrorClass =
  | "timeout"
  | "cancelled"
  | "crash"
  | "tool-error"
  | "policy-denied"
  | "budget-exhausted"
  | "infrastructure";
export interface ErrorClassification {
  class: ErrorClass;
  retryable: boolean;
  message: string;
}

/** The host-bound identity of whoever verified an artifact. */
export interface VerifierIdentity {
  actor: string;
  role: ContractId;
  hostId: string;
}

/** `Evidence` bound to an attempt, an exact commit and an artifact digest by the host. */
export interface ExecutionEvidence extends Evidence {
  attemptId: ContractId;
  commit: CommitId;
  artifactDigest: Digest;
  /** digest of the harness (test runner, probe) that produced the result */
  harnessDigest?: Digest;
  result: AttemptResult;
  provenance: Provenance;
  verifier?: VerifierIdentity;
}

/**
 * Permission for one action on one resource within one attempt. Fail closed: anything that does not
 * match exactly, has expired or was already consumed (`use: "once"`) is denied.
 */
export interface AuthorizationGrant {
  grantId: ContractId;
  /** e.g. `git:owner/repo#branch` */
  resource: string;
  /** e.g. `git.push` */
  action: string;
  actor: string;
  attempt: AttemptRef;
  /** the workflow revision the grant was decided on; audit and event bound, not compared */
  workflowRevision: WorkflowRevision;
  /** the host's digest of the brief text that was approved */
  inputDigest: Digest;
  /** the profile the approval was given under */
  profileRevision: string;
  /** the engine decision or approver that issued it */
  issuedBy: string;
  issuedAt: Timestamp;
  expiresAt: Timestamp;
  /** `once`: consumed by its first use; `attempt`: reusable until it expires, within its attempt */
  use: "once" | "attempt";
}
/** What the host asks to do, checked against a grant. */
export interface AuthorizationRequest {
  resource: string;
  action: string;
  actor: string;
  attempt: AttemptRef;
  /** the digest of the brief text as it is now */
  inputDigest: Digest;
  /** the profile as it is now */
  profileRevision: string;
}

/** Tokens and wall clock held for one attempt before it runs. */
export interface BudgetReservation {
  /** `accountingKey(attempt)`: unique per attempt */
  key: string;
  tokens: Count;
  wallclockMs: Count;
}

/** Engine → host: run this attempt. */
export interface DispatchEnvelope {
  contractVersion: number;
  kind: "dispatch";
  identity: AttemptIdentity;
  revisions: ContractRevisions;
  brief: Brief;
  reservation: BudgetReservation;
  grants: AuthorizationGrant[];
  issuedAt: Timestamp;
  /** the attempt times out at this instant (checked with an injected `now`) */
  deadlineAt?: Timestamp;
}

/** Host → engine: what the host observed about an attempt. The handoff inside is the agent's untrusted report. */
export interface ExecutionReport {
  contractVersion: number;
  kind: "execution-report";
  identity: AttemptIdentity;
  inputDigest: Digest;
  reportedBy: { hostId: string };
  state: AttemptState;
  /** required when `state` is `completed`, absent otherwise */
  result?: AttemptResult;
  error?: ErrorClassification;
  usage: Usage;
  startedAt?: Timestamp;
  endedAt?: Timestamp;
  observedAt: Timestamp;
  evidence: ExecutionEvidence[];
  handoff?: Handoff;
}

/** Why the contract refused a document, a transition, a grant or a ledger operation. */
export type RejectionCode =
  | "unknown-schema"
  | "invalid-shape"
  | "wrong-dispatch"
  | "wrong-attempt"
  | "forged-attestation"
  | "wrong-artifact"
  | "stale-evidence"
  | "duplicate-usage"
  | "unsupported-transition"
  | "unknown-key"
  | "grant-denied";
export interface Rejection {
  code: RejectionCode;
  /** JSON pointer to the offending value ("/" for the whole input) */
  path: string;
  message: string;
}
/** Every contract check answers with a value or the full list of rejections; it never throws on bad input. */
export type Checked<T> = { ok: true; value: T } | { ok: false; rejections: Rejection[] };
