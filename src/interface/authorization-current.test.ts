import { test } from "node:test";
import assert from "node:assert/strict";
import { actionRule, type ActionRule } from "../common/adlc/authorization-policy.ts";
import { workersOf } from "../common/workers.ts";
import { authorsOf } from "../core/authors.ts";
import { kanban } from "../methodologies/kanban/index.ts";
import type { WorkflowState } from "../core/types.ts";
import {
  AUTHORIZATION_KEY,
  authorizationsOf,
  checkCurrent,
  currentTexts,
  issuerProblems,
} from "./authorization-current.ts";
import {
  at,
  board,
  currentOf,
  digest,
  edit,
  makeSetup,
  policy,
  ref,
  refused,
  request,
  value,
  workers,
} from "./authorization.fixtures.ts";
import { EVIDENCE_KEY, recordDispatch } from "./evidence-state.ts";
import { writeExt } from "./ext.ts";

const setup = makeSetup(kanban());
const s0 = board(setup);
const item1 = s0.items["T-1"]!;
const withItem = (over: object): WorkflowState => ({
  ...s0,
  items: { ...s0.items, "T-1": { ...item1, ...over } },
});

test("the texts are those of the state; an irrelevant edit does not move them", () => {
  const a = value(currentTexts(s0, setup, "T-1"));
  assert.match(a.brief, /"title":"card T-1"/);
  assert.match(a.profile, /"methodology":"kanban"/);
  assert.deepEqual(value(currentTexts(edit(s0, { priority: 3, weight: 2 }), setup, "T-1")), a);
  assert.notEqual(value(currentTexts(edit(s0, { title: "B" }), setup, "T-1")).brief, a.brief);
  const facts = { ...setup, facts: () => ({ unit: "u-1" }) };
  assert.notEqual(value(currentTexts(s0, facts, "T-1")).brief, a.brief);
});

test("a state without a brief to read refuses and does not throw", () => {
  const texts = (s: WorkflowState, over: object = {}, id = "T-1") =>
    refused(currentTexts(s, { ...setup, ...over }, id));
  assert.deepEqual(texts(s0, {}, "T-9"), ["grant-denied /item"]);
  assert.deepEqual(texts(s0, {}, "constructor"), ["grant-denied /item"]);
  const { id: _, ...noId } = item1;
  const broken = { ...s0, items: { "T-1": noId as typeof item1 } };
  assert.deepEqual(texts(broken), ["grant-denied /item"]);
  const { role: __, ...noRole } = item1;
  assert.deepEqual(texts({ ...s0, items: { "T-1": noRole } }), ["grant-denied /item/role"]);
  assert.deepEqual(texts(withItem({ role: "ghost", stage: "ghost" })), [
    "grant-denied /item/role",
    "grant-denied /item/stage",
  ]);
  assert.deepEqual(texts(s0, { methodology: undefined }), ["invalid-shape /setup/methodology"]);
  assert.deepEqual(texts(s0, { methodology: { ...setup.methodology, name: "scrum" } }), [
    "invalid-shape /setup/methodology",
  ]);
  assert.deepEqual(texts(s0, { facts: undefined }), ["invalid-shape /setup/facts"]);
  assert.deepEqual(texts(s0, { facts: () => undefined }), ["invalid-shape /current/brief/facts"]);
  const fails = () => {
    throw new Error("no facts");
  };
  assert.deepEqual(texts(s0, { facts: fails }), ["grant-denied /current/brief"]);
  assert.deepEqual(texts({ ...s0, config: { ...(s0.config as object), a: NaN } }), [
    "invalid-shape /current/profile/config/a",
  ]);
});

test("N15, N18: only the text of the state, with a digest, is current", () => {
  const good = currentOf(s0, setup, 2);
  assert.deepEqual(value(checkCurrent(s0, setup, "T-1", good)), {
    inputDigest: good.brief.digest,
    profileRevision: good.profile.digest,
  });
  const check = (over: object) => refused(checkCurrent(s0, setup, "T-1", { ...good, ...over }));
  const text = "{}";
  assert.deepEqual(check({ brief: { text, digest: digest(text) } }), [
    "grant-denied /current/brief",
  ]);
  assert.deepEqual(check({ profile: { text, digest: digest(text) } }), [
    "grant-denied /current/profile",
  ]);
  assert.deepEqual(refused(checkCurrent(s0, setup, "T-9", good)), ["grant-denied /item"]);
  const both = ["grant-denied /current/brief", "grant-denied /current/profile"];
  assert.deepEqual(check({ brief: undefined, profile: null }), both);
  assert.deepEqual(check({ brief: {}, profile: { ...good.profile, digest: "" } }), both);
  assert.deepEqual(refused(checkCurrent(s0, setup, "T-1", undefined as never)), both);
});

