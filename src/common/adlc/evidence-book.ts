// ADLC C5 (ex-workflow #61, docs/adlc/specs/C5-spec.md section 6): the shape of the evidence book
// and its reader. The stored book is input like any other: it is copied once, checked in full and
// compared with the events that wrote it.
import { nameIssue } from "./authorization-policy.ts";
import { canonicalJson } from "./canonical.ts";
import { accept, refuse, rejection } from "./checked.ts";
import { accountingKey } from "./ledger.ts";
import type {
  AttemptIdentity,
  AttemptRef,
  AttemptResult,
  Checked,
  CommitId,
  Digest,
  Rejection,
  Timestamp,
  VerifierIdentity,
} from "./types.ts";

export type WorkerActor = Pick<AttemptIdentity, "actor" | "role">;
export type ReportOutcome = AttemptResult | "timed-out" | "cancelled" | "crashed";
/** The exact commit and artifact an item stands for, from one event on. */
export interface ArtifactSubject {
  commit: CommitId;
  artifactDigest: Digest;
  stage: "delivered" | "integrated";
  hostId: string;
  /** who delivered or integrated it, a fact of the host */
  by: WorkerActor;
  seq: number;
  at: Timestamp;
}
/** One attempt the host was about to start: who works on the item is known before any report. */
export interface DispatchRecord {
  /** `accountingKey(attempt)` */
  id: string;
  attempt: AttemptRef;
  worker: WorkerActor;
  /** the kinds of evidence the run was started to produce; missing = unknown, empty = none */
  kinds?: string[];
  /** position of the `evidence.dispatched` event */
  seq: number;
  at: Timestamp;
}
export interface AcceptedEvidence {
  kind: string;
  ref: string;
  at: Timestamp;
  result: AttemptResult;
  harnessDigest?: Digest;
  /** the host that observed it */
  hostId: string;
  /** the verifier the report names, else the reporting attempt itself */
  verifier: VerifierIdentity;
}
export interface AcceptedReport {
  /** `accountingKey(attempt)` */
  id: string;
  attempt: AttemptRef;
  worker: WorkerActor;
  hostId: string;
  outcome: ReportOutcome;
  commit: CommitId;
  artifactDigest: Digest;
  inputDigest: Digest;
  profileRevision: string;
  /** the number in the dispatch's `workflowRevision`: staleness is counted from here */
  since: number;
  /** position of the `evidence.accepted` event */
  seq: number;
  /** the report's `observedAt` */
  at: Timestamp;
  /** repository paths the result depends on; missing = all of them */
  scope?: string[];
  evidence: AcceptedEvidence[];
}
export interface ItemEvidence {
  /** oldest first; the last one is current */
  subjects: ArtifactSubject[];
  dispatches: DispatchRecord[];
  reports: AcceptedReport[];
}
/** An event of the workflow log, as far as the book is compared with it. */
export interface LogEvent {
  type: string;
  seq: number;
  payload: unknown;
}
export interface EvidenceBook {
  version: 1;
  items: Record<string, ItemEvidence>;
}

type Obj = Record<string, unknown>;
/** Collects one `invalid-shape` problem. */
export type Bad = (path: string, why: string) => void;

const ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const DIGEST = /^sha256:[0-9a-f]{64}$/;
const COMMIT = /^([0-9a-f]{40}|[0-9a-f]{64})$/;
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z$/;
const RESULTS: readonly string[] = ["succeeded", "failed", "inconclusive"];
const ENDED: readonly string[] = ["timed-out", "cancelled", "crashed"];
/** Kinds other policies read as statements of a different source (D36). */
const RESERVED_KINDS: readonly string[] = ["risk-assessment", "context-snapshot"];
const MAX_DEPTH = 64;

const isObject = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const nonEmpty = (v: unknown): v is string => typeof v === "string" && v.length > 0;
const matches = (re: RegExp, v: unknown): v is string => typeof v === "string" && re.test(v);
const isInstant = (v: unknown): v is string => matches(INSTANT, v) && !Number.isNaN(Date.parse(v));
const isPosition = (v: unknown): v is number =>
  typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
export const reservedKind = (kind: string) =>
  RESERVED_KINDS.includes(kind) || kind.startsWith("policy:");
export const isScope = (v: unknown): v is string[] =>
  Array.isArray(v) && v.length > 0 && v.every(nonEmpty);

function copyValue(v: unknown, depth: number): unknown {
  if (v === null || typeof v === "string" || typeof v === "boolean") return v;
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v !== "object") throw new TypeError(`a ${typeof v} is not JSON data`);
  if (depth >= MAX_DEPTH) throw new TypeError("the value is nested too deeply");
  if (Array.isArray(v)) {
    const list: unknown[] = [];
    for (const x of v) list.push(copyValue(x, depth + 1));
    return list;
  }
  const source = v as Obj;
  const out: Obj = {};
  for (const k of Object.keys(source)) {
    if (k === "__proto__") throw new TypeError("a key is named __proto__");
    const x = source[k];
    if (x !== undefined) out[k] = copyValue(x, depth + 1);
  }
  return out;
}

