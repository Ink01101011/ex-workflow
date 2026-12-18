import { test } from "node:test";
import assert from "node:assert/strict";
import {
  expireAttempt,
  isTerminal,
  issueAttempt,
  retryAttempt,
  transitionAttempt,
  type AttemptRecord,
} from "./attempt.ts";
import type { AttemptState, Checked } from "./types.ts";

const T0 = "2026-12-18T00:00:00.000Z";
const T1 = "2026-12-18T00:01:00.000Z";
const T2 = "2026-12-18T00:02:00.000Z";
const ref = { runId: "run-1", dispatchId: "d-1", itemId: "T-1", attemptId: "a-1" };

const value = <T>(r: Checked<T>): T => {
  assert.equal(r.ok, true, JSON.stringify(r));
  return (r as { value: T }).value;
};
const codes = (r: Checked<unknown>) => (r.ok ? [] : r.rejections.map((x) => x.code));
const at = (state: AttemptState): AttemptRecord => ({ ref, state, at: T0 });

test("issued -> running -> completed with a result, inconclusive included", () => {
  const issued = issueAttempt(ref, T0);
  assert.deepEqual(issued, { ref, state: "issued", at: T0 });
  const running = value(transitionAttempt(issued, "running", T1));
  for (const result of ["succeeded", "failed", "inconclusive"] as const)
    assert.deepEqual(value(transitionAttempt(running, "completed", T2, result)), {
      ref,
      state: "completed",
      result,
      at: T2,
    });
});

test("completed needs a result and no other state takes one", () => {
  assert.deepEqual(codes(transitionAttempt(at("running"), "completed", T1)), ["invalid-shape"]);
  assert.deepEqual(codes(transitionAttempt(at("running"), "crashed", T1, "failed")), [
    "invalid-shape",
  ]);
});

test("pending and terminal states: every terminal state refuses every move", () => {
  const all: AttemptState[] = [
    "issued",
    "running",
    "completed",
    "timed-out",
    "cancelled",
    "crashed",
  ];
  assert.deepEqual(all.filter(isTerminal), ["completed", "timed-out", "cancelled", "crashed"]);
  for (const from of all.filter(isTerminal))
    for (const to of all)
      assert.deepEqual(codes(transitionAttempt(at(from), to, T1, "succeeded")), [
        "unsupported-transition",
      ]);
});

test("unsupported transitions from pending states", () => {
  assert.deepEqual(codes(transitionAttempt(at("issued"), "completed", T1, "succeeded")), [
    "unsupported-transition",
  ]);
  assert.deepEqual(codes(transitionAttempt(at("issued"), "crashed", T1)), [
    "unsupported-transition",
  ]);
  assert.deepEqual(codes(transitionAttempt(at("running"), "issued", T1)), [
    "unsupported-transition",
  ]);
  for (const to of ["cancelled", "timed-out"] as const) {
    assert.equal(transitionAttempt(at("issued"), to, T1).ok, true);
    assert.equal(transitionAttempt(at("running"), to, T1).ok, true);
  }
});

test("timeout is decided by the injected now only", () => {
  const running = at("running");
  assert.equal(expireAttempt(running, T1, T0), running);
  assert.equal(expireAttempt(running, undefined, T2), running);
  assert.deepEqual(expireAttempt(running, T1, T1), { ref, state: "timed-out", at: T1 });
  assert.deepEqual(expireAttempt(at("issued"), T1, T2), { ref, state: "timed-out", at: T2 });
  const done: AttemptRecord = { ref, state: "completed", result: "succeeded", at: T0 };
  assert.equal(expireAttempt(done, T1, T2), done);
  // same inputs, same output
  assert.deepEqual(expireAttempt(running, T1, T2), expireAttempt(running, T1, T2));
});

test("retry: only after timed-out or crashed, under a new attempt id of the same dispatch", () => {
  for (const state of ["timed-out", "crashed"] as const)
    assert.deepEqual(value(retryAttempt(at(state), "a-2", T1)), {
      ref: { ...ref, attemptId: "a-2" },
      state: "issued",
      at: T1,
    });
  for (const state of ["issued", "running", "completed", "cancelled"] as const)
    assert.deepEqual(codes(retryAttempt(at(state), "a-2", T1)), ["unsupported-transition"]);
  assert.deepEqual(codes(retryAttempt(at("crashed"), "a-1", T1)), ["wrong-attempt"]);
});

test("an unknown or inherited state refuses instead of throwing", () => {
  for (const state of ["bogus", "toString", "__proto__", undefined])
    assert.deepEqual(codes(transitionAttempt({ ref, state, at: T0 } as never, "running", T1)), [
      "unsupported-transition",
    ]);
});
