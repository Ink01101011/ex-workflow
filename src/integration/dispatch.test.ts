// Plan, save, start (C3-spec section 3, steps D, L and S; cases X1, X2, X26 and X58): the store fails
// around each write, two runners plan at once, and a process is killed between the writes.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { saveState } from "../adapters/file.ts";
import type { Checked } from "../common/adlc/types.ts";
import { addItem, editItem } from "../core/items/record.ts";
import { init } from "../core/methodology.ts";
import type { Methodology, WorkflowState } from "../core/types.ts";
import { authorizationsOf } from "../interface/authorization-current.ts";
import { issueAuthorization } from "../interface/authorization.ts";
import { kanban } from "../methodologies/kanban/index.ts";
import { currentOf, setupOf, workersOfItem } from "./current.ts";
import { dispatchReady } from "./dispatch.ts";
import { authorizeEffect, requestEffect } from "./effect.ts";
import { fakeHost, memoryStore, type FakeHost } from "./fake-host.ts";
import { at, optionsFixture } from "./fixtures.ts";
import { fileStore, nodeDigest, nodeIds } from "./node-ports.ts";
import type { IntegratedOptions } from "./options.ts";
import type { HostPorts, StateStorePort } from "./ports.ts";
import { readRecord, type Answer, type Attempt, type IntegratedRecord } from "./record.ts";
import { endUnstarted } from "./unstarted.ts";

type State = WorkflowState<string>;
const { sha256 } = nodeDigest();
const SRM = "service-request-manager";
const policy = {
  actions: { "run.start": { issuer: "human" as const, use: "once" as const, maxTtlMs: 3_600_000 } },
};
const plain = optionsFixture();
/** A second attempt would have a place: only the state holds it back. */
const roomy = <T extends object>(options: T) => ({ ...options, maxParallel: 2 });
const granted = optionsFixture({
  policy,
  startGrant: () => ({ action: "run.start", resource: "r" }),
});

function board(ids = ["T-1"]): State {
  const m = kanban() as unknown as Methodology<unknown, string>;
  let s = init({ methodology: m, config: {}, now: at(0) }).state;
  for (const id of ids) s = addItem(s, { id, title: id, acceptance: ["A"] }, SRM, at(0));
  return m.ceremonies["replenishment"]!(s, { by: SRM, now: at(0), items: ids }).state;
}
const ok = <T>(r: Checked<T>): T => {
  if (!r.ok) throw new Error(JSON.stringify(r.rejections));
  return r.value;
};
const value = <T>(r: Answer<T>): T => {
  if (!r.ok) throw new Error(JSON.stringify(r.refusals));
  return r.value;
};
const loaded = async (store: StateStorePort) => (await store.load()).state;
const recordIn = async (store: StateStorePort): Promise<IntegratedRecord | undefined> =>
  value(readRecord(await loaded(store)));
const attemptsIn = async (store: StateStorePort): Promise<Attempt[]> =>
  Object.values((await recordIn(store))?.attempts ?? {});
const lives = async (store: StateStorePort) =>
  (await attemptsIn(store)).map((a) => a.outcome ?? a.state);
const held = async (store: StateStorePort) =>
  Object.values((await recordIn(store))?.ledger.lines ?? {}).filter((l) => l.status === "reserved")
    .length;
const grants = async (store: StateStorePort) =>
  ok(authorizationsOf(await loaded(store))).map((r) => r.status);
const host = (sec = 1) => fakeHost({ now: at(sec) });
const on = (store: StateStorePort, h: FakeHost): HostPorts => ({ ...h, store });
const startsOf = (h: FakeHost) => h.starts.map((o) => o.envelope.identity.attemptId);
const startCalls = (h: FakeHost) => h.calls.filter((c) => c.method === "start").length;

/** Approves the open request as a person does. */
async function approve(store: StateStorePort, options: IntegratedOptions, sec: number) {
  const { state, revision } = await store.load();
  const attempt = value(readRecord(state))!.attempts;
  const grant = ok(authorizationsOf(state)).find((r) => r.status === "requested")!;
  const mine = attempt[grant.attempt.attemptId]!;
  const setup = setupOf(options, at(sec));
  const input = {
    grantId: grant.grantId,
    decision: "approve" as const,
    by: "human",
    note: "",
    expiresAt: at(sec + 900),
    workers: workersOfItem(value(readRecord(state))!, mine.ref.itemId),
  };
  const next = ok(
    issueAuthorization(state, setup, input, ok(currentOf(state, setup, mine, at(sec), sha256))),
  );
  assert.equal((await store.save(next, revision)).kind, "saved");
}
/** What recovery does when the host has sealed the running attempt. */
async function seal(store: StateStorePort, sec: number) {
  const { state, revision } = await store.load();
  const a = (await attemptsIn(store)).find((x) => x.state === "running")!;
  const hold = { attemptId: a.ref.attemptId, holder: a.lease!.holder, token: a.lease!.token };
  const end = { outcome: "never-started" as const, why: "was sealed", ask: false };
  const d = endUnstarted(state, a.ref.attemptId, hold, end, at(sec));
  value(d.answer);
  await store.save(d.state!, revision);
}

