import { test } from "node:test";
import assert from "node:assert/strict";
import type { AuthorizationRecord } from "../common/adlc/authorization.ts";
import { recordRepoChange } from "../common/context/repo-change.ts";
import { withContextGrounding } from "./policies.ts";
import { recordContextSnapshot } from "../common/context/snapshot.ts";
import { deepFreeze } from "../common/deep-freeze.ts";
import { next } from "../core/brief.ts";
import { decide, raisePending } from "../core/gates.ts";
import { addEvidence } from "../core/items/evidence.ts";
import { raiseBlocker } from "../core/items/blockers.ts";
import { dropItem } from "../core/items/drop.ts";
import { editItem, getItem } from "../core/items/record.ts";
import { releaseItem } from "../core/items/release.ts";
import { changeConfig } from "../core/methodology.ts";
import type { Event, WorkflowState } from "../core/types.ts";
import { kanban } from "../methodologies/kanban/index.ts";
import { AUTHORIZATION_KEY, authorizationsOf, type Current } from "./authorization-current.ts";
import {
  consumeAuthorization,
  issueAuthorization,
  requestAuthorization,
  revokeAuthorization,
  supersedeStale,
} from "./authorization.ts";
import {
  approve,
  at,
  board,
  call,
  consume,
  currentOf,
  edit,
  identity,
  makeSetup,
  policy,
  ref,
  refused,
  request,
  seqOf,
  target,
  value,
  workers,
} from "./authorization.fixtures.ts";
import { writeExt } from "./ext.ts";

type State = WorkflowState;
const m = kanban();
const setup = makeSetup(m);
const s0 = board(setup);
const asked = request(s0, setup);
const granted = approve(asked, setup);

const records = (s: State): AuthorizationRecord[] => value(authorizationsOf(s));
const statuses = (s: State) => records(s).map((r) => `${r.grantId} ${r.status}`);
const since = (s: State, from: State): Event[] => s.events.slice(from.events.length);
const types = (s: State, from: State) => since(s, from).map((e) => e.type);
const now = (s: State, minute = 5, state?: "issued" | "running") =>
  currentOf(s, setup, minute, state);
const use = (s: State, over: object = {}, current: Current = now(s)) =>
  refused(consume(s, setup, current, over));
/** The state with the first record changed by hand. */
const forge = (s: State, over: object): State =>
  writeExt(s, AUTHORIZATION_KEY, { version: 1, records: [{ ...records(s)[0]!, ...over }] });
const GD = (...paths: string[]) => paths.map((p) => `grant-denied ${p}`);

// ---- the way of a grant ------------------------------------------------

test("P1: request, approve, consume", () => {
  assert.deepEqual(types(asked, s0), ["pending.raised", "authorization.requested"]);
  assert.equal(asked.pending.length, 1);
  assert.equal(asked.pending[0]!.item, undefined);
  assert.equal(
    asked.pending[0]!.question,
    'Authorize "git.push" on "git:o/r#main" by "agent-7" (worker) for item T-1, attempt run-1/d-1/a-1? Grant g-1',
  );
  assert.equal(getItem(asked, "T-1").status, "in_progress");

  assert.deepEqual(types(granted, asked), ["pending.decided", "authorization.issued"]);
  assert.deepEqual(granted.pending, []);
  assert.deepEqual(statuses(granted), ["g-1 issued"]);

  const used = value(consume(granted, setup, now(granted)));
  assert.deepEqual(types(used.state, granted), ["authorization.consumed"]);
  assert.deepEqual(statuses(used.state), ["g-1 consumed"]);
  assert.equal(used.grant.issuedBy, `pending:${asked.pending[0]!.id}`);
  assert.equal(used.grant.use, "once");
  assert.deepEqual(since(used.state, granted)[0]!.payload, {
    grant: "g-1",
    item: "T-1",
    attempt: "a-1",
    ...target,
    purpose: "start",
    uses: 1,
  });
});

test("a role the policy names approves, and its actor is stored", () => {
  const s = approve(asked, setup, "g-1", { by: "lead", actor: "agent-9" });
  assert.equal(records(s)[0]!.issuedBy, "lead");
  assert.equal(records(s)[0]!.issuerActor, "agent-9");
  assert.ok(consume(s, setup, now(s)).ok);
});

