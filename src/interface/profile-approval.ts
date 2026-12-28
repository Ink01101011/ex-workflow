// ADLC E5 (ex-workflow #67, docs/adlc/specs/E5-spec.md section 5): a person approves a candidate after
// its gate was passed. The approval names the evidence that opened the gate and judges none of it
// again; what it stands on is asked here, and asked once more when the version is activated.
import { accept, refuse, rejection } from "../common/adlc/checked.ts";
import {
  readEvidenceBook,
  type EvidenceBook,
  type ItemEvidence,
} from "../common/adlc/evidence-book.ts";
import type { Checked, Digest, Rejection, RejectionCode, Timestamp } from "../common/adlc/types.ts";
import { deepFreeze } from "../common/deep-freeze.ts";
import { candidateText, PROMOTION_KINDS } from "../common/profiles/candidate.ts";
import { union } from "../common/profiles/combine.ts";
import { loosened } from "../common/profiles/loosened.ts";
import { strictCopy } from "../common/profiles/plain.ts";
import {
  presentOf,
  PROMOTION_KEY,
  type CandidateApproval,
  type CandidateRecord,
  type PromotionBook,
} from "../common/profiles/promotion.ts";
import { MAX_NAME, MAX_TEXT, quoted, textIssue } from "../common/profiles/text.ts";
import { isReserved } from "../core/errors.ts";
import { appendEvent } from "../core/state.ts";
import type { WorkflowState } from "../core/types.ts";
import { sameData } from "./config-events.ts";
import { EVIDENCE_KEY, trustedEvidence } from "./evidence-state.ts";
import { readExt, writeExt } from "./ext.ts";
import { promotionBook, rejectedOn, type HashedText } from "./profile-candidate.ts";
import { promotionOptions, type PromotionSite } from "./profile-promotion.ts";
import {
  gateSettings,
  trustedOptions,
  type TrustedEvidenceSettings,
} from "./trusted-evidence-options.ts";
import { itemOf, payloadOf } from "./untrusted-passes.ts";

/** What an approval stands on, when nothing is wrong with it. */
export interface Standing {
  book: PromotionBook;
  record: CandidateRecord;
  digest: Digest;
  /** Position of the `gate.trusted` event, and the reports it names. */
  pass: number;
  reports: string[];
  /** The rows that get looser against the present version, sorted. */
  rows: string[];
  /** Names of everyone who had a hand in it, so none of them may approve. */
  hands: string[];
}
export interface ApprovalInput {
  item: string;
  /** The text and the digest that the person was shown. */
  given: HashedText;
  /** The name of a person whom the host has authenticated. */
  by: string;
  reason: string;
  /** Every row that gets looser, and no other. */
  rows: string[];
}

type State = WorkflowState<string>;
const KINDS: readonly string[] = Object.values(PROMOTION_KINDS);
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const no = (code: RejectionCode, path: string, message: string) =>
  refuse<never>([rejection(code, path, message)]);

/**
 * Everything that is wrong with the present candidate of an item, or what an approval of it stands
 * on. Without `given` the digest is the one of the last approval, which is bound to the record.
 */
