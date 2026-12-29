// The word that a run has to stop, or that a permission is taken back (C3-spec section 7; case X33).
import { test } from "node:test";
import assert from "node:assert/strict";
import { addItem, editItem } from "../core/items/record.ts";
import { init } from "../core/methodology.ts";
import type { Methodology, WorkflowState } from "../core/types.ts";
import { authorizationsOf } from "../interface/authorization-current.ts";
import { kanban } from "../methodologies/kanban/index.ts";
import { heldTokens } from "./admission.ts";
import { answerPending } from "./answer.ts";
import { requestCancel } from "./cancel-rules.ts";
import { cancelAttempt, revokeGrant } from "./cancel.ts";
import { dispatchReady } from "./dispatch.ts";
import { authorizeEffect, requestEffect } from "./effect.ts";
import { fakeHost, memoryStore, type FakeHost, type MemoryStore } from "./fake-host.ts";
import { at, optionsFixture } from "./fixtures.ts";
import type { IntegratedOptions } from "./options.ts";
import type { HostPorts } from "./ports.ts";
import { readRecord, type Answer, type Attempt } from "./record.ts";
import { endUnstarted } from "./unstarted.ts";

type State = WorkflowState<string>;
const SRM = "service-request-manager";
const rule = { issuer: "human" as const, use: "once" as const, maxTtlMs: 3_600_000 };
const policy = { actions: { "run.start": rule, "git.push": rule } };
const plain = optionsFixture({ policy });
const granted = optionsFixture({
  policy,
  startGrant: () => ({ action: "run.start", resource: "repo:o/r" }),
});
const ask = { by: "human", reason: "wrong way" };

const value = <T>(r: Answer<T>): T => {
  if (!r.ok) throw new Error(JSON.stringify(r.refusals));
  return r.value;
};
const codes = (r: Answer<unknown>) =>
  r.ok ? ["ok"] : r.refusals.map((x) => `${x.code} ${x.path}`);
const attempts = (s: State): Attempt[] => Object.values(value(readRecord(s))!.attempts);
const grants = (s: State) => {
  const book = authorizationsOf(s);
  return book.ok ? book.value : [];
};

interface Bench {
  h: FakeHost;
  store: MemoryStore;
  ports: HostPorts;
  options: IntegratedOptions;
}
const load = async ({ store }: Pick<Bench, "store">) => (await store.load()).state;
const cancels = (b: Bench) => b.h.calls.filter((c) => c.method === "cancel");

/** T-1 is dispatched: it runs, or it waits for the grant of its start. */
async function dispatched(options = plain): Promise<Bench & { id: string }> {
  const m = kanban() as unknown as Methodology<unknown, string>;
  let s = init({ methodology: m, config: {}, now: at(0) }).state;
  s = addItem(s, { id: "T-1", title: "one", acceptance: ["A"] }, SRM, at(0));
  s = m.ceremonies["replenishment"]!(s, { by: SRM, now: at(0), items: ["T-1"] }).state;
  const store = memoryStore(s);
  const h = fakeHost({ now: at(1) });
  const b = { h, store, ports: { ...h, store }, options };
  value(await dispatchReady(b.ports, options, "h-1"));
  h.clock.advance(1000);
  return { ...b, id: attempts(await load(b))[0]!.ref.attemptId };
}
async function approve(b: Bench): Promise<string> {
  const [question] = (await load(b)).pending;
  const word = { pendingId: question!.id, decision: "approve" as const, by: "human", note: "" };
  value(await answerPending(b.ports, b.options, { ...word, expiresAt: at(900) }));
  return grants(await load(b)).at(-1)!.grantId;
}
/** T-1 runs, and has the permission for one effect. */
async function withEffect() {
  const b = await dispatched();
  const effect = { attemptId: b.id, action: "git.push", resource: "git:o/r#main" };
  value(await requestEffect(b.ports, plain, { ...effect, by: "host" }));
  return { b, grantId: await approve(b), effect };
}

test("a running attempt keeps the request, and its host is told with the fence of its lease", async () => {
  const b = await dispatched();
  const answer = value(await cancelAttempt(b.ports, b.options, b.id, ask));
  const s = await load(b);
  const [a] = attempts(s);
  assert.deepEqual([a!.state, a!.cancel], ["running", { ...ask, at: at(2) }]);
  assert.deepEqual(answer, a);
  assert.deepEqual(cancels(b), [{ method: "cancel", attemptId: b.id, fence: a!.lease!.token }]);
  // its item and its reservation are as they were
  assert.equal(s.items["T-1"]!.status, "in_progress");
  assert.ok(heldTokens(value(readRecord(s))!) > 0);
});