test("a rejection closes the question and gives nothing", () => {
  const no = { grantId: "g-1", decision: "reject" as const, by: "human", note: "", workers };
  const s = value(issueAuthorization(asked, setup, no, now(asked)));
  assert.deepEqual(types(s, asked), ["pending.decided", "authorization.rejected"]);
  assert.deepEqual(statuses(s), ["g-1 rejected"]);
  assert.equal(records(s)[0]!.ended!.reason, "no reason given");
  assert.deepEqual(use(s), GD("/status"));
});

test("P2: fifty events that change nothing relevant do not deny", () => {
  let s = granted;
  const by = "service-request-manager";
  for (let i = 0; i < 25; i++) {
    s = editItem(s, "T-2", { title: `other ${i}`, acceptance: [`B${i}`] }, by, at(4));
    s = editItem(s, "T-1", { priority: i, weight: i + 1, tags: [`t${i}`] }, by, at(4));
  }
  s = addEvidence(s, "T-1", { kind: "note", ref: "n", by: "worker" }, at(4));
  assert.ok(s.events.length - granted.events.length >= 50);
  assert.ok(consume(deepFreeze(s), setup, now(s)).ok);
});

test("P3: repo.changed denies only when the snapshot cites the path", () => {
  const ground = withContextGrounding(m, { entry: ["dev"] });
  const own = makeSetup(ground);
  const snapshot = {
    item: "T-1",
    revision: "r1",
    assumptions: [{ claim: "c", required: true, source: { path: "src/a.ts", hash: "h" } }],
    ref: "ctx.json",
    by: "gatekeeper",
    now: at(1),
  };
  const s1 = recordContextSnapshot(s0, m, snapshot).state;
  const s2 = approve(request(s1, own), own);
  const change = (path: string) =>
    recordRepoChange(s2, ground, { revision: "r2", paths: [path], by: "ci", now: at(4) }).state;
  const other = change("src/b.ts");
  assert.ok(consume(other, own, currentOf(other, own, 5)).ok);
  const cited = change("src/a.ts");
  assert.deepEqual(refused(consume(cited, own, currentOf(cited, own, 5))), GD("/inputDigest"));
});

test("P12: an attempt grant is used twice and then revoked", () => {
  const over = { action: "ci.run" };
  let s = approve(request(s0, setup, "g-1", over), setup);
  for (const minute of [5, 6]) {
    const current = now(s, minute, "running");
    const input = { purpose: "effect", request: call(current, over) };
    const r = value(consume(s, setup, current, input));
    assert.deepEqual(types(r.state, s), ["authorization.used"]);
    s = deepFreeze(r.state);
  }
  assert.equal(records(s)[0]!.uses, 2);
  const end = value(revokeAuthorization(s, { grantId: "g-1", by: "ann", reason: "stop" }, at(7)));
  assert.equal(end.started, true);
  assert.deepEqual(use(end.state), GD("/status"));
});

// ---- what a later change does ------------------------------------------

test("N13, N14, N15, N16: the brief changed after the approval", () => {
  const a = now(granted);
  const s = edit(granted, { acceptance: ["B"] });
  const b = now(s);
  assert.deepEqual(use(s, {}, b), GD("/inputDigest"));
  assert.deepEqual(use(s, { request: call(a) }, b), GD("/inputDigest"));
  assert.deepEqual(use(s, {}, a), GD("/current/brief"));
  // a host that gives the text of B with the digest of A
  const lie = { ...b, brief: { text: b.brief.text, digest: a.brief.digest } };
  assert.deepEqual(use(s, {}, lie), GD("/revision"));
});

test("N14: the request is compared with what is current before the grant is", () => {
  const s = edit(granted, { acceptance: ["B"] });
  const stale = call(now(granted), { actor: "someone" });
  assert.deepEqual(use(s, { request: stale }), GD("/inputDigest"));
  const old = call(now(granted), { profileRevision: "old" });
  assert.deepEqual(use(granted, { request: old }), GD("/profileRevision"));
});

test("N17: A, B and A again leaves the approval of A dead", () => {
  const s = edit(edit(granted, { acceptance: ["B"] }), { acceptance: ["A"] });
  assert.equal(now(s).brief.digest, now(granted).brief.digest);
  assert.deepEqual(use(s), GD("/revision"));
  const config = (old: State, maxExpedite: number) =>
    changeConfig(old, m, { maxExpedite }, "human", at(4)).state;
  const before = (granted.config as { maxExpedite: number }).maxExpedite;
  const other = config(granted, before + 1);
  assert.deepEqual(use(other), GD("/profileRevision"));
  assert.deepEqual(use(config(other, before)), GD("/revision"));
});

