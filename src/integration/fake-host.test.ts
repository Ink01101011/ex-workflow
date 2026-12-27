// Each refusal of the fake host and of the memory store (C3-spec section 1, cases X6 and others): a
// fake that is kinder than a real host would make every later proof worthless.
import { test } from "node:test";
import assert from "node:assert/strict";
import { canonicalJson } from "../common/adlc/canonical.ts";
import { sampleDispatch, sampleReport } from "../common/adlc/fixtures.ts";
import { addItem } from "../core/items/record.ts";
import { createState } from "../core/state.ts";
import type { WorkflowState } from "../core/types.ts";
import { writeExt } from "../interface/ext.ts";
import { fakeHost, memoryStore, type FakeHost, type FakeHostOptions } from "./fake-host.ts";
import { revisionOf } from "./node-ports.ts";
import type { Receipt, StartOrder } from "./ports.ts";

const T0 = "2026-12-27T00:00:00.000Z";

function order(
  attemptId = "a-1",
  fence = 1,
  inputDigest?: string,
  tableId = "table-fake-1",
): StartOrder {
  const envelope = sampleDispatch();
  envelope.identity.attemptId = attemptId;
  envelope.reservation.key = `run-1/d-1/${attemptId}`;
  if (inputDigest) envelope.revisions.inputDigest = inputDigest;
  return {
    envelope,
    key: envelope.reservation.key,
    fence,
    model: "model-x",
    lane: "enforced",
    tableId,
  };
}
const ref = (attemptId = "a-1") => ({
  runId: "run-1",
  dispatchId: "d-1",
  itemId: "T-1",
  attemptId,
});
const receipt = (): Receipt => ({ report: sampleReport() });
const digestOf = (host: FakeHost, r: Receipt) => {
  const text = canonicalJson(r);
  assert.ok(text.ok);
  return host.digest.sha256(text.value);
};
const why = async (answer: ReturnType<FakeHost["runner"]["start"]>) => {
  const a = await answer;
  return a.kind === "refused" ? a.why : a.kind;
};
const statusOf = async (host: FakeHost, id = "a-1", fence = 1) =>
  (await host.runner.status(ref(id), fence)).kind;
const cancelOf = async (host: FakeHost, id = "a-1", fence = 1) =>
  (await host.runner.cancel(ref(id), fence, "test")).kind;
const readOf = async (host: FakeHost, id = "a-1") => (await host.receipts.read(ref(id))).kind;
const hostWith = (options?: FakeHostOptions) => fakeHost(options);

test("facts say fake, whatever the options say", async () => {
  const facts = await hostWith({ facts: { kind: "real", seals: false } as never }).facts();
  assert.equal(facts.kind, "fake");
  assert.equal(facts.seals, false);
});

test("the same key starts once; another input digest is a key conflict", async () => {
  const host = hostWith();
  assert.equal(await why(host.runner.start(order())), "started");
  assert.equal(await why(host.runner.start(order())), "exists");
  assert.equal(
    await why(host.runner.start(order("a-1", 1, `sha256:${"c".repeat(64)}`))),
    "key-conflict",
  );
  assert.equal(host.starts.length, 1);
});

test("a key that is not the one of the attempt is refused: a cancel would not find it", async () => {
  const host = hostWith();
  assert.equal(await why(host.runner.start({ ...order(), key: "other" })), "key-conflict");
  assert.equal(host.starts.length, 0);
});

test("a host that does not claim idempotent start starts the key again", async () => {
  const host = hostWith({ facts: { idempotentStart: false } });
  await host.runner.start(order());
  await host.runner.start(order());
  assert.equal(host.starts.length, 2);
});

test("a lower fence is refused by start, status and cancel", async () => {
  const host = hostWith();
  await host.runner.start(order("a-1", 1));
  assert.equal(await statusOf(host, "a-1", 3), "running");
  assert.equal(await statusOf(host, "a-1", 2), "fenced");
  assert.equal(await cancelOf(host, "a-1", 2), "fenced");
  assert.equal(await why(host.runner.start(order("a-1", 2))), "fenced");
  assert.equal(await statusOf(host, "a-1", 3), "running");
});

test("a fence seen for an attempt that never arrived counts too", async () => {
  const host = hostWith();
  await host.runner.status(ref(), 5);
  assert.equal(await why(host.runner.start(order("a-1", 4))), "fenced");
});

