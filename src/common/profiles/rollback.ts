// ADLC E5 (ex-workflow #67, docs/adlc/specs/E5-spec.md section 6): where a rollback can go, who does
// not decide about it, and since when the version that it leaves is active.
import { accept, refuse, rejection } from "../adlc/checked.ts";
import type { Checked, RejectionCode } from "../adlc/types.ts";
import { guidanceChanges, loosenedTo } from "./dry-run.ts";
import { versionsOf, type PromotionBook, type StoredVersion } from "./promotion.ts";
import type { Profile, ProfileRef } from "./types.ts";

const refOf = ({ id, version }: Profile): ProfileRef => `${id}@${version}`;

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
 * Who does not decide about going from the present version to this one: its author, when rows get
 * looser, when it brings guidance that the present one lacks, or when a rollback left it before.
 * Undefined when any person may; nobody knows who wrote the baseline.
 */
export function barredFrom(
  book: PromotionBook,
  present: Profile,
  target: StoredVersion | null,
): string | undefined {
  if (target === null || target.author === null) return undefined;
  const ref = refOf(target.profile);
  const left = book.acts.some((a) => a.act === "rollback" && a.from === ref);
  const brings = guidanceChanges(present, target.profile).some((g) => g.change === "new");
  return left || brings || loosenedTo(present, target.profile).length > 0
    ? target.author
    : undefined;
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