test("the same request again writes nothing, keeps the first word, and tells the host again", async () => {
  const b = await dispatched();
  value(await cancelAttempt(b.ports, b.options, b.id, ask));
  const { writes } = b.store;
  const again = value(await cancelAttempt(b.ports, b.options, b.id, { ...ask, reason: "other" }));
  assert.deepEqual(
    [again.cancel!.reason, b.store.writes, cancels(b).length],
    [ask.reason, writes, 2],
  );
});

test("X33: it is saved before the host is told; a host that is deaf or hangs does not undo it", async () => {
  const b = await dispatched();
  const order: string[] = [];
  const save: HostPorts["store"]["save"] = (s, r) => (order.push("save"), b.store.save(s, r));
  const cancel = () => (order.push("cancel"), new Promise<never>(() => {}));
  const ports = {
    ...b.ports,
    store: { load: b.store.load, save },
    runner: { ...b.ports.runner, cancel },
  };
  const told = cancelAttempt(ports, b.options, b.id, ask);
  while (order.length < 2) await new Promise((r) => setImmediate(r));
  assert.deepEqual(order, ["save", "cancel"]);
  // a third of the lease of 120 s
  b.h.clock.advance(40_000);
  assert.equal(value(await told).cancel!.by, "human");
  const c = await dispatched();
  c.h.failNext("cancel", "before");
  assert.ok((await cancelAttempt(c.ports, c.options, c.id, ask)).ok);
  assert.ok(attempts(await load(c))[0]!.cancel);
});

test("a queued attempt ends: its grant is closed, its item is in its queue, one question, no charge", async () => {
  const b = await dispatched(granted);
  const before = await load(b);
  value(await cancelAttempt(b.ports, b.options, b.id, ask));
  const s = await load(b);
  const [a] = attempts(s);
  assert.deepEqual([a!.state, a!.outcome], ["cancelled", "cancelled"]);
  assert.deepEqual(
    grants(s).map((g) => ["requested", "issued"].includes(g.status)),
    [false],
  );
  assert.equal(heldTokens(value(readRecord(s))!), 0);
  assert.equal(s.accounting.length, 0);
  assert.notEqual(s.items["T-1"]!.status, "in_progress");
  const open = s.pending.filter((p) => !before.pending.some((q) => q.id === p.id));
  assert.equal(open.length, 1);
  assert.equal(s.pending.length, 1);
  assert.match(open[0]!.question, /was cancelled before it started: wrong way/);
  assert.equal(cancels(b).length + b.h.starts.length, 0);
  // again, as after a save that threw although it wrote
  const { writes } = b.store;
  assert.equal(value(await cancelAttempt(b.ports, b.options, b.id, ask)).outcome, "cancelled");
  assert.equal(b.store.writes, writes);
});

test("a run that has ended wins over a cancel", async () => {
  const b = await dispatched(granted);
  const end = { outcome: "denied" as const, why: "was denied", ask: false };
  const { state } = endUnstarted(await load(b), b.id, undefined, end, at(4));
  assert.equal(attempts(state!)[0]!.outcome, "denied");
  const { state: next, answer } = requestCancel(state!, b.id, ask, at(5));
  assert.deepEqual([next, codes(answer)], [undefined, ["unsupported-transition /attemptId"]]);
});

const JUNK: Array<[string, unknown, string]> = [
  ["a blank reason", { by: "human", reason: "  " }, "invalid-shape /reason"],
  ["a reason that is too long", { by: "human", reason: "x".repeat(501) }, "invalid-shape /reason"],
  ["a reason that is no text", { by: "human", reason: 5 }, "invalid-shape /reason"],
  ["nothing at all", undefined, "invalid-shape /reason"],
  ["a role", { by: "worker", reason: "r" }, "actor-conflict /by"],
  ["nobody", { reason: "r" }, "invalid-shape /by"],
];
test("who is no person, or gives no reason, cancels and revokes nothing", async () => {
  const { b, grantId } = await withEffect();
  const { writes } = b.store;
  for (const [what, word, code] of [
    ...JUNK,
    ["the runtime", { by: "system", reason: "r" }, "actor-conflict /by"],
  ] as typeof JUNK) {
    for (const answer of [
      await cancelAttempt(b.ports, b.options, b.id, word as never),
      await revokeGrant(b.ports, b.options, grantId, word as never),
    ])
      assert.equal(codes(answer)[0], code, what);
  }
  assert.deepEqual([b.store.writes, cancels(b).length], [writes, 0]);
  const reason = "x".repeat(500);
  assert.ok((await cancelAttempt(b.ports, b.options, b.id, { by: "human", reason })).ok);
});

