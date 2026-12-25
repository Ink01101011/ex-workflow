// Two gate decisions about one item, in each methodology (design spec 33.15)
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  addItem,
  clearBlocker,
  decide,
  getItem,
  init,
  moveItem,
  next,
  raisePending,
} from "../src/index.ts";
import type { Gate, Methodology, Stage, WorkflowState } from "../src/index.ts";
import { drive } from "../src/methodologies/drive/index.ts";
import { experimentation } from "../src/methodologies/experimentation/index.ts";
import { investigation } from "../src/methodologies/investigation/index.ts";
import { kanban } from "../src/methodologies/kanban/index.ts";
import { scrum } from "../src/methodologies/scrum/index.ts";
import { waterfall } from "../src/methodologies/waterfall/index.ts";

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
