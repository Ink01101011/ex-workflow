// ADLC C5 (ex-workflow #61, docs/adlc/specs/C5-spec.md section 6): an accepted execution report as a
// record bound to its attempt, commit, artifact and harness, and the reasons that make one stale. Pure: order is by event position (`seq`), never by time.
import type { AttemptRecord } from "./attempt.ts";
import { nameIssue } from "./authorization-policy.ts";
import { RELEVANT_ITEM_FIELDS } from "./canonical.ts";
import { accept, refuse, rejection } from "./checked.ts";
import {
  isScope,
  plainCopy,
  reservedKind,
  subjectProblems,
  type AcceptedEvidence,
  type AcceptedReport,
  type ArtifactSubject,
  type Bad,
  type DispatchRecord,
  type ReportOutcome,
} from "./evidence-book.ts";
import { accountingKey } from "./ledger.ts";
import { checkReport } from "./report.ts";
import type {
  AttemptResult,
  Checked,
  DispatchEnvelope,
  ExecutionEvidence,
  ExecutionReport,
  Provenance,
  Rejection,
  VerifierIdentity,
} from "./types.ts";
import { checkContractVersion } from "./version.ts";

/**
 * The fields of an item whose edit makes evidence stale (spec 3.2). Without `role`: the authors are
 * computed again at the gate.
 */
export const EVIDENCE_ITEM_FIELDS: readonly string[] = RELEVANT_ITEM_FIELDS.filter(
  (f) => f !== "role",
);

export interface AcceptanceContext {
  dispatch: DispatchEnvelope;
  attempt: AttemptRecord;
  trustedHosts: readonly string[];
  /** the current subject of the item, from the stored book only */
  subject: ArtifactSubject;
  /** the stored dispatch of the attempt; without one the report is refused */
  dispatched?: DispatchRecord;
  scope?: readonly string[];
  /** the position the acceptance will have; the dispatch must be older */
  seq: number;
}
export type StaleReason =
  | "reworked"
  | "other-subject"
  | "integrated"
  | "edited"
  | "config-changed"
  | "repo-changed";
/** Positions of the events of one item that matter, already filtered by the state file. */
export interface StandingFacts {
  /** the whole history, oldest first; the last one is current */
  subjects: ArtifactSubject[];
  reworked: number[];
  edited: number[];
  config: number[];
  changes: { seq: number; revision: string; paths: string[] }[];
}

const ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const DIGEST = /^sha256:[0-9a-f]{64}$/;
const REVISION = /^seq:\d+$/;
const RESULTS: readonly string[] = ["succeeded", "failed", "inconclusive"];
const ENDED: readonly string[] = ["timed-out", "cancelled", "crashed"];

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const nonEmpty = (v: unknown): v is string => typeof v === "string" && v.length > 0;
const matches = (re: RegExp, v: unknown): v is string => typeof v === "string" && re.test(v);
const isPosition = (v: unknown): v is number =>
  typeof v === "number" && Number.isSafeInteger(v) && v >= 0;

/** The outcome a terminal report states; undefined for a pending or contradictory one. */
function outcomeOf(state: unknown, result: unknown): ReportOutcome | undefined {
  if (state === "completed")
    return typeof result === "string" && RESULTS.includes(result)
      ? (result as AttemptResult)
      : undefined;
  return typeof state === "string" && ENDED.includes(state) && result === undefined
    ? (state as ReportOutcome)
    : undefined;
}

const hostOf = (p: Provenance): string => (p.source === "host" ? p.hostId : "");

/** Who verified: the named verifier, else the reporting attempt itself (D32). */
const verifierOf = (e: ExecutionEvidence, report: ExecutionReport): VerifierIdentity =>
  e.verifier
    ? { actor: e.verifier.actor, role: e.verifier.role, hostId: e.verifier.hostId }
    : {
        actor: report.identity.actor,
        role: report.identity.role,
        hostId: report.reportedBy.hostId,
      };