/**
 * A plain copy of JSON data; a key with the value `undefined` is left out. Every property is read
 * once, so what is checked is what is stored, also when the input has getters.
 */
export function plainCopy(value: unknown, path = "/"): Checked<unknown> {
  try {
    return accept(copyValue(value, 0));
  } catch {
    return refuse([rejection("invalid-shape", path, "the value is not plain JSON data")]);
  }
}

export function subjectProblems(v: unknown, path: string, bad: Bad): void {
  if (!isObject(v)) return bad(path, "the subject is missing");
  closed(v, ["commit", "artifactDigest", "stage", "hostId", "by", "seq", "at"], [], path, bad);
  if (!matches(COMMIT, v.commit)) bad(`${path}/commit`, "not a full commit id");
  if (!matches(DIGEST, v.artifactDigest)) bad(`${path}/artifactDigest`, "not a sha256 digest");
  if (v.stage !== "delivered" && v.stage !== "integrated")
    bad(`${path}/stage`, "the stage is delivered or integrated");
  if (!nonEmpty(v.hostId)) bad(`${path}/hostId`, "the host is missing");
  workerProblems(v.by, `${path}/by`, bad);
  if (!isPosition(v.seq)) bad(`${path}/seq`, "not an event position");
  if (!isInstant(v.at)) bad(`${path}/at`, "not a UTC instant");
}

/** Closed object: every required key is there and no key is unknown. */
function closed(
  o: Obj,
  required: readonly string[],
  optional: readonly string[],
  path: string,
  bad: Bad,
): void {
  for (const k of required) if (!Object.hasOwn(o, k)) bad(`${path}/${k}`, `${k} is missing`);
  for (const k of Object.keys(o))
    if (!required.includes(k) && !optional.includes(k)) bad(`${path}/${k}`, `unknown key "${k}"`);
}

/** Two actors that look the same must not count as two. */
function actorProblems(v: unknown, path: string, bad: Bad): void {
  const issue = nonEmpty(v) ? nameIssue(v) : "is missing";
  if (issue) bad(path, `the actor ${issue}`);
}

function workerProblems(v: unknown, path: string, bad: Bad): void {
  if (!isObject(v)) return bad(path, "the worker is missing");
  closed(v, ["actor", "role"], [], path, bad);
  actorProblems(v.actor, `${path}/actor`, bad);
  if (!matches(ID, v.role)) bad(`${path}/role`, "the role is not a valid id");
}

function evidenceProblems(v: unknown, path: string, bad: Bad): void {
  if (!isObject(v)) return bad(path, "the evidence is not an object");
  const keys = ["kind", "ref", "at", "result", "hostId", "verifier"];
  closed(v, keys, ["harnessDigest"], path, bad);
  if (!nonEmpty(v.kind) || reservedKind(v.kind)) bad(`${path}/kind`, "the kind is not allowed");
  if (!nonEmpty(v.ref)) bad(`${path}/ref`, "the ref is missing");
  if (!isInstant(v.at)) bad(`${path}/at`, "not a UTC instant");
  if (typeof v.result !== "string" || !RESULTS.includes(v.result))
    bad(`${path}/result`, "the result is unknown");
  if (v.harnessDigest !== undefined && !matches(DIGEST, v.harnessDigest))
    bad(`${path}/harnessDigest`, "not a sha256 digest");
  if (!nonEmpty(v.hostId)) bad(`${path}/hostId`, "the host is missing");
  const who = v.verifier;
  if (!isObject(who)) return bad(`${path}/verifier`, "the verifier is missing");
  closed(who, ["actor", "role", "hostId"], [], `${path}/verifier`, bad);
  actorProblems(who.actor, `${path}/verifier/actor`, bad);
  if (!matches(ID, who.role)) bad(`${path}/verifier/role`, "the role is not a valid id");
  if (!nonEmpty(who.hostId)) bad(`${path}/verifier/hostId`, "the host is missing");
}

/** The attempt of a dispatch or a report, and the id made from it. */
function attemptProblems(v: Obj, itemId: string, path: string, bad: Bad): void {
  const ref = v.attempt;
  if (!isObject(ref)) return bad(`${path}/attempt`, "the attempt is missing");
  const keys = ["runId", "dispatchId", "itemId", "attemptId"];
  closed(ref, keys, [], `${path}/attempt`, bad);
  for (const k of keys)
    if (!matches(ID, ref[k])) bad(`${path}/attempt/${k}`, `${k} is not a valid id`);
  if (ref.itemId !== itemId) bad(`${path}/attempt/itemId`, "the attempt is of another item");
  if (v.id !== accountingKey(ref as unknown as AttemptRef))
    bad(`${path}/id`, "the id is not the key of the attempt");
}