export function standing(
  state: State,
  itemId: string,
  site: PromotionSite,
  given?: HashedText,
): Checked<Standing> {
  let settings: TrustedEvidenceSettings;
  try {
    settings = trustedOptions(promotionOptions(site), "promotion site");
  } catch (e) {
    return no("invalid-shape", "/site", e instanceof Error ? e.message : "not a promotion site");
  }
  const read = promotionBook(state);
  if (!read.ok) return read;
  const book = read.value;
  const evidence = readEvidenceBook(readExt(state, EVIDENCE_KEY), state.events);
  if (!evidence.ok) return evidence;
  const item = itemOf(state, itemId);
  const record = Object.hasOwn(book.candidates, itemId)
    ? book.candidates[itemId]!.at(-1)
    : undefined;
  if (!item || !record) return no("unknown-key", "/item", "the item has no candidate");
  const text = candidateText(record);
  if (!text.ok) return text;
  const approval = Object.hasOwn(book.approvals, itemId)
    ? book.approvals[itemId]!.at(-1)
    : undefined;
  const out: Rejection[] = [];
  const wrong = (code: RejectionCode, path: string, message: string) =>
    out.push(rejection(code, path, message));

  if (given ? given.text !== text.value : approval?.candidate !== record.seq)
    return no("wrong-artifact", "/subject", "the candidate is another one than the one shown");
  const digest = given ? given.digest : approval!.digest;
  if (item.status === "dropped")
    wrong("unsupported-transition", "/item/status", `item "${itemId}" is dropped`);
  const rejected = rejectedOn(state, book, text.value);
  if (rejected !== undefined)
    wrong("unsupported-transition", "/candidate", `it was rejected on item "${rejected}"`);
  const { profile, author } = record.candidate;
  const present = presentOf(book, profile.id);
  const base = present ? { ref: present.ref, digest: present.digest, since: present.since } : null;
  if (!sameData(base, record.base))
    wrong("stale-evidence", "/base", "another version became active: record the candidate again");
  for (const why of failedLooks(evidence.value, digest))
    wrong("unsupported-transition", "/evidence", `${why}: one failed look ends a candidate`);

  const pass = passOf(state, itemId, record, settings);
  if (!pass) {
    wrong("stale-evidence", "/pass", "the gate was not passed for this candidate and this site");
    return refuse(out);
  }
  const { stage } = site.gates.find((g) => g.id === pass.gate)!;
  const trusted = trustedEvidence(state, item, stage, settings.review.kind);
  if (!trusted.ok) return trusted;
  if (pass.artifact !== digest || trusted.value.subject?.artifactDigest !== digest)
    wrong("wrong-artifact", "/subject", "the evidence is of another artifact than this text");
  for (const id of pass.reports) {
    const brought = trusted.value.items.filter((x) => x.report.id === id);
    const stale = brought.length
      ? union(
          brought.flatMap((x) => x.stale),
          [],
        )
      : ["missing"];
    if (stale.length)
      wrong("stale-evidence", "/evidence", `report "${id}" is stale (${stale.join(", ")})`);
    if (
      brought.some(
        ({ evidence: e }) => e.kind === PROMOTION_KINDS.review && e.verifier.actor === author,
      )
    )
      wrong("forged-attestation", "/review", `${quoted(author)} wrote it and reviewed it`);
  }
  if (out.length) return refuse(out);
  const rows = present ? loosened(present.version.profile, profile) : [];
  // the reports of the pass are in the entry of the item
  const hands = handsIn(evidence.value.items[itemId]!, author);
  return accept({ book, record, digest, pass: pass.seq, reports: pass.reports, rows, hands });
}

/**
 * The last pass of a gate of the site after the record, given under exactly these settings. A pass
 * under others confirms nothing and hides nothing: the runtime and the wrapper write one each.
 */
function passOf(
  state: State,
  item: string,
  record: CandidateRecord,
  settings: TrustedEvidenceSettings,
): { seq: number; gate: string; reports: string[]; artifact: unknown } | undefined {
  for (let i = state.events.length - 1; i >= 0; i--) {
    const event = state.events[i]!;
    if (event.seq <= record.seq) return undefined;
    if (event.type !== "gate.trusted") continue;
    const { item: of, gate, reports, subject, settings: used } = payloadOf(event);
    if (of !== item || typeof gate !== "string" || !settings.gates.includes(gate)) continue;
    if (!sameData(used, gateSettings(settings, gate))) continue;
    // a pass that names no evidence would leave nothing to ask about
    if (!Array.isArray(reports) || reports.length === 0) continue;
    const { artifactDigest: artifact } = (subject ?? {}) as { artifactDigest?: unknown };
    return { seq: event.seq, gate, reports: reports as string[], artifact };
  }
  return undefined;
}

/**
 * The runs that said no to this artifact, on any item, whatever came after them (V10). A crash, a
 * timeout and `inconclusive` say nothing. Nobody knows what a run without `kinds` was sent for, so
 * it was sent for each kind.
 */
function failedLooks({ items }: EvidenceBook, digest: Digest): string[] {
  const out: string[] = [];
  for (const [item, { dispatches, reports }] of Object.entries(items))
    for (const report of reports) {
      if (report.artifactDigest !== digest) continue;
      const kinds = dispatches.find((d) => d.id === report.id)?.kinds;
      const said = report.evidence.filter((e) => e.result === "failed").map((e) => e.kind);
      // evidence can say succeeded inside a run that failed
      const ended = report.outcome === "failed";
      for (const kind of KINDS)
        if (said.includes(kind) || (ended && (kinds === undefined || kinds.includes(kind))))
          out.push(`"${kind}" failed in run "${report.id}" on item "${item}"`);
    }
  return out;
}

