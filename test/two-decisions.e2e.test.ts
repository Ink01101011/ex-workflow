// Two gate decisions about one item, in each methodology (design spec 33.15)
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  addItem,
  clearBlocker,
  decide,
  getItem,
  init,
  moveItem,
  next,
  raiseBlocker,
  raisePending,
} from "../src/index.ts";
import type { Gate, Methodology, Stage, WorkflowState } from "../src/index.ts";
import { drive } from "../src/methodologies/drive/index.ts";
import { experimentation } from "../src/methodologies/experimentation/index.ts";
import { investigation } from "../src/methodologies/investigation/index.ts";
import { kanban } from "../src/methodologies/kanban/index.ts";
import { scrum } from "../src/methodologies/scrum/index.ts";
import { waterfall } from "../src/methodologies/waterfall/index.ts";
import { validate, workflowStateSchema } from "../src/schema/index.ts";

const T0 = "2026-12-25T00:00:00.000Z";
type Decision = "approve" | "reject";

const place = (s: WorkflowState<string>) => {
  const { stage, status } = getItem(s, "A");
  return `${stage}/${status}`;
};
const count = (s: WorkflowState<string>, type: string) =>
  s.events.filter((e) => e.type === type).length;
const turns = (s: WorkflowState<string>) => s.iterations[0]?.spent.turns ?? 0;

/** What two decisions about A lead to, against what one leads to, from the state `s`. */
function twoAsOne<N extends string>(m: Methodology<unknown, N>, s: WorkflowState<N>, why: string) {
  const ask = (state: WorkflowState<N>) =>
    raisePending(state, { kind: "gate", item: "A", question: "go on?" }, T0);
  const say = (state: WorkflowState<N>, id: string, decision: Decision) =>
    decide(
      JSON.parse(JSON.stringify(state)) as WorkflowState<N>,
      id,
      decision,
      "human",
      "n",
      T0,
      m,
    );
  const unblock = (state: WorkflowState<N>) =>
    getItem(state, "A")
      .blockers.filter((b) => !b.clearedAt)
      .reduce((x, b) => clearBlocker(x, "A", b.id, "human", T0, undefined, m), state);

  const one = ask(s);
  const two = ask(one);
  const waits = place(one);
  assert.match(waits, /awaiting_human$/, why);
  const approved = say(one, "p1", "approve");
  const rejected = say(one, "p1", "reject");
  assert.notEqual(place(approved), waits, why);

  for (const [first, second] of [
    ["p1", "p2"],
    ["p2", "p1"],
  ] as const) {
    const half = say(two, first, "approve");
    assert.equal(place(half), waits, `${why}: it waits for ${second}`);
    assert.deepEqual(
      half.pending.map((p) => p.id),
      [second],
    );
    const both = say(half, second, "approve");
    assert.equal(place(both), place(approved), `${why}: both approved`);
    assert.equal(count(both, "gate.passed"), 2, why);
    assert.equal(count(both, "item.released"), count(approved, "item.released"), why);
    assert.equal(turns(both), turns(approved), `${why}: one run is charged once`);

    for (const state of [say(two, first, "reject"), say(half, second, "reject")]) {
      assert.equal(place(state), place(rejected), `${why}: rejected`);
      assert.deepEqual(state.pending, [], `${why}: nothing is left to decide`);
      assert.equal(place(unblock(state)), place(unblock(rejected)), `${why}: back to work`);
      assert.equal(turns(state), turns(rejected), why);
    }
    assert.deepEqual(
      say(two, first, "reject")
        .events.filter((e) => e.type === "pending.dropped")
        .map((e) => e.payload),
      [{ id: second, item: "A", reason: `"${first}" was rejected` }],
      why,
    );
  }
  return approved;
}

function holding<N extends string>(
  m: Methodology<unknown, N>,
  config: object,
  by: string,
  stages?: Stage[],
): WorkflowState<N> {
  const s = init({ methodology: m, config, now: T0, ...(stages && { stages }) }).state;
  const phase = m.name === "waterfall" ? { phase: "requirements" } : {};
  return addItem(s, { id: "A", title: "a", weight: 1, acceptance: ["ok"], ...phase }, by, T0);
}

