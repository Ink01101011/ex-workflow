// ADLC E5 (ex-workflow #67, docs/adlc/specs/E5-spec.md section 6): what the acts of a promotion book
// give and allow: the version set of the site, where a rollback can go, and which harness a version
// needs. The set is derived each time and stored nowhere.
import { canonicalJson } from "../adlc/canonical.ts";
import { sorted } from "./combine.ts";
import {
  harnessOf,
  versionsOf,
  type Act,
  type PromotionBook,
  type StoredVersion,
} from "./promotion.ts";
import { accept, refuse, rejection } from "../adlc/checked.ts";
import type { Checked, Digest, RejectionCode } from "../adlc/types.ts";
import { quoted } from "./text.ts";
import type { Profile, ProfileRef } from "./types.ts";

/** `profiles`, `active` and `harness` of a binding. */
export interface VersionSet {
  profiles: Profile[];
  active: ProfileRef[];
  harness: Record<string, Digest[]>;
  /** Position of the last act: the host stores no binding with a lower one. */
  revision: number;
}

const refOf = ({ id, version }: Profile): ProfileRef => `${id}@${version}`;

/** The version set of the acts. */
export function versionSet(book: PromotionBook): VersionSet {
  const versions = versionsOf(book);
  return {
    ...inOrder({
      profiles: versions.map((v) => v.version.profile),
      active: versions.filter((v) => v.active).map((v) => refOf(v.version.profile)),
      harness: harnessOf(book),
    }),
    revision: book.acts.at(-1)?.seq ?? 0,
  };
}

type Versions = Pick<VersionSet, "profiles" | "active" | "harness">;

/** In a fixed order, so that the same acts give the same set. */
function inOrder({ profiles, active, harness }: Versions): Versions {
  const ordered: Record<string, Digest[]> = {};
  for (const kind of sorted(Object.keys(harness), (k) => k))
    ordered[kind] = sorted(harness[kind]!, (d) => d);
  return {
    profiles: sorted(profiles, refOf),
    active: sorted(active, (ref) => ref),
    harness: ordered,
  };
}

/** Does a binding hold the version set of the book, in whatever order? */
export function holdsSet(book: PromotionBook, { profiles, active, harness }: Versions): boolean {
  const { revision: _r, ...own } = versionSet(book);
  const x = canonicalJson(own);
  const y = canonicalJson(inOrder({ profiles, active, harness }));
  return x.ok && y.ok && x.value === y.value;
}

/** The versions of an id that a rollback may go to: in the set, active once, not withdrawn. */
function targetsOf(book: PromotionBook, id: string): StoredVersion[] {
  const used: ProfileRef[] = [];
  for (const act of book.acts) {
    if (act.act === "baseline") used.push(...act.active);
    if (act.act === "activate") used.push(act.to);
  }
  return versionsOf(book)
    .filter((v) => !v.withdrawn && !v.active && v.version.profile.id === id)
    .map((v) => v.version)
    .filter((v) => used.includes(refOf(v.profile)));
}

/**
 * The position of the act that made the version active which act `before` found, or the present one:
 * it tells two times of one version apart. Undefined when none was active.
 */
export function sinceOf(book: PromotionBook, id: string, before = Infinity): number | undefined {
  let since: number | undefined;
  for (const act of book.acts) {
    if (act.seq >= before) break;
    if (act.act === "baseline") {
      if (act.active.some((ref) => ref.startsWith(`${id}@`))) since = act.seq;
    } else if (act.act === "activate") {
      if (act.id === id) since = act.seq;
    } else if (act.act === "rollback" && act.id === id)
      since = act.to === null ? undefined : act.seq;
  }
  return since;
}

/**
 * Who does not decide about going to this version: its author, when rows get looser or when a
 * rollback left it before. Undefined when any person may; nobody knows who wrote the baseline.
 */
export function barredFrom(
  book: PromotionBook,
  target: StoredVersion | null,
  looser: readonly string[],
): string | undefined {
  if (target === null || target.author === null) return undefined;
  const ref = refOf(target.profile);
  const left = book.acts.some((a) => a.act === "rollback" && a.from === ref);
  return left || looser.length > 0 ? target.author : undefined;
}

/** The version to go back to; null when none is asked for and there is none left. */
export function targetOf(
  book: PromotionBook,
  id: string,
  to: ProfileRef | null,
): Checked<StoredVersion | null> {
  const no = (code: RejectionCode, message: string) =>
    refuse<never>([rejection(code, "/to", message)]);
  const targets = targetsOf(book, id);
  if (to === null) {
    const names = targets.map((v) => refOf(v.profile)).join(", ");
    if (names !== "")
      return no("unsupported-transition", `there is a version to go back to: ${names}`);
    // a binding without an active profile is none, so the host would keep the one it has
    if (!versionsOf(book).some((v) => v.active && v.version.profile.id !== id))
      return no("unsupported-transition", "no profile of the site would be active");
    return accept(null);
  }
  const found = targets.find((v) => refOf(v.profile) === to);
  if (found) return accept(found);
  if (versionsOf(book).some(({ version: { profile: p } }) => p.id === id && refOf(p) === to))
    return no("unsupported-transition", "it is active now, was never active or is withdrawn");
  return no("unknown-key", "the profile has no such version");
}

/**
 * Why the checks of a version do not fit the set as it is now: another version may have brought the
 * kind on another harness since the record (V6), or the one that brought it was removed.
 */
export function harnessIssue(
  book: PromotionBook,
  { profile, checks }: Pick<StoredVersion, "profile" | "checks">,
): string | undefined {
  const set = versionSet(book).harness;
  for (const kind of Object.keys(checks)) {
    if (!Object.hasOwn(set, kind)) continue;
    const own = sorted(checks[kind]!, (d) => d);
    if (own.join(" ") !== set[kind]!.join(" "))
      return `${quoted(kind)} is in the set on another harness now`;
  }
  for (const p of profile.practices)
    if (p.kind === "check" && !Object.hasOwn(set, p.evidence) && !Object.hasOwn(checks, p.evidence))
      return `no harness is left for the check ${quoted(p.evidence)}`;
  return undefined;
}

/** The versions left in the set that would lose the harness of a check without the version `ref`. */
export function dependentsOf(book: PromotionBook, ref: ProfileRef): ProfileRef[] {
  const without: Act = {
    act: "remove",
    ref,
    by: "",
    reason: "",
    seq: (book.acts.at(-1)?.seq ?? 0) + 1,
    at: "",
  };
  const after: PromotionBook = { ...book, acts: [...book.acts, without] };
  // one that had none before does not need this version
  return versionsOf(after)
    .map((v) => v.version)
    .filter((v) => harnessIssue(after, v) !== undefined && harnessIssue(book, v) === undefined)
    .map((v) => refOf(v.profile));
}
