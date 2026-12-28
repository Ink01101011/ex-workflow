// ADLC C5 (ex-workflow #61, docs/adlc/specs/C5-spec.md section 6): the evidence book in
// `state.ext["adlc-evidence"]`. The book decides what is trusted; the item's own evidence entries
// only keep static gates working. Every function returns a new state or refuses.
import {
  acceptReport,
  EVIDENCE_ITEM_FIELDS,
  sameReport,
  standing,
  type AcceptanceContext,
  type StaleReason,
  type StandingFacts,
} from "../common/adlc/acceptance.ts";
import { nameIssue } from "../common/adlc/authorization-policy.ts";
import { accept, refuse, rejection } from "../common/adlc/checked.ts";
import {
  plainCopy,
  readEvidenceBook,
  reservedKind,
  type AcceptedEvidence,
  type AcceptedReport,
  type ArtifactSubject,
  type DispatchRecord,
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
import { isOpen } from "../core/items/dependents.ts";
import { addEvidence } from "../core/items/evidence.ts";
import { appendEvent } from "../core/state.ts";
import type { WorkItem, WorkflowState } from "../core/types.ts";
import { changesConfig, changesPlan, sameData } from "./config-events.ts";
import { independentIn } from "./evidence-independence.ts";
import { readExt, writeExt } from "./ext.ts";

export const EVIDENCE_KEY = "adlc-evidence";

export interface TrustedItem {
  report: AcceptedReport;
  /** position of the dispatch record of the run */
  dispatched: number;
  evidence: AcceptedEvidence;
  independent: boolean;
  stale: StaleReason[];
}
/** A run that ended without success; `failsKind` says for which kinds that counts. */
export interface FailedRun {
  report: AcceptedReport;
  dispatched: number;
  /** what the dispatch was started to produce; missing = unknown */
  kinds?: string[];
  stale: StaleReason[];
}
export interface DispatchInput {
  attempt: AttemptRef;
  worker: WorkerActor;
  kinds?: string[];
}
export interface SubjectInput {
  item: string;
  commit: CommitId;
  artifactDigest: Digest;
  stage: "delivered" | "integrated";
  hostId: string;
  /** who delivered or integrated it */
  by: WorkerActor;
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

const isKinds = (v: unknown): v is string[] =>
  Array.isArray(v) && v.every((k: unknown) => nonEmpty(k) && !reservedKind(k));

const lastSeq = (state: WorkflowState<string>): number => state.events.at(-1)?.seq ?? 0;
const itemOf = (state: WorkflowState<string>, id: unknown): WorkItem | undefined =>
  matches(ID, id) && Object.hasOwn(state.items, id) ? state.items[id] : undefined;
const entryOf = (book: EvidenceBook, id: string): ItemEvidence =>
  Object.hasOwn(book.items, id) ? book.items[id]! : { subjects: [], dispatches: [], reports: [] };

/** The stored book, compared with the log. */
const bookOf = (state: WorkflowState<string>): Checked<EvidenceBook> =>
  readEvidenceBook(readExt(state, EVIDENCE_KEY), state.events);
const workerOf = (v: unknown): WorkerActor | undefined =>
  isObject(v) && nonEmpty(v.actor) && !nameIssue(v.actor) && matches(ID, v.role)
    ? { actor: v.actor, role: v.role }
    : undefined;

const store = <N extends string>(
  state: WorkflowState<N>,
  book: EvidenceBook,
  id: string,
  entry: ItemEvidence,
): WorkflowState<N> =>
  writeExt(state, EVIDENCE_KEY, { version: 1, items: { ...book.items, [id]: entry } });

/**
 * Host fact, written before the run starts: who runs this attempt and what evidence it is to
 * bring. The same again returns the state as it is; another worker for the attempt is refused.
 */
export function recordDispatch<N extends string>(
  state: WorkflowState<N>,
  input: DispatchInput,
  now: Timestamp,
): Checked<WorkflowState<N>> {
  const book = bookOf(state);
  if (!book.ok) return book;
  const copy = plainCopy(input);
  if (!copy.ok) return copy;
  const x = copy.value;
  const ref = isObject(x) ? x.attempt : undefined;
  if (!isObject(x) || !isObject(ref))
    return no("invalid-shape", "/attempt", "the attempt is missing");
  const { runId, dispatchId, itemId, attemptId } = ref;
  if (!matches(ID, runId) || !matches(ID, dispatchId) || !matches(ID, attemptId))
    return no("invalid-shape", "/attempt", "an id of the attempt is missing or not valid");
  const worker = workerOf(x.worker);
  if (!worker)
    return no(
      "invalid-shape",
      "/worker",
      "the worker needs an actor a reader can see in full, and a role",
    );
  const { kinds } = x;
  if (kinds !== undefined && !isKinds(kinds))
    return no("invalid-shape", "/kinds", "kinds is a list of kinds a report may carry");
  if (!isInstant(now)) return no("invalid-shape", "/now", "not a UTC instant");
  const item = itemOf(state, itemId);
  if (!item) return no("unknown-key", "/attempt/itemId", "there is no such item");
  if (!isOpen(item))
    return no("unsupported-transition", "/item/status", `item "${item.id}" is ${item.status}`);

  const attempt = { runId, dispatchId, itemId: item.id, attemptId };
  const fact = {
    id: accountingKey(attempt),
    attempt,
    worker,
    ...(kinds ? { kinds: [...new Set(kinds)] } : {}),
  };
  const stored = Object.values(book.value.items)
    .flatMap((e) => e.dispatches)
    .find((d) => d.id === fact.id);
  if (stored) {
    const { seq: _seq, at: _at, ...old } = stored;
    return sameData(old, fact)
      ? accept(state)
      : no("unsupported-transition", "/attempt/attemptId", "the attempt has another dispatch");
  }
  const record: DispatchRecord = { ...fact, seq: lastSeq(state) + 1, at: now };
  const entry = entryOf(book.value, item.id);
  return accept(
    store(
      appendEvent(state, "evidence.dispatched", "system", { item: item.id, ...record }, now),
      book.value,
      item.id,
      { ...entry, dispatches: [...entry.dispatches, record] },
    ),
  );
}

/**
 * Host fact: the commit and artifact the item stands for now. The same subject and stage again
 * returns the state as it is, and who delivered it stays. An integrated commit does not go back to
 * `delivered`.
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
  const by = workerOf(x.by);
  if (!by)
    return no(
      "invalid-shape",
      "/by",
      "who delivered it needs an actor a reader can see in full, and a role",
    );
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
    by,
    seq: lastSeq(state) + 1,
    at: now,
  };
  const payload = { item: id, ...subject };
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
  ctx: Omit<AcceptanceContext, "subject" | "dispatched" | "seq">,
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

  const dispatched = entry.dispatches.find((d) => d.id === key);
  const { dispatch, attempt, trustedHosts, scope } = c as unknown as AcceptanceContext;
  const checked = acceptReport(given.report, {
    dispatch,
    attempt,
    trustedHosts,
    ...(scope !== undefined ? { scope } : {}),
    subject,
    ...(dispatched ? { dispatched } : {}),
    seq: lastSeq(state) + 1,
  });
  if (!checked.ok) return checked;
  const record = checked.value;
  const issue = record.scope?.map(repoPathIssue).find((x) => x !== undefined);
  if (issue) return no("invalid-shape", "/scope", issue);

  let next = store(
    appendEvent(state, "evidence.accepted", "system", { item: item.id, ...record }, now),
    book.value,
    item.id,
    { ...entry, reports: [...entry.reports, record] },
  );
  // static gates read `kind` only, so a result that is not a success must not appear there (D37)
  if (record.outcome === "succeeded")
    for (const { kind, ref } of record.evidence)
      next = addEvidence(
        next,
        item.id,
        { kind, ref, by: record.worker.role, data: { accepted: record.id } },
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
    if (changesConfig({ type, payload }) || changesPlan({ type, payload }, id))
      facts.config.push(seq);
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

/**
 * All evidence of the item, oldest first, judged for a gate on `stage`, and beside it the runs that
 * did not succeed: such a run may have brought no evidence at all. A run sent only for `reviewKind`
 * (one kind or a list) does not make its worker an author; without it everyone sent into an author's run is one.
 */
export function trustedEvidence(
  state: WorkflowState<string>,
  item: WorkItem,
  stage: string,
  reviewKind?: string | readonly string[],
): Checked<{ subject?: ArtifactSubject; items: TrustedItem[]; failed: FailedRun[] }> {
  const book = bookOf(state);
  if (!book.ok) return book;
  const entry = entryOf(book.value, item.id);
  const { subjects, dispatches, reports } = entry;
  const subject = subjects.at(-1);
  if (!subject) return accept({ items: [], failed: [] });
  const facts = factsOf(state, item.id, subjects);
  if (!facts.ok) return facts;
  const independent = independentIn(state, { ...item, stage }, entry, reviewKind);
  const items: TrustedItem[] = [];
  const failed: FailedRun[] = [];
  for (const report of reports) {
    const stale = standing(report, facts.value);
    // the book was read: every report has its dispatch
    const { seq: dispatched, kinds } = dispatches.find((d) => d.id === report.id)!;
    for (const evidence of report.evidence)
      items.push({
        report,
        dispatched,
        evidence,
        independent: independent(evidence.verifier),
        stale: [...stale],
      });
    if (report.outcome === "succeeded") continue;
    failed.push({ report, dispatched, ...(kinds ? { kinds } : {}), stale: [...stale] });
  }
  return accept({ subject, items, failed });
}
