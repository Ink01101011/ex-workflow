// Test support for the integrated runtime: a valid attempt, its reservation and launch, a record with
// the ledger lines that fit it, and the operator's options. Imported by tests only.
import type { BudgetReservation, Usage } from "../common/adlc/types.ts";
import type { ErrorCode, Methodology } from "../core/types.ts";
import { kanban } from "../methodologies/kanban/index.ts";
import type { LaunchInput } from "./attempts.ts";
import type { IntegratedOptions } from "./options.ts";
import type { Attempt, IntegratedRecord } from "./record.ts";

export const at = (seconds: number): string =>
  new Date(Date.parse("2026-12-27T09:00:00.000Z") + seconds * 1000).toISOString();

export const D = `sha256:${"a".repeat(64)}`;

export const lostUsage: Usage = {
  kind: "unknown",
  reason: "lost",
  provenance: { source: "host", hostId: "host-1" },
};

/** `issued`, of item T-1 in run `run-1`. */
export const attemptFixture = (
  id: string,
  over: Partial<Attempt> = {},
  itemId = "T-1",
): Attempt => ({
  ref: { runId: "run-1", dispatchId: `d-${id}`, itemId, attemptId: id },
  purpose: "work",
  role: "dev",
  actor: "agent-7",
  model: "model-x",
  state: "issued",
  at: at(0),
  inputDigest: D,
  profileRevision: D,
  workflowRevision: "seq:1",
  run: 1,
  lane: "enforced",
  ...over,
});

/** The reservation of `attemptFixture(id)`. */
export const reservationFixture = (id: string, wallclockMs = 3_600_000): BudgetReservation => ({
  key: `run-1/d-${id}/${id}`,
  tokens: 700,
  wallclockMs,
});

export const launchFixture = (id: string, over: Partial<LaunchInput> = {}): LaunchInput => ({
  attemptId: id,
  holder: "h-1",
  tableId: "table-1",
  now: at(0),
  times: { leaseMs: 120_000, skewMs: 30_000 },
  attemptMs: 3_600_000,
  ...over,
});

/** The record of these attempts, each with the ledger line that its state asks for. */
export function recordFixture(attempts: Attempt[] = [], fence = 9): IntegratedRecord {
  const lines = attempts.map((a) => {
    const key = `run-1/${a.ref.dispatchId}/${a.ref.attemptId}`;
    const line = { key, reserved: 700, charged: 0, at: at(0) };
    if (!a.outcome) return { ...line, status: "reserved" as const };
    if (!a.startedAt || a.sealed) return { ...line, status: "released" as const };
    return { ...line, status: "reconciled" as const, charged: 700, usage: lostUsage };
  });
  return {
    v: 1,
    runId: "run-1",
    fence,
    attempts: Object.fromEntries(attempts.map((a) => [a.ref.attemptId, a])),
    ledger: { lines: Object.fromEntries(lines.map((l) => [l.key, l])) },
  };
}

/** An error of the engine from another copy of the package: equal, but of another class. */
export const foreignError = (code: ErrorCode, message: string): Error =>
  Object.assign(new Error(message), { name: "WorkflowError", code, fix: "none" });

/** Kanban, no start grant, no guarded gate. */
export const optionsFixture = (over: Partial<IntegratedOptions> = {}): IntegratedOptions => ({
  methodologyAt: () => kanban() as unknown as Methodology<unknown, string>,
  trustedHosts: ["host-1"],
  evidence: "none",
  policy: { actions: {} },
  facts: () => ({}),
  startGrant: () => undefined,
  actorFor: () => "agent-7",
  modelFor: () => "model-x",
  ...over,
});