test("X1: a launch that was not saved is no attempt and no start; the next one is", async () => {
  const store = memoryStore(board());
  const h = host();
  for (let i = 0; i < 4; i++) store.failNext("before");
  await assert.rejects(dispatchReady(on(store, h), plain, "h-1"), /before it wrote/);
  assert.deepEqual([await lives(store), startCalls(h)], [[], 0]);
  const plan = value(await dispatchReady(on(store, h), plain, "h-1"));
  assert.deepEqual(startsOf(h), [plan.orders[0]!.envelope.identity.attemptId]);
  assert.deepEqual([await lives(store), await held(store)], [["running"], 1]);
});

test("the start is sent only after the launch is stored", async () => {
  const store = memoryStore(board());
  const h = host();
  const seen: string[][] = [];
  const start: FakeHost["runner"]["start"] = async (order) => {
    seen.push(await lives(store));
    return h.runner.start(order);
  };
  const ports = { ...on(store, h), runner: { ...h.runner, start } };
  await dispatchReady(ports, plain, "h-1");
  assert.deepEqual(seen, [["running"]]);
});

test("X58: the save of a launch throws after it wrote: no start, no second attempt", async () => {
  const store = memoryStore(board());
  const h = host();
  store.failNext("after");
  const plan = value(await dispatchReady(on(store, h), plain, "h-1"));
  assert.deepEqual([plan.orders, plan.holds, startCalls(h)], [[], [], 0]);
  assert.deepEqual([await lives(store), await held(store)], [["running"], 1]);
  await seal(store, 2);
  await dispatchReady(on(store, h), plain, "h-1");
  assert.deepEqual([await lives(store), startsOf(h).length], [["never-started", "running"], 1]);
  assert.equal(await held(store), 1);
});

for (const when of ["before", "after"] as const)
  test(`a queued launch whose writes fail ${when} they wrote: one question, one start at most`, async () => {
    const store = memoryStore(board());
    const h = host();
    store.failNext(when);
    await dispatchReady(on(store, h), granted, "h-1");
    assert.deepEqual([await lives(store), await grants(store)], [["issued"], ["requested"]]);
    assert.equal((await loaded(store)).pending.length, 1);
    await approve(store, granted, 2);
    h.clock.advance(2000);
    store.failNext(when);
    await dispatchReady(on(store, h), granted, "h-1");
    assert.deepEqual([await lives(store), await grants(store)], [["running"], ["consumed"]]);
    // written, and the answer lost: it stays unstarted, and its spent grant starts nothing any more
    assert.equal(startCalls(h), when === "before" ? 1 : 0);
    await dispatchReady(on(store, h), roomy(granted), "h-2");
    assert.equal(startCalls(h), when === "before" ? 1 : 0);
    assert.equal(await held(store), 1);
  });

/** Both have loaded before one of them saves. */
function meet(store: StateStorePort): [StateStorePort, StateStorePort] {
  let loads = 0;
  let open = () => {};
  const both = new Promise<void>((resolve) => (open = resolve));
  const side = (): StateStorePort => {
    let mine = 0;
    return {
      async load() {
        const found = await store.load();
        if (mine++ === 0 && ++loads === 2) open();
        return found;
      },
      async save(state, expected) {
        await both;
        return store.save(state, expected);
      },
    };
  };
  return [side(), side()];
}

test("two runners plan at once: one attempt, one start, one reservation", async () => {
  const store = memoryStore(board());
  const h = host();
  const [a, b] = meet(store);
  await Promise.all([
    dispatchReady(on(a, h), roomy(plain), "h-1"),
    dispatchReady(on(b, h), roomy(plain), "h-2"),
  ]);
  assert.deepEqual(
    [await lives(store), startsOf(h).length, await held(store)],
    [["running"], 1, 1],
  );
});

test("two runners with one place and two items: the place is counted in the state that is replaced", async () => {
  const store = memoryStore(board(["T-1", "T-2"]));
  const h = host();
  const [a, b] = meet(store);
  const plans = await Promise.all([
    dispatchReady(on(a, h), plain, "h-1"),
    dispatchReady(on(b, h), plain, "h-2"),
  ]);
  assert.deepEqual([await lives(store), startCalls(h)], [["running"], 1]);
  assert.deepEqual(
    plans.map((p) => value(p).capacity),
    [8, 8],
  );
  // a third one later, too
  assert.deepEqual(value(await dispatchReady(on(store, h), plain, "h-3")).orders, []);
});

