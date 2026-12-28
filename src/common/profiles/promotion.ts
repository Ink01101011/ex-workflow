// ADLC E5 (ex-workflow #67, docs/adlc/specs/E5-spec.md section 1): the promotion book: candidates,
// approvals, revocations and the acts that say which versions exist and are active. The state file is input like
// any other: the book is copied once, checked, compared with the log and played from its first act.
import { canonicalJson } from "../adlc/canonical.ts";
import { accept, refuse, rejection } from "../adlc/checked.ts";
import type { LogEvent } from "../adlc/evidence-book.ts";
import type { Checked, Digest, Rejection, Timestamp } from "../adlc/types.ts";
import { readCandidate, type Candidate, type InstructionRef } from "./candidate.ts";
import { sorted } from "./combine.ts";
import { closed, isObject, oneOf, strictCopy, type Obj } from "./plain.ts";
import { readProfile } from "./read.ts";
import { MAX_NAME, MAX_TEXT, textIssue } from "./text.ts";
import type { Profile, ProfileRef } from "./types.ts";

/** `since`: position of the act that made it active. */
export interface VersionBase {
  ref: ProfileRef;
  digest: Digest;
  since: number;
}
export interface CandidateRecord {
  candidate: Candidate;
  base: VersionBase | null;
  by: string;
  seq: number;
  at: Timestamp;
}
export interface CandidateApproval {
  /** Position of the candidate record. */
  candidate: number;
  digest: Digest;
  base: VersionBase | null;
  /** Position of the `gate.trusted` event, and the reports it names: they name the attempts. */
  pass: number;
  reports: string[];
  by: string;
  reason: string;
  /** Exactly the rows that get looser, sorted. */
  rows: string[];
  seq: number;
  at: Timestamp;
}
/** A person took an approval back. */
export interface CandidateRevocation {
  /** Position of the approval. */
  approval: number;
  by: string;
  reason: string;
  seq: number;
  at: Timestamp;
}
/** `author` is null for a version of the baseline. */
export interface StoredVersion {
  profile: Profile;
  checks: Record<string, Digest[]>;
  instructions: InstructionRef[];
  digest: Digest;
  author: string | null;
}
export type Act = { seq: number; at: Timestamp } & (
  | {
      act: "baseline";
      versions: StoredVersion[];
      active: ProfileRef[];
      harness: Record<string, Digest[]>;
      by: string;
      reason: string;
    }
  | {
      act: "activate";
      id: string;
      from: ProfileRef | null;
      to: ProfileRef;
      item: string;
      /** Position of the approval. */
      approval: number;
      version: StoredVersion;
    }
  | {
      act: "rollback";
      id: string;
      from: ProfileRef;
      to: ProfileRef | null;
      by: string;
      reason: string;
      rows: string[];
      withdraw: boolean;
    }
  | { act: "withdraw"; ref: ProfileRef; by: string; reason: string }
  | { act: "remove"; ref: ProfileRef; by: string; reason: string }
);
export interface PromotionBook {
  version: 1;
  candidates: Record<string, CandidateRecord[]>;
  approvals: Record<string, CandidateApproval[]>;
  /** Only when there is one: a book of before is read and written as it was. */
  revocations?: Record<string, CandidateRevocation[]>;
  acts: Act[];
}

/** Where the state keeps the book: `state.ext["adlc-promotion"]`. */
export const PROMOTION_KEY = "adlc-promotion";

const ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const REF = /^[A-Za-z0-9][A-Za-z0-9._-]*@[1-9][0-9]*$/;
const DIGEST = /^sha256:[0-9a-f]{64}$/;
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
/** Longest name of a row: the text of a constraint with its kind. */
const MAX_ROW = MAX_TEXT + "constraint:".length;
const ACTS: Readonly<Record<string, readonly string[]>> = {
  baseline: ["versions", "active", "harness", "by", "reason"],
  activate: ["id", "from", "to", "item", "approval", "version"],
  rollback: ["id", "from", "to", "by", "reason", "rows", "withdraw"],
  withdraw: ["ref", "by", "reason"],
  remove: ["ref", "by", "reason"],
};

