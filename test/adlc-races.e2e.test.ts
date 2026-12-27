// ADLC C3 (ex-workflow #62, docs/adlc/specs/C3-spec.md sections 4, 9 and 11): what happens at the same time,
// end to end through the functions of the entry point: two runners, a late start, a person, `exwf` by
// hand. After every order the invariants I1 to I12 hold (test/support/adlc-invariants.ts). The races
// about grants are in test/adlc-races-grants.e2e.test.ts.
//
// Every row runs in both modes. By default: two actors in every order with at most 2 switches (1 in X16, X21
// and the takeover of X17, X18), three and more in a tenth of the orders by chance.
// ADLC_SWEEP=full: at most 3 switches (1 for three of the four lies of X21), all orders by chance, and more
// switches in the check that leaving out equal orders loses no end. A minute or two of CPU.
import { test } from "node:test";
import assert from "node:assert/strict";
import { releaseItem } from "../src/core/items/release.ts";
import type { WorkflowState } from "../src/core/types.ts";
import type { IntegratedOptions } from "../src/integration/options.ts";
import type { StartOrder } from "../src/integration/ports.ts";
import type { Answer } from "../src/integration/record.ts";
import { runIntegrated } from "../src/integration/run.ts";
import { scrum } from "../src/methodologies/scrum/index.ts";
import {
  LEASE_OVER,
  SPRINT,
  attempts,
  board,
  byHand,
  cancels,
  chargeOf,
  closed,
  count,
  fresh,
  kanbanState,
  keep,
  later,
  load,
  loop,
  permitted,
  pushes,
  queued,
  revokes,
  running,
  said,
  say,
  sorted,
  sprintState,
  toB,
} from "./support/adlc-races-jobs.ts";
import {
  everyOrder,
  openWorld,
  optionsFor,
  race,
  randomOrders,
  FULL,
  touches,
  type Actor,
  type Order,
  type State,
  type World,
} from "./support/adlc-races.ts";

type Envelope = StartOrder["envelope"];

// ---- two runners

test("X15: two runners at one job: each run is started once, by one of them", async (t) => {
  const options = optionsFor(false);
  const by = new Set<string>();
  const orders = await everyOrder(
    async (order) => {
      const w = await openWorld(fresh(kanbanState()), { options });
      await race(w, [loop("A", options), loop("B", options)], order);
      by.add(w.sent[0]!.by);
      const s = await closed(w);
      assert.deepEqual(
        w.sent.map((x) => x.answer),
        ["started", "started"],
      );
      assert.deepEqual(
        attempts(s).map((a) => a.outcome),
        ["accepted", "accepted"],
      );
    },
    { alike: true },
  );
  assert.deepEqual(sorted(by), ["A", "B"]);
  say(t, orders);
});

test("X16: two runners read one receipt: one commit, one charge", async (t) => {
  const options = optionsFor(false);
  const from = later((await running()).sent);
  const orders = await everyOrder(
    async (order) => {
      const w = await openWorld(from, { options, acts: [{ after: 0 }, { after: 5000 }] });
      await race(w, [loop("A", options), loop("B", options)], order);
      const s = await closed(w);
      assert.deepEqual([count(s, "item.completed"), s.accounting.length], [2, 2]);
      assert.equal(w.sent.length, 1, "only the review is new");
    },
    { alike: true, most: FULL ? 3 : 1 },
  );
  say(t, orders);
});

/** B, whose clock is ahead, takes over what A launches. The order is open until the attempt has ended. */
async function takenOver(order: Order, after: number): Promise<World> {
  const options = optionsFor(false);
  const w = await openWorld(fresh(kanbanState()), {
    options,
    acts: [{ after }, { after: 5000 }],
    hostAhead: LEASE_OVER,
  });
  const two = [loop("A", options), loop("B", options, { ahead: LEASE_OVER })];
  await race(w, two, order, () => w.ended.length > 0);
  return w;
}
test("X17, X18: a clock that is ahead takes a live run over: no second start, the old holder is fenced", async (t) => {
  const heard = new Set<string>();
  const outcomes = new Set<string>();
  let orders = 0;
  // the receipt is there at once, or the run goes on for longer than a third of a lease
  for (const after of [0, 50_000])
    orders += await everyOrder(
      async (order) => {
        const w = await takenOver(order, after);
        const s = await closed(w);
        assert.equal(w.h.starts.length, 2, "the work and its review, each once");
        for (const word of w.heard) heard.add(word);
        for (const a of attempts(s)) outcomes.add(a.outcome!);
      },
      { most: FULL ? 3 : 1 },
    );
  assert.ok(heard.has("A status fenced"), sorted(heard).join());
  assert.ok(heard.has("B status running"), sorted(heard).join());
  // a launch that was taken over before its start is sealed, and the start that comes late is refused
  assert.deepEqual(sorted(outcomes), ["accepted", "never-started"]);
  say(t, orders);
});