test("two runners launch the same approved attempt: the grant is used once", async () => {
  const store = memoryStore(board());
  const h = host();
  await dispatchReady(on(store, h), granted, "h-1");
  await approve(store, granted, 2);
  h.clock.advance(2000);
  const [a, b] = meet(store);
  await Promise.all([
    dispatchReady(on(a, h), granted, "h-1"),
    dispatchReady(on(b, h), granted, "h-2"),
  ]);
  assert.deepEqual([await lives(store), await grants(store)], [["running"], ["consumed"]]);
  assert.equal(startCalls(h), 1);
});

test("the spec changes between the plan and the save: the launch is decided again", async () => {
  const store = memoryStore(board());
  const h = host();
  await dispatchReady(on(store, h), granted, "h-1");
  await approve(store, granted, 2);
  h.clock.advance(2000);
  let edited = false;
  const racing: StateStorePort = {
    load: () => store.load(),
    async save(state, expected) {
      if (!edited) {
        edited = true;
        const now = await store.load();
        await store.save(
          editItem(now.state, "T-1", { acceptance: ["B"] }, SRM, at(3)),
          now.revision,
        );
      }
      return store.save(state, expected);
    },
  };
  const plan = value(await dispatchReady(on(racing, h), granted, "h-1"));
  assert.deepEqual([plan.orders, plan.denied.length, startCalls(h)], [[], 1, 0]);
  assert.deepEqual(await lives(store), ["denied"]);
});

test("a start that fails or is refused is not sent again, and the others go out", async () => {
  const store = memoryStore(board(["T-1", "T-2"]));
  const h = host();
  h.failNext("start", "before");
  const plan = value(await dispatchReady(on(store, h), roomy(plain), "h-1"));
  assert.deepEqual([plan.orders.length, startCalls(h), startsOf(h).length], [2, 2, 1]);
  await dispatchReady(on(store, h), roomy(plain), "h-1");
  assert.equal(startCalls(h), 2);
  // also when the port throws at once, and not by its promise
  const rude = memoryStore(board());
  const start = () => {
    throw new Error("no");
  };
  const ports = { ...on(rude, h), runner: { ...h.runner, start } };
  assert.equal(value(await dispatchReady(ports, plain, "h-1")).orders.length, 1);
});

test("a host without facts or without an answer about its capacity starts nothing", async () => {
  const store = memoryStore(board());
  const h = host();
  h.failNext("facts", "before");
  const none = await dispatchReady(on(store, h), plain, "h-1");
  assert.deepEqual(none.ok ? [] : none.refusals.map((r) => r.code), ["unsupported-host"]);
  h.failNext("capacity", "before");
  assert.deepEqual(value(await dispatchReady(on(store, h), plain, "h-1")).orders, []);
  const facts = async () => ({ ...(await host().facts()), fencing: false });
  const weak = await dispatchReady({ ...on(store, h), facts }, plain, "h-1");
  assert.deepEqual(weak.ok ? [] : weak.refusals.map((r) => r.path), ["/facts/fencing"]);
  assert.deepEqual([store.writes, startCalls(h)], [0, 0]);
});

test("a port that throws in the middle of a plan leaves the state as it was", async () => {
  let made = 0;
  const store = memoryStore(board(["T-1", "T-2"]));
  const before = await loaded(store);
  const h = host();
  await assert.rejects(
    dispatchReady(
      {
        ...on(store, h),
        ids: {
          next(kind) {
            if (made++ > 3) throw new Error("no id");
            return `${kind}-${made}`;
          },
        },
      },
      optionsFixture({ maxParallel: 2 }),
      "h-1",
    ),
    /no id/,
  );
  assert.deepEqual([await loaded(store), store.writes, startCalls(h)], [before, 0, 0]);
});

// ---- a process that is killed, on the file --------------------------------

const here = path.dirname(fileURLToPath(import.meta.url));
const url = (file: string) => JSON.stringify(pathToFileURL(path.join(here, file)).href);