const EACH: Array<[Methodology<unknown, string>, object, string]> = [
  [scrum(), { sprintBudget: { turns: 9 }, productGoal: "g", definitionOfDone: [] }, "human"],
  [kanban(), {}, "human"],
  [waterfall(), { phases: [{ id: "requirements" }] }, "human"],
  [investigation(), { question: "why", maxRounds: 2, budget: { turns: 5 } }, "investigator"],
  [
    experimentation(),
    {
      objective: "latency",
      direction: "minimize",
      tieBreak: "candidate-id",
      concurrencyCap: 1,
      maxCandidates: 2,
      candidateBudget: { turns: 5 },
      totalBudget: { turns: 5 },
    },
    "coordinator",
  ],
  [drive(), {}, "planner"],
] as unknown as Array<[Methodology<unknown, string>, object, string]>;

test("in each stage of each methodology two approvals move an item once, and one rejection is enough", () => {
  for (const [m, config, by] of EACH) {
    const s = holding(m, config, by);
    const last = s.stages.at(-1)!.id;
    for (const { id: stage } of s.stages.filter((x) => x.id !== last))
      for (const status of ["todo", "in_progress"] as const) {
        const at = getItem(s, "A");
        const there =
          at.stage === stage && at.status === status
            ? s
            : moveItem(s, "A", { stage, status }, "human", T0);
        twoAsOne(m, there, `${m.name} ${stage} ${status}`);
      }
  }
});

test("a human gate of a stage and a second question: the gate's onFail decides where a rejection leads", () => {
  for (const onFail of ["block", "return-to"] as const)
    for (const [m, config, by] of EACH) {
      const plain = holding(m, config, by);
      const [first, second] = plain.stages as [Stage, Stage];
      const gate: Gate = {
        id: "ship",
        requires: ["human"],
        evidence: [],
        onFail: onFail === "block" ? { action: onFail } : { action: onFail, stage: first.id },
      };
      const stages = plain.stages.map((x) => (x.id === second.id ? { ...x, gate } : x));
      const s = moveItem(
        holding(m, config, by, stages),
        "A",
        { stage: second.id, status: "in_progress" },
        "human",
        T0,
      );
      twoAsOne(m, s, `${m.name} ${onFail}`);
    }
});

test("a running unit of a job is charged once and leaves nothing open", () => {
  const m = drive();
  let s = init({ methodology: m, config: {}, now: T0 }).state;
  s = m.ceremonies["open"]!(s, {
    by: "planner",
    now: T0,
    job: { id: "job1", goal: "g" },
    units: [{ item: { id: "A", title: "a" } }],
  }).state;
  s = next(s, m, { now: T0 }).state;
  const approved = twoAsOne(m, s, "drive running");
  assert.equal(place(approved), "done/done");
  assert.equal(turns(approved), 1);
});

test("a decision left open on a finished item by an older release can be approved", () => {
  for (const [m, config, by] of EACH) {
    const s = holding(m, config, by);
    let old = raisePending(s, { kind: "gate", item: "A", question: "?" }, T0);
    old = moveItem(old, "A", { stage: s.stages.at(-1)!.id, status: "done" }, "human", T0);
    const after = decide(old, "p1", "approve", "human", "", T0, m);
    assert.equal(getItem(after, "A").status, "done", m.name);
    assert.deepEqual(after.pending, [], m.name);
  }
});

test("a decision that is no gate does not hold the item, and is not closed by a rejection", () => {
  const m = kanban();
  let s = holding(m, {}, "human");
  const free = decide(
    raisePending(s, { kind: "gate", item: "A", question: "?" }, T0),
    "p1",
    "approve",
    "human",
    "",
    T0,
    m,
  );
  s = raisePending(s, { kind: "gate", item: "A", question: "?" }, T0);
  s = raisePending(s, { kind: "decision", item: "A", question: "?" }, T0);
  assert.equal(
    place(decide(s, "p1", "approve", "human", "", T0, m)),
    place(free),
    "it moves as with one",
  );
  const left = decide(s, "p1", "reject", "human", "", T0, m).pending;
  assert.deepEqual(
    left.map((p) => p.id),
    ["p2"],
  );
});

test("a gate decision about another item, or about none, neither holds the item nor is closed", () => {
  const m = kanban();
  let s = addItem(holding(m, {}, "human"), { id: "B", title: "b" }, "human", T0);
  s = raisePending(s, { kind: "gate", item: "A", question: "?" }, T0);
  const waits = place(s);
  s = raisePending(s, { kind: "gate", item: "B", question: "?" }, T0);
  s = raisePending(s, { kind: "gate", question: "?" }, T0);
  for (const decision of ["approve", "reject"] as const) {
    const after = decide(s, "p1", decision, "human", "", T0, m);
    assert.notEqual(place(after), waits, decision);
    assert.deepEqual(
      after.pending.map((p) => p.id),
      ["p2", "p3"],
      decision,
    );
  }
});

