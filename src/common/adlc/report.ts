import { independenceConflicts } from "../independence.ts";
import { transitionAttempt, type AttemptRecord } from "./attempt.ts";
import { accept, refuse, rejection } from "./checked.ts";
import type {
  Checked,
  CommitId,
  Digest,
  DispatchEnvelope,
  ExecutionReport,
  Provenance,
  Rejection,
} from "./types.ts";

/** What the engine checks a host report against. */
export interface ReportContext {
  dispatch: DispatchEnvelope;
  /** the engine's current attempt of the dispatch */
  attempt: AttemptRecord;
  /** host ids whose observations count as attestation */
  trustedHosts: readonly string[];
  /** required: every evidence entry must name exactly this commit and artifact */
  expected?: { commit?: CommitId; artifactDigest?: Digest };
}

const IDENTITY_KEYS = ["runId", "dispatchId", "itemId", "role", "actor"] as const;
const REF_KEYS = ["runId", "dispatchId", "itemId"] as const;
const UTC_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z$/;
const STATES: readonly string[] = [
  "issued",
  "running",
  "completed",
  "timed-out",
  "cancelled",
  "crashed",
];
const RESULTS: readonly string[] = ["succeeded", "failed", "inconclusive"];

const nonEmpty = (v: unknown): v is string => typeof v === "string" && v.length > 0;
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;
const instant = (v: unknown): number =>
  typeof v === "string" && UTC_INSTANT.test(v) ? Date.parse(v) : NaN;

const trustedHost = (p: Provenance, trusted: readonly string[]) =>
  p.source === "host" && nonEmpty(p.hostId) && trusted.includes(p.hostId);

