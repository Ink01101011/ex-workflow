import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { deepFreeze } from "../common/deep-freeze.ts";
import { sampleProfile } from "../common/profiles/fixtures.ts";
import type { OperatorWord, Practice, Profile } from "../common/profiles/types.ts";
import { next } from "../core/brief.ts";
import { raisePending } from "../core/gates.ts";
import { clearBlocker, raiseBlocker } from "../core/items/blockers.ts";
import { addEvidence } from "../core/items/evidence.ts";
import { moveItem } from "../core/items/move.ts";
import { addItem, editItem } from "../core/items/record.ts";
import { appendEvent } from "../core/state.ts";
import type { ItemStatus, MethodologyName, WorkflowState } from "../core/types.ts";
import { experimentation } from "../methodologies/experimentation/index.ts";
import { investigation } from "../methodologies/investigation/index.ts";
import { kanban } from "../methodologies/kanban/index.ts";
import { scrum } from "../methodologies/scrum/index.ts";
import { waterfall } from "../methodologies/waterfall/index.ts";
import { validate, workflowStateSchema } from "../schema/index.ts";
import { currentTexts, type AuthorizationSetup } from "./authorization-current.ts";
import { relevantEvent } from "./authorization-events.ts";
import {
  approve,
  at,
  board,
  consume,
  currentOf,
  makeSetup,
  refused,
  request,
  value,
} from "./authorization.fixtures.ts";
import { trustedEvidence } from "./evidence-state.ts";
import { readExt, writeExt } from "./ext.ts";
import {
  planOf,
  planProblems,
  PROFILES_KEY,
  recordPlan,
  type PlanInput,
  type PlanSource,
} from "./profile-plan.ts";

type State = WorkflowState;
const SRM = "service-request-manager";
const setup = makeSetup(kanban());
const s0 = board(setup);
/** T-2 waits, as a bug that nobody has started. */
const s1 = deepFreeze(editItem(s0, "T-2", { type: "bug" }, SRM, at(2)));

const TESTS: Practice = { kind: "check", evidence: "test-run" };
const NOTES: Practice = { kind: "record", evidence: "notes", optional: true };
const profile = (over: Record<string, unknown> = {}): Profile =>
  sampleProfile({ id: "fix", practices: [TESTS, NOTES], ...over });
const V2 = profile({ version: 2, practices: [TESTS, { kind: "check", evidence: "lint" }] });
const source: PlanSource = { profiles: [profile(), V2], active: ["fix@1"] };
const newer: PlanSource = { ...source, active: ["fix@2"] };
const word = (over: Partial<OperatorWord> = {}): OperatorWord => ({
  by: "human",
  reason: "said so",
  ...over,
});
const put = (s: State, over: Partial<PlanInput> = {}, from = source, now = at(5)) =>
  recordPlan(deepFreeze(s), { item: "T-2", by: "human", ...over }, from, () => [], now);
const planned = (s: State, over: Partial<PlanInput> = {}, from = source): State =>
  value(put(s, over, from)).state;
const as = (s: State, status: ItemStatus, id = "T-2"): State => ({
  ...s,
  items: { ...s.items, [id]: { ...s.items[id]!, status } },
});
/** Records a plan for the item at work and changes nothing else, to see what the plan alone does. */
const under = (s: State, from: PlanSource): State => {
  const operator = word({ class: "bug-fix" });
  const { status } = s.items["T-1"]!;
  return as(planned(as(s, "review", "T-1"), { item: "T-1", operator }, from), status, "T-1");
};