test("an edit event that does not say what changed counts; one of another item does not", () => {
  const add = (payload: unknown): State => ({
    ...granted,
    events: [
      ...granted.events,
      { seq: granted.events.length + 1, at: at(4), type: "item.edited", by: "x", payload },
    ],
  });
  assert.deepEqual(use(add({ id: "T-1" })), GD("/revision"));
  assert.ok(consume(add({ id: "T-2" }), setup, now(granted)).ok);
  assert.deepEqual(use(add(null)), GD("/revision"));
});

test("P4: after the change a new approval works and the old record stays", () => {
  const s = edit(granted, { acceptance: ["B"] });
  const swept = value(supersedeStale(s, setup, "T-1", now(s)));
  assert.deepEqual(swept.superseded, [{ grantId: "g-1", started: false }]);
  assert.deepEqual(types(swept.state, s), ["authorization.superseded"]);
  const again = approve(request(swept.state, setup, "g-2"), setup, "g-2");
  const current = now(again);
  assert.ok(consume(again, setup, current, { grantId: "g-2" }).ok);
  assert.deepEqual(statuses(again), ["g-1 superseded", "g-2 issued"]);
  assert.match(records(again)[0]!.ended!.reason, /\/inputDigest, \/revision/);
});

// ---- the item and the attempt ------------------------------------------

const release = (s: State) =>
  releaseItem(s, m, { item: "T-1", by: "human", reason: "gone" }, at(4)).state;

test("N26: released, blocked or dropped while queued", () => {
  const back = release(granted);
  const blocked = raiseBlocker(granted, "T-1", "stuck", "human", "human", at(4));
  const dropped = dropItem(back, m, { item: "T-1", by: "human", reason: "no" }, at(4)).state;
  for (const s of [back, blocked, dropped]) assert.deepEqual(use(s), GD("/item/status"));
});

test("N29: the item runs again and the old grant is of the run before", () => {
  const s = next(release(granted), m, { now: at(5) }).state;
  assert.equal(getItem(s, "T-1").status, "in_progress");
  assert.deepEqual(use(s), GD("/item/run"));
});

test("N11, N30: another attempt, or one in the wrong state", () => {
  const current = now(granted);
  const with2 = (over: object): Current => ({
    ...current,
    attempt: { ...current.attempt, ...over },
  });
  const a2 = { ...ref, attemptId: "a-2" };
  assert.deepEqual(use(granted, {}, with2({ ref: a2 })), GD("/attempt/attemptId"));
  assert.deepEqual(
    use(granted, { request: call(current, { attempt: a2 }) }),
    GD("/attempt/attemptId"),
  );
  for (const state of ["running", "completed", "timed-out", "cancelled", "crashed"])
    assert.deepEqual(use(granted, {}, with2({ state })), GD("/attempt/state"), state);
  for (const state of ["issued", "completed", "crashed"])
    assert.deepEqual(use(granted, { purpose: "effect" }, with2({ state })), GD("/attempt/state"));
  for (const attempt of [undefined, null, {}, { ref }, { state: "issued" }])
    assert.deepEqual(
      use(granted, {}, { ...current, attempt } as unknown as Current),
      GD("/attempt"),
    );
});

test("the steps of a use come in the order of section 5", () => {
  // every step fails; repairing them one by one shows the next
  let s = forge(edit(release(granted), { title: "B" }), {
    status: "revoked",
    ended: { by: "x", at: at(4), reason: "y" },
  });
  const dead = { ref, state: "crashed" as const, at: at(1) };
  const old = { ...now(granted, 60), attempt: dead };
  const bad = { request: call(old, { actor: "x" }), workers: [] };
  assert.deepEqual(use(s, bad, old), GD("/status"));
  s = writeExt(s, AUTHORIZATION_KEY, { version: 1, records: records(granted) });
  assert.deepEqual(use(s, bad, old), GD("/item/status"));
  s = edit(granted, { title: "B" });
  assert.deepEqual(use(s, bad, old), GD("/attempt/state"));
  assert.deepEqual(use(s, bad, now(granted, 60)), GD("/current/brief"));
  assert.deepEqual(use(s, bad, now(s, 60)), GD("/inputDigest"));
  s = edit(s, { title: "card T-1" });
  assert.deepEqual(use(s, bad, now(s, 60)), GD("/actor", "/expiresAt"));
  assert.deepEqual(use(s, { workers: [] }), GD("/revision"));
  assert.deepEqual(use(granted, { workers: [] }), ["invalid-shape /workers"]);
});

// ---- the issuer at use -------------------------------------------------