/** The stored book as a checked copy; `undefined` is an empty one. */
export function readPromotionBook(
  value: unknown,
  log: readonly LogEvent[],
): Checked<PromotionBook> {
  const empty = { version: 1, candidates: {}, approvals: {}, acts: [] };
  const copy = strictCopy(value === undefined ? empty : value);
  if (!copy.ok)
    return refuse(copy.rejections.map((r) => rejection(r.code, under("/book", r.path), r.message)));
  const b = copy.value;
  if (!isObject(b))
    return refuse([rejection("invalid-shape", "/book", "the promotion book is not an object")]);
  const out: Rejection[] = [];
  closed(b, ["version", "candidates", "approvals", "acts"], ["revocations"], "/book", out);
  if (b.version !== 1)
    out.push(rejection("invalid-shape", "/book/version", "the version of the book is unknown"));
  itemsProblems(b.candidates, "/book/candidates", candidateProblems, out);
  itemsProblems(b.approvals, "/book/approvals", approvalProblems, out);
  if (Object.hasOwn(b, "revocations"))
    itemsProblems(b.revocations, "/book/revocations", revocationProblems, out);
  for (const [i, act] of list(b.acts, "/book/acts", out).entries())
    actProblems(act, `/book/acts/${i}`, out);
  if (out.length) return refuse(out);
  const book = b as unknown as PromotionBook;
  logProblems(book, log, out);
  if (out.length === 0) play(book, out);
  return out.length ? refuse(out) : accept(book);
}

/** The present version of an id: the one that the last act on it made active. */
export function presentOf(
  book: PromotionBook,
  id: string,
): (VersionBase & { version: StoredVersion }) | undefined {
  const { stored, present } = play(book, []);
  const now = present.get(id);
  if (now === undefined) return undefined;
  const { version } = stored.get(now.ref)!;
  return { ref: now.ref, digest: version.digest, since: now.since, version };
}

/** The versions that are in the set, by ref, and which of them are withdrawn. */
export function versionsOf(
  book: PromotionBook,
): { version: StoredVersion; withdrawn: boolean; active: boolean }[] {
  const { stored, present } = play(book, []);
  const kept = [...stored.entries()].filter(([, s]) => !s.removed);
  return sorted(kept, ([ref]) => ref).map(([ref, { version, withdrawn }]) => ({
    version,
    withdrawn,
    active: present.get(version.profile.id)?.ref === ref,
  }));
}

/** Evidence kind -> harness digests: those of the baseline and of every version still in the set. */
export function harnessOf(book: PromotionBook): Record<string, Digest[]> {
  const out: Record<string, Digest[]> = {};
  const [first] = book.acts;
  const all = [
    ...(first?.act === "baseline" ? [first.harness] : []),
    ...versionsOf(book).map((v) => v.version.checks),
  ];
  for (const checks of all) for (const kind of Object.keys(checks)) out[kind] = [...checks[kind]!];
  return out;
}

const refOf = ({ id, version }: Profile): ProfileRef => `${id}@${version}`;

// ---- what follows what

interface Stored {
  version: StoredVersion;
  /** An act made it active once. */
  used: boolean;
  withdrawn: boolean;
  removed: boolean;
}
interface Played {
  stored: Map<ProfileRef, Stored>;
  present: Map<string, { ref: ProfileRef; since: number }>;
}
type Entry =
  | { seq: number; path: string; candidate: CandidateRecord; item: string }
  | { seq: number; path: string; approval: CandidateApproval; item: string }
  | { seq: number; path: string; revocation: CandidateRevocation; item: string }
  | { seq: number; path: string; act: Act };