test("X17: an old holder that wakes cannot cancel: its fence is too low, and the new one does it", async (t) => {
  const options = optionsFor(false);
  const { attemptId } = attempts((await running()).sent.state)[0]!.ref;
  const w0 = await openWorld((await running()).sent, { options, acts: ["hang"] });
  // the word of the person is saved, and nobody has told the host
  await race(w0, [{ ...cancels(attemptId), dies: 2 }], keep);
  const from = later(await w0.snapshot());
  const heard = new Set<string>();
  const orders = await everyOrder(async (order) => {
    const w = await openWorld(from, { options, acts: ["hang", { after: 5000 }] });
    await race(w, [loop("A", options), loop("B", options, { ahead: LEASE_OVER })], order);
    for (const word of w.heard) heard.add(word);
    const s = await closed(w);
    const [first] = attempts(s);
    assert.deepEqual([first!.outcome, first!.cancel?.by], ["cancelled", "human"]);
    assert.equal(chargeOf(s, first!), 500);
  });
  assert.ok(heard.has("A cancel fenced") && heard.has("B cancel stopping"), sorted(heard).join());
  say(t, orders);
});

test("X6: a start that arrives late is refused by the seal, or it is the one run there is", async (t) => {
  const options = optionsFor(false);
  const { sent, unsent } = await running();
  const [start] = sent.orders;
  const seen = new Set<string>();
  const orders = await everyOrder(async (order) => {
    const w = await openWorld(later(unsent), { options });
    const late: Actor = { name: "old", run: (ports) => ports.runner.start(start!) };
    const [answer] = await race(w, [late, loop("B", options)], order);
    const s = await closed(w);
    const [first] = attempts(s);
    seen.add(`${(answer as { why?: string }).why ?? "started"} ${first!.outcome}`);
    assert.equal(chargeOf(s, first!), first!.outcome === "accepted" ? 500 : 0);
  });
  assert.deepEqual(sorted(seen), ["fenced never-started", "started accepted"]);
  say(t, orders);
});

test("X55: a start for a table that is lost arrives at the new one: refused, and a person is asked", async (t) => {
  const options = optionsFor(false);
  const { sent, unsent } = await running();
  const [start] = sent.orders;
  const outcomes = new Set<string>();
  const orders = await everyOrder(async (order) => {
    const w = await openWorld(later(unsent), { options });
    const late: Actor = {
      name: "old",
      async run(ports) {
        await ports.wipe();
        return ports.runner.start(start!);
      },
    };
    const [answer] = await race(w, [late, loop("B", options)], order);
    assert.equal((answer as { why?: string }).why, "fenced");
    const s = await closed(w);
    outcomes.add(attempts(s)[0]!.outcome!);
  });
  // sealed by the table that was there, or nobody knows
  assert.deepEqual(sorted(outcomes), ["never-started", "unknown"]);
  say(t, orders);
});

test("X60: a runner dies after any of its calls, and the one that is in its loop ends the job", async (t) => {
  const options = optionsFor(false);
  let taken = 0;
  let dies = 0;
  for (let more = true; more; ) {
    dies++;
    const w = await openWorld(fresh(kanbanState()), { options });
    // A goes first and is gone; B is called once, and nobody starts it again
    const [a, b] = await race(w, [loop("A", options, { dies }), loop("B", options)], keep);
    more = a === undefined;
    assert.equal((b as { status: string }).status, "done", `after ${dies} calls`);
    assert.deepEqual(await w.check(), []);
    if (w.sent[0]!.by === "A" && more) taken++;
  }
  assert.ok(taken > 10, `only ${taken} deaths with a run at work`);
  say(t, dies);
});

