// The permit of a privileged effect (C3-spec section 3, step E, and section 6; cases X29, X30; N28 and
// N67 of C5): one state write decides, on the store in memory and on the file.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { saveState } from "../adapters/file.ts";
import type { AuthorizationRequest, Checked } from "../common/adlc/types.ts";
import { addItem, editItem } from "../core/items/record.ts";
import { init } from "../core/methodology.ts";
import type { Methodology, WorkflowState } from "../core/types.ts";
import { AUTHORIZATION_KEY, authorizationsOf } from "../interface/authorization-current.ts";
import { issueAuthorization, revokeAuthorization } from "../interface/authorization.ts";
import { kanban } from "../methodologies/kanban/index.ts";
import { currentOf, setupOf, workersOfItem } from "./current.ts";
import { decideEffect } from "./effect-rules.ts";
import { authorizeEffect, requestEffect, type EffectRequest } from "./effect.ts";
import { fakeHost, memoryStore } from "./fake-host.ts";
import { at, optionsFixture } from "./fixtures.ts";
import { askGrant, closeStale } from "./grants.ts";
import { planLaunch } from "./launch.ts";
import { fileStore, nodeDigest } from "./node-ports.ts";
import type { IntegratedOptions } from "./options.ts";
import type { HostPorts, StateStorePort } from "./ports.ts";
import {
  readRecord,
  writeRecord,
  type Answer,
  type Attempt,
  type IntegratedRecord,
} from "./record.ts";
import { updateState } from "./update.ts";

type State = WorkflowState<string>;
const { sha256 } = nodeDigest();
const SRM = "service-request-manager";
const push = { action: "git.push", resource: "git:o/r#main" };
const optionsFor = (use: "once" | "attempt" = "once"): IntegratedOptions =>
  optionsFixture({
    policy: { actions: { "git.push": { issuer: "human", use, maxTtlMs: 3_600_000 } } },
  });
const options = optionsFor();

const ok = <T>(r: Checked<T>): T => {
  if (!r.ok) throw new Error(JSON.stringify(r.rejections));
  return r.value;
};
const value = <T>(r: Answer<T>): T => {
  if (!r.ok) throw new Error(JSON.stringify(r.refusals));
  return r.value;
};
const codes = (r: Answer<unknown>) =>
  r.ok ? ["ok"] : r.refusals.map((x) => `${x.code} ${x.path}`);
const recordIn = (state: State): IntegratedRecord => value(readRecord(state))!;
const attemptIn = (state: State): Attempt => Object.values(recordIn(state).attempts)[0]!;
const grants = (state: State) => ok(authorizationsOf(state)).map((r) => r.status);
const denials = (state: State) =>
  state.events
    .filter((e) => e.type === "authorization.denied")
    .map((e) => (e.payload as { codes: string[] }).codes.join());
const loaded = async (store: StateStorePort) => (await store.load()).state;

