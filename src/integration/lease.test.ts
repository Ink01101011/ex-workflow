// Leases and fences (C3-spec section 4): who may supervise, and that a token only rises.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  checkLease,
  giveUpLeases,
  nextFence,
  nextSeal,
  onThisClock,
  renewLeases,
  takeOver,
  type LeaseTimes,
  type SeenLeases,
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
const OWN = { attemptMs: 3_600_000 };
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
  assert.equal(takeOver(record, "h-2", at(149.999), times, OWN).record, record);
  assert.deepEqual(takeOver(record, "h-2", at(149.999), times, OWN).holds, []);
  const taken = takeOver(record, "h-2", at(150), times, OWN);
  const lease = { holder: "h-2", token: 6, until: at(270), ms: 120_000 };
  assert.deepEqual(taken, {
    record: { ...record, fence: 6, attempts: { a: { ...record.attempts.a, lease } } },
    holds: [{ attemptId: "a", holder: "h-2", token: 6 }],
    problems: [],
    seen: {},
  });
  assert.deepEqual(attemptProblems(taken.record.attempts.a, ""), []);
});

test("X17: after a takeover the old hold is stale, and the old holder renews nothing", () => {
  const record = recordOf(running("a", "h-1", 5));
  const taken = takeOver(record, "h-2", at(150), times, OWN).record;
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
  const { record: next, holds } = takeOver(record, "h-2", at(150), times, OWN);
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
  assert.equal(takeOver(record, "h-2", at(-30), times, OWN).record, record);
});

const DAY = 86_400;
/** One running attempt "a" of "h-1" with the token 5. */
const heldAs = (lease: Partial<Lease>, over: Partial<Attempt> = {}): IntegratedRecord => {
  const a = running("a", "h-1", 5);
  return recordOf({ ...a, ...over, lease: { ...a.lease!, ...lease } });
};
/** Looks at each record at its second, as one process does; says at which looks it took "a". */
function looks(...seen: Array<[seconds: number, record: IntegratedRecord]>): boolean[] {
  let memory: SeenLeases = {};
  return seen.map(([seconds, record]) => {
    const taken = takeOver(record, "h-2", at(seconds), times, {
      seen: memory,
      attemptMs: 3_600_000,
    });
    memory = taken.seen;
    return taken.holds.length === 1;
  });
}

test("a lease of a clock ahead is taken over once this process saw it unchanged for its length and the skew", () => {
  const ahead = heldAs({ until: at(DAY), ms: 600_000 });
  assert.deepEqual(looks([0, ahead], [629.999, ahead], [630, ahead]), [false, false, true]);
  // the length of a launch is not stored: it began with the run
  const launched = heldAs({ until: at(DAY + 120) }, { startedAt: at(DAY) });
  assert.deepEqual(looks([0, launched], [149.999, launched]), [false, false]);
  assert.deepEqual(looks([0, launched], [150, launched]), [false, true]);
});

test("a holder that renews, or another holder or token, starts the wait again", () => {
  const ahead = { until: at(DAY), ms: 120_000 };
  const first = heldAs(ahead);
  for (const other of [{ until: at(DAY + 40) }, { holder: "h-3" }, { token: 4 }]) {
    const next = heldAs({ ...ahead, ...other });
    assert.deepEqual(looks([0, first], [100, next], [150, next]), [false, false, false]);
    assert.deepEqual(looks([0, first], [100, next], [250, next]), [false, false, true]);
  }
  // so does a clock that went back, and a time in which the lease was not ahead
  assert.deepEqual(looks([0, first], [-500, first], [-351, first]), [false, false, false]);
  assert.deepEqual(looks([0, first], [-500, first], [-350, first]), [false, false, true]);
  assert.deepEqual(looks([0, first], [DAY - 100, first], [200, first]), [false, false, false]);
});

test("without a memory no lease of a clock ahead is taken, and it is a problem either way", () => {
  const ahead = heldAs({ until: at(DAY), ms: 120_000 });
  const problem = {
    code: "unsupported-host",
    path: "/attempts/a/lease",
    message:
      'the clocks of runners differ: the one of "h-1" was at least 86280 s ahead of the one of "h-2"',
  };
  const blind = takeOver(ahead, "h-2", at(0), times, OWN);
  assert.deepEqual(blind, { record: ahead, holds: [], problems: [problem], seen: {} });
  const memory = { seen: {}, attemptMs: 1 };
  const first = takeOver(ahead, "h-2", at(0), times, memory);
  assert.deepEqual(first.problems, [problem]);
  assert.deepEqual(first.seen, {
    a: { holder: "h-1", token: 5, until: at(DAY), since: at(0) },
  });
  assert.deepEqual(memory.seen, {}, "the given memory is not changed");
  const second = takeOver(ahead, "h-2", at(150), times, { ...memory, seen: first.seen });
  assert.deepEqual([second.problems.length, second.seen], [1, {}], "what is taken is forgotten");
  // within the skew it is no lease of a clock ahead
  assert.deepEqual(takeOver(ahead, "h-2", at(DAY - 150), times, OWN).problems, []);
  assert.equal(takeOver(ahead, "h-2", at(DAY - 150.001), times, OWN).problems.length, 1);
});

