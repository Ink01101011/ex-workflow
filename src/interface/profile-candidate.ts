// ADLC E5 (ex-workflow #67, docs/adlc/specs/E5-spec.md section 2): records the version set of a site
// and the candidates of a promotion job in `state.ext["adlc-promotion"]`, each with one event.
// Recording judges nothing: the gate does, and after it a person.
import { accept, refuse, rejection } from "../common/adlc/checked.ts";
import type { Checked, Digest, RejectionCode, Timestamp } from "../common/adlc/types.ts";
import { deepFreeze } from "../common/deep-freeze.ts";
import { candidateText, readCandidate, versionText } from "../common/profiles/candidate.ts";
import {
  harnessOf,
  presentOf,
  PROMOTION_KEY,
  readPromotionBook,
  versionsOf,
  type Act,
  type CandidateRecord,
  type PromotionBook,
  type StoredVersion,
} from "../common/profiles/promotion.ts";
import { TASK_CLASSES } from "../common/profiles/read.ts";
import { resolvePlan } from "../common/profiles/resolve.ts";
import { MAX_NAME, MAX_TEXT, quoted, textIssue } from "../common/profiles/text.ts";
import type { Profile, ProfileRef, TaskClass } from "../common/profiles/types.ts";
import { isOpen } from "../core/items/dependents.ts";
import { appendEvent } from "../core/state.ts";
import type { WorkflowState } from "../core/types.ts";
import { readExt, writeExt } from "./ext.ts";
import { profileBinding, type ProfileBinding } from "./profile-binding.ts";
import { itemOf, payloadOf } from "./untrusted-passes.ts";

/** The canonical text and the digest that the host made of it. */
export interface HashedText {
  text: string;
  digest: Digest;
}
export interface BaselineInput {
  /** The binding of the site as it runs today. */
  binding: ProfileBinding;
  /** `versionText` of each profile of the binding, by ref, with `checks` {} and `instructions` []. */
  texts: Record<ProfileRef, HashedText>;
  /** A person whom the host has authenticated. */
  by: string;
  reason: string;
}
export interface CandidateInput {
  item: string;
  candidate: unknown;
  /** Who records it; not who wrote it. */
  by: string;
}

const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const DIGEST = /^sha256:[0-9a-f]{64}$/;
const no = (code: RejectionCode, path: string, message: string) =>
  refuse<never>([rejection(code, path, message)]);
const refOf = (p: Profile): ProfileRef => `${p.id}@${p.version}`;
const isInstant = (v: unknown): boolean =>
  typeof v === "string" && INSTANT.test(v) && !Number.isNaN(Date.parse(v));

/** The stored book, compared with the log; a state without one has an empty book. */
export function promotionBook(state: WorkflowState<string>): Checked<PromotionBook> {
  return readPromotionBook(readExt(state, PROMOTION_KEY), state.events);
}

/** Records the version set of the site, once, before any candidate. */
export function recordBaseline<N extends string>(
  state: WorkflowState<N>,
  input: BaselineInput,
  now: Timestamp,
): Checked<WorkflowState<N>> {
  try {
    return baseline(state, input, now);
  } catch {
    return no("invalid-shape", "/", "the input cannot be read");
  }
}

function baseline<N extends string>(
  state: WorkflowState<N>,
  { binding: given, texts, by, reason }: BaselineInput,
  now: Timestamp,
): Checked<WorkflowState<N>> {
  const read = promotionBook(state);
  if (!read.ok) return read;
  const book = read.value;
  if (book.acts.length) return no("unsupported-transition", "/book", "there is a baseline already");
  let binding: ProfileBinding;
  try {
    binding = profileBinding(given);
  } catch (e) {
    return no("invalid-shape", "/binding", e instanceof Error ? e.message : "not a binding");
  }
  const word = textIssue(by, MAX_NAME);
  if (word !== undefined) return no("invalid-shape", "/by", word);
  const why = textIssue(reason, MAX_TEXT);
  if (why !== undefined) return no("invalid-shape", "/reason", why);
  if (!isInstant(now)) return no("invalid-shape", "/now", "not a UTC instant");
  const versions: StoredVersion[] = [];
  for (const profile of binding.profiles) {
    const ref = refOf(profile);
    const own = { profile, checks: {}, instructions: [] };
    const text = versionText(own);
    if (!text.ok) return text;
    const said = Object.hasOwn(texts, ref) ? texts[ref] : undefined;
    const digest: unknown = said?.digest;
    if (said?.text !== text.value || typeof digest !== "string" || !DIGEST.test(digest))
      return no("wrong-artifact", "/texts", `no digest of the text of ${quoted(ref)} is given`);
    versions.push({ ...own, digest: said.digest, author: null });
  }
  const { active, harness } = binding;
  const act: Act = {
    act: "baseline",
    versions,
    active,
    harness,
    by,
    reason,
    seq: (state.events.at(-1)?.seq ?? 0) + 1,
    at: now,
  };
  const logged = appendEvent(state, "promotion.baseline", by, act, now);
  return accept(writeExt(logged, PROMOTION_KEY, deepFreeze({ ...book, acts: [act] })));
}

/**
 * Records a candidate for an item, with the version that is active now as its base. The same
 * candidate again gives the state as it is; another one makes all evidence of the item stale.
 */
export function recordCandidate<N extends string>(
  state: WorkflowState<N>,
  input: CandidateInput,
  now: Timestamp,
): Checked<WorkflowState<N>> {
  try {
    return record(state, input, now);
  } catch {
    return no("invalid-shape", "/", "the input cannot be read");
  }
}

