// Test support for promotion jobs (ADLC E5, #67): one item with a candidate, taken through each of
// the six methodologies by a fake host. The digest function comes from the test: nothing here hashes.
import { COMMIT, sampleAttempt, sampleDispatch, sampleReport } from "../common/adlc/fixtures.ts";
import type { Checked, Digest } from "../common/adlc/types.ts";
import { deepFreeze } from "../common/deep-freeze.ts";
import {
  candidateText,
  PROMOTION_KINDS,
  versionText,
  type Candidate,
} from "../common/profiles/candidate.ts";
import type { Practice, Profile } from "../common/profiles/types.ts";
import { addItem } from "../core/items/record.ts";
import { approveCandidate, type ApprovalInput } from "./profile-approval.ts";
import { acceptExecution, recordSubject } from "./evidence-state.ts";
import type { WorkflowState } from "../core/types.ts";
import type { ProfileBinding } from "./profile-binding.ts";
import {
  promotionBook,
  recordBaseline,
  recordCandidate,
  type BaselineInput,
} from "./profile-candidate.ts";
import { promotionOptions, withPromotion, type PromotionSite } from "./profile-promotion.ts";
import {
  AUDITOR,
  bindingOf,
  FEATURE,
  GATE,
  HARNESS,
  HOSTS,
  must,
  NOW,
  Run,
  type AnyMethodology,
  type Flow,
  type ItemOf,
  type Worker,
} from "./profiles.fixtures.ts";
import { withTrustedEvidence } from "./trusted-evidence.ts";

export type Sha = (text: string) => Digest;

/** The three checks, in the order in which `proven` runs them. */
export const CHECKS: string[] = [
  PROMOTION_KINDS.heldOut,
  PROMOTION_KINDS.regression,
  PROMOTION_KINDS.security,
];

export const promotionSite = (flow: Flow, over: Partial<PromotionSite> = {}): PromotionSite => ({
  gates: [{ id: GATE, stage: flow.gate }],
  harness: { heldOut: [HARNESS], regression: [HARNESS], security: [HARNESS] },
  trustedHosts: HOSTS,
  ...over,
});

/** The next version of a profile, with these practices more. */
export const nextOf = (profile: Profile, more: Practice[] = [], version = 1): Profile => ({
  ...profile,
  version: profile.version + version,
  practices: [...profile.practices, ...more],
});

export const candidateOf = (profile: Profile, over: Partial<Candidate> = {}): Candidate => ({
  v: 1,
  profile,
  author: "eve",
  origin: { kind: "person", ref: "retro 12" },
  ...over,
});

export const baselineInput = (binding: ProfileBinding, sha: Sha): BaselineInput => ({
  binding,
  texts: Object.fromEntries(
    binding.profiles.map((profile) => {
      const text = must(versionText({ profile, checks: {}, instructions: [] }));
      return [`${profile.id}@${profile.version}`, { text, digest: sha(text) }];
    }),
  ),
  by: "kk",
  reason: "as it runs today",
});

export interface PromotionSetup {
  site?: PromotionSite;
  /** Another methodology for the job than the one with the gate. */
  methodology?: (plain: AnyMethodology, site: PromotionSite) => AnyMethodology;
  item?: ItemOf;
}

/** The policy of the gate alone, as the runtime judges it: this gate opens while a look is out. */
export const policyOnly = (plain: AnyMethodology, own: PromotionSite): AnyMethodology => {
  const { defaultStages } = withPromotion(plain, own);
  return withTrustedEvidence({ ...plain, defaultStages }, promotionOptions(own));
};

/** One item in a promotion job. `s` is the present state; each step replaces it. */
export class PromotionRun extends Run {
  readonly site: PromotionSite;
  readonly sha: Sha;