test("X26: launches one by one, by two runners, against a budget for one", async (t) => {
  const state = sprintState(["T-1", "T-2", "T-3"], 1200);
  const orders = await everyOrder(async (order) => {
    // each of them sees a place for one more
    const [one, three] = [1, 3].map((maxParallel) => optionsFor(false, { ...SPRINT, maxParallel }));
    const w = await openWorld(fresh(state), { options: three!, acts: ["hang"] });
    const off = new AbortController();
    const actor = (name: string, options: IntegratedOptions): Actor => ({
      name,
      run: (ports) => runIntegrated(ports, options, off.signal),
    });
    w.after(1000, () => off.abort());
    await race(w, [actor("A", one!), actor("B", three!)], order);
    assert.deepEqual(await w.check(), []);
    assert.equal(w.sent.length, 1);
    assert.equal(attempts(await load(w)).length, 1);
  });
  say(t, orders);
});

// ---- the end of a run

test("X31: a cancel meets a run that has finished: its result is accepted", async (t) => {
  const options = optionsFor(false);
  const from = later((await running()).sent);
  const { attemptId } = attempts(from.state)[0]!.ref;
  const seen = new Set<string>();
  const orders = await everyOrder(async (order) => {
    const w = await openWorld(from, { options, acts: [{ after: 0 }, { after: 5000 }] });
    const [answer] = await race(w, [cancels(attemptId), loop("A", options)], order);
    seen.add(said(answer as Answer<unknown>));
    const s = await closed(w);
    assert.deepEqual([attempts(s)[0]!.outcome, chargeOf(s, attempts(s)[0]!)], ["accepted", 500]);
  });
  assert.deepEqual(sorted(seen), ["ok", "unsupported-transition /attemptId"]);
  say(t, orders);
});

const gives = (s: State, now: string) =>
  releaseItem(s, board, { item: "T-1", by: "human", reason: "r" }, now).state;
const ends = (s: State, now: string) =>
  scrum().ceremonies["cancel"]!(s as WorkflowState, {
    by: "product-owner",
    now,
    reason: "r",
  }).state as State;
for (const [name, state, hand, over, status, charged] of [
  // the runner that goes on reads the receipt of the stopped run, and corrects the charge
  ["a release", kanbanState(), gives, {}, "done", 500],
  ["the end of its sprint", sprintState(["T-1"], 100_000), ends, SPRINT, "idle", 700],
] as const)
  test(`X37: ${name} by hand while two runners look: stopped, charged once, and a person is asked`, async (t) => {
    const options = optionsFor(false, over);
    const from = later((await running(state, options)).sent);
    const orders = await randomOrders(150, async (order) => {
      const w = await openWorld(from, { options, acts: ["hang", { after: 5000 }] });
      await race(w, [byHand(hand), loop("A", options), loop("B", options)], order);
      const s0 = await load(w);
      const [left] = attempts(s0);
      assert.equal(left!.outcome, "left");
      assert.ok(s0.pending.some((p) => p.id === left!.pending));
      assert.ok(
        w.heard.some((x) => x.endsWith("cancel stopping")),
        "the host was told",
      );
      const s = await closed(w, status);
      assert.equal(chargeOf(s, attempts(s)[0]!), charged);
    });
    say(t, orders);
  });

const LIES = {
  actor: ({ identity }: Envelope) => ({ identity: { ...identity, actor: "agent-8" } }),
  attempt: ({ identity }: Envelope) => ({ identity: { ...identity, attemptId: "attempt-old-99" } }),
  input: () => ({ inputDigest: `sha256:${"0".repeat(64)}` }),
  host: () => ({ provenance: { source: "host", hostId: "host-2" } }),
};
for (const [name, lie] of Object.entries(LIES))
  test(`X21: a report with the wrong ${name}, read by two runners: noted, and the run goes on`, async (t) => {
    const options = optionsFor(false);
    const from = later((await running()).sent);
    const over = lie(from.orders[0]!.envelope);
    const orders = await everyOrder(
      async (order) => {
        const w = await openWorld(from, { options, acts: [{ after: 0, over }, { after: 5000 }] });
        let early: string | undefined = "none";
        w.after(30_000, () => void load(w).then((s) => (early = attempts(s)[0]!.outcome)));
        await race(w, [loop("A", options), loop("B", options)], order);
        const s = await closed(w);
        const [first] = attempts(s);
        assert.equal(early, undefined, "it is not ended by a report that is not its own");
        assert.deepEqual([first!.outcome, first!.refused?.count], ["unknown", 1]);
        assert.equal(count(s, "attempt.refused"), 1);
        assert.equal(chargeOf(s, first!), from.orders[0]!.envelope.reservation.tokens);
      },
      // what is wrong with it changes nothing in the order of the calls
      { alike: true, most: FULL && name === "actor" ? 3 : 1 },
    );
    say(t, orders);
  });

