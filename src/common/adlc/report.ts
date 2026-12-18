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
  /** when set, every evidence entry must name exactly this commit and artifact */
  expected?: { commit?: CommitId; artifactDigest?: Digest };
}

const IDENTITY_KEYS = ["runId", "dispatchId", "itemId", "role", "actor"] as const;

const trustedHost = (p: Provenance, trusted: readonly string[]) =>
  p.source === "host" && trusted.includes(p.hostId);

/**
 * Checks a structurally valid host report against its dispatch and the current attempt and, when
 * every check passes, returns the attempt after the reported transition. All rejections are
 * listed, not just the first. Agent self-report (the handoff) is never read as attestation.
 */
export function checkReport(report: ExecutionReport, ctx: ReportContext): Checked<AttemptRecord> {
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
      if (!ctx.trustedHosts.includes(e.verifier.hostId))
        out.push(
          rejection(
            "forged-attestation",
            `${at}/verifier/hostId`,
            `verifier host "${e.verifier.hostId}" is not trusted`,
          ),
        );
      if (independenceConflicts(e.verifier.actor, [report.identity.actor]).length)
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
    if (ctx.expected?.commit !== undefined && e.commit !== ctx.expected.commit)
      out.push(
        rejection(
          "stale-evidence",
          `${at}/commit`,
          `evidence "${e.ref}" is for commit ${e.commit}, not ${ctx.expected.commit}`,
        ),
      );
    if (
      ctx.expected?.artifactDigest !== undefined &&
      e.artifactDigest !== ctx.expected.artifactDigest
    )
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
