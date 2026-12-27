// The entry ex-workflow/integrated (C3-spec section 14): its names, and a host written against the
// exported types alone that brings one item to done. Who may load it: test/integration-boundary.test.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { addItem, init, type WorkflowState } from "../index.ts";
import { drive } from "../methodologies/drive/index.ts";
import { experimentation } from "../methodologies/experimentation/index.ts";
import { investigation } from "../methodologies/investigation/index.ts";
import { kanban } from "../methodologies/kanban/index.ts";
import { scrum } from "../methodologies/scrum/index.ts";
import { waterfall } from "../methodologies/waterfall/index.ts";
import * as entry from "./index.ts";
import {
  CONTRACT_VERSION,
  runIntegrated,
  type ActionRule,
  type Answer,
  type Attempt,
  type AttemptIdentity,
  type AttemptOutcome,
  type AttemptRef,
  type AuthorizationPolicy,
  type AuthorizationRequest,
  type BudgetReservation,
  type CancelAnswer,
  type CapabilityFacts,
  type ClockPort,
  type CommitId,
  type ContractId,
  type Digest,
  type DigestPort,
  type DispatchEnvelope,
  type EffectPermit,
  type EffectRequest,
  type Enforcement,
  type EvidenceGuard,
  type ExecutionEvidence,
  type ExecutionReport,
  type Hold,
  type HostPorts,
  type IdPort,
  type IntegratedOptions,
  type IntegratedRecord,
  type Loaded,
  type MethodologyAt,
  type PersonAnswer,
  type Provenance,
  type Receipt,
  type ReceiptAnswer,
  type ReceiptPort,
  type Refusal,
  type RefusalCode,
  type Revision,
  type RunnerPort,
  type RunResult,
  type RunStatus,
  type SaveAnswer,
  type StartAnswer,
  type StartOrder,
  type StateStorePort,
  type Timestamp,
  type TrustedEvidenceOptions,
  type Usage,
} from "./index.ts";

// never built: a name that the entry stops exporting fails the typecheck
export type EveryType = [
  ActionRule,
  Answer<0>,
  Attempt,
  AttemptIdentity,
  AttemptOutcome,
  AttemptRef,
  AuthorizationPolicy,
  AuthorizationRequest,
  BudgetReservation,
  CancelAnswer,
  CapabilityFacts,
  ClockPort,
  CommitId,
  ContractId,
  Digest,
  DigestPort,
  DispatchEnvelope,
  EffectPermit,
  EffectRequest,
  Enforcement,
  EvidenceGuard,
  ExecutionEvidence,
  ExecutionReport,
  Hold,
  HostPorts,
  IdPort,
  IntegratedOptions,
  IntegratedRecord,
  Loaded,
  MethodologyAt,
  PersonAnswer,
  Provenance,
  Receipt,
  ReceiptAnswer,
  ReceiptPort,
  Refusal,
  RefusalCode,
  Revision,
  RunnerPort,
  RunResult,
  RunStatus,
  SaveAnswer,
  StartAnswer,
  StartOrder,
  StateStorePort,
  Timestamp,
  TrustedEvidenceOptions,
  Usage,
];

/** Each built-in one is taken as it is, without a cast. */
export const methodologies: MethodologyAt[] = [
  () => kanban(),
  () => scrum(),
  () => waterfall(),
  () => investigation(),
  () => experimentation(),
  () => drive(),
];
export const ofItsOwnName: MethodologyAt<"drive"> = () => drive();
// @ts-expect-error a methodology of another name
export const ofAnotherName: MethodologyAt<"drive"> = () => kanban();
// @ts-expect-error no methodology at all
export const nothing: MethodologyAt = () => ({ name: "kanban" });

test("the entry has the values of the spec, and no other", () => {
  // oxlint-disable-next-line unicorn/no-array-sort
  assert.deepEqual(Object.keys(entry).sort(), [
    "CONTRACT_VERSION",
    "answerPending",
    "authorizeEffect",
    "cancelAttempt",
    "fileStore",
    "nodeClock",
    "nodeDigest",
    "nodeIds",
    "recordArtifact",
    "recoverIntegrated",
    "requestEffect",
    "revokeGrant",
    "runIntegrated",
    "verifyAgain",
  ]);
});

// ---- a host written against the exported types only

const COMMIT: CommitId = "1".repeat(40);
const ARTIFACT: Digest = `sha256:${"d".repeat(64)}`;
const T0: Timestamp = "2026-12-28T09:00:00.000Z";