/** T-1 with a running attempt. */
async function running(): Promise<State> {
  const m = kanban() as unknown as Methodology<unknown, string>;
  let s = init({ methodology: m, config: {}, now: at(0) }).state;
  s = addItem(s, { id: "T-1", title: "one", acceptance: ["A"] }, SRM, at(0));
  s = m.ceremonies["replenishment"]!(s, { by: SRM, now: at(0), items: ["T-1"] }).state;
  let n = 0;
  const { state } = planLaunch(s, {
    options,
    facts: await fakeHost().facts(),
    holder: "h-1",
    places: 1,
    capacity: 1,
    now: at(1),
    newId: (kind) => `${kind}-${++n}`,
    sha256,
  });
  return state!;
}
const portsOn = (store: StateStorePort, sec = 5): HostPorts => ({
  ...fakeHost({ now: at(sec) }),
  store,
});
const askFor = (state: State, over: object = {}) => ({
  attemptId: attemptIn(state).ref.attemptId,
  ...push,
  by: "host",
  ...over,
});
function approve(state: State, sec: number, o = options): State {
  const attempt = attemptIn(state);
  const setup = setupOf(o, at(sec));
  const grant = ok(authorizationsOf(state)).at(-1)!;
  const input = {
    grantId: grant.grantId,
    decision: "approve" as const,
    by: "human",
    note: "",
    expiresAt: at(sec + 900),
    workers: workersOfItem(recordIn(state), "T-1"),
  };
  return ok(
    issueAuthorization(state, setup, input, ok(currentOf(state, setup, attempt, at(sec), sha256))),
  );
}
/** The same with an effect grant that a person approved. */
async function approved(o = options): Promise<{ state: State; request: EffectRequest }> {
  const store = memoryStore(await running());
  const { grantId } = value(await requestEffect(portsOn(store, 2), o, askFor(await loaded(store))));
  const state = approve(await loaded(store), 3, o);
  const { ref, actor, inputDigest, profileRevision, lease } = attemptIn(state);
  const request: AuthorizationRequest = {
    ...push,
    actor,
    attempt: ref,
    inputDigest,
    profileRevision,
  };
  return { state, request: { grantId, request, effectKey: "push-1", fence: lease!.token } };
}
const HOST = await fakeHost().facts();
const decideAt = (state: State, request: EffectRequest, sec = 5, o = options, facts = HOST) =>
  decideEffect(state, request, { options: o, now: at(sec), sha256, facts });

test("one permit: the grant is consumed and the key stored in one write", async () => {
  const { state, request } = await approved();
  const store = memoryStore(state);
  const permit = value(await authorizeEffect(portsOn(store), options, request));
  assert.deepEqual(permit, {
    grantId: request.grantId,
    effectKey: "push-1",
    expiresAt: at(903),
    lane: "enforced",
  });
  assert.equal(store.writes, 1);
  const after = await loaded(store);
  assert.deepEqual(attemptIn(after).effects, { "push-1": { grantId: request.grantId, at: at(5) } });
  assert.deepEqual(grants(after), ["consumed"]);
});

test("X30: the same key again is a replay, also for a grant of many uses; a new key is not", async () => {
  const many = optionsFor("attempt");
  const { state, request } = await approved(many);
  const first = decideAt(state, request, 5, many);
  const again = decideAt(first.state!, request, 6, many);
  assert.deepEqual(codes(again.answer), ["effect-replayed /effectKey"]);
  assert.deepEqual(denials(again.state!), ["effect-replayed"]);
  const other = decideAt(first.state!, { ...request, effectKey: "push-2" }, 6, many);
  assert.ok(other.answer.ok);
  assert.deepEqual(Object.keys(attemptIn(other.state!).effects!), ["push-1", "push-2"]);
  // a key that every object has is a key like any other
  assert.ok(decideAt(state, { ...request, effectKey: "toString" }, 5, many).answer.ok);
});

/** The first save of each waits until both have loaded; `first` then saves first. */
function meet(first: StateStorePort, second: StateStorePort): [StateStorePort, StateStorePort] {
  let loads = 0;
  let open = () => {};
  const both = new Promise<void>((resolve) => (open = resolve));
  let go = () => {};
  const saved = new Promise<void>((resolve) => (go = resolve));
  const side = (store: StateStorePort, wait: Promise<void>, done: () => void): StateStorePort => {
    let mine = 0;
    return {
      async load() {
        const found = await store.load();
        if (mine++ === 0 && ++loads === 2) open();
        return found;
      },
      async save(state, expected) {
        await both;
        await wait;
        try {
          return await store.save(state, expected);
        } finally {
          done();
        }
      },
    };
  };
  return [side(first, both, go), side(second, saved, () => {})];
}
const stores: Record<string, (s: State) => Promise<[StateStorePort, StateStorePort]>> = {
  async memory(state) {
    const store = memoryStore(state);
    return [store, store];
  },
  async file(state) {
    const root = await mkdtemp(path.join(tmpdir(), "exwf-effect-"));
    await saveState(root, state as WorkflowState);
    return [fileStore(root), fileStore(root)];
  },
};