/** What `checkReport` leaves open but the stored record needs. */
function formProblems(report: ExecutionReport, ctx: AcceptanceContext, bad: Bad): void {
  for (const k of ["runId", "dispatchId", "itemId", "attemptId", "role"] as const)
    if (!matches(ID, report.identity[k])) bad(`/identity/${k}`, `${k} is not a valid id`);
  if (!matches(DIGEST, report.inputDigest)) bad("/inputDigest", "not a sha256 digest");
  report.evidence.forEach((e, i) => {
    const at = `/evidence/${i}`;
    if (!nonEmpty(e.kind)) bad(`${at}/kind`, "evidence has no kind");
    else if (reservedKind(e.kind))
      bad(`${at}/kind`, `"${e.kind}" is a statement of another source, not of a report`);
    if (!nonEmpty(e.ref)) bad(`${at}/ref`, "evidence has no ref");
    if (e.harnessDigest !== undefined && !matches(DIGEST, e.harnessDigest))
      bad(`${at}/harnessDigest`, "not a sha256 digest");
    if (e.verifier && !matches(ID, e.verifier.role))
      bad(`${at}/verifier/role`, "the verifier's role is not a valid id");
    const issue = nameIssue(e.verifier?.actor);
    if (issue) bad(`${at}/verifier/actor`, `the verifier's actor ${issue}`);
  });
  const revisions = ctx.dispatch.revisions;
  if (!nonEmpty(revisions.profileRevision))
    bad("/dispatch/revisions/profileRevision", "the profile revision is missing");
  const since = sinceOf(revisions.workflowRevision);
  // a later position would hide a change made after the run was started
  if (since === undefined || since >= ctx.seq || !(since <= ctx.dispatched!.seq))
    bad(
      "/dispatch/revisions/workflowRevision",
      "not seq:<n> of an event that was there when the run was started",
    );
  if (ctx.scope !== undefined && !isScope(ctx.scope))
    bad("/scope", "the scope is a non-empty list of paths; leave it out when it is unknown");
}

function sinceOf(revision: unknown): number | undefined {
  if (!matches(REVISION, revision)) return undefined;
  const n = Number(revision.slice(4));
  return isPosition(n) ? n : undefined;
}

/** The stored dispatch must be of this attempt and of this worker. */
function dispatchProblems(report: ExecutionReport, d: DispatchRecord | undefined): Rejection[] {
  if (!isObject(d) || !isObject(d.attempt) || !isObject(d.worker))
    return [
      rejection("unknown-key", "/identity/attemptId", "no dispatch is recorded for this attempt"),
    ];
  const { identity } = report;
  const attempt = d.attempt;
  const worker = d.worker;
  return [
    ...(["runId", "dispatchId", "itemId", "attemptId"] as const)
      .filter((k) => attempt[k] !== identity[k])
      .map((k) =>
        rejection("wrong-attempt", `/identity/${k}`, `the recorded dispatch has another ${k}`),
      ),
    ...(["actor", "role"] as const)
      .filter((k) => worker[k] !== identity[k])
      .map((k) =>
        rejection("wrong-dispatch", `/identity/${k}`, `the attempt was given to another ${k}`),
      ),
  ];
}

/**
 * Checks a terminal report against its dispatch, its attempt and the item's current subject, and
 * returns the record to store. Every outcome is kept as it is; none is turned into another one.
 */
export function acceptReport(
  report: ExecutionReport,
  ctx: AcceptanceContext,
): Checked<AcceptedReport> {
  const reportCopy = plainCopy(report);
  if (!reportCopy.ok) return reportCopy;
  const ctxCopy = plainCopy(ctx);
  if (!ctxCopy.ok) return ctxCopy;
  const r = reportCopy.value as ExecutionReport;
  const c = ctxCopy.value as AcceptanceContext;
  const out: Rejection[] = [];
  const bad: Bad = (path, why) => out.push(rejection("invalid-shape", path, why));
  if (!isObject(c)) return refuse([rejection("invalid-shape", "/", "the context is missing")]);
  subjectProblems(c.subject, "/subject", bad);
  if (!isPosition(c.seq)) bad("/seq", "not an event position");
  if (out.length) return refuse(out);
  const { commit, artifactDigest } = c.subject;
  const checked = checkReport(r, {
    dispatch: c.dispatch,
    attempt: c.attempt,
    trustedHosts: c.trustedHosts,
    expected: { commit, artifactDigest },
  });
  if (!checked.ok) return checked;
  const foreign = dispatchProblems(r, c.dispatched);
  if (foreign.length) return refuse(foreign);
  formProblems(r, c, bad);
  if (out.length) return refuse(out);
  const outcome = outcomeOf(r.state, r.result);
  if (outcome === undefined)
    return refuse([
      rejection(
        "unsupported-transition",
        "/state",
        `a report in state ${r.state} ends no attempt; there is nothing to accept yet`,
      ),
    ]);
  const { runId, dispatchId, itemId, attemptId, actor, role } = r.identity;
  const attempt = { runId, dispatchId, itemId, attemptId };
  return accept({
    id: accountingKey(attempt),
    attempt,
    worker: { actor, role },
    hostId: r.reportedBy.hostId,
    outcome,
    commit,
    artifactDigest,
    inputDigest: r.inputDigest,
    profileRevision: c.dispatch.revisions.profileRevision,
    since: sinceOf(c.dispatch.revisions.workflowRevision)!,
    seq: c.seq,
    at: r.observedAt,
    ...(c.scope ? { scope: [...c.scope] } : {}),
    evidence: r.evidence.map((e) => ({
      kind: e.kind,
      ref: e.ref,
      at: e.at,
      result: e.result,
      ...(e.harnessDigest !== undefined ? { harnessDigest: e.harnessDigest } : {}),
      hostId: hostOf(e.provenance),
      verifier: verifierOf(e, r),
    })),
  });
}