test("a host that does not claim fencing takes a lower fence", async () => {
  const host = hostWith({ facts: { fencing: false } });
  await host.runner.start(order("a-1", 2));
  assert.equal(await statusOf(host, "a-1", 1), "running");
});

test("X6: a cancel of an unknown attempt seals its key, and the late start is refused", async () => {
  const host = hostWith();
  host.holdStart();
  const late = host.runner.start(order("a-1", 1));
  assert.equal(await statusOf(host, "a-1", 2), "absent");
  assert.equal(await cancelOf(host, "a-1", 2), "never-started");
  host.releaseStart();
  assert.equal(await why(late), "fenced");
  assert.equal(await why(host.runner.start(order("a-1", 9))), "fenced");
  assert.equal(await cancelOf(host, "a-1", 9), "never-started");
  assert.equal(host.starts.length, 0);
});

test("a held start has done nothing until it is released", async () => {
  const host = hostWith();
  host.holdStart();
  const late = host.runner.start(order());
  assert.equal(await statusOf(host), "absent");
  assert.equal(host.starts.length, 0);
  host.releaseStart();
  assert.equal(await why(late), "started");
  assert.equal(await why(host.runner.start(order("a-2"))), "started");
});

test("a host that cannot seal does not say never-started", async () => {
  const host = hostWith({ facts: { seals: false } });
  assert.equal(await cancelOf(host), "unknown");
  assert.equal(await why(host.runner.start(order())), "started");
});

test("a full host refuses as busy and seals the key", async () => {
  const host = hostWith({ capacity: 1 });
  assert.equal(await host.runner.capacity(), 1);
  await host.runner.start(order("a-1"));
  assert.equal(await host.runner.capacity(), 0);
  assert.equal(await why(host.runner.start(order("a-2"))), "busy");
  host.finish("a-1", receipt());
  assert.equal(await why(host.runner.start(order("a-2"))), "busy");
  assert.equal(await why(host.runner.start(order("a-3"))), "started");
});

test("a run hangs without a plan, and ends by its plan", async () => {
  const host = hostWith();
  await host.runner.start(order("a-1"));
  assert.equal(await statusOf(host, "a-1"), "running");
  assert.equal(await readOf(host, "a-1"), "none");
  assert.deepEqual(await host.receipts.pending("run-1"), []);
  assert.equal(await cancelOf(host, "a-1"), "stopping");
  assert.equal(await statusOf(host, "a-1"), "running");

  host.script("T-1", (o) => ({ report: { of: o.envelope.identity.attemptId } }));
  await host.runner.start(order("a-2"));
  assert.equal(await statusOf(host, "a-2"), "finished");
  assert.equal(await cancelOf(host, "a-2"), "finished");
  assert.deepEqual(await host.receipts.read(ref("a-2")), {
    kind: "receipt",
    receipt: { report: { of: "a-2" } },
  });

  host.script("T-1", "lose");
  await host.runner.start(order("a-3"));
  assert.equal(await statusOf(host, "a-3"), "finished");
  assert.equal(await readOf(host, "a-3"), "lost");

  host.script("T-1", "forget");
  await host.runner.start(order("a-4"));
  assert.equal(await statusOf(host, "a-4"), "unknown");
  assert.equal(await cancelOf(host, "a-4"), "unknown");
  assert.equal(await why(host.runner.start(order("a-4"))), "fenced");
  assert.equal(await readOf(host, "a-4"), "none");
  assert.deepEqual(
    (await host.receipts.pending("run-1")).map((r) => r.attemptId),
    ["a-2", "a-3"],
  );
  assert.deepEqual(await host.receipts.pending("another-run"), []);
});

test("only a running attempt can be finished or have an effect", async () => {
  const host = hostWith();
  assert.throws(() => host.finish("a-1", receipt()), /not running/);
  host.script("T-1", receipt());
  await host.runner.start(order());
  assert.throws(() => host.finish("a-1", receipt()), /not running/);
  assert.throws(() => host.effect("a-1", "push-1"), /not running/);
});

test("an effect is performed once for its key, and the receipt says what became of it", async () => {
  const host = hostWith();
  await host.runner.start(order());
  host.effect("a-1", "push-1");
  host.effect("a-1", "push-1", "failed");
  host.effect("a-1", "push-2", "unknown");
  assert.deepEqual(host.effects, [
    { attemptId: "a-1", key: "push-1" },
    { attemptId: "a-1", key: "push-2" },
  ]);
  host.finish("a-1", receipt());
  const read = await host.receipts.read(ref());
  assert.ok(read.kind === "receipt");
  assert.deepEqual(read.receipt.effects, { "push-1": "done", "push-2": "unknown" });
});

