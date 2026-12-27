// ADLC C5 (ex-workflow #61, docs/adlc/specs/C5-spec.md section 6): the evidence book in
// `state.ext["adlc-evidence"]`. The book decides what is trusted; the item's own evidence entries
// only keep static gates working. Every function returns a new state or refuses.
import {
  acceptReport,
  sameReport,
  standing,
  type AcceptanceContext,
  type StaleReason,
  type StandingFacts,
} from "../common/adlc/acceptance.ts";
import { accept, refuse, rejection } from "../common/adlc/checked.ts";
import {
  plainCopy,
  readEvidenceBook,
  type AcceptedEvidence,
  type AcceptedReport,
  type ArtifactSubject,
  type EvidenceBook,
  type ItemEvidence,
  type WorkerActor,
} from "../common/adlc/evidence-book.ts";
import { accountingKey } from "../common/adlc/ledger.ts";
import type {
  AttemptRef,
  Checked,
  CommitId,
  Digest,
  ExecutionReport,
  RejectionCode,
  Timestamp,
} from "../common/adlc/types.ts";
import { repoPathIssue } from "../common/context/snapshot.ts";
import { authorsOf } from "../core/authors.ts";
import { isOpen } from "../core/items/dependents.ts";
import { addEvidence } from "../core/items/evidence.ts";
import { appendEvent } from "../core/state.ts";
import type { WorkItem, WorkflowState } from "../core/types.ts";
import { changesConfig } from "./config-events.ts";
import { readExt, writeExt } from "./ext.ts";

export const EVIDENCE_KEY = "adlc-evidence";
/** `ItemPatch` keys whose edit makes evidence stale (spec 3.2). Without `role`: authors are computed again. */
export const EVIDENCE_ITEM_FIELDS: readonly string[] = Object.freeze([
  "acceptance",
  "affects",
  "dependsOn",
  "description",
  "impactAnalysis",
  "parent",
  "title",
  "traces",
  "type",
]);

export interface TrustedItem {
  report: AcceptedReport;
  evidence: AcceptedEvidence;
  independent: boolean;
  stale: StaleReason[];
}
export interface SubjectInput {
  item: string;
  commit: CommitId;
  artifactDigest: Digest;
  stage: "delivered" | "integrated";
  hostId: string;
}

const ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const COMMIT = /^([0-9a-f]{40}|[0-9a-f]{64})$/;
const DIGEST = /^sha256:[0-9a-f]{64}$/;
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

const no = (code: RejectionCode, path: string, message: string) =>
  refuse([rejection(code, path, message)]);
const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const nonEmpty = (v: unknown): v is string => typeof v === "string" && v.length > 0;
const matches = (re: RegExp, v: unknown): v is string => typeof v === "string" && re.test(v);
const isInstant = (v: unknown) => matches(INSTANT, v) && !Number.isNaN(Date.parse(v));

const lastSeq = (state: WorkflowState<string>): number => state.events.at(-1)?.seq ?? 0;
const itemOf = (state: WorkflowState<string>, id: unknown): WorkItem | undefined =>
  matches(ID, id) && Object.hasOwn(state.items, id) ? state.items[id] : undefined;
const entryOf = (book: EvidenceBook, id: string): ItemEvidence =>
  Object.hasOwn(book.items, id) ? book.items[id]! : { subjects: [], reports: [], workers: [] };

/** The stored book; a position after the last event would hide every later change, so it refuses. */
function bookOf(state: WorkflowState<string>): Checked<EvidenceBook> {
  const book = readEvidenceBook(readExt(state, EVIDENCE_KEY));
  if (!book.ok) return book;
  const last = lastSeq(state);
  for (const [id, entry] of Object.entries(book.value.items))
    for (const x of [...entry.subjects, ...entry.reports])
      if (x.seq > last)
        return no(
          "invalid-shape",
          `/book/items/${id}`,
          `position ${x.seq} is after the last event`,
        );
  return book;
}

const store = <N extends string>(
  state: WorkflowState<N>,
  book: EvidenceBook,
  id: string,
  entry: ItemEvidence,
): WorkflowState<N> =>
  writeExt(state, EVIDENCE_KEY, { version: 1, items: { ...book.items, [id]: entry } });

/**
 * Host fact: the commit and artifact the item stands for now. The same subject and stage again
 * returns the state as it is. An integrated commit does not go back to `delivered`.
 */
