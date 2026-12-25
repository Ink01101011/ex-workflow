// Which questions go with which work when a sprint ends or begins (design spec section 33.11)
import { test } from "node:test";
import assert from "node:assert/strict";
import { next } from "../../core/brief.ts";
import { complete } from "../../core/complete.ts";
import { dropItem } from "../../core/items/drop.ts";
import { raiseBlocker } from "../../core/items/blockers.ts";
import { addItem, editItem, getItem } from "../../core/items/record.ts";
import { init } from "../../core/methodology.ts";
import type { Verdict, WorkflowState } from "../../core/types.ts";
import { scrum } from "./index.ts";

const T0 = "2026-12-25T00:00:00.000Z";
const m = scrum();
const run = (s: WorkflowState, name: string, by: string, input: object) =>
  m.ceremonies[name]!(s, { by, now: T0, ...input }).state;
/** Plans the items; between two sprints the retrospective and the new estimates come first. */
function plan(s: WorkflowState, ...items: string[]) {
  if (s.iterations.length) {
    s = run(s, "retro", "scrum-master", { lessons: [] });
    s = run(s, "refine", "developer", { reestimate: items });
  }
  return run(s, "plan", "scrum-master", { goal: "g", items });
}
const close = (s: WorkflowState) => run(s, "review", "human", { accepted: true });
const drop = (s: WorkflowState, item: string) =>
  dropItem(s, m, { item, by: "product-owner", reason: "cut" }, T0).state;

/** Start the item and end its run with the verdict. */
function turn(s: WorkflowState, id: string, verdict: Verdict) {
  const r = next(s, m, { now: T0, items: [id] });
  assert.equal(r.briefs[0]?.item.id, id, `${id} did not start: ${JSON.stringify(r.skipped)}`);
  const role = r.briefs[0]!.role.id;
  return complete(
    r.state,
    m,
    { item: id, role, produced: [], notes: "n", do_not: [], open_questions: ["why?"], verdict },
    {
      item: id,
      role,
      model: "m",
      tokensIn: 1,
      tokensOut: 1,
      durationMs: 1,
      startedAt: T0,
      endedAt: T0,
    },
    T0,
  ).state;
}

function sprint(...items: string[]) {
  const config = { sprintBudget: { turns: 50 }, productGoal: "p", definitionOfDone: [] };
  let s = init({ methodology: m, config, now: T0 }).state;
  for (const id of ["A", "B"])
    s = addItem(s, { id, title: id, weight: 1, acceptance: ["ok"] }, "product-owner", T0);
  return plan(s, ...items);
}
const at = (s: WorkflowState, id: string) => {
  const { stage, status, iteration } = getItem(s, id);
  return [stage, status, iteration];
};
const closed = (s: WorkflowState) =>
  s.events.filter((e) => e.type === "sprint.closed").at(-1)!.payload as {
    carriedQuestions: string[];
  };

/** A asks A-q1, whose answerer asks A-q1-q1, whose answerer asks once more. */
const chain = () =>
  ["A", "A-q1", "A-q1-q1"].reduce((s, id) => turn(s, id, "escalate"), sprint("A", "B"));

test("a question about a question moves on with the work, which is finished in the next sprint", () => {
  let s = close(chain());
  const questions = ["A-q1", "A-q1-q1", "A-q1-q1-q1"];
  assert.deepEqual(closed(s).carriedQuestions, questions);
  for (const id of questions) assert.deepEqual(at(s, id), ["backlog", "todo", undefined]);
  s = plan(s, "A");
  for (const id of questions) assert.deepEqual(at(s, id), ["sprint", "todo", "S2"]);
  for (const id of [...questions].reverse()) s = turn(s, id, "done");
  s = turn(s, "A", "done");
  assert.equal(getItem(s, "A").status, "review");
});