function entriesOf(book: PromotionBook): Entry[] {
  const out: Entry[] = [];
  for (const item of Object.keys(book.candidates))
    for (const [i, candidate] of book.candidates[item]!.entries())
      out.push({ seq: candidate.seq, path: `/book/candidates/${item}/${i}`, candidate, item });
  for (const item of Object.keys(book.approvals))
    for (const [i, approval] of book.approvals[item]!.entries())
      out.push({ seq: approval.seq, path: `/book/approvals/${item}/${i}`, approval, item });
  const { revocations = {} } = book;
  for (const item of Object.keys(revocations))
    for (const [i, revocation] of revocations[item]!.entries())
      out.push({ seq: revocation.seq, path: `/book/revocations/${item}/${i}`, revocation, item });
  for (const [i, act] of book.acts.entries())
    out.push({ seq: act.seq, path: `/book/acts/${i}`, act });
  // no Array#toSorted: the tests run on Node 18
  // oxlint-disable-next-line unicorn/no-array-sort
  return out.sort((a, b) => a.seq - b.seq);
}

/** Plays the book in event order; what cannot follow what came before is refused. */
function play(book: PromotionBook, out: Rejection[]): Played {
  const now: Played = { stored: new Map(), present: new Map() };
  const latest = new Map<string, CandidateRecord>();
  /** The last approval of each item, while nobody took it back. */
  const approved = new Map<string, CandidateApproval>();
  const active: string[] = [];
  for (const entry of entriesOf(book)) {
    let why: string | undefined;
    if ("candidate" in entry) {
      const { candidate, base } = entry.candidate;
      if (now.stored.size === 0) why = "there is no baseline before it";
      else if (!same(base, baseIn(now, candidate.profile.id)))
        why = "its base is not the version that was active";
      latest.set(entry.item, entry.candidate);
    } else if ("approval" in entry) {
      const { approval, item } = entry;
      const of = latest.get(item);
      if (of?.seq !== approval.candidate || !same(of.base, approval.base))
        why = "it is of another candidate than the last one of the item";
      approved.set(item, approval);
    } else if ("revocation" in entry) {
      const { revocation, item } = entry;
      if (active.includes(item)) why = "the item was activated before";
      else if (approved.get(item)?.seq !== revocation.approval)
        why = "it is not of the last approval of the item, or that was taken back before";
      approved.delete(item);
    } else if (entry.act.act === "activate") {
      const { act } = entry;
      const of = approved.get(act.item);
      if (active.includes(act.item)) why = "the item was activated before";
      else if (of?.seq !== act.approval || of.candidate !== latest.get(act.item)?.seq)
        why = "the item has no such approval";
      else if (!same(act.version, versionIn(latest.get(act.item)!, of.digest)))
        why = "its version is not the one that was approved";
      else why = step(now, act);
      active.push(act.item);
    } else why = step(now, entry.act);
    if (why !== undefined) out.push(rejection("invalid-shape", entry.path, why));
  }
  return now;
}

function baseIn({ stored, present }: Played, id: string): VersionBase | null {
  const at = present.get(id);
  if (at === undefined) return null;
  return { ref: at.ref, digest: stored.get(at.ref)!.version.digest, since: at.since };
}

/** The version that an approved candidate becomes. */
function versionIn({ candidate }: CandidateRecord, digest: Digest): StoredVersion {
  const { profile, checks = {}, instructions = [], author } = candidate;
  return { profile, checks, instructions, digest, author };
}

