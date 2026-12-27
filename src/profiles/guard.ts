// ADLC D1 (ex-workflow #63, docs/adlc/specs/D1-spec.md section 8): the profiles of a site as the guard
// that `ex-workflow/integrated` takes. The runtime knows its type only and imports nothing from here.
import { canonicalJson } from "../common/adlc/canonical.ts";
import { failInput } from "../core/errors.ts";
import type { EvidenceGuard } from "../integration/options.ts";
import { profileBinding, type ProfileBinding } from "../interface/profile-binding.ts";
import { standingOf } from "../interface/profile-gate.ts";
import { profilePasses } from "../interface/profile-passes.ts";
import { tightenPolicy } from "../interface/profile-policy.ts";
import { closedSettings, evidenceSettings } from "../interface/profile-settings.ts";
import { withProfiles } from "../interface/profiles.ts";
import { itemOf } from "../interface/untrusted-passes.ts";

/** The guard of a job whose items have plans: `evidence: { guard: profileGuard(binding) }`. */
export function profileGuard<N extends string = string>(binding: ProfileBinding): EvidenceGuard<N> {
  const b = profileBinding(binding);
  const text = canonicalJson(b);
  if (!text.ok)
    return failInput("profileGuard: the binding is no canonical JSON", "use plain text in it");
  return {
    text: text.value,
    trustedHosts: b.trustedHosts,
    wrap: (methodology) => withProfiles(methodology, b),
    passes: (state, since) => profilePasses(state, b, since),
    // the settings by which the gate itself judges the item now
    reviewKinds(state, itemId) {
      const item = itemOf(state, itemId);
      const plan = item && standingOf(state, item, b).plan;
      const { review, reviews = [] } = plan ? evidenceSettings(plan, b) : closedSettings(b);
      return [review, ...reviews].map((r) => r.kind);
    },
    policy: (base) => tightenPolicy(base, b.profiles),
  };
}
