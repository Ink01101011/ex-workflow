// Leases and fences (C3-spec section 4): who may supervise, and that a token only rises.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  checkLease,
  giveUpLeases,
  nextFence,
  nextSeal,
  renewLeases,
  takeOver,
  type LeaseTimes,
} from "./lease.ts";
import {
  attemptProblems,
  type Answer,
  type Attempt,
  type IntegratedRecord,
  type Lease,
} from "./record.ts";
import { attemptFixture, recordFixture } from "./fixtures.ts";

const T0 = Date.parse("2026-12-27T09:00:00.000Z");
const at = (seconds: number) => new Date(T0 + seconds * 1000).toISOString();
const D = `sha256:${"a".repeat(64)}`;
const times: LeaseTimes = { leaseMs: 120_000, skewMs: 30_000 };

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
const leases = (r: IntegratedRecord) =>
  Object.values(r.attempts).map((a) => a.lease && [a.lease.holder, a.lease.token, a.lease.until]);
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

test("a takeover waits for the end of the lease and the skew, and changes the lease only", () => {
  const record = recordOf(running("a", "h-1", 5));
  assert.equal(takeOver(record, "h-2", at(149.999), times).record, record);
  assert.deepEqual(takeOver(record, "h-2", at(149.999), times).holds, []);
  const taken = takeOver(record, "h-2", at(150), times);
  const lease = { holder: "h-2", token: 6, until: at(270), ms: 120_000 };
  assert.deepEqual(taken, {
    record: { ...record, fence: 6, attempts: { a: { ...record.attempts.a, lease } } },
    holds: [{ attemptId: "a", holder: "h-2", token: 6 }],
    problems: [],
  });
  assert.deepEqual(attemptProblems(taken.record.attempts.a, ""), []);
});

test("X17: after a takeover the old hold is stale, and the old holder renews nothing", () => {
  const record = recordOf(running("a", "h-1", 5));
  const taken = takeOver(record, "h-2", at(150), times).record;
  const old = { attemptId: "a", holder: "h-1", token: 5 };
  assert.deepEqual(refusals(checkLease(taken, old)), ["stale-lease /hold"]);
  assert.equal(renewLeases(taken, "h-1", at(260), times), taken);
  assert.deepEqual(giveUpLeases(taken, "h-1"), taken);
});

test("a takeover takes each lease of another holder that is over, each with its own token", () => {
  const record = recordOf(
    running("a", "h-1", 3),
    running("b", "h-2", 4),
    running("c", "h-1", 5, at(500)),
    running("d", "h-3", 2),
    base("q"),
    lost("l"),
  );
  const { record: next, holds } = takeOver(record, "h-2", at(150), times);
  assert.deepEqual(holds, [
    { attemptId: "a", holder: "h-2", token: 6 },
    { attemptId: "d", holder: "h-2", token: 7 },
  ]);
  assert.equal(next.fence, 7);
  assert.deepEqual(leases(next), [
    ["h-2", 6, at(270)],
    ["h-2", 4, at(120)],
    ["h-1", 5, at(500)],
    ["h-2", 7, at(270)],
    undefined,
    undefined,
  ]);
});

test("all leases of a holder are renewed once a third of one has passed", () => {
  const record = recordOf(
    running("a", "h-1", 3),
    running("b", "h-1", 4, at(500)),
    running("c", "h-2", 5),
  );
  assert.equal(renewLeases(record, "h-1", at(39.999), times), record);
  const next = renewLeases(record, "h-1", at(40), times);
  assert.deepEqual(leases(next), [
    ["h-1", 3, at(160)],
    ["h-1", 4, at(160)],
    ["h-2", 5, at(120)],
  ]);
  assert.equal(next.fence, 5);
  assert.equal(next.attempts.a!.at, at(0), "a renewal is no change of the state");
});

test("a clock that went back renews nothing, and takes nothing within the skew", () => {
  const record = recordOf(running("a", "h-1", 5));
  assert.equal(renewLeases(record, "h-1", at(-5000), times), record);
  assert.equal(takeOver(record, "h-2", at(-30), times).record, record);
});