/** `kinds` of a dispatch: names of evidence a report may carry; an empty list says none. */
const isKinds = (v: unknown): v is string[] =>
  Array.isArray(v) && v.every((k: unknown) => nonEmpty(k) && !reservedKind(k));

function dispatchProblems(v: unknown, itemId: string, path: string, bad: Bad): void {
  if (!isObject(v)) return bad(path, "the dispatch is not an object");
  closed(v, ["id", "attempt", "worker", "seq", "at"], ["kinds"], path, bad);
  attemptProblems(v, itemId, path, bad);
  workerProblems(v.worker, `${path}/worker`, bad);
  if (v.kinds !== undefined && !isKinds(v.kinds)) bad(`${path}/kinds`, "not a list of kinds");
  if (!isPosition(v.seq)) bad(`${path}/seq`, "not an event position");
  if (!isInstant(v.at)) bad(`${path}/at`, "not a UTC instant");
}

const REPORT_KEYS = [
  "id",
  "attempt",
  "worker",
  "hostId",
  "outcome",
  "commit",
  "artifactDigest",
  "inputDigest",
  "profileRevision",
  "since",
  "seq",
  "at",
  "evidence",
];

function recordProblems(v: unknown, itemId: string, path: string, bad: Bad): void {
  if (!isObject(v)) return bad(path, "the report is not an object");
  closed(v, REPORT_KEYS, ["scope"], path, bad);
  attemptProblems(v, itemId, path, bad);
  workerProblems(v.worker, `${path}/worker`, bad);
  if (!nonEmpty(v.hostId)) bad(`${path}/hostId`, "the host is missing");
  if (typeof v.outcome !== "string" || ![...RESULTS, ...ENDED].includes(v.outcome))
    bad(`${path}/outcome`, "the outcome is unknown");
  if (!matches(COMMIT, v.commit)) bad(`${path}/commit`, "not a full commit id");
  for (const k of ["artifactDigest", "inputDigest"])
    if (!matches(DIGEST, v[k])) bad(`${path}/${k}`, "not a sha256 digest");
  if (!nonEmpty(v.profileRevision)) bad(`${path}/profileRevision`, "the revision is missing");
  if (!isPosition(v.seq)) bad(`${path}/seq`, "not an event position");
  else if (!isPosition(v.since) || v.since >= v.seq)
    bad(`${path}/since`, "not a position before the acceptance");
  if (!isInstant(v.at)) bad(`${path}/at`, "not a UTC instant");
  if (v.scope !== undefined && !isScope(v.scope)) bad(`${path}/scope`, "not a list of paths");
  const list = v.evidence;
  if (!Array.isArray(list)) return bad(`${path}/evidence`, "the evidence is missing");
  list.forEach((e: unknown, i) => evidenceProblems(e, `${path}/evidence/${i}`, bad));
  if (
    v.outcome === "succeeded" &&
    (list.length === 0 || list.some((e: unknown) => !isObject(e) || e.result !== "succeeded"))
  )
    bad(`${path}/outcome`, "a succeeded report has succeeded evidence only, and at least one");
}

/** Positions must rise: the order of the list is the order of the events. */
function orderProblems(list: readonly unknown[], path: string, bad: Bad): void {
  let last = -1;
  list.forEach((v, i) => {
    const seq = isObject(v) && isPosition(v.seq) ? v.seq : last + 1;
    if (seq <= last) bad(`${path}/${i}/seq`, "the list is not in event order");
    last = seq;
  });
}