export function recordSubject<N extends string>(
  state: WorkflowState<N>,
  input: SubjectInput,
  trustedHosts: readonly string[],
  now: Timestamp,
): Checked<WorkflowState<N>> {
  const book = bookOf(state);
  if (!book.ok) return book;
  const copy = plainCopy({ input, trustedHosts });
  if (!copy.ok) return copy;
  const given = copy.value as { input: unknown; trustedHosts: unknown };
  const x = given.input;
  if (!isObject(x)) return no("invalid-shape", "/", "the subject is missing");
  const { commit, artifactDigest, stage, hostId } = x;
  const item = itemOf(state, x.item);
  if (!item) return no("unknown-key", "/item", `there is no item ${JSON.stringify(x.item)}`);
  if (!matches(COMMIT, commit)) return no("invalid-shape", "/commit", "not a full commit id");
  if (!matches(DIGEST, artifactDigest))
    return no("invalid-shape", "/artifactDigest", "not a sha256 digest");
  if (stage !== "delivered" && stage !== "integrated")
    return no("invalid-shape", "/stage", "the stage is delivered or integrated");
  if (!isInstant(now)) return no("invalid-shape", "/now", "not a UTC instant");
  const hosts = given.trustedHosts;
  if (!Array.isArray(hosts) || !hosts.every(nonEmpty))
    return no("invalid-shape", "/trustedHosts", "trustedHosts is missing or has an empty entry");
  if (!nonEmpty(hostId) || !hosts.includes(hostId))
    return no("forged-attestation", "/hostId", `host ${JSON.stringify(hostId)} is not trusted`);

  const id = item.id;
  const entry = entryOf(book.value, id);
  const current = entry.subjects.at(-1);
  if (current?.commit === commit) {
    if (current.artifactDigest === artifactDigest && current.stage === stage) return accept(state);
    if (current.stage === "integrated" && stage === "delivered")
      return no(
        "unsupported-transition",
        "/stage",
        "this commit is integrated; only another commit can be delivered after it",
      );
  }
  const subject: ArtifactSubject = {
    commit,
    artifactDigest,
    stage,
    hostId,
    seq: lastSeq(state) + 1,
    at: now,
  };
  const payload = { item: id, commit, artifactDigest, stage, hostId };
  return accept(
    store(appendEvent(state, "evidence.subject", "system", payload, now), book.value, id, {
      ...entry,
      subjects: [...entry.subjects, subject],
    }),
  );
}

/** The report's accounting key, or undefined when the report does not name an attempt. */
function keyOf(report: unknown): string | undefined {
  const id = isObject(report) ? report.identity : undefined;
  return isObject(id) && [id.runId, id.dispatchId, id.attemptId].every(nonEmpty)
    ? accountingKey(id as unknown as AttemptRef)
    : undefined;
}

/**
 * Stores a terminal report once, in the order of spec section 6. The expected commit and artifact
 * are the stored subject, never a value of the caller. `added: false` = this report was already
 * stored and the state is the one given.
 */