test("N23: the right of the issuer is checked again at the use", () => {
  const s = approve(asked, setup, "g-1", { by: "lead", actor: "agent-9" });
  const { lead, ...others } = s.roles;
  assert.deepEqual(use({ ...s, roles: others }), GD("/issuedBy"));
  const weak = { ...lead!, capabilities: ["approve-gate" as const] };
  assert.deepEqual(use({ ...s, roles: { ...others, lead: weak } }), GD("/issuedBy"));
  const joined = [...workers, { actor: "agent-9", role: "lead" }];
  assert.deepEqual(use(s, { workers: joined }), GD("/issuedBy", "/issuedBy/actor"));
  assert.deepEqual(use(s, { workers: [] }), ["invalid-shape /workers"]);
});

test("a stricter policy also binds what was approved before", () => {
  const stricter = (over: object) => {
    const rule = { ...policy.actions["git.push"]!, ...over };
    return { ...setup, policy: { actions: { "git.push": rule } } };
  };
  const by = (over: object) => refused(consume(granted, stricter(over), now(granted)));
  assert.deepEqual(by({ use: "attempt" }), GD("/use"));
  assert.deepEqual(by({ maxTtlMs: 60_000 }), GD("/expiresAt"));
});

// ---- books and calls that are not what they should be ------------------

test("a record made issued by hand does not pass", () => {
  assert.deepEqual(use(forge(asked, { status: "issued" })), [
    "invalid-shape /book/records/0/issuedBy",
    "invalid-shape /book/records/0/issuedAt",
    "invalid-shape /book/records/0/expiresAt",
  ]);
  const full = { status: "issued", issuedBy: "worker", issuedAt: at(3), expiresAt: at(13) };
  assert.deepEqual(use(forge(asked, full)), GD("/issuedBy", "/issuedBy", "/issuedBy/actor"));
  const long = { ...full, issuedBy: "human", expiresAt: at(5000) };
  assert.deepEqual(use(forge(asked, long)), GD("/expiresAt"));
  const later = { ...full, issuedBy: "human", workflowRevision: "seq:999" };
  assert.deepEqual(use(forge(asked, later)), ["invalid-shape /workflowRevision"]);
});

test("N31: a malformed book refuses everywhere and nothing is written", () => {
  for (const book of [null, [], { version: 2, records: [] }]) {
    const s = deepFreeze(writeExt(granted, AUTHORIZATION_KEY, book));
    const current = now(granted);
    const input = { grantId: "g-1", by: "x", reason: "y" };
    const ask = { ...target, grantId: "g-9", identity, workflowRevision: "seq:1", by: "host" };
    const yes = { grantId: "g-1", decision: "approve" as const, by: "human", note: "", workers };
    for (const r of [
      consume(s, setup, current),
      requestAuthorization(s, setup, ask, current),
      issueAuthorization(s, setup, yes, current),
      revokeAuthorization(s, input, at(5)),
      supersedeStale(s, setup, "T-1", current),
    ])
      assert.match(refused(r)[0]!, /^invalid-shape \/book/);
  }
});

test("N10, N28, N32: used, unknown and reserved grant ids", () => {
  const used = value(consume(granted, setup, now(granted))).state;
  assert.deepEqual(use(used), GD("/status"));
  for (const grantId of ["g-9", "__proto__", "constructor", undefined])
    assert.deepEqual(use(granted, { grantId }), ["unknown-key /grantId"]);
  const s = edit(granted, { title: "B" });
  const ended = value(supersedeStale(s, setup, "T-1", now(s))).state;
  const revoke = revokeAuthorization(ended, { grantId: "g-1", by: "x", reason: "y" }, at(6));
  assert.deepEqual(refused(revoke), ["unsupported-transition /status"]);
});

test("the clock went back between the approval and the use, or gives no time", () => {
  assert.deepEqual(use(granted, {}, now(granted, 2)), GD("/issuedAt"));
  assert.deepEqual(use(granted, {}, now(granted, 13)), GD("/expiresAt"));
  assert.deepEqual(use(granted, {}, { ...now(granted), now: "" }), GD("/now"));
});