function itemProblems(v: unknown, itemId: string, path: string, bad: Bad): void {
  if (!matches(ID, itemId)) return bad(path, "the item id is not valid");
  if (!isObject(v)) return bad(path, "the item's evidence is not an object");
  closed(v, ["subjects", "dispatches", "reports"], [], path, bad);
  const { subjects, dispatches, reports } = v;
  if (!Array.isArray(subjects) || !Array.isArray(dispatches) || !Array.isArray(reports))
    return bad(path, "subjects, dispatches and reports are lists");
  subjects.forEach((s: unknown, i) => subjectProblems(s, `${path}/subjects/${i}`, bad));
  orderProblems(subjects, `${path}/subjects`, bad);
  dispatches.forEach((d: unknown, i) =>
    dispatchProblems(d, itemId, `${path}/dispatches/${i}`, bad),
  );
  orderProblems(dispatches, `${path}/dispatches`, bad);
  reports.forEach((r: unknown, i) => recordProblems(r, itemId, `${path}/reports/${i}`, bad));
  orderProblems(reports, `${path}/reports`, bad);
  if (reports.length > 0 && subjects.length === 0)
    bad(`${path}/subjects`, "there are reports but no subject");
  // the independence check reads the dispatches: a report without its own would hide its worker
  reports.forEach((r: unknown, i) => {
    if (!isObject(r) || !isObject(r.worker)) return;
    const own = dispatches.find((d: unknown) => isObject(d) && d.id === r.id) as Obj | undefined;
    const at = `${path}/reports/${i}`;
    if (!own) return bad(`${at}/id`, "the attempt has no dispatch");
    const w = own.worker;
    if (!isObject(w) || w.actor !== r.worker.actor || w.role !== r.worker.role)
      bad(`${at}/worker`, "not the worker of the dispatch");
    if (isPosition(own.seq) && isPosition(r.seq) && own.seq >= r.seq)
      bad(`${at}/seq`, "not after the dispatch");
    if (isPosition(own.seq) && isPosition(r.since) && r.since > own.seq)
      bad(`${at}/since`, "decided after the dispatch was recorded");
  });
}

/** The event kinds that write the book; the payload of each is the item and the whole record. */
const WRITERS: readonly string[] = ["evidence.subject", "evidence.dispatched", "evidence.accepted"];

function sameData(a: unknown, b: unknown): boolean {
  const x = canonicalJson(a);
  const y = canonicalJson(b);
  return x.ok && y.ok && x.value === y.value;
}

/** Every record has its event with the same content, and every such event has its record. */
function logProblems(book: EvidenceBook, log: readonly LogEvent[], bad: Bad): void {
  const open = new Map<string, { path: string; payload: unknown }>();
  for (const item of Object.keys(book.items)) {
    const { subjects, dispatches, reports } = book.items[item]!;
    const path = `/book/items/${item}`;
    subjects.forEach((x, i) =>
      open.set(`evidence.subject ${x.seq}`, {
        path: `${path}/subjects/${i}`,
        payload: { item, ...x },
      }),
    );
    dispatches.forEach((x, i) =>
      open.set(`evidence.dispatched ${x.seq}`, {
        path: `${path}/dispatches/${i}`,
        payload: { item, ...x },
      }),
    );
    reports.forEach((x, i) =>
      open.set(`evidence.accepted ${x.seq}`, {
        path: `${path}/reports/${i}`,
        payload: { item, ...x },
      }),
    );
  }
  for (const e of log) {
    if (!WRITERS.includes(e.type)) continue;
    const key = `${e.type} ${e.seq}`;
    const found = open.get(key);
    if (!found) bad(`/events/${e.seq}`, `the book has no record for this ${e.type} event`);
    else if (!sameData(found.payload, e.payload)) bad(found.path, "differs from its event");
    open.delete(key);
  }
  for (const { path } of open.values()) bad(path, "the log has no event for it");
}

/**
 * The stored book as a checked copy. `undefined` is an empty book; anything malformed, unknown,
 * contradictory or different from the log refuses, because the state file is input like any other.
 */
export function readEvidenceBook(value: unknown, log: readonly LogEvent[]): Checked<EvidenceBook> {
  const copy = plainCopy(value === undefined ? { version: 1, items: {} } : value, "/book");
  if (!copy.ok) return copy;
  const book = copy.value;
  if (!isObject(book))
    return refuse([rejection("invalid-shape", "/book", "the evidence book is not an object")]);
  const out: Rejection[] = [];
  const bad: Bad = (path, why) => out.push(rejection("invalid-shape", path, why));
  closed(book, ["version", "items"], [], "/book", bad);
  if (book.version !== 1) bad("/book/version", "the version of the evidence book is unknown");
  const items = book.items;
  if (!isObject(items)) bad("/book/items", "the items are missing");
  else {
    const seen = new Set<string>();
    for (const id of Object.keys(items)) {
      const entry = items[id];
      itemProblems(entry, id, `/book/items/${id}`, bad);
      for (const list of ["dispatches", "reports"]) {
        const records = isObject(entry) ? entry[list] : undefined;
        if (!Array.isArray(records)) continue;
        records.forEach((r: unknown, i) => {
          const key = `${list} ${isObject(r) ? String(r.id) : ""}`;
          if (seen.has(key))
            bad(`/book/items/${id}/${list}/${i}/id`, "the attempt is stored twice");
          seen.add(key);
        });
      }
    }
  }
  if (out.length) return refuse(out);
  logProblems(book as unknown as EvidenceBook, log, bad);
  return out.length ? refuse(out) : accept(book as unknown as EvidenceBook);
}
