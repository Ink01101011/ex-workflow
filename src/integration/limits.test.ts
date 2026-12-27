// Backpressure (case X40), and how long the runtime waits for its host (C3-spec section 7).
import { test } from "node:test";
import assert from "node:assert/strict";
import { boundPorts, INTERRUPTED } from "./bounded.ts";
import { fakeHost, memoryStore } from "./fake-host.ts";
import { at, attemptFixture, recordFixture } from "./fixtures.ts";
import { freePlaces } from "./limits.ts";
import type { HostPorts } from "./ports.ts";

test("X40: free places are what the host takes and the operator allows, less the open attempts", () => {
  const done = attemptFixture("a-3", { state: "completed", outcome: "accepted", startedAt: at(0) });
  const record = recordFixture([attemptFixture("a-1"), attemptFixture("a-2"), done]);
  const places = (capacity: number, most: number) => freePlaces(record, capacity, most);
  assert.deepEqual(
    [places(8, 4), places(1, 4), places(0, 4), places(8, 2), places(8, 1)],
    [2, 1, 0, 0, 0],
  );
  assert.equal(freePlaces(undefined, 8, 3), 3);
  assert.equal(freePlaces(undefined, 2.9, 3), 2);
  assert.equal(freePlaces(undefined, Infinity, 3), 3);
  for (const junk of [Number.NaN, -1, undefined as never]) {
    assert.equal(freePlaces(undefined, junk, 3), 0);
    assert.equal(freePlaces(undefined, 3, junk), 0);
  }
});

const ref = { runId: "r", dispatchId: "d", itemId: "i", attemptId: "a" };
const bench = (over: Partial<HostPorts["runner"]> = {}, signal?: AbortSignal) => {
  const h = fakeHost({ now: at(0) });
  let timers = 0;
  const clock: HostPorts["clock"] = {
    now: h.clock.now,
    wait: async (ms, s) => {
      timers++;
      await h.clock.wait(ms, s);
      timers--;
    },
  };
  const store = memoryStore({} as never);
  const given = { ...h, clock, store, runner: { ...h.runner, ...over } };
  const bound = boundPorts(given, 1000, signal);
  return { h, store, bound, ports: bound.ports, open: () => timers };
};
const tick = () => new Promise((r) => setImmediate(r));
const never = () => new Promise<never>(() => {});

test("a host call that never answers is given up at its limit, not before", async () => {
  const { h, ports, bound, open } = bench({ status: never });
  let error: unknown;
  ports.runner.status(ref, 1).catch((e: unknown) => (error = e));
  h.clock.advance(999);
  await tick();
  assert.equal(error, undefined);
  h.clock.advance(1);
  await tick();
  assert.match(String(error), /no answer in 1000 ms/);
  assert.equal(bound.ofStore(error), false);
  assert.equal(open(), 0);
});

test("an answer or an error in time is passed on, and leaves no timer", async () => {
  const lost = new Error("lost");
  const { ports, open } = bench({
    cancel: () => Promise.reject(lost),
    status: () => {
      throw lost;
    },
  });
  assert.equal(await ports.runner.capacity(), 8);
  await assert.rejects(ports.runner.cancel(ref, 1, "x"), lost);
  await assert.rejects(ports.runner.status(ref, 1), lost);
  await tick();
  assert.equal(open(), 0);
});

test("an answer that comes after the limit, also an error, is dropped", async () => {
  let fail: (error: Error) => void = () => {};
  const { h, ports } = bench({ status: () => new Promise((_, reject) => (fail = reject)) });
  const asked = assert.rejects(ports.runner.status(ref, 1), /no answer/);
  h.clock.advance(1000);
  await asked;
  fail(new Error("late"));
  await tick();
});

test("after the signal nothing is asked and nothing is saved; a saved launch is still sent", async () => {
  const stop = new AbortController();
  const { h, store, ports, bound, open } = bench({ status: never }, stop.signal);
  const hanging = assert.rejects(ports.runner.status(ref, 1), INTERRUPTED);
  stop.abort();
  await hanging;
  const before = h.calls.length;
  for (const call of [
    () => ports.runner.capacity(),
    () => ports.runner.cancel(ref, 1, "x"),
    () => ports.receipts.pending("r"),
    () => ports.facts(),
    () => ports.store.load(),
    () => ports.store.save({} as never, "0"),
  ])
    await assert.rejects(async () => call(), INTERRUPTED);
  assert.equal(h.calls.length, before);
  assert.equal(store.writes, 0);
  assert.equal(bound.ofStore(INTERRUPTED), false);
  let sent = 0;
  const late = bench({ start: async () => (sent++, { kind: "started" }) }, stop.signal);
  await assert.rejects(late.ports.runner.start({} as never), INTERRUPTED);
  assert.equal(sent, 1);
  await tick();
  assert.equal(open() + late.open(), 0);
});

test("an error of the store is known as one", async () => {
  const { store, bound, ports } = bench();
  const { revision } = await ports.store.load();
  store.failNext("before");
  const error: unknown = await ports.store.save({} as never, revision).then(
    () => undefined,
    (e: unknown) => e,
  );
  assert.ok(error);
  assert.equal(bound.ofStore(error), true);
  assert.equal(bound.ofStore(new Error("other")), false);
});

test("a host written as a class whose ports are getters is taken port by port", async () => {
  const h = fakeHost({ now: at(0) });
  const store = memoryStore({} as never);
  class Host implements HostPorts {
    get store() {
      return store;
    }
    get clock() {
      return h.clock;
    }
    get ids() {
      return h.ids;
    }
    get digest() {
      return h.digest;
    }
    get runner() {
      return h.runner;
    }
    get receipts() {
      return h.receipts;
    }
    facts() {
      return h.facts();
    }
  }
  const { ports } = boundPorts(new Host(), 1000);
  assert.equal(ports.clock.now(), at(0));
  assert.equal(typeof ports.ids.next("holder"), "string");
  assert.equal(ports.digest, h.digest);
  assert.deepEqual(await ports.facts(), await h.facts());
});
