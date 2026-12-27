// ex-workflow/integrated: the integrated runtime on host ports (ex-workflow #62,
// docs/adlc/specs/C3-spec.md section 14).
//
// @experimental The names and shapes may change in any release. Proven on a fake host only; that is
// not evidence of enforcement. The fake host and the decision functions are not exported.
export { runIntegrated, type RunResult } from "./run.ts";
export { recoverIntegrated } from "./recover.ts";
export { cancelAttempt, revokeGrant } from "./cancel.ts";
export { requestEffect, authorizeEffect, type EffectRequest, type EffectPermit } from "./effect.ts";
export { answerPending, type PersonAnswer } from "./answer.ts";
export { verifyAgain } from "./verify.ts";
export { recordArtifact } from "./artifact.ts";
export { fileStore, nodeClock, nodeIds, nodeDigest } from "./node-ports.ts";
export { CONTRACT_VERSION } from "../common/adlc/version.ts";

export type * from "./ports.ts";
export type { EvidenceGuard, IntegratedOptions } from "./options.ts";
export type {
  Answer,
  Attempt,
  AttemptOutcome,
  Hold,
  IntegratedRecord,
  MethodologyAt,
  Refusal,
  RefusalCode,
} from "./record.ts";
export type {
  AttemptIdentity,
  AttemptRef,
  AuthorizationRequest,
  BudgetReservation,
  CommitId,
  ContractId,
  Digest,
  DispatchEnvelope,
  ExecutionEvidence,
  ExecutionReport,
  Provenance,
  Timestamp,
  Usage,
} from "../common/adlc/types.ts";
export type { ActionRule, AuthorizationPolicy } from "../common/adlc/authorization-policy.ts";
export type { TrustedEvidenceOptions } from "../interface/trusted-evidence-options.ts";