/** Every missing, null, empty or malformed part of the report and its context, as `invalid-shape`. */
function shapeProblems(report: unknown, ctx: unknown): Rejection[] {
  const out: Rejection[] = [];
  const bad = (path: string, why: string) => out.push(rejection("invalid-shape", path, why));
  if (!isObject(report))
    return [rejection("invalid-shape", "/", "the report is missing (malformed)")];
  if (!isObject(ctx))
    return [rejection("invalid-shape", "/", "the report context is missing (malformed)")];
  const r = report as Record<string, unknown>;
  const c = ctx as Record<string, unknown>;
  const dispatch = isObject(c.dispatch) ? c.dispatch : undefined;
  const attempt = isObject(c.attempt) ? c.attempt : undefined;
  const dIdentity = dispatch && isObject(dispatch.identity) ? dispatch.identity : undefined;
  const aRef = attempt && isObject(attempt.ref) ? attempt.ref : undefined;
  if (!dIdentity) bad("/dispatch", "the dispatch or its identity is missing (malformed)");
  if (!aRef) bad("/attempt", "the attempt or its ref is missing (malformed)");
  if (!Array.isArray(c.trustedHosts) || !c.trustedHosts.every(nonEmpty))
    bad("/trustedHosts", "trustedHosts is missing or has an empty entry (malformed)");
  const exp = isObject(c.expected) ? c.expected : undefined;
  if (!exp || !nonEmpty(exp.commit) || !nonEmpty(exp.artifactDigest))
    bad("/expected", "the expected commit and artifact digest are required (malformed)");
  const id = isObject(r.identity) ? r.identity : undefined;
  if (!id) bad("/identity", "the report has no identity (malformed)");
  else {
    for (const k of [...IDENTITY_KEYS, "attemptId"] as const)
      if (!nonEmpty(id[k]) || (dIdentity && k !== "attemptId" && !nonEmpty(dIdentity[k])))
        bad(`/identity/${k}`, `report or dispatch has a missing or empty ${k} (malformed)`);
    for (const k of REF_KEYS)
      if (aRef && !nonEmpty(aRef[k]))
        bad(`/attempt/ref/${k}`, `attempt ref has an empty ${k} (malformed)`);
    if (aRef && !nonEmpty(aRef.attemptId))
      bad("/attempt/ref/attemptId", "attempt ref has no attemptId (malformed)");
  }
  if (!isObject(r.reportedBy) || !nonEmpty(r.reportedBy.hostId))
    bad("/reportedBy/hostId", "the reporting host is missing or empty (malformed)");
  if (typeof r.state !== "string" || !STATES.includes(r.state))
    bad("/state", "the state is missing or unknown (malformed)");
  if (r.result !== undefined && (typeof r.result !== "string" || !RESULTS.includes(r.result)))
    bad("/result", "the result is not a declared value (malformed)");
  if (r.result !== undefined && r.state !== "completed")
    bad("/result", `a ${String(r.state)} report carries no result`);
  const usage = isObject(r.usage) ? r.usage : undefined;
  if (!usage || !isObject(usage.provenance))
    bad("/usage", "usage or its provenance is missing (malformed)");
  if (!nonEmpty(r.inputDigest)) bad("/inputDigest", "the input digest is missing (malformed)");
  for (const k of ["observedAt"] as const)
    if (Number.isNaN(instant(r[k]))) bad(`/${k}`, `${k} is not a strict UTC instant (malformed)`);
  for (const k of ["startedAt", "endedAt"] as const)
    if (r[k] !== undefined && Number.isNaN(instant(r[k])))
      bad(`/${k}`, `${k} is not a strict UTC instant (malformed)`);
  if (!Array.isArray(r.evidence)) bad("/evidence", "evidence is missing (malformed)");
  else
    r.evidence.forEach((e: unknown, i) => {
      const at = `/evidence/${i}`;
      if (!isObject(e)) return bad(at, "evidence item is missing (malformed)");
      if (!isObject(e.provenance))
        bad(`${at}/provenance`, "evidence has no provenance (malformed)");
      if (e.verifier !== undefined && !isObject(e.verifier))
        bad(`${at}/verifier`, "evidence verifier is malformed");
      if (!nonEmpty(e.attemptId)) bad(`${at}/attemptId`, "evidence has no attempt id (malformed)");
      if (Number.isNaN(instant(e.at)))
        bad(`${at}/at`, "evidence time is not a strict UTC instant (malformed)");
      if (typeof e.result !== "string" || !RESULTS.includes(e.result))
        bad(`${at}/result`, "evidence result is not a declared value (malformed)");
    });
  if (attempt && Number.isNaN(instant(attempt.at)))
    bad("/attempt/at", "the attempt time is malformed");
  if (dispatch && dispatch.deadlineAt !== undefined && Number.isNaN(instant(dispatch.deadlineAt)))
    bad("/dispatch/deadlineAt", "the dispatch deadline is malformed");
  return out;
}

/**
 * Fail-closed check of a host report against its dispatch and the current attempt; when every check
 * passes, returns the attempt after the reported transition. Any missing, null, empty, malformed or
 * unknown value is a returned rejection, never an accept and never a throw. All rejections are
 * listed, not just the first. Agent self-report (the handoff) is never read as attestation.
 */