/**
 * Everyone who had a hand in the candidate or its evidence, by name: wider than the makers of C5
 * D41a, which are compared by role, and a person has none.
 */
function handsIn({ dispatches, subjects, reports }: ItemEvidence, author: string): string[] {
  return union(
    [author, ...dispatches.map((d) => d.worker.actor)],
    [
      ...subjects.map((x) => x.by.actor),
      ...reports.flatMap((r) => r.evidence.map((e) => e.verifier.actor)),
    ],
  );
}

/** Records that a person approves the present candidate of an item. The same again changes nothing. */
export function approveCandidate<N extends string>(
  state: WorkflowState<N>,
  input: ApprovalInput,
  site: PromotionSite,
  now: Timestamp,
): Checked<WorkflowState<N>> {
  try {
    return approve(state, input, site, now);
  } catch {
    return no("invalid-shape", "/", "the input cannot be read");
  }
}

function approve<N extends string>(
  state: WorkflowState<N>,
  input: ApprovalInput,
  site: PromotionSite,
  now: Timestamp,
): Checked<WorkflowState<N>> {
  const copy = strictCopy(input);
  if (!copy.ok) return copy;
  const { item: itemId, given, by, reason, rows } = copy.value as ApprovalInput;
  // without it the digest would be taken from an earlier approval, and not from what was shown
  if (typeof given !== "object" || given === null)
    return no("invalid-shape", "/given", "the text and the digest that were shown are missing");
  const stands = standing(state, itemId, site, given);
  if (!stands.ok) return stands;
  const { book, record, digest, pass, reports, rows: looser, hands } = stands.value;
  const name = textIssue(by, MAX_NAME);
  if (name !== undefined) return no("invalid-shape", "/by", name);
  const why = textIssue(reason, MAX_TEXT);
  if (why !== undefined) return no("invalid-shape", "/reason", why);
  if (typeof now !== "string" || !INSTANT.test(now) || Number.isNaN(Date.parse(now)))
    return no("invalid-shape", "/now", "not a UTC instant");
  if (isReserved(by) || Object.hasOwn(state.roles, by))
    return no("grant-denied", "/by", `${quoted(by)} is not the name of a person`);
  if (hands.includes(by))
    return no("grant-denied", "/by", `${quoted(by)} wrote, delivered, checked or reviewed it`);
  if (!Array.isArray(rows)) return no("invalid-shape", "/rows", "not a list of rows");
  const missing = looser.filter((row) => !rows.includes(row));
  const extra = rows.filter((row) => !looser.includes(row));
  if (missing.length || extra.length || rows.length !== looser.length)
    return no("grant-denied", "/rows", rowsMessage(missing, extra));

  const approval = {
    candidate: record.seq,
    digest,
    base: record.base,
    pass,
    reports,
    by,
    reason,
    rows: looser,
  };
  const own = Object.hasOwn(book.approvals, itemId) ? book.approvals[itemId]! : [];
  const last = own.at(-1);
  if (last) {
    const { seq: _seq, at: _at, ...said } = last;
    if (sameData(said, approval)) return accept(state);
  }
  const entry: CandidateApproval = {
    ...approval,
    seq: (state.events.at(-1)?.seq ?? 0) + 1,
    at: now,
  };
  const logged = appendEvent(state, "candidate.approved", by, { item: itemId, ...entry }, now);
  const approvals = { ...book.approvals, [itemId]: [...own, entry] };
  return accept(writeExt(logged, PROMOTION_KEY, deepFreeze({ ...book, approvals })));
}

function rowsMessage(missing: readonly string[], extra: readonly unknown[]): string {
  const names = (rows: readonly unknown[]) => rows.map((r) => quoted(String(r))).join(", ");
  const out: string[] = [];
  if (missing.length) out.push(`these rows get looser and are not named: ${names(missing)}`);
  if (extra.length) out.push(`these rows do not get looser: ${names(extra)}`);
  return out.join("; ") || "a row is named twice";
}