function record<N extends string>(
  state: WorkflowState<N>,
  { item: itemId, candidate: given, by }: CandidateInput,
  now: Timestamp,
): Checked<WorkflowState<N>> {
  const read = promotionBook(state);
  if (!read.ok) return read;
  const book = read.value;
  if (!book.acts.length) return no("unsupported-transition", "/book", "there is no baseline");
  const item = itemOf(state, itemId);
  if (!item) return no("unknown-key", "/item", "there is no such item");
  if (item.type === "question")
    return no("unsupported-transition", "/item/type", "a question passes no gate");
  // under an open question a person would answer for another candidate than the one shown
  if (!isOpen(item) || item.status === "awaiting_human")
    return no("unsupported-transition", "/item/status", `item "${itemId}" is ${item.status}`);
  if (Object.hasOwn(book.approvals, itemId))
    return no("unsupported-transition", "/item", "the item has an approval: use a new item");
  const checked = readCandidate(given);
  if (!checked.ok)
    return refuse(
      checked.rejections.map((r) =>
        rejection(r.code, r.path === "/" ? "/candidate" : `/candidate${r.path}`, r.message),
      ),
    );
  const candidate = checked.value;
  const word = textIssue(by, MAX_NAME);
  if (word !== undefined) return no("invalid-shape", "/by", word);
  if (!isInstant(now)) return no("invalid-shape", "/now", "not a UTC instant");
  const { profile } = candidate;
  const highest = highestOf(book, profile.id);
  if (profile.version <= highest)
    return no(
      "unsupported-transition",
      "/candidate/profile/version",
      `version ${highest} of "${profile.id}" was there: take a higher one`,
    );
  const set = harnessOf(book);
  const brought = candidate.checks ?? {};
  for (const kind of Object.keys(brought))
    if (Object.hasOwn(set, kind))
      return no(
        "unsupported-transition",
        "/candidate/checks",
        `${quoted(kind)} is a check of the set: another harness is another kind`,
      );
  for (const p of profile.practices)
    if (
      p.kind === "check" &&
      !Object.hasOwn(set, p.evidence) &&
      !Object.hasOwn(brought, p.evidence)
    )
      return no(
        "invalid-shape",
        "/candidate/checks",
        `no harness is known for the check ${quoted(p.evidence)}`,
      );
  const active = versionsOf(book).filter((v) => v.active);
  const [clash] = clashes(
    active.map((v) => v.version.profile),
    profile,
  );
  if (clash) return no("invalid-shape", "/candidate/profile", `${clash.class}: ${clash.why}`);
  const present = presentOf(book, profile.id);
  const base = present ? { ref: present.ref, digest: present.digest, since: present.since } : null;
  const text = candidateText({ candidate, base });
  if (!text.ok) return text;
  const before = rejectedOn(state, book, text.value);
  if (before !== undefined)
    return no("unsupported-transition", "/candidate", `it was rejected on item "${before}"`);
  const own = Object.hasOwn(book.candidates, itemId) ? book.candidates[itemId]! : [];
  const last = own.at(-1);
  if (last) {
    const said = candidateText(last);
    if (said.ok && said.value === text.value) return accept(state);
  }
  const entry: CandidateRecord = {
    candidate,
    base,
    by,
    seq: (state.events.at(-1)?.seq ?? 0) + 1,
    at: now,
  };
  const logged = appendEvent(state, "candidate.recorded", by, { item: itemId, ...entry }, now);
  const candidates = { ...book.candidates, [itemId]: [...own, entry] };
  return accept(writeExt(logged, PROMOTION_KEY, deepFreeze({ ...book, candidates })));
}

/** The highest version of an id that ever was in the book, removed ones too; 0 without one. */
function highestOf(book: PromotionBook, id: string): number {
  const all = book.acts.flatMap((a) =>
    a.act === "baseline" ? a.versions : a.act === "activate" ? [a.version] : [],
  );
  return Math.max(0, ...all.filter((v) => v.profile.id === id).map((v) => v.profile.version));
}

/**
 * The classes whose new work would stop with `next` in the place of the active version of its id:
 * two profiles that ask for opposite things give no plan.
 */
export function clashes(
  active: readonly Profile[],
  next: Profile,
): { class: TaskClass; why: string }[] {
  const out: { class: TaskClass; why: string }[] = [];
  const after = [...active.filter((p) => p.id !== next.id), next];
  for (const name of TASK_CLASSES) {
    const item = { id: "any", type: "task" as const, tags: [`class:${name}`] };
    const plan = resolvePlan({ item, offered: after });
    if (plan.ok) continue;
    if (next.applies.classes.includes(name) || resolvePlan({ item, offered: active }).ok)
      out.push({ class: name, why: plan.rejections.map((r) => r.message).join("; ") });
  }
  return out;
}

/**
 * The item on which a candidate with this text was rejected: its gate failed after the record and
 * before the next record of that item. A rejected text stays rejected on every item.
 */
export function rejectedOn(
  state: WorkflowState<string>,
  book: PromotionBook,
  text: string,
): string | undefined {
  for (const [item, records] of Object.entries(book.candidates)) {
    const failed = state.events.filter(
      (e) => e.type === "gate.failed" && payloadOf(e).item === item,
    );
    for (const [i, entry] of records.entries()) {
      const until = records[i + 1]?.seq ?? Infinity;
      if (!failed.some((e) => e.seq > entry.seq && e.seq < until)) continue;
      const said = candidateText(entry);
      if (said.ok && said.value === text) return item;
    }
  }
  return undefined;
}