/** Takes one act over; the reason when it cannot follow what is there. */
function step(now: Played, act: Act): string | undefined {
  const { stored, present } = now;
  const there = (ref: ProfileRef): Stored | undefined => {
    const s = stored.get(ref);
    return s === undefined || s.removed ? undefined : s;
  };
  const isPresent = (ref: ProfileRef) => [...present.values()].some((p) => p.ref === ref);
  const add = (version: StoredVersion, used: boolean): string | undefined => {
    const ref = refOf(version.profile);
    if (stored.has(ref)) return `${ref} is stored twice`;
    stored.set(ref, { version, used, withdrawn: false, removed: false });
    return undefined;
  };
  if (act.act === "baseline") {
    if (stored.size > 0) return "there is a baseline already";
    for (const version of act.versions) {
      const why = add(version, act.active.includes(refOf(version.profile)));
      if (why !== undefined) return why;
    }
    for (const ref of act.active) {
      const s = there(ref);
      if (s === undefined) return `${ref} is active and not there`;
      const { id } = s.version.profile;
      if (present.has(id)) return `two versions of ${id} are active`;
      present.set(id, { ref, since: act.seq });
    }
    return undefined;
  }
  if (act.act === "activate") {
    const { profile } = act.version;
    if (profile.id !== act.id || refOf(profile) !== act.to) return "it names another version";
    if ((present.get(act.id)?.ref ?? null) !== act.from) return "its from was not active";
    present.set(act.id, { ref: act.to, since: act.seq });
    return add(act.version, true);
  }
  if (act.act === "rollback") {
    if (present.get(act.id)?.ref !== act.from) return "its from was not active";
    if (act.withdraw) stored.get(act.from)!.withdrawn = true;
    if (act.to === null) {
      present.delete(act.id);
      return undefined;
    }
    const to = there(act.to);
    if (to === undefined || to.version.profile.id !== act.id || act.to === act.from)
      return "its to is no other version of the profile";
    if (!to.used || to.withdrawn) return "its to was never active or is withdrawn";
    present.set(act.id, { ref: act.to, since: act.seq });
    return undefined;
  }
  const s = there(act.ref);
  if (s === undefined) return `${act.ref} is not there`;
  if (isPresent(act.ref)) return `${act.ref} is active`;
  if (act.act === "remove") s.removed = true;
  else if (s.withdrawn) return `${act.ref} is withdrawn already`;
  else s.withdrawn = true;
  return undefined;
}

// ---- shape

function itemsProblems(
  v: unknown,
  at: string,
  one: (record: Obj, at: string, out: Rejection[]) => void,
  out: Rejection[],
): void {
  if (!isObject(v)) {
    out.push(rejection("invalid-shape", at, "no items"));
    return;
  }
  for (const id of Object.keys(v)) {
    if (!ID.test(id)) out.push(rejection("invalid-shape", at, "an item id is not valid"));
    const records = list(v[id], `${at}/${id}`, out);
    if (records.length === 0) out.push(rejection("invalid-shape", `${at}/${id}`, "no record"));
    for (const [i, record] of records.entries()) {
      const path = `${at}/${id}/${i}`;
      if (isObject(record)) one(record, path, out);
      else out.push(rejection("invalid-shape", path, "the record is not an object"));
    }
  }
}

function candidateProblems(v: Obj, at: string, out: Rejection[]): void {
  closed(v, ["candidate", "base", "by", "seq", "at"], [], at, out);
  const read = readCandidate(v.candidate);
  if (!read.ok)
    for (const r of read.rejections)
      out.push(rejection(r.code, under(`${at}/candidate`, r.path), r.message));
  baseProblems(v.base, `${at}/base`, out);
  textProblems(v.by, `${at}/by`, MAX_NAME, out);
  placeProblems(v, at, out);
}

function approvalProblems(v: Obj, at: string, out: Rejection[]): void {
  const keys = ["candidate", "digest", "base", "pass", "reports", "by", "reason", "rows"];
  closed(v, [...keys, "seq", "at"], [], at, out);
  for (const key of ["candidate", "pass"]) positionProblems(v[key], `${at}/${key}`, out);
  matchProblems(v.digest, DIGEST, `${at}/digest`, out);
  baseProblems(v.base, `${at}/base`, out);
  const reports = list(v.reports, `${at}/reports`, out);
  if (reports.length === 0) out.push(rejection("invalid-shape", `${at}/reports`, "no report"));
  for (const [i, id] of reports.entries())
    if (typeof id !== "string" || id === "")
      out.push(rejection("invalid-shape", `${at}/reports/${i}`, "not the id of a report"));
  wordProblems(v, at, out);
  rowsProblems(v.rows, `${at}/rows`, out);
  placeProblems(v, at, out);
}