for (const [kind, open] of Object.entries(stores)) {
  test(`X30, N28: ${kind}: two uses from one loaded state give one permit`, async () => {
    const { state, request } = await approved();
    const [a, b] = meet(...(await open(state)));
    const answers = await Promise.all([
      authorizeEffect(portsOn(a), options, request),
      authorizeEffect(portsOn(b), options, { ...request, effectKey: "push-2" }),
    ]);
    assert.deepEqual(answers.map(codes), [["ok"], ["grant-denied /status"]]);
    const after = await loaded(a);
    assert.deepEqual(Object.keys(attemptIn(after).effects!), ["push-1"]);
    assert.equal(ok(authorizationsOf(after))[0]!.uses, 1);
  });

  test(`X29, N67: ${kind}: revoke or edit against the effect, in both orders`, async () => {
    const { state, request } = await approved();
    const { grantId } = request;
    const revoke = (store: StateStorePort) =>
      updateState(store, (s) => {
        const r = revokeAuthorization(s, { grantId, by: "human", reason: "stop" }, at(5));
        return r.ok
          ? { state: r.value.state, answer: { ok: true, value: r.value.started } }
          : { answer: { ok: false, refusals: r.rejections } };
      });
    const edit = (store: StateStorePort) =>
      updateState(store, (s) => ({
        state: editItem(s, "T-1", { acceptance: ["B"] }, SRM, at(5)),
        answer: { ok: true, value: false },
      }));
    for (const [change, code] of [
      [revoke, "grant-denied /status"],
      [edit, "grant-denied /inputDigest"],
    ] as const) {
      const [first, second] = meet(...(await open(state)));
      const [, refusedEffect] = await Promise.all([
        change(first),
        authorizeEffect(portsOn(second), options, request),
      ]);
      assert.equal(codes(refusedEffect)[0], code);
      const none = await loaded(first);
      assert.deepEqual([attemptIn(none).effects, denials(none).length], [undefined, 1]);

      const [effect, later] = meet(...(await open(state)));
      const [permit, changed] = await Promise.all([
        authorizeEffect(portsOn(effect), options, request),
        change(later),
      ]);
      // the effect may have started: the revoke says so
      assert.deepEqual([codes(permit), value(changed)], [["ok"], change === revoke]);
      assert.deepEqual(Object.keys(attemptIn(await loaded(effect)).effects!), ["push-1"]);
    }
  });
}

test("a save that fails before it wrote permits once; after it wrote, never", async () => {
  const { state, request } = await approved();
  const before = memoryStore(state);
  before.failNext("before");
  assert.ok((await authorizeEffect(portsOn(before), options, request)).ok);
  assert.equal(before.writes, 1);
  const after = memoryStore(state);
  after.failNext("after");
  assert.deepEqual(codes(await authorizeEffect(portsOn(after), options, request)), [
    "effect-replayed /effectKey",
  ]);
  assert.deepEqual(grants(await loaded(after)), ["consumed"]);
  // a state that cannot be read gives no permit
  const locked = { ...after, load: () => Promise.reject(new Error("locked")) };
  await assert.rejects(authorizeEffect(portsOn(locked), options, request), /locked/);
});

/** The state with its attempt changed. */
const withAttempt = (state: State, over: Partial<Attempt>): State => {
  const record = recordIn(state);
  const attempt = { ...attemptIn(state), ...over };
  return writeRecord(state, { ...record, attempts: { [attempt.ref.attemptId]: attempt } });
};

