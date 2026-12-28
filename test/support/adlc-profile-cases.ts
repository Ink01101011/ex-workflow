// The shared cases of practice profiles (#63): part of adlc-case-runner.ts, compiled with it.
import type { LogEvent } from "../../src/common/adlc/evidence-book.ts";
import type { Checked } from "../../src/common/adlc/types.ts";
import { readPlanBook } from "../../src/common/profiles/book.ts";
import { candidateText, readCandidate, versionText } from "../../src/common/profiles/candidate.ts";
import { loosened } from "../../src/common/profiles/loosened.ts";
import {
  harnessOf,
  presentOf,
  readPromotionBook,
  versionsOf,
  type StoredVersion,
  type VersionBase,
} from "../../src/common/profiles/promotion.ts";
import { readProfile } from "../../src/common/profiles/read.ts";
import { resolvePlan, type ResolveInput } from "../../src/common/profiles/resolve.ts";
import type { Profile } from "../../src/common/profiles/types.ts";
import { planView } from "../../src/common/profiles/view.ts";

/** The promotion of a profile (#67). */
export interface PromotionBase {
  candidate: unknown;
  base: VersionBase | null;
  version: StoredVersion;
  present: Profile;
  next: Profile;
  book?: unknown;
  log: LogEvent[];
}

export interface ProfileBase {
  profile: unknown;
  plan: ResolveInput;
  book?: unknown;
  log: LogEvent[];
  promotion: PromotionBase;
}
interface Outcome {
  result: Checked<unknown>;
  extra: Record<string, unknown>;
}

/** Where the faults are; the words of a refusal are in `result`, which both sides compare. */
const faults = (r: Checked<unknown>): string[] =>
  r.ok ? [] : r.rejections.map((x) => `${x.code} ${x.path}`);

export function profileCheck(b: ProfileBase): Outcome {
  const r = readProfile(b.profile);
  return { result: r, extra: { totals: r.ok ? r.value.id : faults(r) } };
}

/** The plan, and what a person reads of it at the lowest and at the highest level. */
export function planCheck(b: ProfileBase): Outcome {
  const r = resolvePlan(b.plan);
  if (!r.ok) return { result: r, extra: { totals: faults(r) } };
  const totals = { low: planView(r.value, "low"), critical: planView(r.value, "critical") };
  return { result: r, extra: { totals } };
}

/** The stored plans against the log; `totals` is where the faults are, or the items read. */
export function planBookCheck(b: ProfileBase): Outcome {
  const r = readPlanBook(b.book, b.log);
  return { result: r, extra: { totals: r.ok ? Object.keys(r.value.items) : faults(r) } };
}

const textOutcome = (r: Checked<string>): Outcome => ({
  result: r,
  extra: { totals: r.ok ? r.value : faults(r) },
});

export function candidateCheck({ promotion: p }: ProfileBase): Outcome {
  const r = readCandidate(p.candidate);
  return { result: r, extra: { totals: r.ok ? r.value.profile.id : faults(r) } };
}

export function candidateTextCheck({ promotion: p }: ProfileBase): Outcome {
  const r = readCandidate(p.candidate);
  if (!r.ok) return { result: r, extra: { totals: faults(r) } };
  return textOutcome(candidateText({ candidate: r.value, base: p.base }));
}

export function versionTextCheck({ promotion: p }: ProfileBase): Outcome {
  return textOutcome(versionText(p.version));
}

export function loosenedCheck({ promotion: p }: ProfileBase): Outcome {
  const names = loosened(p.present, p.next);
  return { result: { ok: true, value: names }, extra: { totals: names } };
}

/** `totals` is where the faults are, or what the acts say is there. */
export function promotionBookCheck({ promotion: p }: ProfileBase): Outcome {
  const r = readPromotionBook(p.book, p.log);
  if (!r.ok) return { result: r, extra: { totals: faults(r) } };
  const versions = versionsOf(r.value).map((v) => ({
    id: v.version.profile.id,
    version: v.version.profile.version,
    active: v.active,
    withdrawn: v.withdrawn,
    since: presentOf(r.value, v.version.profile.id)?.since ?? null,
  }));
  return { result: r, extra: { totals: { versions, harness: harnessOf(r.value) } } };
}
