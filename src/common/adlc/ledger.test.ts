import { test } from "node:test";
import assert from "node:assert/strict";
import { accountingKey, ledgerTotals, reconcile, release, reserve, type Ledger } from "./ledger.ts";
import type { Checked, Usage } from "./types.ts";

const T0 = "2026-12-18T00:00:00.000Z";
const T1 = "2026-12-18T00:01:00.000Z";
const host = { source: "host", hostId: "host-1" } as const;
const actual = (tokensIn: number, tokensOut: number): Usage => ({
  kind: "actual",
  tokensIn,
  tokensOut,
  durationMs: 10,
  model: "m",
  provenance: host,
});
const unknown: Usage = {
  kind: "unknown",
  reason: "host crashed before the usage report",
  provenance: host,
};
const empty: Ledger = { lines: {} };
const key = accountingKey({ runId: "run-1", dispatchId: "d-1", itemId: "T-1", attemptId: "a-1" });

const value = <T>(r: Checked<T>): T => {
  assert.equal(r.ok, true, JSON.stringify(r));
  return (r as { value: T }).value;
};
const codes = (r: Checked<unknown>) => (r.ok ? [] : r.rejections.map((x) => x.code));
const reserved = () => value(reserve(empty, { key, tokens: 1000, wallclockMs: 60000 }, T0));

test("the accounting key is unique per attempt: run, dispatch and attempt", () => {
  assert.equal(key, "run-1/d-1/a-1");
  const retry = accountingKey({
    runId: "run-1",
    dispatchId: "d-1",
    itemId: "T-1",
    attemptId: "a-2",
  });
  assert.notEqual(retry, key);
});

test("reserve holds tokens once per key", () => {
  const l = reserved();
  assert.deepEqual(l.lines[key], { key, reserved: 1000, status: "reserved", charged: 0, at: T0 });
  assert.deepEqual(ledgerTotals(l), { held: 1000, charged: 0, unknown: 0 });
  assert.deepEqual(codes(reserve(l, { key, tokens: 5, wallclockMs: 0 }, T1)), ["duplicate-usage"]);
  assert.deepEqual(codes(reserve(empty, { key, tokens: -1, wallclockMs: 0 }, T0)), [
    "invalid-shape",
  ]);
});

test("reconcile charges actual usage once; a second usage for the key is duplicate-usage", () => {
  const l = value(reconcile(reserved(), key, actual(300, 200), T1));
  assert.deepEqual(ledgerTotals(l), { held: 0, charged: 500, unknown: 0 });
  assert.deepEqual(codes(reconcile(l, key, actual(300, 200), T1)), ["duplicate-usage"]);
  assert.deepEqual(codes(reconcile(empty, key, actual(1, 1), T1)), ["unknown-key"]);
});

test("unknown usage is not zero: it charges the whole reservation and is counted", () => {
  const l = value(reconcile(reserved(), key, unknown, T1));
  assert.equal(l.lines[key]?.charged, 1000);
  assert.equal(l.lines[key]?.usage?.kind, "unknown");
  assert.deepEqual(ledgerTotals(l), { held: 0, charged: 1000, unknown: 1 });
  const zero = value(reconcile(reserved(), key, actual(0, 0), T1));
  assert.deepEqual(ledgerTotals(zero), { held: 0, charged: 0, unknown: 0 });
});

test("release returns an unused reservation; a receipt after a release is still charged", () => {
  const released = value(release(reserved(), key, T1));
  assert.deepEqual(ledgerTotals(released), { held: 0, charged: 0, unknown: 0 });
  assert.deepEqual(codes(release(released, key, T1)), ["unsupported-transition"]);
  const charged = value(reconcile(released, key, actual(10, 5), T1));
  assert.deepEqual(ledgerTotals(charged), { held: 0, charged: 15, unknown: 0 });
  assert.deepEqual(codes(release(charged, key, T1)), ["unsupported-transition"]);
  assert.deepEqual(codes(release(empty, key, T1)), ["unknown-key"]);
});

test("ledger operations never mutate their input", () => {
  const l = reserved();
  const before = JSON.stringify(l);
  reconcile(l, key, actual(1, 1), T1);
  release(l, key, T1);
  reserve(l, { key: "run-1/d-1/a-2", tokens: 1, wallclockMs: 1 }, T1);
  assert.equal(JSON.stringify(l), before);
});

test("token counts and reservations are whole numbers", () => {
  assert.deepEqual(codes(reserve(empty, { key, tokens: 1.5, wallclockMs: 0 }, T0)), [
    "invalid-shape",
  ]);
  assert.deepEqual(codes(reserve(empty, { key, tokens: 1, wallclockMs: 0.5 }, T0)), [
    "invalid-shape",
  ]);
  assert.deepEqual(codes(reconcile(reserved(), key, actual(1.5, 2), T1)), ["invalid-shape"]);
  assert.deepEqual(codes(reconcile(reserved(), key, actual(1, Number.NaN), T1)), ["invalid-shape"]);
});