export function checkReport(report: ExecutionReport, ctx: ReportContext): Checked<AttemptRecord> {
  const shape = shapeProblems(report, ctx);
  if (shape.length) return refuse(shape);
  const out: Rejection[] = [];
  const { dispatch, attempt } = ctx;
  for (const k of IDENTITY_KEYS)
    if (report.identity[k] !== dispatch.identity[k])
      out.push(
        rejection(
          "wrong-dispatch",
          `/identity/${k}`,
          `report ${k} "${report.identity[k]}" is not the dispatch's "${dispatch.identity[k]}"`,
        ),
      );
  for (const k of REF_KEYS)
    if (attempt.ref[k] !== dispatch.identity[k])
      out.push(
        rejection(
          "wrong-attempt",
          `/attempt/ref/${k}`,
          `the attempt record belongs to ${k} "${attempt.ref[k]}", not the dispatch's "${dispatch.identity[k]}"`,
        ),
      );
  if (report.identity.attemptId !== attempt.ref.attemptId)
    out.push(
      rejection(
        "wrong-attempt",
        "/identity/attemptId",
        `attempt "${report.identity.attemptId}" is not the current attempt "${attempt.ref.attemptId}"`,
      ),
    );
  if (report.inputDigest !== dispatch.revisions.inputDigest)
    out.push(
      rejection(
        "wrong-dispatch",
        "/inputDigest",
        "the report's input digest is not the dispatch's",
      ),
    );
  const observed = instant(report.observedAt);
  if (observed < instant(attempt.at))
    out.push(
      rejection(
        "stale-evidence",
        "/observedAt",
        `observedAt ${report.observedAt} is before the attempt's last change ${attempt.at}`,
      ),
    );
  if (dispatch.deadlineAt !== undefined && observed > instant(dispatch.deadlineAt))
    out.push(
      rejection(
        "stale-evidence",
        "/observedAt",
        `observedAt ${report.observedAt} is after the dispatch deadline ${dispatch.deadlineAt}`,
      ),
    );
  const host = report.reportedBy.hostId;
  if (!ctx.trustedHosts.includes(host))
    out.push(
      rejection("forged-attestation", "/reportedBy/hostId", `host "${host}" is not trusted`),
    );
  if (
    report.usage.kind === "actual" &&
    !(
      trustedHost(report.usage.provenance, ctx.trustedHosts) &&
      report.usage.provenance.source === "host" &&
      report.usage.provenance.hostId === host
    )
  )
    out.push(
      rejection(
        "forged-attestation",
        "/usage/provenance",
        "actual usage must be observed by the reporting trusted host",
      ),
    );
  if (report.state === "completed" && report.result !== undefined) {
    if (report.evidence.length === 0)
      out.push(
        rejection(
          "invalid-shape",
          "/evidence",
          "a completed report needs at least one evidence item",
        ),
      );
    report.evidence.forEach((e, i) => {
      const contradicts =
        report.result === "succeeded"
          ? e.result !== "succeeded"
          : report.result === "failed" && e.result === "succeeded";
      if (contradicts)
        out.push(
          rejection(
            "invalid-shape",
            `/evidence/${i}/result`,
            `evidence "${e.ref}" is ${e.result}, which contradicts the report's ${report.result}`,
          ),
        );
    });
  }
  report.evidence.forEach((e, i) => {
    const at = `/evidence/${i}`;
    if (!trustedHost(e.provenance, ctx.trustedHosts))
      out.push(
        rejection(
          "forged-attestation",
          `${at}/provenance`,
          `evidence "${e.ref}" is not host-attested`,
        ),
      );
    if (e.verifier) {
      if (!nonEmpty(e.verifier.hostId) || !ctx.trustedHosts.includes(e.verifier.hostId))
        out.push(
          rejection(
            "forged-attestation",
            `${at}/verifier/hostId`,
            `verifier host "${e.verifier.hostId}" is not trusted`,
          ),
        );
      if (
        !nonEmpty(e.verifier.actor) ||
        independenceConflicts(e.verifier.actor, [report.identity.actor]).length
      )
        out.push(
          rejection(
            "forged-attestation",
            `${at}/verifier/actor`,
            `"${e.verifier.actor}" cannot verify its own work`,
          ),
        );
    }
    if (e.attemptId !== report.identity.attemptId)
      out.push(
        rejection(
          "stale-evidence",
          `${at}/attemptId`,
          `evidence "${e.ref}" is from attempt "${e.attemptId}", not "${report.identity.attemptId}"`,
        ),
      );
    if (e.commit !== ctx.expected!.commit)
      out.push(
        rejection(
          "stale-evidence",
          `${at}/commit`,
          `evidence "${e.ref}" is for commit ${e.commit}, not ${ctx.expected!.commit}`,
        ),
      );
    if (e.artifactDigest !== ctx.expected!.artifactDigest)
      out.push(
        rejection(
          "wrong-artifact",
          `${at}/artifactDigest`,
          `evidence "${e.ref}" is for another artifact`,
        ),
      );
  });
  if (out.length) return refuse(out);
  // a pending state reported again is a heartbeat: same state, newer time
  if (report.state === attempt.state && (attempt.state === "issued" || attempt.state === "running"))
    return accept({ ...attempt, at: report.observedAt });
  return transitionAttempt(attempt, report.state, report.observedAt, report.result);
}