test("the order of the checks: state, fence, cancel, key, grant", async () => {
  const { state, request } = await approved();
  const old = decideAt(state, { ...request, fence: request.fence - 1 });
  // just after a takeover the host may not know the new fence: nothing is written, and it may ask again
  assert.deepEqual([codes(old.answer), old.state], [["stale-lease /fence"], undefined]);
  const stopping = withAttempt(state, { cancel: { by: "human", reason: "stop", at: at(4) } });
  const cancelled = decideAt(stopping, request);
  assert.deepEqual(codes(cancelled.answer), ["grant-denied /attempt/cancel"]);
  assert.deepEqual(
    [grants(cancelled.state!), denials(cancelled.state!)],
    [["issued"], ["grant-denied"]],
  );
  const record = recordIn(state);
  const key = Object.keys(record.ledger.lines)[0]!;
  const { lease: _lease, ...rest } = attemptIn(state);
  const ended = writeRecord(state, {
    ...record,
    attempts: {
      [rest.ref.attemptId]: { ...rest, state: "crashed", outcome: "never-started", sealed: true },
    },
    ledger: { lines: { [key]: { ...record.ledger.lines[key]!, status: "released" } } },
  });
  assert.deepEqual(codes(decideAt(ended, request).answer), ["grant-denied /attempt/state"]);
  assert.deepEqual(codes(decideAt(state, request, 903).answer), ["grant-denied /expiresAt"]);
});

test("junk in each field is a refusal, never a throw, and permits nothing", async () => {
  const { state, request } = await approved();
  const junk: unknown[] = [
    undefined,
    null,
    0,
    -1,
    NaN,
    "",
    "x",
    "__proto__",
    [],
    {},
    () => 1,
    10n,
    Symbol("s"),
  ];
  const thrower = {
    get x(): never {
      throw new Error("no");
    },
  };
  const with1 = (over: object) => ({ ...request, request: { ...request.request, ...over } });
  const cases: unknown[] = [...junk, thrower];
  for (const j of [...junk, thrower]) {
    for (const key of ["grantId", "request", "fence"]) cases.push({ ...request, [key]: j });
    if (j !== "x") cases.push({ ...request, effectKey: j });
    for (const key of Object.keys(request.request)) cases.push(with1({ [key]: j }));
    for (const key of Object.keys(request.request.attempt))
      cases.push(with1({ attempt: { ...request.request.attempt, [key]: j } }));
  }
  cases.push(
    { ...request, effectKey: "k".repeat(513) },
    { ...request, fence: String(request.fence) },
  );
  for (const [i, given] of cases.entries()) {
    const d = decideAt(state, given as EffectRequest);
    assert.equal(d.answer.ok, false, `case ${i}`);
    if (d.state)
      assert.deepEqual([grants(d.state), attemptIn(d.state).effects], [["issued"], undefined]);
  }
  assert.ok(decideAt(state, { ...request, effectKey: "k".repeat(512) }).answer.ok);
  for (const [over, expected] of [
    [{ grantId: 1 }, "/grantId"],
    [{ grantId: "" }, "/grantId"],
    [{ fence: 0.5 }, "/fence"],
    [{ fence: "1" }, "/fence"],
  ] as const) {
    const d = decideAt(state, { ...request, ...over } as unknown as EffectRequest);
    assert.deepEqual([codes(d.answer), d.state], [[`invalid-shape ${expected}`], undefined]);
  }
});

test("without a valid record there is no permit and no request", async () => {
  const { state, request } = await approved();
  const states: Array<[State, string]> = [
    [{ ...state, ext: {} }, "unknown-attempt"],
    [{ ...state, ext: { ...state.ext, integrated: { v: 2 } } }, "invalid-record"],
  ];
  for (const [s, code] of states) {
    const d = decideAt(s, request);
    assert.deepEqual([codes(d.answer)[0]!.split(" ")[0], d.state], [code, undefined]);
    const asked = await requestEffect(portsOn(memoryStore(s)), options, askFor(state));
    assert.equal(codes(asked)[0]!.split(" ")[0], code);
  }
  const noTexts = { ...options, facts: () => null as never };
  assert.match(codes(decideAt(state, request, 5, noTexts).answer)[0]!, /^invalid-shape /);
});