test("a missing argument is a refusal, not a throw", () => {
  const none = undefined as never;
  const current = now(granted);
  const both = ["invalid-shape /input", "invalid-shape /current"];
  assert.deepEqual(refused(requestAuthorization(s0, setup, none, none)), both);
  assert.deepEqual(refused(issueAuthorization(asked, setup, none, none)), both);
  assert.deepEqual(refused(consumeAuthorization(granted, setup, none, none)), both);
  assert.deepEqual(refused(revokeAuthorization(granted, none, at(5))), ["invalid-shape /input"]);
  assert.deepEqual(refused(supersedeStale(granted, setup, "T-1", none)), [
    "invalid-shape /current",
  ]);
  assert.deepEqual(use(granted, { request: undefined }), GD("/inputDigest", "/profileRevision"));
  assert.deepEqual(use(granted, { purpose: "both" }), ["invalid-shape /purpose"]);
  const bare = { ...setup, policy: undefined } as never;
  const noPolicy = ["invalid-shape /policy/actions"];
  assert.deepEqual(refused(consume(granted, bare, current)), noPolicy);
  const input = { grantId: "g-1", ...target, identity, workflowRevision: "seq:1", by: "host" };
  assert.deepEqual(refused(requestAuthorization(s0, bare, input, now(s0))), noPolicy);
  const yes = { grantId: "g-1", decision: "approve" as const, by: "human", note: "", workers };
  assert.deepEqual(refused(issueAuthorization(asked, bare, yes, now(asked))), noPolicy);
});

// ---- request -----------------------------------------------------------

const ask = (s: State, over: object = {}, current: Current = now(s, 2)) =>
  requestAuthorization(
    s,
    setup,
    { grantId: "g-2", ...target, identity, workflowRevision: seqOf(s), by: "host", ...over },
    current,
  );

test("a request is for a pending attempt of an item in progress", () => {
  const current = now(s0, 2);
  assert.ok(ask(s0, {}, now(s0, 2, "running")).ok);
  const done = { ...current, attempt: { ...current.attempt, state: "crashed" as const } };
  assert.deepEqual(refused(ask(s0, {}, done)), GD("/attempt/state"));
  const other = { ...identity, dispatchId: "d-2" };
  assert.deepEqual(refused(ask(s0, { identity: other })), GD("/attempt/dispatchId"));
  assert.deepEqual(refused(ask(release(s0))), GD("/item/status"));
  const gone = { ...identity, itemId: "T-9" };
  assert.deepEqual(refused(ask(s0, { identity: gone })), GD("/item"));
  assert.deepEqual(refused(ask(s0, { identity: null })), ["invalid-shape /identity"]);
  assert.deepEqual(refused(ask(s0, {}, { ...current, now: "x" })), GD("/now"));
  const text = { ...current, brief: { ...current.brief, text: "{}" } };
  assert.deepEqual(refused(ask(s0, {}, text)), GD("/current/brief"));
});

test("a request names a position the state has, with no relevant change after it", () => {
  const bad = ["invalid-shape /workflowRevision"];
  for (const workflowRevision of [undefined, "4", "seq:", "seq:9999", "seq:1e1"])
    assert.deepEqual(refused(ask(s0, { workflowRevision })), bad);
  const s = edit(s0, { title: "B" });
  assert.deepEqual(refused(ask(s, { workflowRevision: seqOf(s0) })), GD("/revision"));
  assert.deepEqual(refused(ask(s, { workflowRevision: "4" })), bad);
  assert.ok(ask(s).ok);
});

test("the shape of a request is checked by the book", () => {
  assert.deepEqual(refused(ask(s0, { grantId: "__proto__" })), ["invalid-shape /grantId"]);
  assert.deepEqual(refused(ask(s0, { resource: "x".repeat(513), by: "" })), [
    "invalid-shape /resource",
    "invalid-shape /requestedBy",
  ]);
  assert.deepEqual(refused(ask(asked, { grantId: "g-1" })), ["invalid-shape /grantId"]);
  assert.deepEqual(refused(ask(asked, { by: "" })), ["invalid-shape /by"]);
});

test("N83: a name with a character nobody sees is not asked about", () => {
  for (const c of ["\u202e", "\u200b", "\u0007"]) {
    const bad = `git${c}x`;
    assert.deepEqual(refused(ask(s0, { action: bad })), ["invalid-shape /action"]);
    assert.deepEqual(refused(ask(s0, { resource: bad })), ["invalid-shape /resource"]);
    assert.deepEqual(refused(ask(s0, { identity: { ...identity, actor: bad } })), [
      "invalid-shape /actor",
    ]);
    assert.deepEqual(refused(ask(s0, { grantId: bad })), ["invalid-shape /grantId"]);
    // "agent-7" with a hidden character would not be equal to the worker "agent-7"
    const alias = answer(asked, { by: "lead", actor: `agent-7${c}` });
    assert.deepEqual(refused(alias), ["invalid-shape /issuedBy/actor"]);
  }
  assert.ok(ask(s0, { resource: "git:o/r#ไทย/日本/é", action: "ส่ง 🚀" }).ok);
});

