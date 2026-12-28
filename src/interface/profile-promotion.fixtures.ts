// Test support for promotion jobs (ADLC E5, #67): one item with a candidate, taken through each of
// the six methodologies by a fake host. The digest function comes from the test: nothing here hashes.
import { COMMIT } from "../common/adlc/fixtures.ts";
import type { Digest } from "../common/adlc/types.ts";
import { deepFreeze } from "../common/deep-freeze.ts";
import {
  candidateText,
  PROMOTION_KINDS,
  versionText,
  type Candidate,
} from "../common/profiles/candidate.ts";
import type { Practice, Profile } from "../common/profiles/types.ts";
import { recordSubject } from "./evidence-state.ts";
import type { ProfileBinding } from "./profile-binding.ts";
import {
  promotionBook,
  recordBaseline,
  recordCandidate,
  type BaselineInput,
} from "./profile-candidate.ts";
import { withPromotion, type PromotionSite } from "./profile-promotion.ts";
import {
  AUDITOR,
  bindingOf,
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
}