test("what nobody knows, a clock without an instant and a broken record are refused", async () => {
  const { b, grantId } = await withEffect();
  for (const id of ["ghost", "toString", 7 as never]) {
    const gone = await cancelAttempt(b.ports, b.options, id, ask);
    assert.deepEqual(codes(gone), ["unknown-attempt /attemptId"]);
    const none = await revokeGrant(b.ports, b.options, id, ask);
    assert.deepEqual(codes(none), ["grant-denied /grantId"]);
  }
  const ports = { ...b.ports, clock: { ...b.ports.clock, now: () => "yesterday" } };
  assert.deepEqual(codes(await cancelAttempt(ports, b.options, b.id, ask)), ["invalid-shape /now"]);
  assert.deepEqual(codes(await revokeGrant(ports, b.options, grantId, ask)), [
    "invalid-shape /now",
  ]);
  const s = await load(b);
  const broken = { ...s, ext: { ...s.ext, integrated: { v: 2 } } } as State;
  assert.match(codes(requestCancel(broken, b.id, ask, at(5)).answer)[0]!, /^invalid-record/);
  assert.deepEqual(codes(requestCancel({ ...s, ext: {} } as State, b.id, ask, at(5)).answer), [
    "unknown-attempt /attemptId",
  ]);
});

test("the runtime itself may ask for the end of a run", async () => {
  const b = await dispatched();
  const word = { by: "system", reason: "it ran past its deadline" };
  const { state, answer } = requestCancel(await load(b), b.id, word, at(5));
  assert.equal(value(answer).cancel!.by, "system");
  value(readRecord(state!));
});

test("revokeGrant: a grant that was not used is closed, and its run goes on", async () => {
  const { b, grantId, effect } = await withEffect();
  const { writes } = b.store;
  assert.deepEqual(value(await revokeGrant(b.ports, b.options, grantId, ask)), { started: false });
  assert.equal(b.store.writes, writes + 1);
  const s = await load(b);
  assert.deepEqual([grants(s)[0]!.status, attempts(s)[0]!.cancel], ["revoked", undefined]);
  assert.equal(cancels(b).length, 0);
  const late = await authorizeEffect(b.ports, b.options, {
    ...effect,
    grantId,
    fence: attempts(s)[0]!.lease!.token,
  } as never);
  assert.equal(late.ok, false);
  // again: the same answer, and nothing is written
  assert.deepEqual(value(await revokeGrant(b.ports, b.options, grantId, ask)), { started: false });
  assert.equal(b.store.writes, writes + 1);
});

test("revokeGrant of a permission that a person refused, or in a broken book, is refused", async () => {
  const b = await dispatched(granted);
  const [question] = (await load(b)).pending;
  const word = { pendingId: question!.id, decision: "reject" as const, by: "human", note: "no" };
  value(await answerPending(b.ports, b.options, word));
  const s = await load(b);
  const { writes } = b.store;
  const no = await revokeGrant(b.ports, b.options, grants(s)[0]!.grantId, ask);
  assert.deepEqual([no.ok, b.store.writes], [false, writes]);
  const ext = { ...s.ext, "adlc-authorization": { v: 9 } };
  const store = memoryStore({ ...s, ext } as State);
  const broken = await revokeGrant({ ...b.ports, store }, b.options, "g", ask);
  assert.deepEqual([broken.ok, store.writes], [false, 0]);
  assert.doesNotMatch(codes(broken)[0]!, /grant-denied/);
});

test("revokeGrant: a used grant: the cancel of its run is in the same write, and the host is told", async () => {
  const b = await dispatched(granted);
  const grantId = await approve(b);
  value(await dispatchReady(b.ports, b.options, "h-1"));
  assert.equal(b.h.starts.length, 1);
  const { writes } = b.store;
  assert.deepEqual(value(await revokeGrant(b.ports, b.options, grantId, ask)), { started: true });
  assert.equal(b.store.writes, writes + 1);
  const s = await load(b);
  const { cancel } = attempts(s)[0]!;
  assert.equal(cancel!.by, "human");
  assert.match(cancel!.reason, new RegExp(`grant ${grantId} was used and is revoked`));
  assert.ok(grants(s)[0]!.revokeAfterUse);
  assert.equal(cancels(b).length, 1);
  assert.deepEqual(value(await revokeGrant(b.ports, b.options, grantId, ask)), { started: true });
  assert.deepEqual([b.store.writes, cancels(b).length], [writes + 1, 2]);
});

