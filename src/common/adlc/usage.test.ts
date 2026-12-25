import { test } from "node:test";
import assert from "node:assert/strict";
import type { Accounting } from "../../core/types.ts";
import { usageFromAccounting, usageToAccounting } from "./usage.ts";

const T0 = "2026-12-18T00:00:00.000Z";
const T1 = "2026-12-18T00:01:00.000Z";
const identity = {
  runId: "run-1",
  dispatchId: "d-1",
  itemId: "T-1",
  attemptId: "a-1",
  role: "dev",
  actor: "agent-7",
};
const host = { source: "host", hostId: "host-1" } as const;
const figures = { tokensIn: 300, tokensOut: 200, durationMs: 60000, model: "m" };

test("actual usage becomes a plain Accounting line", () => {
  assert.deepEqual(
    usageToAccounting(identity, { kind: "actual", ...figures, provenance: host }, T0, T1),
    {
      item: "T-1",
      role: "dev",
      ...figures,
      startedAt: T0,
      endedAt: T1,
    },
  );
});

test("estimated usage is marked estimate, as complete() and correctAccounting expect", () => {
  const line = usageToAccounting(
    identity,
    { kind: "estimated", ...figures, provenance: host, basis: "per-weight" },
    T0,
    T1,
  );
  assert.equal(line?.estimate, true);
});

test("unknown usage writes no Accounting line, never a 0-token one", () => {
  assert.equal(
    usageToAccounting(identity, { kind: "unknown", reason: "crash", provenance: host }, T0, T1),
    undefined,
  );
});

test("a legacy Accounting line reads back with legacy provenance", () => {
  const legacy: Accounting = { item: "T-1", role: "dev", ...figures, startedAt: T0, endedAt: T1 };
  assert.deepEqual(usageFromAccounting(legacy), {
    kind: "actual",
    ...figures,
    provenance: { source: "legacy" },
  });
  const est = usageFromAccounting({ ...legacy, estimate: true });
  assert.equal(est.kind, "estimated");
  assert.deepEqual(est.provenance, { source: "legacy" });
});