test("a state in which an older release left the inner question behind is repaired by the next plan", () => {
  const s = close(chain());
  const stuck = { ...s.items["A-q1-q1"]!, stage: "sprint", iteration: "S1" };
  const old = { ...s, items: { ...s.items, "A-q1-q1": stuck } };
  assert.deepEqual(at(plan(old, "A"), "A-q1-q1"), ["sprint", "todo", "S2"]);
});

test("the questions of a dropped item are dropped with the sprint; those of other work are not", () => {
  let s = turn(drop(chain(), "A"), "B", "escalate");
  s = raiseBlocker(s, "A-q1", "waits", "human", "human", T0);
  // still open while the sprint runs, so that somebody can answer
  assert.equal(getItem(s, "A-q1-q1-q1").status, "todo");
  s = close(s);
  for (const id of ["A-q1", "A-q1-q1", "A-q1-q1-q1"])
    assert.equal(getItem(s, id).status, "dropped");
  assert.ok(getItem(s, "A-q1").blockers.every((b) => b.clearedAt));
  assert.deepEqual(closed(s).carriedQuestions, ["B-q1"]);
  assert.deepEqual(s.events.find((e) => e.type === "item.dropped" && e.by === "system")!.payload, {
    id: "A-q1",
    reason: "sprint closed; no open item waits for the answer",
    from: "blocked",
  });
});

test("a question of a dropped item that other work waits for is carried and planned with that work", () => {
  let s = turn(sprint("A"), "A", "escalate");
  s = editItem(s, "B", { dependsOn: ["A-q1"] }, "product-owner", T0);
  s = close(drop(s, "A"));
  assert.deepEqual(closed(s).carriedQuestions, ["A-q1"]);
  s = plan(s, "B");
  assert.deepEqual(at(s, "A-q1"), ["sprint", "todo", "S2"]);
  s = turn(turn(s, "A-q1", "done"), "B", "done");
  assert.equal(getItem(s, "B").status, "review");
});

test("the question of an uncommitted item goes to the backlog and comes back with it", () => {
  let s = turn(sprint("A", "B"), "A", "escalate");
  s = close(run(s, "uncommit", "product-owner", { items: ["A"] }));
  assert.deepEqual(at(s, "A-q1"), ["backlog", "todo", undefined]);
  assert.deepEqual(at(plan(s, "A"), "A-q1"), ["sprint", "todo", "S2"]);
});

test("closing keeps a question with a run nobody recorded, and one that was planned by itself", () => {
  const asked = drop(turn(sprint("A", "B"), "A", "escalate"), "A");
  const running = next(asked, m, { now: T0, items: ["A-q1"] }).state;
  const blocked = raiseBlocker(running, "A-q1", "x", "human", "human", T0);
  for (const s of [running, blocked]) assert.equal(getItem(close(s), "A-q1").status, "todo");

  let s = close(sprint("A"));
  s = addItem(
    s,
    { id: "Q", title: "q", type: "question", parent: "A", weight: 1, acceptance: ["ok"] },
    "product-owner",
    T0,
  );
  s = close(plan(drop(s, "A"), "Q"));
  assert.deepEqual(s.iterations[1]!.carryover, ["Q"]);
  assert.deepEqual(at(s, "Q"), ["backlog", "todo", undefined]);
  assert.deepEqual(closed(s).carriedQuestions, []);
});

test("closing leaves the questions outside the sprint, and carries one of the sprint that names no parent", () => {
  let s = sprint("A", "B");
  const ask = (id: string, over: object) =>
    (s = addItem(s, { id, title: id, type: "question", ...over }, "product-owner", T0));
  ask("of-dropped", { parent: "A" });
  ask("of-carried", { parent: "B" });
  ask("alone", { stage: "sprint", iteration: "S1" });
  s = close(drop(s, "A"));
  assert.deepEqual(closed(s).carriedQuestions, ["of-carried", "alone"]);
  for (const id of ["of-dropped", "of-carried", "alone"])
    assert.deepEqual(at(s, id), ["backlog", "todo", undefined]);
});