const m4 = kanban();
const raise = (kind: "gate" | "decision") => (s: WorkflowState) =>
  raisePending(s, { kind, item: "A", question: "?" }, T0);
const answer = (id: string, decision: Decision) => (s: WorkflowState) =>
  decide(s, id, decision, "human", "n", T0, m4);
const block = (s: WorkflowState) => raiseBlocker(s, "A", "b", "human", "human", T0);
const unblock = (s: WorkflowState) =>
  clearBlocker(
    s,
    "A",
    getItem(s, "A").blockers.find((b) => !b.clearedAt)!.id,
    "human",
    T0,
    undefined,
    m4,
  );
const after = (s: WorkflowState, ...steps: Array<(s: WorkflowState) => WorkflowState>) =>
  steps.reduce((x, step) => step(x), s);
const starts = (s: WorkflowState) => next(s, m4, { now: T0 }).briefs.map((b) => b.item.id);

test("an item whose last decision is no gate goes back to work", () => {
  const ready = moveItem(
    holding(m4, {}, "human"),
    "A",
    { stage: "ready", status: "todo" },
    "human",
    T0,
  );
  const run = next(ready, m4, { now: T0 }).state;
  assert.equal(place(run), "dev/in_progress");
  const ask = raise("decision");
  for (const say of ["approve", "reject"] as const) {
    // the run was stopped: it is started again from where it was pulled
    const stopped = after(run, ask, answer("p1", say));
    assert.equal(place(stopped), "ready/todo", say);
    assert.equal(count(stopped, "item.released"), 1);
    // a gate was rejected before: its stage is done again, by a role chosen anew
    const both = after(run, raise("gate"), ask, answer("p1", "reject"), unblock);
    assert.equal(place(both), "dev/awaiting_human");
    assert.equal(getItem(both, "A").role, getItem(run, "A").role);
    const redo = after(both, answer("p2", say));
    assert.equal(place(redo), "dev/todo", say);
    assert.equal(getItem(redo, "A").role, undefined);
    assert.equal(place(after(run, ask, block, unblock, answer("p1", say))), "dev/todo", say);
    // an open blocker still holds it
    const held = after(run, block, ask, answer("p1", say));
    assert.equal(place(held), "ready/blocked", say);
    assert.deepEqual(starts(held), []);
    assert.equal(place(unblock(held)), "ready/todo", say);
    for (const s of [stopped, redo, unblock(held)]) assert.deepEqual(starts(s), ["A"], say);
  }
  // it did not run: it waits as before, also in a later stage than the one its last run began in
  for (const status of ["todo", "review"] as const) {
    const later = moveItem(run, "A", { stage: "review", status }, "human", T0);
    assert.equal(place(after(later, ask, answer("p1", "approve"))), `review/${status}`);
    assert.equal(place(after(later, ask, ask, answer("p1", "approve"))), "review/awaiting_human");
    assert.equal(
      place(after(later, block, ask, answer("p1", "reject"), unblock)),
      `review/${status}`,
    );
  }
  // without the methodology too
  assert.equal(place(decide(ask(run), "p1", "approve", "human", "", T0)), "ready/todo");
});

test("a methodology that moves the item itself after a decision is not overruled", () => {
  const own: Methodology = {
    ...m4,
    afterDecide: (s, { item }, _decision, by, _note, now) =>
      moveItem(s, item!, { stage: "dev", status: "todo" }, by, now),
  };
  const s = raise("decision")(holding(m4, {}, "human"));
  assert.equal(place(decide(s, "p1", "approve", "human", "", T0, own)), "dev/todo");
});

const m142 = scrum();
const HUMAN: Gate = {
  id: "ship",
  requires: ["human"],
  evidence: [],
  onFail: { action: "block" },
};
/**
 * A was moved on to its review by the first of two approvals, and `p2` is still open. B is `todo`
 * since a blocker was cleared, and `p3` about it is open.
 */
const left142 = JSON.parse(
  await readFile(new URL("fixtures/two-gates/scrum.json", import.meta.url), "utf8"),
) as WorkflowState;