test("revokeGrant of a used grant that ran out asks for the cancel of its run, as before", async () => {
  const rule = { issuer: "human" as const, use: "attempt" as const, maxTtlMs: 3_600_000 };
  const options = { ...granted, policy: { actions: { ...policy.actions, "run.start": rule } } };
  const b = await dispatched(options);
  const grantId = await approve(b);
  value(await dispatchReady(b.ports, options, "h-1"));
  b.h.clock.advance(1_000_000);
  // the next plan closes the grant, and stops nothing
  value(await dispatchReady(b.ports, options, "h-1"));
  const before = await load(b);
  assert.deepEqual(
    [grants(before)[0]!.status, attempts(before)[0]!.cancel],
    ["superseded", undefined],
  );
  const { writes } = b.store;
  assert.equal((await revokeGrant(b.ports, options, grantId, { ...ask, by: "worker" })).ok, false);
  const long = { ...ask, reason: "x".repeat(500) };
  assert.deepEqual(value(await revokeGrant(b.ports, options, grantId, long)), { started: true });
  const s = await load(b);
  const { cancel } = attempts(s)[0]!;
  assert.equal(cancel!.by, "human");
  assert.match(cancel!.reason, new RegExp(`^grant ${grantId} was used and is revoked: "x+"$`));
  assert.deepEqual([b.store.writes, cancels(b).length], [writes + 1, 1]);
  assert.deepEqual(grants(s), grants(before));
  // again: the first word stays, and the host is told again
  assert.deepEqual(value(await revokeGrant(b.ports, options, grantId, ask)), { started: true });
  assert.deepEqual([b.store.writes, cancels(b).length], [writes + 1, 2]);
});

test("revokeGrant of a grant that ran out without a use, or was closed for another reason, is refused", async () => {
  const { b, grantId } = await withEffect();
  b.h.clock.advance(1_000_000);
  const effect = { attemptId: b.id, action: "git.push", resource: "git:o/r#main", by: "host" };
  value(await requestEffect(b.ports, plain, effect));
  assert.equal(grants(await load(b))[0]!.status, "superseded");
  const refusal = ["unsupported-transition /status"];
  assert.deepEqual(codes(await revokeGrant(b.ports, b.options, grantId, ask)), refusal);
  assert.equal(attempts(await load(b))[0]!.cancel, undefined);
  // used, and closed because the approved text changed: the runtime has asked for the cancel already
  const rule = { issuer: "human" as const, use: "attempt" as const, maxTtlMs: 3_600_000 };
  const options = { ...granted, policy: { actions: { ...policy.actions, "run.start": rule } } };
  const c = await dispatched(options);
  const used = await approve(c);
  value(await dispatchReady(c.ports, options, "h-1"));
  const { state, revision } = await c.store.load();
  await c.store.save(editItem(state, "T-1", { acceptance: ["B"] }, SRM, at(10)), revision);
  value(await dispatchReady(c.ports, options, "h-1"));
  assert.equal(attempts(await load(c))[0]!.cancel!.by, "system");
  assert.deepEqual(codes(await revokeGrant(c.ports, options, used, ask)), refusal);
});

test("revokeGrant of a used grant keeps a cancel that was asked before", async () => {
  const b = await dispatched(granted);
  const grantId = await approve(b);
  value(await dispatchReady(b.ports, b.options, "h-1"));
  value(await cancelAttempt(b.ports, b.options, b.id, ask));
  value(await revokeGrant(b.ports, b.options, grantId, { ...ask, reason: "second" }));
  assert.equal(attempts(await load(b))[0]!.cancel!.reason, ask.reason);
});

test("an error of the store goes to the caller, and the host is told nothing", async () => {
  const b = await dispatched();
  const save = () => Promise.reject(new Error("no disk"));
  const ports = { ...b.ports, store: { load: b.store.load, save } };
  await assert.rejects(cancelAttempt(ports, b.options, b.id, ask), /no disk/);
  assert.equal(cancels(b).length, 0);
});

test("X85: an id in a list ends no attempt, before its start or after, and its question stays open", async () => {
  for (const options of [granted, plain]) {
    const b = await dispatched(options);
    const before = await load(b);
    for (const id of [[b.id], { toString: () => b.id }, 7, undefined, null]) {
      const answer = await cancelAttempt(b.ports, options, id as never, ask);
      assert.deepEqual(codes(answer), ["unknown-attempt /attemptId"]);
      const decision = requestCancel(before, id as never, ask, at(5));
      assert.deepEqual(
        [codes(decision.answer), decision.state],
        [["unknown-attempt /attemptId"], undefined],
      );
    }
    assert.deepEqual([await load(b), cancels(b).length], [before, 0]);
    value(await cancelAttempt(b.ports, options, b.id, ask));
  }
});