test("a second request for one action replaces the first, asked or approved", () => {
  for (const s of [asked, granted]) {
    const { state: r, superseded } = value(ask(s));
    assert.deepEqual(superseded, [{ grantId: "g-1", started: false }]);
    assert.deepEqual(statuses(r), ["g-1 superseded", "g-2 requested"]);
    assert.equal(r.pending.length, 1);
    assert.match(r.pending[0]!.question, /Grant g-2$/);
  }
  assert.deepEqual(types(value(ask(asked)).state, asked), [
    "pending.dropped",
    "authorization.superseded",
    "pending.raised",
    "authorization.requested",
  ]);
  const both = value(ask(asked, { resource: "git:o/r#dev" })).state;
  assert.deepEqual(statuses(both), ["g-1 requested", "g-2 requested"]);
  assert.deepEqual(statuses(value(ask(asked, { action: "x" })).state), [
    "g-1 requested",
    "g-2 requested",
  ]);
});

test("the 17th open record of an item is refused", () => {
  let s = s0;
  for (let i = 0; i < 16; i++) s = request(s, setup, `g-${i}`, { resource: `r-${i}` });
  assert.deepEqual(refused(ask(s, { grantId: "g-x" })), ["unsupported-transition /attempt/itemId"]);
  assert.ok(ask(s, { grantId: "g-x", action: "git.push", resource: "r-3" }).ok);
});

// ---- issue -------------------------------------------------------------

const answer = (s: State, over: object = {}, current: Current = now(s, 3)) =>
  issueAuthorization(
    s,
    setup,
    {
      grantId: "g-1",
      decision: "approve",
      by: "human",
      note: "",
      expiresAt: at(13),
      workers,
      ...over,
    },
    current,
  );

test("N33: the lifetime keeps to the rule of the action", () => {
  const bad = ["invalid-shape /expiresAt"];
  for (const expiresAt of [undefined, "", at(3), at(2), at(64)])
    assert.deepEqual(refused(answer(asked, { expiresAt })), bad);
  assert.ok(answer(asked, { expiresAt: at(63) }).ok);
  // not in the policy: 15 minutes
  const s = request(s0, setup, "g-1", { action: "db.drop" });
  assert.deepEqual(refused(answer(s, { expiresAt: at(19) })), bad);
  assert.ok(answer(s, { expiresAt: at(18) }).ok);
});

test("an approval of what is not current any more is refused", () => {
  const s = edit(asked, { acceptance: ["B"] });
  assert.deepEqual(refused(answer(s)), GD("/inputDigest"));
  assert.deepEqual(refused(answer(s, {}, now(asked, 3))), GD("/current/brief"));
  assert.deepEqual(refused(answer(edit(s, { acceptance: ["A"] }))), GD("/revision"));
  assert.deepEqual(refused(answer(release(asked))), GD("/item/status"));
  const again = next(release(asked), m, { now: at(5) }).state;
  assert.deepEqual(refused(answer(again)), GD("/item/run"));
  const current = now(asked, 3);
  const dead = { ...current, attempt: { ...current.attempt, state: "crashed" as const } };
  assert.deepEqual(refused(answer(asked, {}, dead)), GD("/attempt/state"));
});

test("who may not issue gets no approval, and the question stays open", () => {
  assert.deepEqual(
    refused(answer(asked, { by: "worker", actor: "agent-7" })),
    GD("/issuedBy", "/issuedBy", "/issuedBy/actor"),
  );
  assert.deepEqual(refused(answer(asked, { by: "lead", actor: "agent-7" })), GD("/issuedBy/actor"));
  assert.equal(asked.pending.length, 1);
});

test("the decision and the note are checked before anything is asked of the state", () => {
  const input = { decision: "yes", note: "x".repeat(501) };
  assert.deepEqual(refused(answer(asked, input)), [
    "invalid-shape /decision",
    "invalid-shape /note",
  ]);
  assert.deepEqual(refused(answer(asked, { note: undefined })), ["invalid-shape /note"]);
  const timeless = { ...now(asked), now: "" };
  assert.deepEqual(refused(answer(asked, {}, timeless)), ["invalid-shape /now"]);
  assert.deepEqual(refused(answer(asked, { decision: "reject" }, timeless)), ["invalid-shape /at"]);
  assert.deepEqual(refused(answer(granted)), ["unsupported-transition /status"]);
  assert.deepEqual(refused(answer(s0)), ["unknown-key /grantId"]);
});