test("a receipt stays until it is acknowledged with its own digest", async () => {
  const host = hostWith();
  await host.runner.start(order());
  await assert.rejects(host.receipts.acknowledge(ref(), digestOf(host, receipt())), /no receipt/);
  host.finish("a-1", receipt());
  await assert.rejects(host.receipts.acknowledge(ref(), `sha256:${"0".repeat(64)}`), /digest/);
  assert.equal(await readOf(host), "receipt");
  await host.receipts.acknowledge(ref(), digestOf(host, receipt()));
  await host.receipts.acknowledge(ref(), digestOf(host, receipt()));
  assert.equal(await readOf(host), "none");
  assert.deepEqual(await host.receipts.pending("run-1"), []);
  assert.equal(await statusOf(host), "finished");
});

test("another item or attempt under the same key reads nothing", async () => {
  const host = hostWith();
  host.script("T-1", receipt());
  await host.runner.start(order());
  assert.equal((await host.receipts.read({ ...ref(), itemId: "T-2" })).kind, "none");
});

test("what a caller holds cannot change what the host holds", async () => {
  const host = hostWith();
  const sent = order();
  const given = receipt();
  host.script("T-1", given);
  await host.runner.start(sent);
  sent.fence = 99;
  given.scope = ["changed"];
  const read = await host.receipts.read(ref());
  assert.ok(read.kind === "receipt");
  read.receipt.scope = ["changed too"];
  assert.equal(host.starts[0]!.fence, 1);
  assert.deepEqual(await host.receipts.read(ref()), { kind: "receipt", receipt: receipt() });
});

test("restart keeps keys, fences, seals and receipts; runs and held starts are gone", async () => {
  const host = hostWith();
  await host.runner.start(order("a-1", 3));
  host.script("T-1", receipt());
  await host.runner.start(order("a-2"));
  await host.runner.cancel(ref("a-3"), 1, "test");
  host.holdStart();
  const late = host.runner.start(order("a-4"));
  host.restart();
  await assert.rejects(late, /lost in a restart/);
  host.releaseStart();
  assert.equal(await statusOf(host, "a-1", 3), "unknown");
  assert.equal(await cancelOf(host, "a-1", 3), "unknown");
  assert.equal(await statusOf(host, "a-1", 2), "fenced");
  assert.throws(() => host.finish("a-1", receipt()), /not running/);
  assert.equal(await why(host.runner.start(order("a-1", 3))), "exists");
  assert.equal(await why(host.runner.start(order("a-3"))), "fenced");
  assert.equal(await readOf(host, "a-2"), "receipt");
  assert.equal(await statusOf(host, "a-4"), "absent");
  assert.equal(host.starts.length, 2);
});

test("wipe: a new table id, nothing is known any more, and an order for the old table is refused", async () => {
  const host = hostWith();
  const before = (await host.facts()).tableId;
  host.script("T-1", receipt());
  await host.runner.start(order("a-1", 5));
  host.script("T-1", "forget");
  await host.runner.start(order("a-2"));
  await host.runner.cancel(ref("a-3"), 1, "test");
  host.holdStart();
  const late = host.runner.start(order("a-4"));
  host.wipe();
  const { tableId } = await host.facts();
  assert.notEqual(tableId, before);
  host.releaseStart();
  assert.equal(await why(late), "fenced");
  assert.equal(await why(host.runner.start(order("a-3"))), "fenced");
  // a lower fence is taken again: the fences are gone too
  for (const id of ["a-1", "a-2"]) assert.equal(await statusOf(host, id, 1), "absent");
  assert.equal(await readOf(host), "none");
  assert.deepEqual(await host.receipts.pending("run-1"), []);
  assert.equal(host.starts.length, 2);
  host.script("T-1", "hang");
  assert.equal(await why(host.runner.start(order("a-3", 1, undefined, tableId))), "started");
  host.wipe();
  assert.notEqual((await host.facts()).tableId, tableId);
});

test("restart keeps the table id", async () => {
  const host = hostWith();
  const { tableId } = await host.facts();
  host.restart();
  assert.equal((await host.facts()).tableId, tableId);
});

test("restart of a host without durable receipts forgets them", async () => {
  const host = hostWith({ facts: { durableReceipts: false } });
  host.script("T-1", receipt());
  await host.runner.start(order());
  host.restart();
  assert.equal(await readOf(host), "none");
});

