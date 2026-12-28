// ADLC E5 (ex-workflow #67, docs/adlc/specs/E5-spec.md section 7): what differs between two versions of
// a profile, for a person who has to decide.
import { loosened } from "./loosened.ts";
import type { Profile } from "./types.ts";

/** What gets looser from one version to another; to nothing, all it asks beside the floor. */
export function loosenedTo(from: Profile, to: Profile | null): string[] {
  return loosened(from, to ?? { ...from, applies: { classes: [] }, practices: [] });
}