test("a lease that ends later than its length allows is of a clock that was ahead: it is taken over", () => {
  const day = 86_400;
  const of = (lease: Partial<Lease>, startedAt = at(0)): IntegratedRecord => {
    const a = running("a", "h-1", 5);
    return recordOf({ ...a, startedAt, lease: { ...a.lease!, ...lease } });
  };
  const taken = (record: IntegratedRecord, seconds: number) =>
    takeOver(record, "h-2", at(seconds), times).holds.length;
  // the length it was written with counts, not the one of this runner
  const long = of({ until: at(day + 600), ms: 600_000 });
  assert.equal(taken(long, day - 30), 0);
  assert.equal(taken(long, day - 30.001), 1);
  // a launch and an older release store no length: it began with the run, or after it
  const launched = of({ until: at(day + 120) }, at(day));
  assert.equal(taken(launched, day - 30), 0);
  assert.equal(taken(launched, day - 30.001), 1);
  const renewed = of({ until: at(day + 120) });
  assert.equal(taken(renewed, day - 3600), 0, "nobody can tell");
});

test("the takeover of a lease of a clock ahead says whose clock differs, and by how much", () => {
  const ahead = running("a", "h-1", 5);
  const lease = { ...ahead.lease!, until: at(86_400), ms: 120_000 };
  const record = recordOf({ ...ahead, lease }, running("b", "h-3", 4, at(-999)));
  const { holds, problems } = takeOver(record, "h-2", at(0), times);
  assert.equal(holds.length, 2);
  assert.deepEqual(problems, [
    {
      code: "unsupported-host",
      path: "/attempts/a/lease",
      message:
        'the clocks of runners differ: the one of "h-1" was at least 86280 s ahead of the one of "h-2"',
    },
  ]);
});

test("a renewal and a takeover store the length of the lease, and giving it up keeps it", () => {
  const minute = { ...times, leaseMs: 60_000 };
  const lengths = (r: IntegratedRecord) => Object.values(r.attempts).map((a) => a.lease?.ms);
  const record = recordOf(running("a", "h-1", 4), running("b", "h-2", 5));
  assert.deepEqual(lengths(record), [undefined, undefined]);
  const renewed = renewLeases(record, "h-1", at(100), minute);
  assert.deepEqual(lengths(renewed), [60_000, undefined]);
  const next = takeOver(renewed, "h-1", at(150), times).record;
  assert.deepEqual(lengths(next), [60_000, 120_000]);
  assert.deepEqual(lengths(giveUpLeases(next, "h-1")), [60_000, 120_000]);
  for (const a of Object.values(next.attempts)) assert.deepEqual(attemptProblems(a, ""), []);
  for (const ms of [0, -1, 1.5, "9", null]) {
    const lease = { ...next.attempts.a!.lease!, ms: ms as number };
    assert.equal(attemptProblems({ ...next.attempts.a!, lease }, "").length, 1);
  }
});

test("leases that were given up are taken over at once, on any clock, and not renewed", () => {
  const record = recordOf(running("a", "h-1", 4), running("b", "h-2", 5));
  const next = giveUpLeases(record, "h-1");
  assert.equal(next.fence, 5);
  assert.deepEqual(leases(next)[1], leases(record)[1]);
  assert.equal(renewLeases(next, "h-1", at(1), times), next);
  assert.deepEqual(attemptProblems(next.attempts.a, ""), []);
  // the clock of the next runner is an hour behind: it takes the live lease of "b" for one of a clock ahead
  assert.deepEqual(
    [at(1), at(-3600)].map((now) => takeOver(next, "h-3", now, times).holds.map((h) => h.token)),
    [[6], [6, 7]],
  );
});

test("a malformed clock, holder or time moves no lease", () => {
  const record = recordOf(running("a", "h-1", 5, at(-9999)));
  for (const junk of JUNK) {
    if (junk !== "x") assert.equal(takeOver(record, junk, at(0), times).record, record);
    assert.equal(renewLeases(record, junk, at(0), times), record);
    assert.deepEqual(giveUpLeases(record, junk), record);
    const bad: Array<[string, LeaseTimes]> = [
      [junk, times],
      [at(0), junk],
      [at(0), { ...times, leaseMs: junk }],
      [at(0), { ...times, skewMs: junk }],
    ];
    for (const [now, t] of bad) {
      assert.deepEqual(
        takeOver(record, "h-2", now, t),
        { record, holds: [], problems: [] },
        String(junk),
      );
      assert.equal(renewLeases(record, "h-1", now, t), record, String(junk));
    }
  }
  assert.equal(takeOver(record, "h-2", at(0), { ...times, leaseMs: 0 }).record, record);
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