test("the takeover of a lease of a clock ahead brings the deadline and the cancel back to this clock", () => {
  const taken = (over: Partial<Attempt>, attemptMs = 3_600_000): Attempt => {
    const record = heldAs({ until: at(DAY), ms: 120_000 }, over);
    const { seen } = takeOver(record, "h-2", at(0), times, { seen: {}, attemptMs });
    const next = takeOver(record, "h-2", at(150), times, { seen, attemptMs });
    assert.equal(next.holds.length, 1);
    assert.deepEqual(attemptProblems(next.record.attempts.a, ""), []);
    return next.record.attempts.a!;
  };
  const cancel = { by: "p", reason: "stop" };
  const both = taken({ deadlineAt: at(DAY + 3600), cancel: { ...cancel, at: at(DAY) } });
  assert.deepEqual([both.deadlineAt, both.cancel], [at(3750), { ...cancel, at: at(150) }]);
  const early = taken({ deadlineAt: at(200), cancel: { ...cancel, at: at(20) } });
  assert.deepEqual([early.deadlineAt, early.cancel], [at(200), { ...cancel, at: at(20) }]);
  // a runner whose clock is ahead gave its lease up: it is over at once, and its deadline is not
  const gone = giveUpLeases(heldAs({}, { startedAt: at(DAY), deadlineAt: at(DAY + 3600) }), "h-1");
  const next = takeOver(gone, "h-2", at(0), times, { attemptMs: 3_600_000 });
  assert.deepEqual([next.holds.length, next.problems], [1, []]);
  assert.equal(next.record.attempts.a!.deadlineAt, at(3600));
  // a lease that is over on clocks that agree: the deadline of the launch stays
  const agreed = takeOver(recordOf(running("a", "h-1", 5)), "h-2", at(150), times, {
    attemptMs: 1,
  });
  assert.equal(agreed.record.attempts.a!.deadlineAt, at(3600));
  // this runner sets no deadline: the one of the run stays
  assert.equal(taken({ deadlineAt: at(DAY) }, 0).deadlineAt, at(DAY));
});

test("times that are later than this clock allows are brought back; earlier ones stay", () => {
  const cancel = { by: "p", reason: "stop", at: at(DAY) };
  const ahead = { ...running("a", "h-1", 5), deadlineAt: at(DAY), cancel };
  const next = onThisClock(ahead, at(10), 600_000);
  assert.deepEqual(next, { ...ahead, deadlineAt: at(610), cancel: { ...cancel, at: at(10) } });
  assert.equal(onThisClock(next, at(10), 600_000), next);
  assert.equal(onThisClock(next, at(20), 600_000), next);
  assert.equal(onThisClock(ahead, "junk", 600_000), ahead);
});

test("a renewal and a takeover store the length of the lease, and giving it up keeps it", () => {
  const minute = { ...times, leaseMs: 60_000 };
  const lengths = (r: IntegratedRecord) => Object.values(r.attempts).map((a) => a.lease?.ms);
  const record = recordOf(running("a", "h-1", 4), running("b", "h-2", 5));
  assert.deepEqual(lengths(record), [undefined, undefined]);
  const renewed = renewLeases(record, "h-1", at(100), minute);
  assert.deepEqual(lengths(renewed), [60_000, undefined]);
  const next = takeOver(renewed, "h-1", at(150), times, OWN).record;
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
  // the clock of the next runner is an hour behind: the live lease of "b" stays
  assert.deepEqual(
    [at(1), at(-3600)].map((now) =>
      takeOver(next, "h-3", now, times, OWN).holds.map((h) => h.token),
    ),
    [[6], [6]],
  );
});

test("a malformed clock, holder or time moves no lease", () => {
  const record = recordOf(running("a", "h-1", 5, at(-9999)));
  for (const junk of JUNK) {
    if (junk !== "x") assert.equal(takeOver(record, junk, at(0), times, OWN).record, record);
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
        takeOver(record, "h-2", now, t, OWN),
        { record, holds: [], problems: [], seen: {} },
        String(junk),
      );
      assert.equal(renewLeases(record, "h-1", now, t), record, String(junk));
    }
  }
  assert.equal(takeOver(record, "h-2", at(0), { ...times, leaseMs: 0 }, OWN).record, record);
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