function revocationProblems(v: Obj, at: string, out: Rejection[]): void {
  closed(v, ["approval", "by", "reason", "seq", "at"], [], at, out);
  positionProblems(v.approval, `${at}/approval`, out);
  wordProblems(v, at, out);
  placeProblems(v, at, out);
}

function actProblems(v: unknown, at: string, out: Rejection[]): void {
  if (!isObject(v)) {
    out.push(rejection("invalid-shape", at, "the act is not an object"));
    return;
  }
  const kind = v.act;
  oneOf(kind, Object.keys(ACTS), `${at}/act`, out);
  if (typeof kind !== "string" || !Object.hasOwn(ACTS, kind)) return;
  closed(v, ["act", ...ACTS[kind]!, "seq", "at"], [], at, out);
  placeProblems(v, at, out);
  if (kind === "activate") {
    matchProblems(v.id, ID, `${at}/id`, out);
    matchProblems(v.item, ID, `${at}/item`, out);
    if (v.from !== null) matchProblems(v.from, REF, `${at}/from`, out);
    matchProblems(v.to, REF, `${at}/to`, out);
    positionProblems(v.approval, `${at}/approval`, out);
    // the rest of it is that of the approved candidate, which is read
    if (!isObject(v.version) || !isObject(v.version.profile))
      out.push(rejection("invalid-shape", `${at}/version`, "not a version"));
    return;
  }
  wordProblems(v, at, out);
  if (kind === "baseline") baselineProblems(v, at, out);
  else if (kind === "rollback") {
    matchProblems(v.id, ID, `${at}/id`, out);
    matchProblems(v.from, REF, `${at}/from`, out);
    if (v.to !== null) matchProblems(v.to, REF, `${at}/to`, out);
    rowsProblems(v.rows, `${at}/rows`, out);
    if (typeof v.withdraw !== "boolean")
      out.push(rejection("invalid-shape", `${at}/withdraw`, "neither true nor false"));
  } else matchProblems(v.ref, REF, `${at}/ref`, out);
}

function baselineProblems(v: Obj, at: string, out: Rejection[]): void {
  const versions = list(v.versions, `${at}/versions`, out);
  if (versions.length === 0) out.push(rejection("invalid-shape", `${at}/versions`, "no version"));
  for (const [i, version] of versions.entries()) {
    const path = `${at}/versions/${i}`;
    if (!isObject(version)) {
      out.push(rejection("invalid-shape", path, "not a version"));
      continue;
    }
    closed(version, ["profile", "checks", "instructions", "digest", "author"], [], path, out);
    const read = readProfile(version.profile);
    if (!read.ok)
      for (const r of read.rejections)
        out.push(rejection(r.code, under(`${path}/profile`, r.path), r.message));
    matchProblems(version.digest, DIGEST, `${path}/digest`, out);
    // the harnesses of the baseline stand in the act, and nobody knows who wrote its versions
    if (!same([version.checks, version.instructions, version.author], [{}, [], null]))
      out.push(rejection("invalid-shape", path, "a version of the baseline brings nothing"));
  }
  for (const [i, ref] of list(v.active, `${at}/active`, out).entries())
    matchProblems(ref, REF, `${at}/active/${i}`, out);
  if (!isObject(v.harness)) {
    out.push(rejection("invalid-shape", `${at}/harness`, "not an object"));
    return;
  }
  for (const kind of Object.keys(v.harness)) {
    const digests = list(v.harness[kind], `${at}/harness`, out);
    textProblems(kind, `${at}/harness`, MAX_NAME, out);
    if (digests.length === 0) out.push(rejection("invalid-shape", `${at}/harness`, "no harness"));
    for (const digest of digests) matchProblems(digest, DIGEST, `${at}/harness`, out);
  }
}

function baseProblems(v: unknown, at: string, out: Rejection[]): void {
  if (v === null) return;
  if (!isObject(v)) {
    out.push(rejection("invalid-shape", at, "neither a base nor null"));
    return;
  }
  closed(v, ["ref", "digest", "since"], [], at, out);
}