const s1 = request(s0, setup);
const record = value(authorizationsOf(s1, "T-1"))[0]!;
const push = actionRule(policy, "git.push");
const problems = (
  issuer: { by: string; actor?: string },
  over: { rule?: ActionRule; state?: WorkflowState; workers?: unknown } = {},
) =>
  issuerProblems(
    over.state ?? s1,
    over.rule ?? push,
    record,
    issuer,
    ("workers" in over ? over.workers : workers) as typeof workers,
  ).map((r) => `${r.code} ${r.path}`);

test("a person, or a role with the capability of the rule, may issue", () => {
  assert.deepEqual(problems({ by: "human" }), []);
  assert.deepEqual(problems({ by: "human", actor: "ann" }), []);
  assert.deepEqual(problems({ by: "lead", actor: "agent-9" }), []);
});

test("N19, N21, N22: a worker, a role without the right and an unknown id may not issue", () => {
  const no = ["grant-denied /issuedBy"];
  // clerk lacks approve-gate, gatekeeper the capability of the rule
  for (const by of ["clerk", "gatekeeper", "ghost", "system", "constructor", ""])
    assert.deepEqual(problems({ by, actor: "agent-9" }), no, by);
  const human = actionRule(policy, "not.listed");
  assert.deepEqual(problems({ by: "lead", actor: "agent-9" }, { rule: human }), no);

  // the worker's role holds every capability the rule asks for
  const worker = s1.roles["worker"]!;
  const able = { ...worker, capabilities: ["approve-gate", "control-change"] as const };
  const state = { ...s1, roles: { ...s1.roles, worker: able } } as unknown as WorkflowState;
  assert.deepEqual(problems({ by: "worker", actor: "agent-9" }, { state }), no);
});

test("N19, N81: a role counts as a worker by dispatch, by authorship and by a stored attempt", () => {
  const lead = { by: "lead", actor: "agent-9" };
  const no = ["grant-denied /issuedBy"];
  const all = [...workers, { actor: "agent-3", role: "lead" }];
  assert.deepEqual(problems(lead, { workers: all }), no);
  const own = { ...record, role: "lead" };
  assert.deepEqual(
    issuerProblems(s1, push, own, lead, workers).map((r) => r.path),
    ["/issuedBy"],
  );
  const items = { ...s1.items, "T-1": { ...s1.items["T-1"]!, role: "lead" } };
  assert.deepEqual(problems(lead, { state: { ...s1, items } }), no);
  // worked before the last rework, on a stage the rework did not send back: authorsOf only
  const step = (from: string, to: string, status: "in_progress" | "todo", by: string) => ({
    from: { stage: from, status: "todo" as const },
    to: { stage: to, status },
    at: "2026-12-27T09:00:00.000Z",
    by,
  });
  const transitions = [
    step("ready", "ready", "in_progress", "lead"),
    step("ready", "dev", "todo", "worker"),
    step("dev", "dev", "in_progress", "worker"),
  ];
  const seq = s1.events.length;
  const event = (n: number, type: string) => ({
    seq: seq + n,
    at: "2026-12-27T09:00:00.000Z",
    type,
    by: "x",
    payload: { id: "T-1" },
  });
  const events = [
    ...s1.events.filter((e) => e.type !== "item.transition"),
    event(1, "item.transition"),
    event(2, "item.transition"),
    event(3, "item.rework"),
    event(4, "item.transition"),
  ];
  const card = { ...s1.items["T-1"]!, stage: "review", transitions };
  const reworked = { ...s1, events, items: { ...s1.items, "T-1": card } };
  assert.deepEqual(problems(lead, { state: reworked }), no);
});

test("N20: the actor of the issuer is none of the known workers", () => {
  const no = ["grant-denied /issuedBy/actor"];
  assert.deepEqual(problems({ by: "lead", actor: "agent-7" }), no);
  assert.deepEqual(problems({ by: "human", actor: "agent-7" }), no);
  const all = [...workers, { actor: "agent-3", role: "worker" }];
  assert.deepEqual(problems({ by: "lead", actor: "agent-3" }, { workers: all }), no);
  assert.deepEqual(problems({ by: "human", actor: "" }), no);
});

test("N81, N82: the book knows who worked before, also when the list of workers does not", () => {
  const older = { ...record, grantId: "g-0", actor: "agent-1", role: "lead", resource: "other" };
  const state = writeExt(s1, AUTHORIZATION_KEY, { version: 1, records: [older, record] });
  // N82: the list lacks an actor of the book, whoever issues
  for (const issuer of [{ by: "human" }, { by: "lead", actor: "agent-9" }])
    assert.deepEqual(problems(issuer, { state }), ["invalid-shape /workers"]);
  // N81: the role of an older record, under which the list does not name its actor
  const all = [...workers, { actor: "agent-1", role: "worker" }];
  assert.deepEqual(problems({ by: "human" }, { state, workers: all }), []);
  const lead = { by: "lead", actor: "agent-9" };
  assert.deepEqual(problems(lead, { state, workers: all }), ["grant-denied /issuedBy"]);
  const alias = { by: "human", actor: "agent-1" };
  assert.deepEqual(problems(alias, { state, workers: all }), ["grant-denied /issuedBy/actor"]);
});

