// The whole table of `recoverStep` (C3-spec section 3, W4 to W8; cases X4, X5, X9, X10, X50, X53, X54).
import { test } from "node:test";
import assert from "node:assert/strict";
import { at, attemptFixture } from "./fixtures.ts";
import type { Attempt } from "./record.ts";
import { recoverStep, type RecoverAction, type Seen } from "./recover-rules.ts";

const running = attemptFixture("a", { state: "running", startedAt: at(0), tableId: "table-1" });
const limits = { unreachableMs: 900_000, receiptGraceMs: 60_000 };
const PROOF = { seals: true, sameTable: true };
const HOSTS = [
  PROOF,
  { seals: false, sameTable: true },
  { seals: true, sameTable: false },
  { seals: false, sameTable: false },
];
const step = (seen: Seen, passed = 0, host = PROOF, attempt: Attempt = running) =>
  recoverStep(attempt, seen, { now: at(1000 + passed), since: at(1000) }, limits, host);
const message = "m";

const TABLE: Array<[Seen, RecoverAction, RecoverAction]> = [
  // answer, with the proof of the facts, without it
  [{ from: "status", answer: { kind: "running" } }, "supervise", "supervise"],
  [{ from: "status", answer: { kind: "finished" } }, "read-receipt", "read-receipt"],
  [{ from: "status", answer: { kind: "absent" } }, "seal", "end-unknown"],
  [{ from: "status", answer: { kind: "fenced" } }, "let-go", "let-go"],
  [{ from: "status", answer: { kind: "unknown", message } }, "end-unknown", "end-unknown"],
  [{ from: "cancel", answer: { kind: "never-started" } }, "end-unstarted", "end-unknown"],
  [{ from: "cancel", answer: { kind: "stopping" } }, "wait", "wait"],
  [{ from: "cancel", answer: { kind: "finished" } }, "read-receipt", "read-receipt"],
  [{ from: "cancel", answer: { kind: "fenced" } }, "let-go", "let-go"],
  [{ from: "cancel", answer: { kind: "unknown", message } }, "end-unknown", "end-unknown"],
  [{ from: "receipt", answer: { kind: "lost" } }, "end-unknown", "end-unknown"],
];

test("X4, X5, X9, X53: each answer, with and without the proof, whatever time has passed", () => {
  for (const [seen, proven, not] of TABLE)
    for (const passed of [-1000, 0, 60, 900, 10_000]) {
      const got = HOSTS.map((host) => step(seen, passed, host));
      assert.deepEqual(got, [proven, not, not, not], `${seen.from} ${seen.answer.kind}`);
    }
});

test("X10, X50: an answer that is missing ends the attempt only after its limit", () => {
  const cases: Array<[Seen, number]> = [
    [{ from: "status", answer: { kind: "unreachable" } }, 900],
    [{ from: "cancel", answer: { kind: "unreachable" } }, 900],
    [{ from: "receipt", answer: { kind: "unreachable" } }, 900],
    [{ from: "receipt", answer: { kind: "none" } }, 60],
  ];
  for (const [seen, limit] of cases)
    for (const host of HOSTS) {
      const got = [-1000, 0, limit - 0.001, limit, limit + 1].map((s) => step(seen, s, host));
      assert.deepEqual(got, ["wait", "wait", "wait", "end-unknown", "end-unknown"]);
    }
});

test("a clock or a limit that cannot be read, or a limit below 0, never ends a run early", () => {
  const seen: Seen = { from: "status", answer: { kind: "unreachable" } };
  const go = (now: string, unreachableMs = 900_000) =>
    recoverStep(running, seen, { now, since: at(0) }, { ...limits, unreachableMs }, PROOF);
  assert.equal(go("soon"), "wait");
  assert.equal(go(at(9999), Number.NaN), "wait");
  assert.equal(go(at(-5), -10_000), "wait");
  assert.equal(go(at(0), 0), "end-unknown");
});

test("an attempt that does not run is let go, whatever the host says", () => {
  const queued = attemptFixture("a");
  const over = { ...running, state: "crashed", outcome: "unknown" } as Attempt;
  for (const attempt of [queued, over, { ...running, outcome: "left" } as Attempt])
    for (const [seen] of TABLE) assert.equal(step(seen, 0, PROOF, attempt), "let-go");
});

test("only the word true of a host is a proof", () => {
  const seen: Seen = { from: "cancel", answer: { kind: "never-started" } };
  for (const junk of ["true", 1, undefined, null]) {
    assert.equal(step(seen, 0, { seals: junk, sameTable: true } as never), "end-unknown");
    assert.equal(step(seen, 0, { seals: true, sameTable: junk } as never), "end-unknown");
  }
});
