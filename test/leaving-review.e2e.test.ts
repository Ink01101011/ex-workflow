// An item that leaves a review with a question or a blocker comes back to that review (design spec section 33.9, EG9)
import { test } from "node:test";
import assert from "node:assert/strict";
import { assertValid, workflowStateSchema } from "../src/schema/index.ts";
import {
  addItem,
  clearBlocker,
  complete,
  getItem,
  init,
  next,
  raiseBlocker,
} from "../src/index.ts";
import { kanban } from "../src/methodologies/kanban/index.ts";
import { scrum } from "../src/methodologies/scrum/index.ts";
import { waterfall } from "../src/methodologies/waterfall/index.ts";
import type { Brief, Handoff, Methodology, WorkflowState } from "../src/index.ts";

let clock = Date.parse("2026-12-25T00:00:00.000Z");
const tick = () => new Date((clock += 60_000)).toISOString();

const end = (s: WorkflowState, m: Methodology, b: Brief, over: Partial<Handoff> = {}) =>
  complete(
    s,
    m,
    {
      item: b.item.id,
      role: b.role.id,
      produced: [{ kind: "test-output", ref: "ci" }],
      notes: "n",
      do_not: [],
      open_questions: [],
      ...over,
    },
    {
      item: b.item.id,
      role: b.role.id,
      model: "m1",
      tokensIn: 60,
      tokensOut: 40,
      durationMs: 1,
      startedAt: tick(),
      endedAt: tick(),
    },
    tick(),
  ).state;

function pull(s: WorkflowState, m: Methodology, id: string) {
  const r = next(s, m, { now: tick() });
  const b = r.briefs.find((x) => x.item.id === id);
  assert.ok(b, `${m.name}: ${id} not dispatched (${r.reason}, ${JSON.stringify(r.skipped)})`);
  return { s: r.state, b };
}

type Start = () => { s: WorkflowState; m: Methodology };
const begin = (m: Methodology, config: unknown, item: object = {}) => {
  const s = init({ methodology: m, config, now: tick() }).state;
  return addItem(s, { id: "A", title: "A", weight: 1, acceptance: ["ok"], ...item }, "human");
};

const starts: Record<string, Start> = {
  scrum: () => {
    const m = scrum();
    const s = begin(m, {
      sprintBudget: { tokens: 300_000 },
      productGoal: "p",
      definitionOfDone: [],
    });
    const input = { by: "scrum-master", now: tick(), goal: "g", items: ["A"] };
    return { m, s: m.ceremonies["plan"]!(s, input).state };
  },
  kanban: () => {
    const m = kanban();
    const input = { by: "service-request-manager", now: tick(), items: ["A"] };
    return { m, s: m.ceremonies["replenishment"]!(begin(m, {}), input).state };
  },
  waterfall: () => {
    const m = waterfall();
    const phases = [{ id: "requirements" }, { id: "verification" }];
    const s = begin(m, { phases }, { phase: "requirements" });
    const input = { by: "project-manager", now: tick(), phase: "requirements" };
    return { m, s: m.ceremonies["kickoff"]!(s, input).state };
  },
};

/** A dispatched to its reviewer. */
function inReview(start: Start) {
  const { m, s: s0 } = start();
  let r = pull(s0, m, "A");
  while (s0.stages.find((x) => x.id === r.b.item.stage)?.review !== true)
    r = pull(end(r.s, m, r.b), m, "A");
  return { m, ...r, at: [r.b.item.stage, r.b.role.id] };
}

const place = (s: WorkflowState) => [getItem(s, "A").stage, getItem(s, "A").status];

for (const [name, start] of Object.entries(starts)) {
  test(`${name}: a question from review brings the item back to the same reviewer`, () => {
    const { m, s: s0, b, at } = inReview(start);
    let s = end(s0, m, b, { verdict: "escalate", open_questions: ["which?"] });
    assert.deepEqual(place(s), [at[0], "review"]);
    const q = pull(s, m, "A-q1");
    s = end(q.s, m, q.b);
    const again = pull(s, m, "A");
    assert.deepEqual([again.b.item.stage, again.b.role.id], at);
    assertValid(workflowStateSchema, again.s, name);
  });

  test(`${name}: a blocker from review, twice in a row, brings it back to the same reviewer`, () => {
    let { m, s, b, at } = inReview(start);
    for (const blocker of ["A-b1", "A-b2"]) {
      s = end(s, m, b, { verdict: "blocked" });
      s = clearBlocker(s, "A", blocker, "human", tick());
      assert.deepEqual(place(s), [at[0], "review"]);
      ({ s, b } = pull(s, m, "A"));
      assert.deepEqual([b.item.stage, b.role.id], at);
    }
    assertValid(workflowStateSchema, s, name);
  });

  test(`${name}: two blockers of a review, cleared in either order, end in the same review`, () => {
    for (const order of [
      ["A-b1", "A-b2"],
      ["A-b2", "A-b1"],
    ]) {
      const { m, s: s0, b, at } = inReview(start);
      let s = end(s0, m, b, { verdict: "blocked" });
      s = raiseBlocker(s, "A", "second", "human", "human", tick());
      s = clearBlocker(s, "A", order[0]!, "human", tick());
      assert.deepEqual(place(s), [at[0], "blocked"]);
      s = clearBlocker(s, "A", order[1]!, "human", tick());
      assert.deepEqual(place(s), [at[0], "review"]);
      const again = pull(s, m, "A");
      assert.deepEqual([again.b.item.stage, again.b.role.id], at);
    }
  });
}

test("scrum: an uncommitted item stays in the backlog when its old blocker is cleared", () => {
  const { m, s: s0, b } = inReview(starts["scrum"]!);
  let s = end(s0, m, b, { verdict: "blocked" });
  const input = { by: "product-owner", now: tick(), items: ["A"], reason: "later" };
  s = m.ceremonies["uncommit"]!(s, input).state;
  assert.deepEqual(place(s), ["backlog", "todo"]);
  s = clearBlocker(s, "A", "A-b1", "human", tick());
  assert.deepEqual(place(s), ["backlog", "todo"]);
  assert.ok(getItem(s, "A").blockers[0]!.clearedAt);
});