test("N81: a role dispatched before a rework may not approve the run after it", () => {
  // dispatched by lead on the stage that is reworked now; the authors are those since the rework
  const t = (by: string) => ({ ...s1.items["T-1"]!.transitions.at(-1)!, by });
  const seq = s1.events.length;
  const event = (n: number, type: string) => {
    const base = { seq: seq + n, at: "2026-12-27T09:00:00.000Z", by: "x" };
    return { ...base, type, payload: { id: "T-1" } };
  };
  const events = [
    ...s1.events.filter((e) => e.type !== "item.transition"),
    event(1, "item.transition"),
    event(2, "item.rework"),
    event(3, "item.transition"),
  ];
  const card = { ...s1.items["T-1"]!, transitions: [t("lead"), t("worker")] };
  const state = { ...s1, events, items: { ...s1.items, "T-1": card } };
  assert.ok(!workersOf(state, card).includes("lead") && !authorsOf(state, card).includes("lead"));
  assert.deepEqual(problems({ by: "lead", actor: "agent-9" }, { state }), [
    "grant-denied /issuedBy",
  ]);
});

test("N24: a role without an actor, and a list of workers that is missing or not whole", () => {
  assert.deepEqual(problems({ by: "lead" }), ["grant-denied /issuedBy/actor"]);
  const bad = ["invalid-shape /workers"];
  const lists = [
    undefined,
    null,
    {},
    [null],
    [...workers, { actor: "agent-3" }],
    [...workers, { actor: "", role: "x" }],
  ];
  for (const list of [...lists, [], [{ actor: "agent-3", role: "worker" }]])
    assert.deepEqual(problems({ by: "human" }, { workers: list }), bad);
});

test("the issuer check refuses when the item or the book cannot be read", () => {
  const state = { ...s1, items: {} };
  assert.deepEqual(problems({ by: "human" }, { state }), ["grant-denied /item"]);
  const broken = writeExt(s1, AUTHORIZATION_KEY, null);
  assert.deepEqual(problems({ by: "human" }, { state: broken }), ["invalid-shape /book"]);
});

test("the records of the state, of one item or of all", () => {
  assert.deepEqual(value(authorizationsOf(s0)), []);
  assert.equal(value(authorizationsOf(s1)).length, 1);
  assert.deepEqual(value(authorizationsOf(s1, "T-2")), []);
  assert.deepEqual(refused(authorizationsOf(writeExt(s1, AUTHORIZATION_KEY, []))), [
    "invalid-shape /book",
  ]);
});

/** The state with a recorded run of the item by this worker. */
const sent = (actor: string, role: string, itemId = "T-1", s: WorkflowState = s1) => {
  const attempt = { ...ref, itemId, attemptId: `a-${actor}` };
  return value(recordDispatch(s, { attempt, worker: { actor, role } }, at(2)));
};

test("N119: the list of workers must name everyone the evidence book knows for the item", () => {
  const state = sent("agent-9", "worker");
  for (const issuer of [{ by: "human" }, { by: "lead", actor: "agent-9" }])
    assert.deepEqual(problems(issuer, { state }), ["invalid-shape /workers"]);
  const all = [...workers, { actor: "agent-9", role: "worker" }];
  assert.deepEqual(problems({ by: "human" }, { state, workers: all }), []);
  assert.deepEqual(problems({ by: "lead", actor: "agent-9" }, { state, workers: all }), [
    "grant-denied /issuedBy/actor",
  ]);
  // a run of another item says nothing about this one
  const other = sent("agent-9", "worker", "T-2");
  assert.deepEqual(problems({ by: "lead", actor: "agent-9" }, { state: other }), []);
});

test("N120: a role of a recorded run has worked on the item, whatever the list calls it", () => {
  const state = sent("agent-3", "lead");
  const all = [...workers, { actor: "agent-3", role: "worker" }];
  const lead = { by: "lead", actor: "agent-9" };
  assert.deepEqual(problems(lead, { state, workers: all }), ["grant-denied /issuedBy"]);
  assert.deepEqual(problems(lead, { workers: all }), []);
});

test("N121: an evidence book that cannot be read, or lost a run, lets nobody issue", () => {
  const human = { by: "human" };
  const broken = writeExt(s1, EVIDENCE_KEY, null);
  assert.deepEqual(problems(human, { state: broken }), ["invalid-shape /book"]);
  const state = sent("agent-9", "worker");
  const gone = writeExt(state, EVIDENCE_KEY, { version: 1, items: {} });
  const at9 = `invalid-shape /events/${state.events.at(-1)!.seq}`;
  assert.deepEqual(problems(human, { state: gone }), [at9]);
});