test("P5: a plan is stored with one event that has the operator's name and reason", () => {
  const operator = word({ atLeast: "high", drop: ["record:notes"] });
  const s = planned(s1, { operator });
  assert.equal(s.events.length, s1.events.length + 1);
  const event = s.events.at(-1)!;
  const entry = value(planOf(s, "T-2"))!;
  assert.deepEqual([event.type, event.by, event.seq], ["profile.resolved", "human", entry.seq]);
  assert.deepEqual(event.payload, { item: "T-2", ...entry });
  assert.deepEqual(entry.plan.operator, operator);
  assert.deepEqual(entry.found, { level: "critical", assessment: null });
  assert.equal(entry.at, at(5));
  assert.deepEqual(planProblems(s, s.items["T-2"]!, source), []);
  assert.deepEqual(validate(workflowStateSchema, s), []);
  assert.equal(value(planOf(s, "T-1")), undefined);
  assert.equal(value(planOf(s, "constructor")), undefined);
});

test("P6: the same plan again is the same state; another plan is put beside the old one", () => {
  const s = planned(s1);
  const again = value(put(s, { by: "system" }));
  assert.equal(again.state, s);
  const operator = word({ reason: "the other version" });
  const other = planned(s, { operator }, newer);
  const entries = readExt<{ items: Record<string, unknown[]> }>(other, PROFILES_KEY)!.items["T-2"]!;
  assert.equal(entries.length, 2);
  assert.deepEqual(value(planOf(other, "T-2"))!.plan.profiles, ["fix@2"]);
  const back = planned(other, { operator });
  assert.deepEqual(value(planOf(back, "T-2"))!.plan, {
    ...value(planOf(s, "T-2"))!.plan,
    operator,
  });
  assert.equal(value(put(back, { operator })).state, back, "with the same word too");
  assert.equal(back.events.length, s.events.length + 2);
});

test("N42: a plan that lacks or loosens a row of the one before needs an operator's reason", () => {
  const A: Practice[] = [
    TESTS,
    { ...NOTES, optional: false },
    { kind: "review", evidence: "look", from: "medium" },
    { kind: "check", evidence: "lint", optional: true, from: "medium" },
    { kind: "approval", by: { capability: "approve-gate" }, from: "medium" },
    { kind: "action", action: "push", issuer: "human", use: "once", maxTtlMs: 1000 },
  ];
  const of = (practices: Practice[]): PlanSource => ({
    profiles: [profile({ practices })],
    active: ["fix@1"],
  });
  /** The rows of A with the one at `i` changed, or taken out. */
  const but = (i: number, over?: object) =>
    of(A.flatMap((p, n) => (n !== i ? [p] : over ? [{ ...p, ...over } as Practice] : [])));
  const s = planned(s1, {}, of(A));
  const weaker: [string, PlanSource, string][] = [
    ["a mandatory row", but(1), "record:notes"],
    ["a review", but(2), "review:look"],
    ["an optional row", but(3), "check:lint"],
    ["a review from a later level", but(2, { from: "high" }), "review:look"],
    ["a check from a later level", but(3, { from: "critical" }), "check:lint"],
    ["a row that is optional now", but(1, { optional: true }), "record:notes"],
    ["another capability", but(4, { by: { capability: "review" } }), "approval:approve-gate"],
    ["an issuer that is no person", but(5, { issuer: { capability: "review" } }), "action:push"],
    ["a grant for the attempt", but(5, { use: "attempt" }), "action:push"],
    ["a longer grant", but(5, { maxTtlMs: 1001 }), "action:push"],
  ];
  const before = value(planOf(s, "T-2"))!;
  for (const [name, from, key] of weaker) {
    const said = put(s, {}, from);
    assert.deepEqual(refused(said), ["grant-denied /operator"], name);
    assert.ok(!said.ok && said.rejections[0]!.message.includes(` ${JSON.stringify(key)}:`), name);
    // the way out: an operator with a reason; what went is kept as it was
    const next = value(planOf(planned(s, { operator: word() }, from), "T-2"))!;
    const row = before.plan.requirements.find((r) => r.key === key);
    assert.deepEqual(next.gone, [row], name);
    assert.equal(next.plan.operator!.reason, "said so");
  }
  const stronger: [string, PlanSource][] = [
    ["one row more", of([...A, { kind: "check", evidence: "more" }])],
    ["an earlier level", but(2, { from: "low" })],
    ["mandatory now", but(3, { optional: false })],
    ["a shorter grant", but(5, { maxTtlMs: 999 })],
  ];
  for (const [name, from] of stronger) {
    const next = value(planOf(planned(s, {}, from), "T-2"))!;
    assert.ok(!Object.hasOwn(next, "gone"), name);
  }
  // another title or advice asks for nothing less
  assert.ok(put(s, {}, of([...A, { kind: "advice", text: "be kind" }])).ok);
});