test("a rule that changed its use since the request needs a new request", () => {
  const s = request(s0, setup, "g-1", { action: "ci.run" });
  const none = { ...setup, policy: { actions: {} } };
  const input = { grantId: "g-1", decision: "approve" as const, by: "human", note: "", workers };
  const r = issueAuthorization(s, none, { ...input, expiresAt: at(13) }, now(s, 3));
  assert.deepEqual(refused(r), ["invalid-shape /use"]);
});

test("D17: a plain decide() closes the question and issues nothing", () => {
  const id = asked.pending[0]!.id;
  const s = decide(asked, id, "approve", "human", "", at(3), m);
  assert.deepEqual(statuses(s), ["g-1 requested"]);
  assert.deepEqual(use(s), GD("/status"));
  assert.deepEqual(refused(answer(s)), ["unsupported-transition /pendingId"]);
  assert.deepEqual(statuses(value(ask(s)).state), ["g-1 superseded", "g-2 requested"]);
});

test("a record that points at another question does not answer or close that one", () => {
  const no = ["unsupported-transition /pendingId"];
  const question = asked.pending[0]!.question;
  const entries = [
    { kind: "decision" as const, question: "Ship it?" },
    { kind: "gate" as const, question },
    { kind: "decision" as const, question, gate: "release" },
    { kind: "decision" as const, question, item: "T-2" },
  ];
  for (const entry of entries) {
    const s = raisePending(asked, entry, at(2));
    const other = s.pending.at(-1)!.id;
    const forged = forge(s, { pendingId: other });
    assert.deepEqual(refused(answer(forged)), no);
    const input = { grantId: "g-1", by: "x", reason: "y" };
    const end = value(revokeAuthorization(forged, input, at(4))).state;
    assert.deepEqual(end.pending, s.pending);
  }
});

test("an error of afterDecide goes to the caller", () => {
  const afterDecide = () => {
    throw new Error("hook");
  };
  const own = { ...setup, methodology: { ...m, afterDecide } };
  assert.throws(() => approve(asked, own), /hook/);
});

// ---- revoke and supersede ----------------------------------------------

const revoke = (s: State, over: object = {}, time = at(4)) =>
  revokeAuthorization(s, { grantId: "g-1", by: "ann", reason: "stop", ...over }, time);

test("N25: revoked while asked or queued", () => {
  const open = value(revoke(asked));
  assert.equal(open.started, false);
  assert.deepEqual(open.state.pending, []);
  assert.deepEqual(
    since(open.state, asked).map((e) => [e.type, e.by, e.payload]),
    [
      ["pending.dropped", "ann", { id: asked.pending[0]!.id, item: null, reason: "stop" }],
      [
        "authorization.revoked",
        "ann",
        { grant: "g-1", item: "T-1", attempt: "a-1", ...target, reason: "stop", started: false },
      ],
    ],
  );
  const queued = value(revoke(granted));
  assert.deepEqual(types(queued.state, granted), ["authorization.revoked"]);
  assert.deepEqual(use(queued.state), GD("/status"));
});

test("N27: a revoke after the use answers started and undoes nothing", () => {
  const used = value(consume(granted, setup, now(granted))).state;
  const r = value(revoke(used, {}, at(6)));
  assert.equal(r.started, true);
  assert.deepEqual(statuses(r.state), ["g-1 consumed"]);
  assert.equal(records(r.state)[0]!.revokeAfterUse!.by, "ann");
  assert.equal((since(r.state, used)[0]!.payload as { started: boolean }).started, true);
});

test("a revoke says who and why, at a time", () => {
  assert.deepEqual(refused(revoke(granted, { by: "", reason: "" })), [
    "invalid-shape /by",
    "invalid-shape /reason",
  ]);
  assert.deepEqual(refused(revoke(granted, {}, "")), ["invalid-shape /at"]);
});

test("supersedeStale leaves what is current and changes nothing then", () => {
  const r = value(supersedeStale(granted, setup, "T-1", now(granted)));
  assert.deepEqual(r.superseded, []);
  assert.equal(r.state, granted);
});