  constructor(flow: Flow, sha: Sha, { site, methodology, item }: PromotionSetup = {}) {
    const own = site ?? promotionSite(flow);
    const make = methodology ?? withPromotion;
    super(flow, {
      // only the kinds are read, for the harness of the evidence
      binding: bindingOf(flow, { harness: Object.fromEntries(CHECKS.map((k) => [k, [HARNESS]])) }),
      around: () => make(flow.plain(), own),
      ...(item ? { item } : {}),
    });
    this.site = own;
    this.sha = sha;
  }
  baseline(binding = bindingOf(this.flow)): this {
    this.s = deepFreeze(must(recordBaseline(this.s, baselineInput(binding, this.sha), NOW)));
    return this;
  }
  candidate(candidate: unknown, by = "kk"): this {
    this.s = deepFreeze(must(recordCandidate(this.s, { item: this.id, candidate, by }, NOW)));
    return this;
  }
  /** The text of the present candidate. */
  get text(): string {
    return must(candidateText(must(promotionBook(this.s)).candidates[this.id]!.at(-1)!));
  }
  /** The subject with the digest of the candidate, as the host records it. */
  candidateSubject(digest = this.sha(this.text), by: Worker = this.worker): this {
    const subject = { artifactDigest: digest, commit: COMMIT, stage: "delivered" as const };
    const input = { item: this.id, ...subject, hostId: HOSTS[0]!, by };
    this.s = deepFreeze(must(recordSubject(this.s, input, HOSTS, NOW)));
    return this;
  }
  /** Good evidence of these kinds for the candidate. */
  proven(kinds: string[] = [...CHECKS, PROMOTION_KINDS.review], reviewer = AUDITOR): this {
    const artifactDigest = this.sha(this.text);
    for (const kind of kinds)
      this.evidence(kind, kind === PROMOTION_KINDS.review ? reviewer : undefined, (e) =>
        Object.assign(e, { artifactDigest }),
      );
    return this;
  }
  /** The whole way to a passed gate, at the lowest risk. */
  toPass(candidate: unknown, reviewer = AUDITOR): this {
    this.candidate(candidate).toGate().candidateSubject().assess("low");
    return this.proven(undefined, reviewer).finish().decide();
  }
  /** What the person was shown, who approves and why, with no row that gets looser. */
  word(over: Partial<ApprovalInput> = {}): ApprovalInput {
    const given = { text: this.text, digest: this.sha(this.text) };
    return { item: this.id, given, by: "kk", reason: "it is better", rows: [], ...over };
  }
  tryApprove(over: Partial<ApprovalInput> = {}, site = this.site): Checked<WorkflowState<any>> {
    return approveCandidate(this.s, this.word(over), site, NOW);
  }
  approve(over: Partial<ApprovalInput> = {}): this {
    this.s = deepFreeze(must(this.tryApprove(over)));
    return this;
  }
  /** Another item of a kanban job, in the present state of this one. */
  twin(id: string, attempts: number): PromotionRun {
    const by = "service-request-manager";
    const twin = Object.create(PromotionRun.prototype) as PromotionRun;
    Object.assign(twin, this, { id, attempts });
    const s = addItem(this.s, { id, title: "x", weight: 1, ...FEATURE }, by, NOW);
    twin.s = deepFreeze(this.m.ceremonies.replenishment!(s, { by, now: NOW, items: [id] }).state);
    return twin;
  }
  /** One run for the candidate that ended like this; without `result` it brought no evidence. */
  ended(
    attemptId: string,
    outcome: string,
    { kinds, result }: { kinds?: string[]; result?: string } = {},
  ): this {
    type Loose = Record<string, any>;
    const d = sampleDispatch() as unknown as Loose;
    const a = sampleAttempt() as unknown as Loose;
    const r = sampleReport() as unknown as Loose;
    for (const x of [d.identity, r.identity])
      Object.assign(x, this.worker, { attemptId, itemId: this.id });
    Object.assign(a.ref, { attemptId, itemId: this.id });
    d.brief.item.id = this.id;
    d.reservation.key = `run-1/d-1/${attemptId}`;
    // of the time when the run was sent, which may be long ago
    const sent = this.events("evidence.dispatched").find((e) => e.id === d.reservation.key);
    d.revisions.workflowRevision = `seq:${sent?.seq ?? this.s.events.at(-1)!.seq}`;
    if (outcome === "crashed") {
      r.state = outcome;
      delete r.result;
    } else r.result = outcome;
    const [e] = r.evidence as [Loose];
    const artifactDigest = this.sha(this.text);
    const kind = kinds?.[0] ?? PROMOTION_KINDS.heldOut;
    Object.assign(e, { kind, attemptId, artifactDigest, harnessDigest: HARNESS, result });
    delete e.verifier;
    if (result === undefined) r.evidence = [];
    this.sent(this.worker, attemptId, kinds);
    const ctx = { dispatch: d, attempt: a, trustedHosts: HOSTS };
    this.s = deepFreeze(must(acceptExecution(this.s, r as never, ctx as never, NOW)).state);
    return this;
  }
}