test("failNext: before does nothing, after does it and throws; one call each", async () => {
  const host = hostWith();
  host.failNext("start", "before");
  host.failNext("start", "after");
  await assert.rejects(host.runner.start(order()), /before/);
  assert.equal(host.starts.length, 0);
  await assert.rejects(host.runner.start(order()), /after/);
  assert.equal(host.starts.length, 1);
  assert.equal(await why(host.runner.start(order())), "exists");
  for (const [method, call] of [
    ["capacity", () => host.runner.capacity()],
    ["status", () => host.runner.status(ref(), 1)],
    ["cancel", () => host.runner.cancel(ref(), 1, "r")],
    ["pending", () => host.receipts.pending("run-1")],
    ["read", () => host.receipts.read(ref())],
    ["facts", () => host.facts()],
  ] as const) {
    host.failNext(method, "before");
    await assert.rejects(call(), new RegExp(`${method} failed`));
    await call();
  }
  host.finish("a-1", receipt());
  host.failNext("acknowledge", "after");
  await assert.rejects(host.receipts.acknowledge(ref(), digestOf(host, receipt())), /after/);
  assert.equal(await readOf(host), "none");
});

test("every call is counted with its attempt and fence", async () => {
  const host = hostWith();
  await host.runner.start(order("a-1", 2));
  await host.runner.status(ref(), 2);
  assert.deepEqual(host.calls, [
    { method: "start", attemptId: "a-1", fence: 2 },
    { method: "status", attemptId: "a-1", fence: 2 },
  ]);
});

test("ids never repeat, also after a restart", () => {
  const host = hostWith();
  const first = host.ids.next("attempt");
  host.restart();
  assert.notEqual(host.ids.next("attempt"), first);
});

test("the clock moves only by advance, and a wait ends by it or by the signal", async () => {
  const host = hostWith();
  assert.equal(host.clock.now(), T0);
  let done = false;
  const wait = host.clock.wait(1000).then(() => (done = true));
  host.clock.advance(999);
  await new Promise(setImmediate);
  assert.equal(done, false);
  host.clock.advance(1);
  await wait;
  assert.equal(host.clock.now(), "2026-12-27T00:00:01.000Z");
  await host.clock.wait(-1);
  await host.clock.wait(Number.NaN);
  await host.clock.wait(1000, AbortSignal.abort());
  const stop = new AbortController();
  const waiting = host.clock.wait(1000, stop.signal);
  stop.abort();
  await waiting;
  for (const ms of [-1, Number.NaN, Number.POSITIVE_INFINITY])
    assert.throws(() => host.clock.advance(ms), /cannot advance/);
});

const state = () => {
  const stages = [{ id: "todo", name: "t", entryPolicy: [], exitPolicy: [] }];
  const s = createState({ methodology: "scrum", config: {}, stages, roles: [], now: T0 });
  return addItem(s, { id: "I-1", title: "one" }, "po", T0) as WorkflowState<string>;
};

test("memory store: compare and save; a conflict writes nothing", async () => {
  const store = memoryStore(state());
  const first = await store.load();
  assert.equal(first.revision, revisionOf(first.state));
  const saved = await store.save(writeExt(first.state, "probe", 1), first.revision);
  assert.equal(saved.kind, "saved");
  assert.equal((await store.load()).revision, saved.kind === "saved" && saved.revision);
  assert.deepEqual(await store.save(writeExt(first.state, "probe", 2), first.revision), {
    kind: "conflict",
  });
  assert.equal(store.writes, 1);
  assert.equal((await store.load()).state.ext!["probe"], 1);
});

test("memory store: what a caller holds cannot change what is stored", async () => {
  const given = state();
  const store = memoryStore(given);
  given.items = {};
  const first = await store.load();
  first.state.items = {};
  assert.deepEqual(Object.keys((await store.load()).state.items), ["I-1"]);
});

test("memory store: failNext before writes nothing, after has written", async () => {
  const store = memoryStore(state());
  const first = await store.load();
  store.failNext("before");
  await assert.rejects(store.save(writeExt(first.state, "probe", 1), first.revision), /before/);
  assert.equal(store.writes, 0);
  assert.equal((await store.load()).revision, first.revision);
  store.failNext("after");
  await assert.rejects(store.save(writeExt(first.state, "probe", 1), first.revision), /after/);
  assert.equal(store.writes, 1);
  assert.notEqual((await store.load()).revision, first.revision);
});