test("supersedeStale ends what is not current and closes its question", () => {
  const sweep = (s: State, current = now(s)) =>
    value(supersedeStale(s, setup, "T-1", current)).superseded.map((g) => g.grantId);
  const open = edit(asked, { acceptance: ["B"] });
  const r = value(supersedeStale(open, setup, "T-1", now(open)));
  assert.deepEqual(types(r.state, open), ["pending.dropped", "authorization.superseded"]);
  assert.deepEqual(r.state.pending, []);
  assert.deepEqual(sweep(edit(open, { acceptance: ["A"] })), ["g-1"]);
  // released: there may be no brief to compare
  const none = { ...now(granted), brief: undefined } as unknown as Current;
  assert.deepEqual(sweep(release(granted), none), ["g-1"]);
  const current = now(granted);
  const retry = { ...current.attempt, ref: { ...ref, attemptId: "a-2" } };
  assert.deepEqual(sweep(granted, { ...current, attempt: retry }), ["g-1"]);
  assert.deepEqual(sweep(granted, now(granted, 12)), []);
  assert.deepEqual(sweep(granted, now(granted, 13)), ["g-1"]);
  assert.deepEqual(sweep(value(revoke(granted)).state, now(granted, 13)), []);
});

test("N88: a grant that was used and is superseded says so, as a revoke does", () => {
  const over = { action: "ci.run" };
  const open = approve(request(s0, setup, "g-1", over), setup);
  const running = now(open, 5, "running");
  const input = { purpose: "effect", request: call(running, over) };
  const used = deepFreeze(value(consume(open, setup, running, input)).state);
  const told = (s: State) =>
    s.events
      .filter((e) => e.type === "authorization.superseded")
      .map((e) => (e.payload as { started: boolean }).started);
  for (const [s, started] of [
    [open, false],
    [used, true],
  ] as const) {
    const changed = edit(s, { title: "B" });
    const swept = value(supersedeStale(changed, setup, "T-1", now(changed, 6, "running")));
    assert.deepEqual(swept.superseded, [{ grantId: "g-1", started }]);
    assert.deepEqual(told(swept.state), [started]);
    const asks = value(ask(s, over, now(s, 6, "running")));
    assert.deepEqual(asks.superseded, [{ grantId: "g-1", started }]);
    assert.deepEqual(told(asks.state), [started]);
  }
  assert.deepEqual(value(ask(s0)).superseded, []);
});

test("supersedeStale without facts of the item ends nothing", () => {
  const current = now(granted);
  const sweep = (over: object, id = "T-1") =>
    refused(supersedeStale(granted, setup, id, { ...current, ...over }));
  assert.deepEqual(sweep({ attempt: undefined }), GD("/attempt"));
  assert.deepEqual(sweep({ now: "" }), GD("/now"));
  assert.deepEqual(sweep({ brief: undefined }), GD("/current/brief"));
  assert.deepEqual(sweep({}, "T-2"), GD("/attempt/itemId"));
  const lost = { ...current.attempt, ref: { ...ref, itemId: "T-9" } };
  assert.deepEqual(sweep({ attempt: lost }, "T-9"), GD("/item"));
});

// ---- a config change made by a ceremony (N71, P13) ---------------------

/** A service delivery review at minute 4; `wip` is the new limit of the column of T-1. */
const reviewWip = (s: State, limit: number | null): State => {
  const input = { by: "service-delivery-manager", now: at(4) };
  const wip = { [getItem(s, "T-1").stage]: limit };
  return deepFreeze(m.ceremonies["service-delivery-review"]!(s, { ...input, wip }).state);
};
const limitOf = (s: State) => s.stages.find((x) => x.id === getItem(s, "T-1").stage)!.wipLimit;

test("N71: a kanban review that changes the config and back leaves the old approval dead", () => {
  const old = limitOf(granted) ?? null;
  const back = reviewWip(reviewWip(granted, 7), old);
  assert.equal(limitOf(back) ?? null, old);
  assert.deepEqual(back.config, granted.config);
  assert.deepEqual(use(back), GD("/revision"));
  const swept = value(supersedeStale(back, setup, "T-1", now(back)));
  assert.deepEqual(swept.superseded, [{ grantId: "g-1", started: false }]);
});

test("P13: a review that changed nothing keeps the approval", () => {
  const reviewed = reviewWip(granted, limitOf(granted) ?? null);
  assert.equal(reviewed.events.at(-1)!.type, "cadence.service-delivery-review");
  const strategy = m.ceremonies["strategy-review"]!(reviewed, {
    by: "service-delivery-manager",
    now: at(4),
  }).state;
  assert.equal(value(consume(strategy, setup, now(strategy))).grant.grantId, "g-1");
});
