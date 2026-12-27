// ADLC D1 (ex-workflow #63, docs/adlc/specs/D1-spec.md section 8): who guards the gates of a job. The
// operator gives the settings of #61 or a guard that knows more; the runtime asks both in one way.
import { canonicalJson } from "../common/adlc/canonical.ts";
import type { DigestPort } from "./ports.ts";
import type { Digest } from "../common/adlc/types.ts";
import type { WorkflowState } from "../core/types.ts";
import { readExt } from "../interface/ext.ts";
import { withTrustedEvidence } from "../interface/trusted-evidence.ts";
import { untrustedPasses } from "../interface/untrusted-passes.ts";
import type { EvidenceGuard, IntegratedOptions } from "./options.ts";
import type { Refusal } from "./record.ts";

type Given<N extends string> = Pick<IntegratedOptions<N>, "evidence" | "trustedHosts">;

/** Where the plans of `ex-workflow/profiles` are; the runtime imports nothing of it. */
const PLAN_BOOK = "adlc-profiles";
/** The entry policy of their stages. */
const PLAN_POLICY = "profile-plan";

/** The guard the operator gave. Without a type check of the caller there may be anything here. */
const givenGuard = <N extends string>(
  evidence: Given<N>["evidence"] | null | undefined,
): EvidenceGuard<N> | undefined =>
  typeof evidence === "object" && evidence && "guard" in evidence ? evidence.guard : undefined;

/** The guard of these options; `undefined` when the operator wants none. */
export function guardOf<N extends string>({
  evidence,
  trustedHosts,
}: Given<N>): Omit<EvidenceGuard<N>, "text"> | undefined {
  if (evidence === "none") return undefined;
  const given = givenGuard(evidence);
  if (given) return given;
  const own = evidence as Exclude<typeof evidence, { guard: unknown }>;
  const settings = { ...own, trustedHosts };
  return {
    trustedHosts,
    wrap: (methodology) => withTrustedEvidence(methodology, settings),
    passes: (state, since) => untrustedPasses(state, settings, since),
    startProblems: () => [],
    reviewKinds: () => [own.review, ...(own.reviews ?? [])].map((r) => r.kind),
    policy: (base) => base,
  };
}

/** Names the guard in the state: another one has to look at the whole log again. */
export function guardDigest<N extends string>(
  { evidence, trustedHosts }: Given<N>,
  sha256: DigestPort["sha256"],
): Digest | undefined {
  const given = givenGuard(evidence);
  if (given) return sha256(given.text);
  const text = canonicalJson({ evidence, trustedHosts });
  return text.ok ? sha256(text.value) : undefined;
}

/** A job of `withProfiles`, also one that has no plan yet. */
const asksForPlans = (state: WorkflowState<string>): boolean =>
  state.stages.some((s) => s.entryPolicy.some((p) => p.kind === "custom" && p.id === PLAN_POLICY));

/**
 * Why nothing may be decided with these options: a job with plans would lose what they ask for, or
 * the guard and the runtime would believe different hosts.
 */
export function guardProblems<N extends string>(
  state: WorkflowState<N>,
  { evidence, trustedHosts }: Given<N>,
): Refusal[] {
  const no = (path: string, message: string): Refusal[] => [
    { code: "engine-refused", path, message },
  ];
  const guard = givenGuard(evidence);
  if (!guard)
    return readExt(state, PLAN_BOOK) !== undefined || asksForPlans(state)
      ? no("/options/evidence", "the items have plans of profiles, and the options give no guard")
      : [];
  const same =
    guard.trustedHosts.every((h) => trustedHosts.includes(h)) &&
    trustedHosts.every((h) => guard.trustedHosts.includes(h));
  return same ? [] : no("/options/trustedHosts", "the guard trusts other hosts than the options");
}

/** The passes of a guarded gate that nobody has looked at: nothing starts then. */
export function passProblems<N extends string>(
  state: WorkflowState<N>,
  options: Given<N>,
  since: number,
): Refusal[] {
  const passes = guardOf(options)?.passes(state, since) ?? [];
  return passes.map(({ item, gate, seq }) => ({
    code: "untrusted-pass",
    path: `/events/${seq}`,
    message: `item "${item}" passed gate "${gate}" at seq:${seq} without trusted evidence`,
  }));
}

/** Why the guard lets no run of the item start now; a later run is asked about like the first. */
export function startProblems<N extends string>(
  state: WorkflowState<N>,
  options: Given<N>,
  itemId: string,
): Refusal[] {
  const problems = guardOf(options)?.startProblems(state, itemId) ?? [];
  return problems.map((message) => ({ code: "engine-refused", path: "/plan", message }));
}