test("a second gate decision that 1.4.2 left open skips no stage", () => {
  assert.deepEqual(validate(workflowStateSchema, left142), []);
  assert.equal(place(left142), "review/review");
  const say = (s: WorkflowState, id: string, decision: Decision) =>
    decide(s, id, decision, "human", "n", T0, m142);
  const reviewed = next(left142, m142, { now: T0, items: ["A"] }).state;
  assert.equal(place(reviewed), "review/in_progress");
  for (const decision of ["approve", "reject"] as const)
    for (const s of [left142, reviewed]) {
      const later = say(s, "p2", decision);
      assert.equal(place(later), place(s), decision);
      assert.deepEqual(
        later.pending.map((p) => p.id),
        ["p3"],
      );
      assert.deepEqual(getItem(later, "A"), getItem(s, "A"));
      assert.deepEqual(
        later.events
          .slice(s.events.length)
          .map((e) => [e.type, (e.payload as { gate: null }).gate]),
        [
          ["pending.decided", null],
          [decision === "approve" ? "gate.passed" : "gate.failed", null],
        ],
      );
    }
  // nor when something else holds the review meanwhile
  const blocked = raiseBlocker(left142, "A", "b", "human", "human", T0);
  assert.equal(place(say(blocked, "p2", "approve")), "review/blocked");
  const asked = raisePending(left142, { kind: "decision", item: "A", question: "?" }, T0);
  const p4 = asked.pending.at(-1)!.id;
  const waits = say(asked, "p2", "approve");
  assert.equal(place(waits), "review/awaiting_human");
  assert.equal(place(say(waits, p4, "approve")), "review/review");
  const again = raiseBlocker(left142, "B", "b", "human", "human", T0);
  assert.equal(getItem(say(again, "p3", "approve"), "B").stage, getItem(left142, "B").stage);
  // the gate of the stage the item is in now was not asked, so it did not pass
  const stages = left142.stages.map((x) => (x.id === "review" ? { ...x, gate: HUMAN } : x));
  const passed = say({ ...left142, stages }, "p2", "approve").events.at(-1)!;
  assert.deepEqual([passed.type, passed.payload], ["gate.passed", { item: "A", gate: null }]);
  // and it does not hold back the approval of a question about the review
  const gate = raisePending(left142, { kind: "gate", item: "A", question: "?" }, T0);
  assert.equal(place(say(gate, p4, "approve")), "done/done");
});

test("an answer that comes after the item went on is recorded only", () => {
  const call = (s: WorkflowState, name: string) =>
    m142.ceremonies[name]!(s, { by: "human", now: T0, items: ["B"], goalImpact: "none" }).state;
  let s = raisePending(left142, { kind: "gate", item: "B", question: "?" }, T0);
  const { id } = s.pending.at(-1)!;
  s = call(call(s, "uncommit"), "commit");
  s = next(s, m142, { now: T0, items: ["B"] }).state;
  assert.equal(getItem(s, "B").status, "in_progress");
  assert.ok(s.pending.some((p) => p.id === id));
  for (const decision of ["approve", "reject"] as const)
    assert.deepEqual(getItem(decide(s, id, decision, "human", "", T0, m142), "B"), getItem(s, "B"));
});

test("no answer changes an item that is done or dropped", () => {
  for (const status of ["done", "dropped"] as const)
    for (const [m, config, by] of EACH)
      for (const decision of ["approve", "reject"] as const) {
        let s = holding(m, config, by);
        for (const kind of ["gate", "gate", "decision"] as const)
          s = raisePending(s, { kind, item: "A", question: "?" }, T0);
        const stage = status === "done" ? s.stages.at(-1)!.id : getItem(s, "A").stage;
        s = moveItem(s, "A", { stage, status }, "human", T0);
        for (const { id } of s.pending) {
          const later = decide(s, id, decision, "human", "", T0, m);
          assert.deepEqual(getItem(later, "A"), getItem(s, "A"), `${m.name} ${status} ${decision}`);
          assert.equal(later.pending.length, 2, `${m.name}: only ${id} is answered`);
          // nor in a state whose log does not say when it was asked
          const bare = decide({ ...s, events: [] }, id, decision, "human", "", T0, m);
          assert.deepEqual(getItem(bare, "A"), getItem(s, "A"), m.name);
        }
      }
});
