// Fencing tokens (C3-spec section 4): who holds an attempt, and that a token only rises.
import { test } from "node:test";
import assert from "node:assert/strict";
import { checkLease, nextFence, nextSeal } from "./fence.ts";
import { at, attemptFixture, D, recordFixture } from "./fixtures.ts";
import { attemptProblems, type Answer, type Attempt, type IntegratedRecord } from "./record.ts";

const base = (id: string): Attempt => attemptFixture(id, {}, `T-${id}`);
const launch = { startedAt: at(0), tableId: "table-1", deadlineAt: at(3600) };
/** A running attempt; its lease ends 120 s after the start of the test. */
const running = (id: string, holder: string, token: number, until = at(120)): Attempt => ({
  ...base(id),
  ...launch,
  state: "running",
  lease: { holder, token, until },
});
const lost = (id: string, over: Partial<Attempt> = {}): Attempt => ({
  ...base(id),
  ...launch,
  state: "crashed",
  outcome: "unknown",
  ...over,
});
const recordOf = (...attempts: Attempt[]): IntegratedRecord => recordFixture(attempts, 5);
const refusals = (r: Answer<unknown>) => (r.ok ? [] : r.refusals.map((x) => `${x.code} ${x.path}`));
const JUNK = [undefined, null, "", "x", -1, Number.NaN, {}, [], true] as never[];

test("the hold must be the stored lease: holder and token", () => {
  const record = recordOf(running("a", "h-1", 5), base("q"), lost("l"));
  const hold = { attemptId: "a", holder: "h-1", token: 5 };
  assert.deepEqual(checkLease(record, hold), { ok: true, value: record.attempts.a });
  for (const [over, expected] of [
    [{ holder: "h-2" }, "stale-lease /hold"],
    [{ token: 4 }, "stale-lease /hold"],
    [{ token: 6 }, "stale-lease /hold"],
    [{ token: "5" as never }, "stale-lease /hold"],
    [{ attemptId: "q" }, "stale-lease /hold"],
    [{ attemptId: "l" }, "stale-lease /hold"],
    [{ attemptId: "nobody" }, "unknown-attempt /attemptId"],
    [{ attemptId: "constructor" }, "unknown-attempt /attemptId"],
  ] as const)
    assert.deepEqual(refusals(checkLease(record, { ...hold, ...over })), [expected]);
  for (const junk of JUNK)
    assert.deepEqual(refusals(checkLease(record, junk)), ["unknown-attempt /attemptId"]);
});

test("a lease that is over by the clock is still held until somebody takes it", () => {
  const record = recordOf(running("a", "h-1", 5, at(-9999)));
  assert.ok(checkLease(record, { attemptId: "a", holder: "h-1", token: 5 }).ok);
});

test("a fence is one more than the highest one, and the given record is not changed", () => {
  const record = recordOf();
  assert.deepEqual(nextFence(record), { record: { ...record, fence: 6 }, fence: 6 });
  assert.equal(record.fence, 5);
});

test("a seal of an ended attempt gets a new fence each time, and the last one counts", () => {
  for (const outcome of ["unknown", "left"] as const) {
    const first = nextSeal(recordOf(lost("a", { outcome })), "a");
    assert.ok(first.ok);
    assert.equal(first.value.fence, 6);
    const second = nextSeal(first.value.record, "a");
    assert.ok(second.ok);
    const { record, fence } = second.value;
    assert.deepEqual([fence, record.fence, record.attempts.a!.sealToken], [7, 7, 7]);
    assert.deepEqual(attemptProblems(record.attempts.a, ""), []);
  }
});

test("only an attempt that nobody saw end is sealed", () => {
  const queued: Attempt = { ...base("a"), state: "cancelled", outcome: "left" };
  for (const attempt of [
    base("a"),
    running("a", "h-1", 5),
    queued,
    lost("a", { sealed: true }),
    lost("a", { late: D }),
    lost("a", { outcome: "left", receipt: D }),
    lost("a", { outcome: "not-accepted" }),
  ])
    assert.deepEqual(refusals(nextSeal(recordOf(attempt), "a")), [
      "unsupported-transition /attemptId",
    ]);
  for (const junk of [...JUNK, "constructor" as never])
    assert.deepEqual(refusals(nextSeal(recordOf(lost("a")), junk)), ["unknown-attempt /attemptId"]);
});