function sameEvidence(stored: AcceptedEvidence, record: AcceptedReport, e: unknown): boolean {
  if (!isObject(e) || !isObject(e.provenance)) return false;
  const own = { actor: record.worker.actor, role: record.worker.role, hostId: record.hostId };
  const v = e.verifier === undefined ? own : e.verifier;
  return (
    isObject(v) &&
    e.kind === stored.kind &&
    e.ref === stored.ref &&
    e.at === stored.at &&
    e.result === stored.result &&
    e.harnessDigest === stored.harnessDigest &&
    e.attemptId === record.attempt.attemptId &&
    e.commit === record.commit &&
    e.artifactDigest === record.artifactDigest &&
    e.provenance.source === "host" &&
    e.provenance.hostId === stored.hostId &&
    v.actor === stored.verifier.actor &&
    v.role === stored.verifier.role &&
    v.hostId === stored.verifier.hostId
  );
}

/**
 * Compares a stored record with a report field by field, without trusting its shape. Only what the
 * record keeps is compared: usage, handoff and error belong to the receipt.
 */
export function sameReport(record: AcceptedReport, report: unknown): boolean {
  const copy = plainCopy(report);
  if (!copy.ok || !isObject(copy.value)) return false;
  const r = copy.value;
  const id = r.identity;
  const evidence = r.evidence;
  return (
    r.kind === "execution-report" &&
    checkContractVersion(r.contractVersion).ok &&
    isObject(id) &&
    id.runId === record.attempt.runId &&
    id.dispatchId === record.attempt.dispatchId &&
    id.itemId === record.attempt.itemId &&
    id.attemptId === record.attempt.attemptId &&
    id.actor === record.worker.actor &&
    id.role === record.worker.role &&
    isObject(r.reportedBy) &&
    r.reportedBy.hostId === record.hostId &&
    outcomeOf(r.state, r.result) === record.outcome &&
    r.inputDigest === record.inputDigest &&
    r.observedAt === record.at &&
    Array.isArray(evidence) &&
    evidence.length === record.evidence.length &&
    record.evidence.every((e, i) => sameEvidence(e, record, evidence[i]))
  );
}

/** A path in a scope covers itself and, as a folder, every path under it. */
const covers = (scope: string, path: string): boolean =>
  path === scope || path.startsWith(`${scope}/`);

/**
 * Does a run speak against `kind` although it brought no evidence of it? A run that did not succeed
 * failed for every kind it was started for; without `kinds` nobody knows, so for every kind.
 */
export function failsKind(
  report: AcceptedReport,
  kinds: readonly string[] | undefined,
  kind: string,
): boolean {
  return (
    report.outcome !== "succeeded" &&
    !report.evidence.some((e) => e.kind === kind) &&
    (kinds === undefined || kinds.includes(kind))
  );
}

/**
 * Every reason why the record no longer speaks for the item; an empty list means it is current.
 * A reason stays: another subject or an integration after the dispatch counts also when the
 * record's own subject comes back later.
 */
export function standing(record: AcceptedReport, facts: StandingFacts): StaleReason[] {
  const after = (seq: number) => seq > record.since;
  const other = (s: ArtifactSubject) =>
    s.commit !== record.commit || s.artifactDigest !== record.artifactDigest;
  const current = facts.subjects.at(-1);
  const later = facts.subjects.filter((s) => after(s.seq));
  const { scope } = record;
  const out: StaleReason[] = [];
  if (facts.reworked.some(after)) out.push("reworked");
  if (current === undefined || other(current) || later.some(other)) out.push("other-subject");
  if (later.some((s) => s.stage === "integrated")) out.push("integrated");
  if (facts.edited.some(after)) out.push("edited");
  if (facts.config.some(after)) out.push("config-changed");
  if (
    facts.changes.some(
      (c) =>
        after(c.seq) &&
        c.revision !== record.commit &&
        (scope === undefined || c.paths.some((p) => scope.some((s) => covers(s, p)))),
    )
  )
    out.push("repo-changed");
  return out;
}