/** Its runs end as soon as they start. */
function tinyHost(initial: WorkflowState<string>) {
  let state = initial;
  let revision = 0;
  let time = Date.parse(T0);
  let ids = 0;
  const receipts = new Map<ContractId, { ref: AttemptRef; receipt: Receipt }>();
  const starts: StartOrder[] = [];
  const clock: ClockPort = {
    now: () => new Date(time).toISOString(),
    // the runtime also waits to time a call out: an answer that is on its way comes first
    wait: (ms, signal) =>
      new Promise((resolve) => {
        setImmediate(() => {
          if (!signal?.aborted) time += ms;
          resolve();
        });
      }),
  };
  const store: StateStorePort = {
    load: async () => ({ state: structuredClone(state), revision: String(revision) }),
    save: async (next, expected): Promise<SaveAnswer> => {
      if (expected !== String(revision)) return { kind: "conflict" };
      state = structuredClone(next);
      return { kind: "saved", revision: String(++revision) };
    },
  };
  const finished = (order: StartOrder): Receipt => {
    const { identity, revisions, issuedAt } = order.envelope;
    const now = clock.now();
    const provenance: Provenance = { source: "host", hostId: "host-1" };
    const usage: Usage = {
      kind: "actual",
      tokensIn: 300,
      tokensOut: 200,
      durationMs: 1000,
      model: order.model,
      provenance,
    };
    const evidence: ExecutionEvidence = {
      kind: "test-output",
      ref: `ci/${identity.attemptId}`,
      by: identity.actor,
      at: now,
      attemptId: identity.attemptId,
      commit: COMMIT,
      artifactDigest: ARTIFACT,
      result: "succeeded",
      provenance,
    };
    const report: ExecutionReport = {
      contractVersion: CONTRACT_VERSION,
      kind: "execution-report",
      identity,
      inputDigest: revisions.inputDigest,
      reportedBy: { hostId: "host-1" },
      state: "completed",
      result: "succeeded",
      startedAt: issuedAt,
      endedAt: now,
      observedAt: now,
      evidence: [evidence],
      usage,
      handoff: {
        item: identity.itemId,
        role: identity.role,
        produced: [{ kind: "code", ref: "a.ts" }],
        notes: "finished",
        do_not: [],
        open_questions: [],
      },
    };
    return { report, artifact: { hostId: "host-1", commit: COMMIT, artifactDigest: ARTIFACT } };
  };
  const runner: RunnerPort = {
    capacity: async () => 1,
    start: async (order): Promise<StartAnswer> => {
      const ref = order.envelope.identity;
      starts.push(order);
      receipts.set(ref.attemptId, { ref, receipt: finished(order) });
      return { kind: "started" };
    },
    status: async (ref): Promise<RunStatus> => ({
      kind: receipts.has(ref.attemptId) ? "finished" : "absent",
    }),
    cancel: async (): Promise<CancelAnswer> => ({ kind: "finished" }),
  };
  const receiptPort: ReceiptPort = {
    pending: async () => [...receipts.values()].map((r) => r.ref),
    read: async (ref): Promise<ReceiptAnswer> => {
      const found = receipts.get(ref.attemptId);
      return found ? { kind: "receipt", receipt: found.receipt } : { kind: "none" };
    },
    acknowledge: async (ref) => void receipts.delete(ref.attemptId),
  };
  const digest: DigestPort = {
    sha256: (text) => `sha256:${createHash("sha256").update(text).digest("hex")}`,
  };
  const idPort: IdPort = { next: (kind) => `${kind}-${++ids}` };
  const ports: HostPorts = {
    store,
    clock,
    ids: idPort,
    digest,
    runner,
    receipts: receiptPort,
    facts: async (): Promise<CapabilityFacts> => ({
      hostId: "host-1",
      tableId: "table-1",
      kind: "fake",
      contractVersions: [CONTRACT_VERSION],
      idempotentStart: true,
      fencing: true,
      seals: true,
      durableReceipts: true,
      grants: "enforced",
      isolation: "unsupported",
      usage: "actual",
    }),
  };
  return { ports, starts };
}

test("a host written against the exported types runs one item to done", async () => {
  const by = "service-request-manager";
  let state: WorkflowState<string> = init({ methodology: kanban(), config: {}, now: T0 }).state;
  const item = { id: "T-1", title: "T-1", weight: 1, acceptance: ["A"] };
  state = addItem(state, item, by, T0);
  const planned = { by, now: T0, items: ["T-1"] };
  state = kanban().ceremonies["replenishment"]!(state as WorkflowState<"kanban">, planned).state;
  const options: IntegratedOptions = {
    methodologyAt: () => kanban(),
    trustedHosts: ["host-1"],
    evidence: "none",
    policy: { actions: {} },
    facts: () => ({}),
    startGrant: () => undefined,
    actorFor: (_item, role) => `agent-${role.id}`,
    modelFor: () => "model-x",
  };
  const host = tinyHost(state);
  // kanban stops at its gate, so a person has to say yes
  let result: RunResult = await runIntegrated(host.ports, options);
  for (let n = 0; result.status === "waiting" && n < 5; n++) {
    const answer: PersonAnswer = {
      pendingId: result.pending[0]!.id,
      decision: "approve",
      by: "human",
      note: "",
    };
    assert.equal((await entry.answerPending(host.ports, options, answer)).ok, true);
    result = await runIntegrated(host.ports, options);
  }
  assert.equal(result.status, "done", JSON.stringify(result.problems));
  assert.equal((await host.ports.store.load()).state.items["T-1"]!.status, "done");
  assert.ok(host.starts.length >= 1);
});