test("closeStale leaves the grants of an item without a stored attempt alone", async () => {
  const { state } = await approved();
  const lone = { ...state, ext: { ...state.ext } };
  delete (lone.ext as Record<string, unknown>).integrated;
  const setup = setupOf(options, at(5));
  assert.equal(closeStale(lone, setup, "T-1", { now: at(5), sha256 }), lone);
});

test("requestEffect asks once: the same again names the open or approved grant", async () => {
  const store = memoryStore(await running());
  const ask = askFor(await loaded(store));
  const first = value(await requestEffect(portsOn(store, 2), options, ask));
  assert.deepEqual(
    (await loaded(store)).pending.map((p) => p.id),
    [first.pending],
  );
  assert.equal((await loaded(store)).items["T-1"]!.status, "in_progress");
  assert.deepEqual(value(await requestEffect(portsOn(store, 3), options, ask)), first);
  assert.equal(store.writes, 1);
  const issued = memoryStore(approve(await loaded(store), 3));
  assert.deepEqual(value(await requestEffect(portsOn(issued, 4), options, ask)), first);
  // another resource or action is another question
  for (const over of [{ resource: "git:o/r#dev" }, { action: "git.tag" }]) {
    const other = value(await requestEffect(portsOn(store, 4), options, { ...ask, ...over }));
    assert.notEqual(other.grantId, first.grantId);
  }
  assert.equal((await loaded(store)).pending.length, 3);
});

test("a request whose question was closed by a plain hand, or whose grant is spent, is asked anew", async () => {
  const store = memoryStore(await running());
  const ask = askFor(await loaded(store));
  const first = value(await requestEffect(portsOn(store, 2), options, ask));
  const gone = memoryStore({ ...(await loaded(store)), pending: [] });
  assert.notEqual(
    value(await requestEffect(portsOn(gone, 3), options, ask)).grantId,
    first.grantId,
  );
  const { state, request } = await approved();
  const used = memoryStore(decideAt(state, request).state!);
  const again = value(await requestEffect(portsOn(used, 6), options, ask));
  assert.notEqual(again.grantId, request.grantId);
  assert.deepEqual(grants(await loaded(used)), ["consumed", "requested"]);
});

test("a save that throws after it wrote leaves one request and one question", async () => {
  const store = memoryStore(await running());
  store.failNext("after");
  value(await requestEffect(portsOn(store, 2), options, askFor(await loaded(store))));
  const after = await loaded(store);
  assert.deepEqual([grants(after), after.pending.length], [["requested"], 1]);
});

test("a used grant that is stale stops the run instead of being asked again, in one write", async () => {
  const many = optionsFor("attempt");
  const { state, request } = await approved(many);
  const used = decideAt(state, request, 5, many).state!;
  const store = memoryStore(editItem(used, "T-1", { acceptance: ["B"] }, SRM, at(6)));
  const answer = await requestEffect(portsOn(store, 7), many, askFor(state));
  assert.deepEqual(codes(answer), ["grant-denied /attempt/cancel"]);
  assert.equal(store.writes, 1);
  const after = await loaded(store);
  assert.deepEqual([grants(after), attemptIn(after).cancel!.by], [["superseded"], "system"]);
  // an unused one that is stale stops nothing, and is over
  const fresh = memoryStore(editItem(state, "T-1", { acceptance: ["B"] }, SRM, at(6)));
  const late = await requestEffect(portsOn(fresh, 7), many, askFor(state));
  assert.deepEqual(codes(late), ["grant-denied /attempt/inputDigest"]);
  const asked = await loaded(fresh);
  assert.deepEqual([grants(asked), attemptIn(asked).cancel], [["superseded"], undefined]);
});