test("S8: a host that does not enforce grants launches nothing, or in the advisory lane", async (t) => {
  const facts = { grants: "advisory" as const };
  let orders = 0;
  for (const advisory of [false, true]) {
    const options = optionsFor(false, { advisory });
    orders += await everyOrder(
      async (order) => {
        const w = await openWorld(fresh(kanbanState()), { options, facts });
        const [a] = await race(w, [loop("A", options), loop("B", options)], order);
        assert.deepEqual(await w.check(), []);
        const lanes = w.sent.map((x) => x.order.lane);
        assert.deepEqual(lanes, advisory ? ["advisory", "advisory"] : []);
        const { problems } = a as { problems: Array<{ code: string }> };
        assert.equal(problems[0]?.code, advisory ? undefined : "unsupported-host");
      },
      { alike: true },
    );
  }
  say(t, orders);
});

// ---- everybody at once

test("two runners, a person, exwf and a host with an effect, in orders by chance", async (t) => {
  const options = optionsFor(true);
  const { from: alive, request } = await permitted();
  const waiting = await queued();
  const outcomes = new Set<string>();
  const orders = await randomOrders(400, async (order, seed) => {
    const start = seed % 2 ? later(alive) : waiting;
    const { attemptId } = attempts(start.state)[0]!.ref;
    const grantId = seed % 2 ? request.grantId : attempts(start.state)[0]!.startGrant!;
    const w = await openWorld(start, { options, hostAhead: LEASE_OVER });
    const word = [cancels(attemptId), revokes(grantId)][(seed >> 1) % 2]!;
    const hand = byHand((s, now) =>
      (seed >> 2) % 2 || s.items["T-1"]!.status !== "in_progress" ? toB(s, now) : gives(s, now),
    );
    const two = [
      loop("A", options),
      loop("B", options, (seed >> 3) % 2 ? { ahead: LEASE_OVER } : {}),
    ];
    await race(w, [word, hand, ...two, ...(seed % 2 ? [pushes(request)] : [])], order);
    for (const a of attempts(await closed(w))) outcomes.add(a.outcome!);
  });
  for (const outcome of ["accepted", "cancelled", "denied", "left"])
    assert.ok(outcomes.has(outcome), `${outcome} was never reached: ${sorted(outcomes).join()}`);
  say(t, orders);
});

// ---- the harness

test("orders that are left out as equal have no end of their own", async (t) => {
  const { from, request } = await permitted();
  const pushed = async (order: Order) => {
    const w = await openWorld(from, { options: optionsFor(false), acts: ["hang"] });
    await race(w, [pushes(request), revokes(request.grantId)], order);
    return w;
  };
  // without the cut, 3 switches of the takeover are too many orders
  for (const [name, play, most] of [
    ["X29", pushed, 3],
    ["X17, X18", (order: Order) => takenOver(order, 0), FULL ? 2 : 1],
  ] as const) {
    const [some, all] = [new Set<string>(), new Set<string>()];
    const run = (found: Set<string>, cut: boolean) =>
      everyOrder(
        async (order) => {
          const w = await play(order);
          const sent = w.sent.map((x) => [x.by, x.answer]);
          const done = w.h.calls.filter((c) => c.method === "acknowledge").length;
          found.add(JSON.stringify([await load(w), sent, w.h.effects, done]));
        },
        { most, cut },
      );
    const [few, every] = [await run(some, true), await run(all, false)];
    // live runners with a day or minutes between their clocks take the lease from each other in every
    // round, so with one switch no order of X17, X18 is equal to another one
    assert.ok((name === "X29" ? few < every : few <= every) && all.size > 1);
    assert.deepEqual(sorted(some), sorted(all));
    t.diagnostic(`${name}, ${most} switches: ${few} of ${every} orders, ${all.size} ends`);
  }
});

test("a call of which nobody has said what it touches is an error", () => {
  assert.deepEqual(touches("load"), { reads: ["store"], changes: [] });
  assert.throws(() => touches("renew"), /reads or changes/);
  assert.throws(() => touches("toString"), /reads or changes/);
});