test("N42: what the operator asked for beyond the profiles does not go without a word either", () => {
  const s = planned(s1, { operator: word({ atLeast: "high" }) });
  assert.deepEqual(refused(put(s)), ["grant-denied /operator"]);
  const next = planned(s, { operator: word({ reason: "low after all" }) });
  assert.deepEqual(
    value(planOf(next, "T-2"))!.gone!.map((r) => r.key),
    ["approval:human", "review:security-review"],
  );
  // the event has it, and the book is good
  assert.deepEqual(next.events.at(-1)!.payload, { item: "T-2", ...value(planOf(next, "T-2"))! });
  const stored = JSON.parse(JSON.stringify(next)) as State;
  assert.deepEqual(value(planOf(stored, "T-2")), value(planOf(next, "T-2")));
  // a word that nobody may give changes nothing
  assert.deepEqual(refused(put(s, { operator: word({ by: "clerk" }) })), [
    "grant-denied /operator/by",
  ]);
});

test("the level known at the time comes from an independent assessment only", () => {
  const assess = (by: string) =>
    addEvidence(
      s1,
      "T-2",
      { kind: "risk-assessment", ref: "r.json", by, data: { level: "low", factors: [] } },
      at(3),
    );
  assert.deepEqual(value(planOf(planned(assess("human")), "T-2"))!.found, {
    level: "low",
    assessment: "r.json",
  });
  assert.deepEqual(value(planOf(planned(assess("clerk")), "T-2"))!.found, {
    level: "critical",
    assessment: null,
  });
});

test("N15: who overrides is a person or a role that may approve and does not work on the item", () => {
  const said = (over: object, s = s1) =>
    refused(put(s, { operator: { ...word(), ...over } as OperatorWord }));
  assert.deepEqual(said({ by: "" }), ["invalid-shape /operator/by"]);
  assert.deepEqual(said({ reason: "" }), ["invalid-shape /operator/reason"]);
  for (const by of ["clerk", "nobody", "system", "constructor"])
    assert.deepEqual(said({ by }), ["grant-denied /operator/by"], by);
  assert.ok(put(s1, { operator: word({ by: "lead" }) }).ok);
  const own = editItem(s1, "T-2", { role: "lead" }, SRM, at(3));
  assert.deepEqual(said({ by: "lead" }, own), ["grant-denied /operator/by"]);
  assert.ok(put(own, { operator: word({ by: "gatekeeper" }) }).ok);
  for (const by of ["", "nobody", "constructor", 1] as string[])
    assert.deepEqual(refused(put(s1, { by })), ["unknown-key /by"]);
  for (const by of ["system", "clerk"]) assert.ok(put(s1, { by }).ok, by);
});

test("N16: no plan is recorded under a run, an open question, for a closed item or a question", () => {
  for (const status of ["in_progress", "awaiting_human", "done", "dropped"] as const)
    assert.deepEqual(refused(put(as(s1, status))), ["unsupported-transition /item/status"], status);
  for (const status of ["todo", "blocked", "review"] as const)
    assert.ok(put(as(s1, status)).ok, status);
  const asked = addItem(s1, { id: "Q-1", title: "why?", type: "question" }, SRM, at(3));
  const operator = word({ class: "bug-fix" });
  assert.deepEqual(refused(put(asked, { item: "Q-1", operator })), [
    "unsupported-transition /item/type",
  ]);
  for (const item of ["T-9", "constructor", 1] as string[])
    assert.deepEqual(refused(put(s1, { item })), ["unknown-key /item"]);
  const gate = {
    id: "g",
    requires: ["human" as const],
    evidence: [],
    onFail: { action: "block" as const },
  };
  const { stage } = s1.items["T-2"]!;
  const gated = { ...s1, stages: s1.stages.map((x) => (x.id === stage ? { ...x, gate } : x)) };
  const pending = raisePending(
    gated,
    { kind: "gate", item: "T-2", gate: "g", question: "ok?" },
    at(3),
  );
  assert.deepEqual(refused(put(pending)), ["unsupported-transition /item/status"]);
});