test("X81: a run that began on another text gets no effect: not a new one, and not one approved before", async () => {
  const before = await running();
  const ask = askFor(before);
  const { state, request } = await approved();
  const edited = (s: State) => editItem(s, "T-1", { acceptance: ["B"] }, SRM, at(6));
  // approved for the text of the run: over with the edit (C5 D11)
  const used = await authorizeEffect(portsOn(memoryStore(edited(state)), 7), options, request);
  assert.ok(codes(used)[0]!.startsWith("grant-denied "), JSON.stringify(used));
  const store = memoryStore(edited(before));
  const said = await requestEffect(portsOn(store, 7), options, ask);
  assert.deepEqual(codes(said), ["grant-denied /attempt/inputDigest"]);
  assert.ok(
    !said.ok &&
      /has to end; the next run begins on the present text/.test(said.refusals[0]!.message),
  );
  assert.equal(store.writes, 0);
  // the same for the profile it began under
  const other = withAttempt(before, { profileRevision: `sha256:${"0".repeat(64)}` });
  assert.deepEqual(codes(await requestEffect(portsOn(memoryStore(other), 7), options, ask)), [
    "grant-denied /attempt/profileRevision",
  ]);
  // what leads out beside the end of the run: the text it began on
  const { acceptance } = before.items["T-1"]!;
  const back = memoryStore(editItem(edited(before), "T-1", { acceptance }, SRM, at(7)));
  assert.deepEqual(codes(await requestEffect(portsOn(back, 8), options, ask)), ["ok"]);
});

test("X81: a start grant is asked for on the present text, whatever text the queued attempt had", async () => {
  const state = await running();
  const { startedAt: _s, deadlineAt: _d, tableId: _t, lease: _l, ...rest } = attemptIn(state);
  const queued = { ...rest, state: "issued" as const, inputDigest: `sha256:${"0".repeat(64)}` };
  const attempts = { [queued.ref.attemptId]: queued };
  const waiting = writeRecord(state, { ...recordIn(state), attempts });
  const { action, resource } = askFor(state);
  const clocked = { now: at(7), sha256 };
  const asked = askGrant(
    waiting,
    setupOf(options, at(7)),
    queued,
    { action, resource, by: "system" },
    clocked,
  );
  assert.ok(asked.ok, JSON.stringify(asked));
});

test("a cancel that a person asked for is kept when a used grant goes stale", async () => {
  const many = optionsFor("attempt");
  const { state, request } = await approved(many);
  const cancel = { by: "human", reason: "stop", at: at(5) };
  const used = withAttempt(decideAt(state, request, 5, many).state!, { cancel });
  const store = memoryStore(editItem(used, "T-1", { acceptance: ["B"] }, SRM, at(6)));
  await requestEffect(portsOn(store, 7), many, askFor(state));
  assert.deepEqual(attemptIn(await loaded(store)).cancel, cancel);
});

test("requestEffect refuses what is not a running work attempt, and junk", async () => {
  const state = await running();
  const asked = async (s: State, ask: unknown) =>
    codes(await requestEffect(portsOn(memoryStore(s), 2), options, ask as never))[0];
  const ask = askFor(state);
  assert.equal(
    await asked(withAttempt(state, { purpose: "verify" }), ask),
    "grant-denied /attempt/purpose",
  );
  const { startedAt: _s, deadlineAt: _d, tableId: _t, lease: _l, ...queued } = attemptIn(state);
  const record = recordIn(state);
  const waiting = writeRecord(state, {
    ...record,
    attempts: { [queued.ref.attemptId]: { ...queued, state: "issued" } },
  });
  assert.equal(await asked(waiting, ask), "grant-denied /attempt/state");
  for (const junk of [undefined, null, 1, "x", [], {}, { ...ask, attemptId: 1 }, () => 1])
    assert.equal(await asked(state, junk), "unknown-attempt /attemptId");
  for (const key of ["action", "resource", "by"])
    for (const junk of [undefined, null, 1, "", {}])
      assert.match((await asked(state, { ...ask, [key]: junk }))!, /^invalid-shape /);
  const book = { ...state, ext: { ...state.ext, [AUTHORIZATION_KEY]: { version: 9 } } };
  assert.equal(await asked(book, ask), "invalid-shape /book/version");
  const noTexts = { ...options, facts: () => null as never };
  const refused = await requestEffect(portsOn(memoryStore(state), 2), noTexts, ask);
  assert.match(codes(refused)[0]!, /^invalid-shape /);
});