/** Runs `body` in a process that is killed right before or right after its next save. */
async function killed(root: string, when: "before" | "after", sec: number, body: string) {
  const code = `
    const { fileStore, nodeIds } = await import(${url("node-ports.ts")});
    const { fakeHost } = await import(${url("fake-host.ts")});
    const { optionsFixture } = await import(${url("fixtures.ts")});
    const { dispatchReady } = await import(${url("dispatch.ts")});
    const { authorizeEffect } = await import(${url("effect.ts")});
    const file = fileStore(${JSON.stringify(root)});
    const die = () => { process.kill(process.pid, "SIGKILL"); return new Promise(() => {}); };
    const store = {
      load: () => file.load(),
      async save(state, expected) {
        if (${JSON.stringify(when)} === "before") return die();
        await file.save(state, expected);
        return die();
      },
    };
    const ports = { ...fakeHost({ now: ${JSON.stringify(at(sec))} }), ids: nodeIds(), store };
    const policy = ${JSON.stringify(policy)};
    const plain = optionsFixture();
    const granted = optionsFixture({
      policy, startGrant: () => ({ action: "run.start", resource: "r" }),
    });
    const setTimer = setTimeout(() => {}, 60000);
    ${body}
    console.log("not killed");`;
  const signal = await new Promise((resolve) => {
    execFile(
      process.execPath,
      ["--import", "tsx", "--input-type=module", "-e", code],
      { cwd: path.join(here, "..", "..") },
      (error, stdout, stderr) => resolve(error?.signal ?? `${stdout}${stderr}`),
    );
  });
  assert.equal(signal, "SIGKILL");
}
async function onFile(state: State): Promise<{ root: string; store: StateStorePort }> {
  const root = await mkdtemp(path.join(tmpdir(), "exwf-dispatch-"));
  await saveState(root, state as WorkflowState);
  return { root, store: fileStore(root) };
}
const fresh = (store: StateStorePort, h: FakeHost): HostPorts => ({
  ...on(store, h),
  ids: nodeIds(),
});

test("X1, X4: killed around the launch: never started by the next runner, planned again when sealed", async () => {
  const { root, store } = await onFile(board());
  const launch = `await dispatchReady(ports, plain, "h-0");`;
  await killed(root, "before", 1, launch);
  assert.deepEqual(await lives(store), []);
  await killed(root, "after", 1, launch);
  assert.deepEqual([await lives(store), await held(store)], [["running"], 1]);
  const h = host(2);
  assert.deepEqual(value(await dispatchReady(fresh(store, h), roomy(plain), "h-1")).orders, []);
  assert.equal(startCalls(h), 0);
  await seal(store, 3);
  await dispatchReady(fresh(store, h), plain, "h-1");
  assert.deepEqual([startCalls(h), await held(store)], [1, 1]);
});

test("X2: killed while queued, and around the launch that uses the grant", async () => {
  const { root, store } = await onFile(board());
  await killed(root, "after", 1, `await dispatchReady(ports, granted, "h-0");`);
  assert.deepEqual([await lives(store), await grants(store)], [["issued"], ["requested"]]);
  await approve(store, granted, 2);
  const launch = `await dispatchReady(ports, granted, "h-0");`;
  await killed(root, "before", 3, launch);
  assert.deepEqual([await lives(store), await grants(store)], [["issued"], ["issued"]]);
  await killed(root, "after", 3, launch);
  assert.deepEqual([await lives(store), await grants(store)], [["running"], ["consumed"]]);
  const h = host(4);
  await dispatchReady(fresh(store, h), roomy(granted), "h-1");
  assert.equal(startCalls(h), 0);
  // its grant is spent: the replacement asks again
  await seal(store, 5);
  const plan = value(await dispatchReady(fresh(store, h), granted, "h-1"));
  assert.deepEqual([plan.asked.length, startCalls(h)], [1, 0]);
  assert.deepEqual(await grants(store), ["consumed", "requested"]);
});

test("X30: killed around the write of an effect: permitted once, or never again", async () => {
  const { root, store } = await onFile(board());
  const h = host(1);
  await dispatchReady(fresh(store, h), plain, "h-1");
  const [a] = await attemptsIn(store);
  const { attemptId } = a!.ref;
  const options = optionsFixture({ policy });
  const ask = { attemptId, action: "run.start", resource: "r", by: "host" };
  const { grantId } = value(await requestEffect(fresh(store, h), options, ask));
  await approve(store, options, 2);
  const { ref, actor, inputDigest, profileRevision, lease } = a!;
  const request = {
    grantId,
    request: {
      action: "run.start",
      resource: "r",
      actor,
      attempt: ref,
      inputDigest,
      profileRevision,
    },
    effectKey: "k",
    fence: lease!.token,
  };
  const use = `await authorizeEffect(ports, optionsFixture({ policy }), ${JSON.stringify(request)});`;
  await killed(root, "before", 3, use);
  assert.deepEqual(
    [(await attemptsIn(store))[0]!.effects, await grants(store)],
    [undefined, ["issued"]],
  );
  await killed(root, "after", 3, use);
  assert.deepEqual(await grants(store), ["consumed"]);
  h.clock.advance(3000);
  const again = await authorizeEffect(fresh(store, h), options, request);
  assert.deepEqual(again.ok ? ["ok"] : again.refusals.map((r) => r.code), ["effect-replayed"]);
});