test("an open blocker does not stop a plan, in whatever status it left the item", () => {
  const blocked = raiseBlocker(s1, "T-2", "wait", "human", SRM, at(3));
  assert.equal(blocked.items["T-2"]!.status, "blocked");
  const s = planned(blocked);
  // the plan clears nothing: the item stays as it was
  assert.deepEqual(s.items, blocked.items);
  const byHand = moveItem(blocked, "T-2", { status: "todo" }, "human", at(4));
  assert.equal(byHand.items["T-2"]!.blockers.filter((b) => !b.clearedAt).length, 1);
  assert.ok(put(byHand).ok);
  assert.deepEqual(planProblems(s, s.items["T-2"]!, source), []);
});

test("a queued attempt keeps its plan; once a blocker took the item out, its grant starts nothing", () => {
  const operator = word({ class: "bug-fix" });
  // `next()` has put the item to work already, though its attempt only waits for the grant
  const queued = approve(request(s0, setup), setup);
  assert.deepEqual(refused(put(queued, { item: "T-1", operator })), [
    "unsupported-transition /item/status",
  ]);
  const blocked = raiseBlocker(queued, "T-1", "wait", "human", SRM, at(4));
  const s = clearBlocker(
    planned(blocked, { item: "T-1", operator }),
    "T-1",
    "T-1-b1",
    "human",
    at(5),
  );
  const again = next(s, setup.methodology, { now: at(5) }).state;
  assert.equal(again.items["T-1"]!.status, "in_progress");
  // the grant was for the run that the blocker ended; the new run asks again
  const current = currentOf(again, setup, 5);
  assert.deepEqual(refused(consume(again, setup, current)), ["grant-denied /item/run"]);
});

test("N17: a stored book that does not agree with the log stops every reader", () => {
  const s = planned(s1);
  const book = readExt<object>(s, PROFILES_KEY);
  const edited = structuredClone(book) as { items: Record<string, { by: string }[]> };
  edited.items["T-2"]![0]!.by = "lead";
  const states: [string, State][] = [
    ["gone", writeExt(s, PROFILES_KEY, undefined)],
    ["malformed", writeExt(s, PROFILES_KEY, { version: 1 })],
    ["edited", writeExt(s, PROFILES_KEY, edited)],
    ["null", writeExt(s1, PROFILES_KEY, null)],
  ];
  for (const [name, bad] of states) {
    assert.equal(planOf(bad, "T-2").ok, false, name);
    const read = planOf(bad, "T-2");
    const why = read.ok ? [] : read.rejections;
    const got = put(bad);
    assert.deepEqual(got.ok ? [] : got.rejections, why, name);
    assert.deepEqual(planProblems(bad, bad.items["T-2"]!, source), why, name);
    const texts = refused(currentTexts(bad, setup, "T-1"));
    assert.ok(texts.length > 0 && texts.every((x) => x.includes(" /current/profile/")), name);
  }
});

