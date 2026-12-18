import { test } from "node:test";
import assert from "node:assert/strict";
import { ARTIFACT, COMMIT, T1, sampleAttempt, sampleDispatch, sampleReport } from "./fixtures.ts";
import { checkReport, type ReportContext } from "./report.ts";
import type { Checked, ExecutionReport } from "./types.ts";

const ctx = (over: Partial<ReportContext> = {}): ReportContext => ({
  dispatch: sampleDispatch(),
  attempt: sampleAttempt(),
  trustedHosts: ["host-1"],
  expected: { commit: COMMIT, artifactDigest: ARTIFACT },
  ...over,
});
const codes = (r: Checked<unknown>) => (r.ok ? [] : r.rejections.map((x) => x.code));
const withReport = (patch: (r: ExecutionReport) => void) => {
  const r = sampleReport();
  patch(r);
  return r;
};

test("a matching host report completes the attempt", () => {
  assert.deepEqual(checkReport(sampleReport(), ctx()), {
    ok: true,
    value: { ...sampleAttempt(), state: "completed", result: "succeeded", at: T1 },
  });
});

test("wrong dispatch: run, dispatch, item, role, actor or input digest", () => {
  for (const k of ["runId", "dispatchId", "itemId", "role", "actor"] as const) {
    const r = checkReport(
      withReport((x) => (x.identity[k] = "other")),
      ctx(),
    );
    assert.ok(codes(r).includes("wrong-dispatch"), k);
  }
  const digest = withReport((x) => (x.inputDigest = `sha256:${"c".repeat(64)}`));
  assert.deepEqual(codes(checkReport(digest, ctx())), ["wrong-dispatch"]);
});

test("wrong attempt: a superseded attempt's late report is refused", () => {
  const late = withReport((x) => {
    x.identity.attemptId = "a-0";
    for (const e of x.evidence) e.attemptId = "a-0";
  });
  assert.deepEqual(codes(checkReport(late, ctx())), ["wrong-attempt"]);
});

test("forged self-attestation: untrusted host, agent-sourced actual usage or evidence, self-verification", () => {
  assert.deepEqual(
    codes(checkReport(sampleReport(), ctx({ trustedHosts: [] }))),
    Array(4).fill("forged-attestation"),
  );
  const agentUsage = withReport(
    (x) => (x.usage.provenance = { source: "agent", actor: "agent-7" }),
  );
  assert.deepEqual(codes(checkReport(agentUsage, ctx())), ["forged-attestation"]);
  const otherHostUsage = withReport(
    (x) => (x.usage.provenance = { source: "host", hostId: "host-2" }),
  );
  assert.deepEqual(
    codes(checkReport(otherHostUsage, ctx({ trustedHosts: ["host-1", "host-2"] }))),
    ["forged-attestation"],
  );
  const agentEvidence = withReport(
    (x) => (x.evidence[0]!.provenance = { source: "agent", actor: "agent-7" }),
  );
  assert.deepEqual(codes(checkReport(agentEvidence, ctx())), ["forged-attestation"]);
  const selfVerified = withReport(
    (x) => (x.evidence[0]!.verifier = { actor: "agent-7", role: "qa", hostId: "host-1" }),
  );
  assert.deepEqual(codes(checkReport(selfVerified, ctx())), ["forged-attestation"]);
});

test("estimated or unknown usage from the agent is not attestation and is accepted as such", () => {
  const est = withReport(
    (x) =>
      (x.usage = {
        kind: "estimated",
        tokensIn: 1,
        tokensOut: 1,
        durationMs: 1,
        model: "m",
        provenance: { source: "agent", actor: "agent-7" },
        basis: "self-estimate",
      }),
  );
  assert.equal(checkReport(est, ctx()).ok, true);
});

test("wrong artifact and stale evidence (another attempt, or a commit before rework)", () => {
  const wrong = withReport((x) => (x.evidence[0]!.artifactDigest = `sha256:${"d".repeat(64)}`));
  assert.deepEqual(codes(checkReport(wrong, ctx())), ["wrong-artifact"]);
  const otherAttempt = withReport((x) => (x.evidence[0]!.attemptId = "a-0"));
  assert.deepEqual(codes(checkReport(otherAttempt, ctx())), ["stale-evidence"]);
  const oldCommit = withReport((x) => (x.evidence[0]!.commit = "f".repeat(40)));
  assert.deepEqual(codes(checkReport(oldCommit, ctx())), ["stale-evidence"]);
});

test("unsupported transition: a second terminal report, or completed without a result", () => {
  const done = { ...sampleAttempt(), state: "completed" as const, result: "succeeded" as const };
  assert.deepEqual(codes(checkReport(sampleReport(), ctx({ attempt: done }))), [
    "unsupported-transition",
  ]);
  const noResult = withReport((x) => delete x.result);
  assert.deepEqual(codes(checkReport(noResult, ctx())), ["invalid-shape"]);
});

test("a repeated pending state is a heartbeat; a crash keeps its usage for reconciliation", () => {
  const beat = withReport((x) => {
    x.state = "running";
    delete x.result;
  });
  assert.deepEqual(checkReport(beat, ctx()), { ok: true, value: { ...sampleAttempt(), at: T1 } });
  const crash = withReport((x) => {
    x.state = "crashed";
    delete x.result;
    x.error = { class: "crash", retryable: true, message: "worker exited 137" };
  });
  const r = checkReport(crash, ctx());
  assert.equal(r.ok && r.value.state, "crashed");
});

test("all rejections are listed, not only the first", () => {
  const many = withReport((x) => {
    x.identity.runId = "other";
    x.evidence[0]!.artifactDigest = `sha256:${"d".repeat(64)}`;
  });
  assert.deepEqual(codes(checkReport(many, ctx())), ["wrong-dispatch", "wrong-artifact"]);
});