/** A person and the reason. */
function wordProblems(v: Obj, at: string, out: Rejection[]): void {
  textProblems(v.by, `${at}/by`, MAX_NAME, out);
  textProblems(v.reason, `${at}/reason`, MAX_TEXT, out);
}

function rowsProblems(v: unknown, at: string, out: Rejection[]): void {
  const rows = list(v, at, out);
  for (const [i, row] of rows.entries()) {
    textProblems(row, `${at}/${i}`, MAX_ROW, out);
    const before = i > 0 ? rows[i - 1] : "";
    if (typeof before === "string" && typeof row === "string" && !(before < row))
      out.push(rejection("invalid-shape", `${at}/${i}`, "the rows are not sorted"));
  }
}

function placeProblems(v: Obj, at: string, out: Rejection[]): void {
  positionProblems(v.seq, `${at}/seq`, out);
  if (typeof v.at !== "string" || !INSTANT.test(v.at) || Number.isNaN(Date.parse(v.at)))
    out.push(rejection("invalid-shape", `${at}/at`, "not a UTC instant"));
}

function positionProblems(v: unknown, at: string, out: Rejection[]): void {
  if (typeof v !== "number" || !Number.isSafeInteger(v) || v < 0)
    out.push(rejection("invalid-shape", at, "not an event position"));
}

function matchProblems(v: unknown, form: RegExp, at: string, out: Rejection[]): void {
  if (typeof v !== "string" || !form.test(v))
    out.push(rejection("invalid-shape", at, "not of the form that is asked"));
}

function textProblems(v: unknown, at: string, max: number, out: Rejection[]): void {
  const issue = textIssue(v, max);
  if (issue !== undefined) out.push(rejection("invalid-shape", at, issue));
}

/** The list itself, or an empty one with a refusal. */
function list(v: unknown, at: string, out: Rejection[]): readonly unknown[] {
  if (Array.isArray(v)) return v as unknown[];
  out.push(rejection("invalid-shape", at, "not a list"));
  return [];
}

const under = (at: string, path: string): string => (path === "/" ? at : at + path);

// ---- the log

/** The event that wrote an entry. */
function eventOf(entry: Entry): { type: string; payload: unknown } {
  if ("candidate" in entry)
    return { type: "candidate.recorded", payload: { item: entry.item, ...entry.candidate } };
  if ("approval" in entry)
    return { type: "candidate.approved", payload: { item: entry.item, ...entry.approval } };
  if ("revocation" in entry)
    return { type: "candidate.revoked", payload: { item: entry.item, ...entry.revocation } };
  return { type: `promotion.${entry.act.act}`, payload: entry.act };
}

/** Every record has its event with the same content, and every such event has its record. */
function logProblems(book: PromotionBook, log: readonly LogEvent[], out: Rejection[]): void {
  const open = new Map<number, Entry>();
  for (const entry of entriesOf(book)) {
    if (open.has(entry.seq))
      out.push(rejection("invalid-shape", `${entry.path}/seq`, "two records have one position"));
    open.set(entry.seq, entry);
  }
  let last = -1;
  for (const [i, { seq }] of book.acts.entries()) {
    if (seq <= last)
      out.push(rejection("invalid-shape", `/book/acts/${i}/seq`, "the acts are not in order"));
    last = seq;
  }
  for (const e of log) {
    if (!e.type.startsWith("candidate.") && !e.type.startsWith("promotion.")) continue;
    const found = open.get(e.seq);
    open.delete(e.seq);
    if (found === undefined) {
      out.push(rejection("invalid-shape", `/events/${e.seq}`, "the book has no record for it"));
      continue;
    }
    const { type, payload } = eventOf(found);
    if (type !== e.type || !same(payload, e.payload))
      out.push(rejection("invalid-shape", found.path, "differs from its event"));
  }
  for (const { path } of open.values())
    out.push(rejection("invalid-shape", path, "the log has no event for it"));
}

function same(a: unknown, b: unknown): boolean {
  const x = canonicalJson(a);
  const y = canonicalJson(b);
  return x.ok && y.ok && x.value === y.value;
}