test("N17: a good reading is kept for the same book and the same log only", () => {
  const s = planned(s1);
  const entry = value(planOf(s, "T-2"))!;
  assert.equal(value(planOf(s, "T-2")), entry, "read once");
  assert.ok(Object.isFrozen(entry.plan.requirements), "nobody can change what others get");
  const without = { ...s, events: s.events.slice(0, -1) };
  assert.deepEqual(refused(planOf(without, "T-2")), ["invalid-shape /book/items/T-2/0"]);
  const events = [...s.events];
  const open = { ...s, events };
  assert.ok(planOf(open, "T-2").ok);
  const last = events.pop()!;
  assert.equal(planOf(open, "T-2").ok, false, "a shorter log");
  events.push({ ...last, payload: null });
  assert.equal(planOf(open, "T-2").ok, false, "another last event");
  // two plans: the older event is changed, the last one is the same object
  const two = planned(s, { operator: word() }, newer);
  assert.ok(planOf(two, "T-2").ok);
  const older = two.events.findIndex((e) => e.type === "profile.resolved");
  const changed = two.events.map((e, i) => (i === older ? { ...e, payload: null } : e));
  assert.equal(planOf({ ...two, events: changed }, "T-2").ok, false, "another list");
  const list = [...two.events];
  const inPlace = { ...two, events: list };
  assert.ok(planOf(inPlace, "T-2").ok);
  list.splice(older, 1);
  assert.equal(planOf(inPlace, "T-2").ok, false, "one event less in the same list");
});

test("N45: the book just written is known, and is the one a reader of the file gets", () => {
  const s = planned(s1);
  const written = () =>
    readExt<{ items: Record<string, unknown[]> }>(s, PROFILES_KEY)!.items["T-2"]!;
  assert.equal(value(planOf(s, "T-2")), written()[0], "not read a second time");
  assert.throws(() => written().pop(), TypeError, "so nobody may change it");
  // from the file it is read and compared with the log, and says the same
  const file = JSON.parse(JSON.stringify(s)) as State;
  assert.deepEqual(value(planOf(file, "T-2")), written()[0]);
  assert.equal(value(planOf(file, "T-2")), value(planOf(file, "T-2")), "read once");
  // it is known for this log only
  assert.equal(planOf({ ...s, events: s.events.slice(0, -1) }, "T-2").ok, false);
});

test("N18: an approval of plan A is denied by its digest at B and by the event at A", () => {
  const a = under(s0, source);
  const granted = approve(request(a, setup), setup);
  assert.ok(consume(granted, setup, currentOf(granted, setup, 5)).ok);
  const b = under(granted, newer);
  const old = currentOf(granted, setup, 5);
  const digests = (s: State) => {
    const { brief, profile: rules } = currentOf(s, setup, 5);
    return [brief.digest, rules.digest];
  };
  assert.deepEqual(refused(consume(b, setup, old)), ["grant-denied /current/profile"]);
  assert.equal(digests(b)[0], digests(a)[0], "the brief is the same");
  assert.notEqual(digests(b)[1], digests(a)[1]);
  const again = under(b, source);
  assert.deepEqual(digests(again), digests(a));
  assert.deepEqual(refused(consume(again, setup, currentOf(again, setup, 5))), [
    "grant-denied /revision",
  ]);
  // the plan of another item says nothing about this one
  const other = planned(editItem(granted, "T-2", { type: "bug" }, SRM, at(4)));
  assert.deepEqual(digests(other), digests(a));
  assert.ok(consume(other, setup, currentOf(other, setup, 5)).ok);
});

test("N20: a profile.resolved that cannot be read may be about any item", () => {
  const item = s0.items["T-1"]!;
  const since = s0.events.at(-1)!.seq;
  const event = (payload: unknown) =>
    relevantEvent(appendEvent(s0, "profile.resolved", "x", payload, at(3)), setup, item, since);
  for (const payload of [null, undefined, "T-2", [], {}, { item: 1 }, { item: "T-1" }])
    assert.ok(event(payload), JSON.stringify(payload));
  assert.equal(event({ item: "T-2" }), undefined);
});

