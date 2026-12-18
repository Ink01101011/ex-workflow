// Test support: one valid dispatch, its current attempt and a valid completed report. The shared
// cross-runtime fixture test/fixtures/adlc/cases.json carries the same documents as its `base`.
import type { AttemptRecord } from "./attempt.ts";
import type { DispatchEnvelope, ExecutionReport } from "./types.ts";

export const T0 = "2026-12-18T00:00:00.000Z";
export const T1 = "2026-12-18T00:10:00.000Z";
export const COMMIT = "0123456789abcdef0123456789abcdef01234567";
export const ARTIFACT = `sha256:${"a".repeat(64)}`;
export const INPUT = `sha256:${"b".repeat(64)}`;

const identity = {
  runId: "run-1",
  dispatchId: "d-1",
  itemId: "T-1",
  attemptId: "a-1",
  role: "dev",
  actor: "agent-7",
};

export function sampleDispatch(): DispatchEnvelope {
  return {
    contractVersion: 1,
    kind: "dispatch",
    identity: { ...identity },
    revisions: { workflowRevision: "seq:42", profileRevision: "scrum@1", inputDigest: INPUT },
    brief: {
      item: {
        id: "T-1",
        type: "task",
        title: "Add the parser",
        dependsOn: [],
        stage: "build",
        status: "in_progress",
        role: "dev",
        acceptance: ["parses the sample"],
        evidence: [],
        blockers: [],
        transitions: [],
      },
      role: {
        id: "dev",
        name: "Developer",
        modelTier: "medium",
        capabilities: ["deliver"],
        canApprove: [],
        inputs: [],
        outputs: [],
        do_not: [],
      },
      modelTier: "medium",
      invariants: [],
      do_not: [],
      acceptance: ["parses the sample"],
      upstream: [],
      priorHandoffs: [],
      relatedBugs: [],
      budgetRemaining: { tokens: 50000 },
    },
    reservation: { key: "run-1/d-1/a-1", tokens: 20000, wallclockMs: 600000 },
    grants: [],
    issuedAt: T0,
    deadlineAt: "2026-12-18T01:00:00.000Z",
  };
}

export function sampleAttempt(): AttemptRecord {
  return {
    ref: { runId: "run-1", dispatchId: "d-1", itemId: "T-1", attemptId: "a-1" },
    state: "running",
    at: T0,
  };
}

export function sampleReport(): ExecutionReport {
  return {
    contractVersion: 1,
    kind: "execution-report",
    identity: { ...identity },
    inputDigest: INPUT,
    reportedBy: { hostId: "host-1" },
    state: "completed",
    result: "succeeded",
    usage: {
      kind: "actual",
      tokensIn: 1200,
      tokensOut: 800,
      durationMs: 540000,
      model: "model-x",
      provenance: { source: "host", hostId: "host-1" },
    },
    startedAt: T0,
    endedAt: T1,
    observedAt: T1,
    evidence: [
      {
        kind: "test-run",
        ref: "ci/run/1",
        by: "host-1",
        at: T1,
        attemptId: "a-1",
        commit: COMMIT,
        artifactDigest: ARTIFACT,
        result: "succeeded",
        provenance: { source: "host", hostId: "host-1" },
        verifier: { actor: "verifier-2", role: "qa", hostId: "host-1" },
      },
    ],
  };
}