export function acceptExecution<N extends string>(
  state: WorkflowState<N>,
  report: ExecutionReport,
  ctx: Omit<AcceptanceContext, "subject" | "seq">,
  now: Timestamp,
): Checked<{ state: WorkflowState<N>; added: boolean }> {
  const book = bookOf(state);
  if (!book.ok) return book;
  const copy = plainCopy({ report, ctx });
  if (!copy.ok) return copy;
  // read once: everything below works on this copy
  const given = copy.value as { report: ExecutionReport; ctx: unknown };
  const c = given.ctx;
  if (!isObject(c) || !isObject(c.dispatch) || !isObject(c.dispatch.identity))
    return no("invalid-shape", "/dispatch", "the dispatch or its identity is missing");
  if (!isInstant(now)) return no("invalid-shape", "/now", "not a UTC instant");

  const item = itemOf(state, c.dispatch.identity.itemId);
  if (!item) return no("unknown-key", "/dispatch/identity/itemId", "there is no such item");
  if (!isOpen(item))
    return no("unsupported-transition", "/item/status", `item "${item.id}" is ${item.status}`);
  const entry = entryOf(book.value, item.id);
  const subject = entry.subjects.at(-1);
  if (!subject)
    return no("invalid-shape", "/subject", `no subject is recorded for item "${item.id}"`);

  const key = keyOf(given.report);
  const stored = Object.values(book.value.items)
    .flatMap((e) => e.reports)
    .find((r) => r.id === key);
  if (stored)
    return stored.attempt.itemId === item.id && sameReport(stored, given.report)
      ? accept({ state, added: false })
      : no(
          "unsupported-transition",
          "/identity/attemptId",
          `another report of attempt "${stored.attempt.attemptId}" is already stored`,
        );

  const { dispatch, attempt, trustedHosts, scope } = c as unknown as AcceptanceContext;
  const checked = acceptReport(given.report, {
    dispatch,
    attempt,
    trustedHosts,
    ...(scope !== undefined ? { scope } : {}),
    subject,
    seq: lastSeq(state) + 1,
  });
  if (!checked.ok) return checked;
  const record = checked.value;
  const issue = record.scope?.map(repoPathIssue).find((x) => x !== undefined);
  if (issue) return no("invalid-shape", "/scope", issue);

  const { worker } = record;
  const known = entry.workers.some((w) => w.actor === worker.actor && w.role === worker.role);
  const payload = {
    item: item.id,
    report: record.id,
    outcome: record.outcome,
    commit: record.commit,
    artifactDigest: record.artifactDigest,
  };
  let next = store(
    appendEvent(state, "evidence.accepted", "system", payload, now),
    book.value,
    item.id,
    {
      ...entry,
      reports: [...entry.reports, record],
      workers: known ? entry.workers : [...entry.workers, worker],
    },
  );
  // static gates read `kind` only, so a result that is not a success must not appear there (D37)
  if (record.outcome === "succeeded")
    for (const { kind, ref } of record.evidence)
      next = addEvidence(
        next,
        item.id,
        { kind, ref, by: worker.role, data: { accepted: record.id } },
        now,
      );
  return accept({ state: next, added: true });
}

/** The events after which evidence of the item may be stale; a malformed one refuses. */
function factsOf(
  state: WorkflowState<string>,
  id: string,
  subjects: ArtifactSubject[],
): Checked<StandingFacts> {
  const facts: StandingFacts = { subjects, reworked: [], edited: [], config: [], changes: [] };
  for (const { type, seq, payload } of state.events) {
    if (changesConfig({ type, payload })) facts.config.push(seq);
    if (!["item.rework", "gate.failed", "item.edited", "repo.changed"].includes(type)) continue;
    const bad = () =>
      no("invalid-shape", `/events/${seq}`, `the payload of this ${type} event is malformed`);
    if (!isObject(payload)) return bad();
    // decide() writes no item.rework when a person rejects, so gate.failed counts too
    if (type === "item.rework" && payload.id === id) facts.reworked.push(seq);
    if (type === "gate.failed" && payload.item === id) facts.reworked.push(seq);
    if (type === "item.edited" && payload.id === id) {
      const { changed } = payload;
      if (!Array.isArray(changed)) return bad();
      if (changed.some((k) => EVIDENCE_ITEM_FIELDS.includes(k as string))) facts.edited.push(seq);
    }
    if (type === "repo.changed") {
      const { revision, paths } = payload;
      if (!nonEmpty(revision) || !Array.isArray(paths) || !paths.every(nonEmpty)) return bad();
      facts.changes.push({ seq, revision, paths });
    }
  }
  return accept(facts);
}

/** D34: neither an author's role nor the actor of a worker with such a role. */
function independentOf(
  authors: readonly string[],
  workers: readonly WorkerActor[],
  verifier: WorkerActor,
): boolean {
  return (
    !authors.includes(verifier.role) &&
    !workers.some((w) => w.actor === verifier.actor && authors.includes(w.role))
  );
}

/** All evidence of the item, oldest first, judged for a gate on `stage`. */
export function trustedEvidence(
  state: WorkflowState<string>,
  item: WorkItem,
  stage: string,
): Checked<{ subject?: ArtifactSubject; items: TrustedItem[] }> {
  const book = bookOf(state);
  if (!book.ok) return book;
  const { subjects, reports, workers } = entryOf(book.value, item.id);
  const subject = subjects.at(-1);
  if (!subject) return accept({ items: [] });
  const facts = factsOf(state, item.id, subjects);
  if (!facts.ok) return facts;
  const authors = authorsOf(state, { ...item, stage });
  return accept({
    subject,
    items: reports.flatMap((report) => {
      const stale = standing(report, facts.value);
      return report.evidence.map((evidence) => ({
        report,
        evidence,
        independent: independentOf(authors, workers, evidence.verifier),
        stale: [...stale],
      }));
    }),
  });
}