test("a plan holds for the versions it names, active or not, and for the item as it is", () => {
  const s = planned(s1);
  const item = s.items["T-2"]!;
  assert.deepEqual(planProblems(s, item, newer), [], "a newer version is active");
  const problems = (from: PlanSource, i = item) =>
    planProblems(s, i, from).map((r) => `${r.code} ${r.path}`);
  assert.deepEqual(problems({ profiles: [V2], active: ["fix@2"] }), ["unknown-key /plan/profiles"]);
  assert.match(planProblems(s, item, { profiles: [], active: [] })[0]!.message, /"fix@1"/);
  const otherContent = profile({ practices: [TESTS] });
  assert.deepEqual(problems({ ...source, profiles: [otherContent] }), ["stale-evidence /plan"]);
  assert.deepEqual(problems(source, { ...item, type: "task" }), ["invalid-shape /class"]);
  assert.deepEqual(problems(source, { ...item, type: "task", tags: ["class:bug-fix"] }), []);
  assert.deepEqual(problems(source, { ...item, tags: ["class:x"] }), ["unknown-key /item/tags/0"]);
  assert.deepEqual(problems(source, s.items["T-1"]!), ["invalid-shape /plan"]);
  assert.match(planProblems(s, s.items["T-1"]!, source)[0]!.message, /has no plan/);
  assert.deepEqual(problems(null as never), ["invalid-shape /plan"]);
});

test("what is active is one known version each, and the check of the site can refuse", () => {
  const active = (...refs: string[]) => refused(put(s1, {}, { ...source, active: refs }));
  assert.deepEqual(active("fix@3"), ["unknown-key /active"]);
  assert.deepEqual(active("fix@1", "fix@2"), ["invalid-shape /profiles/1"]);
  assert.deepEqual(active(), ["invalid-shape /profiles"]);
  const twice = { profiles: [profile(), profile({ practices: [TESTS] })], active: ["fix@1"] };
  assert.deepEqual(refused(put(s1, {}, twice)), ["unknown-key /active"]);
  const misfit = [{ code: "invalid-shape" as const, path: "/requirements/x", message: "no" }];
  const input = { item: "T-2", by: "human" };
  assert.deepEqual(refused(recordPlan(s1, input, source, () => misfit, at(5))), [
    "invalid-shape /requirements/x",
  ]);
  const fails = () => {
    throw new Error("no");
  };
  assert.deepEqual(refused(recordPlan(s1, input, source, fails, at(5))), ["invalid-shape /"]);
  for (const from of [null, {}, { profiles: [profile()] }] as unknown as PlanSource[])
    assert.deepEqual(refused(put(s1, {}, from ?? (null as never))), ["invalid-shape /"]);
  for (const now of ["", "2026-12-28", "2026-13-28T09:00:00.000Z", 1] as string[])
    assert.deepEqual(refused(put(s1, {}, source, now)), ["invalid-shape /now"]);
});

test("P7: the states of older releases give the texts they gave before there were plans", () => {
  const all = { scrum, kanban, waterfall, investigation, experimentation };
  const dir = new URL("../../test/fixtures/compat/", import.meta.url);
  // no Array#toSorted: the tests run on Node 18
  // oxlint-disable-next-line unicorn/no-array-sort
  const names = (d: URL) => readdirSync(d).sort();
  const seen: unknown[] = [];
  // these states were added after the digest below was taken
  const later = ["1.4.2", "1.5.0", "1.5.1"];
  for (const version of names(dir).filter((v) => !later.includes(v)))
    for (const name of names(new URL(`${version}/`, dir)) as (keyof typeof all)[]) {
      const file = new URL(`${version}/${name}/state.json`, dir);
      const s = JSON.parse(readFileSync(file, "utf8")) as State;
      const using: AuthorizationSetup<MethodologyName> = makeSetup(all[name]() as never);
      for (const item of Object.values(s.items)) {
        const texts = currentTexts(s, using, item.id);
        const evidence = trustedEvidence(s, item, item.stage, "security-review");
        seen.push([texts, evidence, relevantEvent(s, using, item, 5)?.seq ?? null]);
      }
    }
  assert.equal(seen.length, 98);
  // taken before the first line about plans was written
  assert.equal(
    createHash("sha256").update(JSON.stringify(seen)).digest("hex"),
    "eb9b3096507d5b11a459492f4d780e52e08f216e8af7adb87201273c8df0e0c1",
  );
});
