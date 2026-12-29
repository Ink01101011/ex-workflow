// ex-workflow/profiles: methodology-neutral practices for each item (ex-workflow #63,
// docs/adlc/specs/D1-spec.md section 8).
//
// @experimental The names and shapes may change in any release. Without the runtime there are no
// grants: the policy of `tightenPolicy` binds only a caller that asks for them.
export { withProfiles } from "../interface/profiles.ts";
export { readProfile } from "../common/profiles/read.ts";
export { resolvePlan, type ResolveInput } from "../common/profiles/resolve.ts";
export { planView } from "../common/profiles/view.ts";
export { recordPlan } from "./plan.ts";
export { planOf, type PlanInput } from "../interface/profile-plan.ts";
export { profilePasses, type Pass } from "../interface/profile-passes.ts";
export { profileGuard } from "./guard.ts";
export { tightenPolicy } from "../interface/profile-policy.ts";
export { profileSchema, resolvedPlanSchema } from "./schema.ts";
// how the evidence book is filled; without it no guarded gate opens
export {
  acceptExecution,
  recordDispatch,
  recordSubject,
  type DispatchInput,
  type SubjectInput,
} from "../interface/evidence-state.ts";
// a new version of a profile, from the proposal to the active version and back (ex-workflow #67)
export {
  promotionOptions,
  withPromotion,
  type PromotionSite,
} from "../interface/profile-promotion.ts";
export {
  candidateText,
  readCandidate,
  versionText,
  type Candidate,
  type InstructionRef,
} from "../common/profiles/candidate.ts";
export {
  recordBaseline,
  recordCandidate,
  type BaselineInput,
  type CandidateInput,
  type HashedText,
} from "../interface/profile-candidate.ts";
export { approveCandidate, type ApprovalInput } from "../interface/profile-approval.ts";
export { revokeApproval, type RevocationInput } from "../interface/profile-approval-revoke.ts";
export {
  activateCandidate,
  bindingFor,
  removeVersion,
  rollBack,
  withdrawVersion,
  type Acted,
  type ActivationInput,
  type RollbackInput,
  type VersionInput,
  type VersionUser,
  type VersionUsers,
} from "../interface/profile-versions.ts";
export {
  candidateView,
  dryRun,
  impactView,
  type CandidateWord,
  type Impact,
  type ProfileChange,
} from "../interface/profile-impact.ts";

export type { GuidanceChange, RowChange } from "../common/profiles/dry-run.ts";
export type {
  Act,
  CandidateApproval,
  CandidateRecord,
  CandidateRevocation,
  PromotionBook,
  StoredVersion,
  VersionBase,
} from "../common/profiles/promotion.ts";
export type { ProfileBinding } from "../interface/profile-binding.ts";
export type { EvidenceGuard } from "../integration/options.ts";
export type {
  Guardrail,
  Guidance,
  OperatorWord,
  PlanBook,
  PlanRecord,
  Practice,
  Profile,
  ProfileRef,
  ProfileVersion,
  Requirement,
  ResolvedPlan,
  TaskClass,
} from "../common/profiles/types.ts";
export type { RiskLevel } from "../common/risk/escalation.ts";
export type {
  AttemptIdentity,
  AttemptRef,
  Checked,
  CommitId,
  Digest,
  DispatchEnvelope,
  ExecutionEvidence,
  ExecutionReport,
  Rejection,
  RejectionCode,
  Timestamp,
} from "../common/adlc/types.ts";
export type { ActionRule, AuthorizationPolicy } from "../common/adlc/authorization-policy.ts";
export type { JsonSchema, JsonSchemaDocument } from "../schema/types.ts";