test("X62: a used grant that only ran out stops nothing; it is closed and gives no permit any more", async () => {
  const many = optionsFor("attempt");
  const { state, request } = await approved(many);
  const used = decideAt(state, request, 5, many).state!;
  const late = decideAt(used, { ...request, effectKey: "push-2" }, 903, many);
  assert.deepEqual(codes(late.answer), ["grant-denied /expiresAt"]);
  const store = memoryStore(used);
  const again = value(await requestEffect(portsOn(store, 903), many, askFor(state)));
  assert.notEqual(again.grantId, request.grantId);
  const after = await loaded(store);
  assert.deepEqual(
    [grants(after), attemptIn(after).cancel],
    [["superseded", "requested"], undefined],
  );
  const closed = decideAt(after, { ...request, effectKey: "push-2" }, 904, many);
  assert.deepEqual(codes(closed.answer), ["grant-denied /status"]);
  // one that has run out and is for another text too is a revoke that came late
  const both = memoryStore(editItem(used, "T-1", { acceptance: ["B"] }, SRM, at(6)));
  await requestEffect(portsOn(both, 903), many, askFor(state));
  assert.equal(attemptIn(await loaded(both)).cancel!.by, "system");
});

test("X63: no permit and no question on a host, or in a lane, that does not enforce grants", async () => {
  const { state, request } = await approved();
  const advisory = withAttempt(state, { lane: "advisory" });
  for (const [s, kind, path] of [
    [state, "advisory", "/facts/grants"],
    [state, "unsupported", "/facts/grants"],
    [advisory, "enforced", "/attempt/lane"],
  ] as const) {
    const facts = { ...HOST, grants: kind };
    const wanted = [`unsupported-host ${path}`];
    const made = decideAt(s, request, 5, options, facts);
    assert.deepEqual(codes(made.answer), wanted);
    // a denied use is noted, and the grant is not spent
    assert.deepEqual(
      [grants(made.state!), made.state!.events.length],
      [["issued"], s.events.length + 1],
    );
    const store = memoryStore(s);
    const ports = { ...portsOn(store, 5), facts: async () => facts };
    const ask = { ...askFor(s), resource: "git:o/r#other" };
    assert.deepEqual(codes(await requestEffect(ports, options, ask)), wanted);
    assert.equal(store.writes, 0);
    // the operator said that it may, and everybody is told what the word is worth
    const may = { ...options, advisory: true };
    const permit = decideAt(s, request, 5, may, facts).answer;
    assert.equal(value(permit).lane, "advisory");
    assert.equal(value(await requestEffect(ports, may, ask)).lane, "advisory");
  }
  const may = decideAt(state, request, 5, { ...options, advisory: true });
  assert.equal(value(may.answer).lane, "enforced");
});

test("X63: a host that gives no facts, or hangs, gets no permit and no question", async () => {
  const { state, request } = await approved();
  for (const facts of [
    () => Promise.reject(new Error("down")),
    () => new Promise<never>(() => {}),
    async () => undefined as never,
  ]) {
    const store = memoryStore(state);
    const h = fakeHost({ now: at(5) });
    const ports = { ...h, store, facts };
    for (const call of [
      () => requestEffect(ports, options, { ...askFor(state), resource: "git:o/r#other" }),
      () => authorizeEffect(ports, options, request),
    ]) {
      const asked = call();
      for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
      h.clock.advance(40_000);
      assert.match(codes(await asked)[0]!, /^unsupported-host \/facts/);
    }
    assert.deepEqual(grants(await loaded(store)), ["issued"]);
  }
});
