import { test } from "node:test";
import assert from "node:assert/strict";
import { next } from "./brief.ts";
import { complete } from "./complete.ts";
import { estimateTokens } from "./budget.ts";
import { WorkflowError } from "./errors.ts";
import { addItem, editItem } from "./items/record.ts";
import { init } from "./methodology.ts";
import { drive } from "../methodologies/drive/index.ts";
import { finish, openJob, start, T0 } from "../methodologies/drive/fixtures.ts";
import { kanban } from "../methodologies/kanban/index.ts";
import { dailyReport } from "../methodologies/scrum/ceremonies.ts";
import { closeSprint, scrum } from "../methodologies/scrum/index.ts";
import { scrumMetrics } from "../methodologies/scrum/metrics.ts";
import type { DriveWorkflow } from "../methodologies/drive/hooks.ts";

const BAD = [
  0,
  -0,
  -5,
  NaN,
  Infinity,
  -Infinity,
  null as unknown as number,
  "3" as unknown as number,
];
const refused = (e: unknown) =>
  e instanceof WorkflowError && e.code === "invalid-input" && /weight/.test(e.message);
const state = () => init({ methodology: kanban(), config: {}, now: T0 }).state;

test("an item is not added with a weight that is not a number above 0", () => {
  for (const weight of BAD)
    assert.throws(() => addItem(state(), { id: "A", title: "a", weight }, "human", T0), refused);
  assert.equal(
    addItem(state(), { id: "A", title: "a", weight: 0.5 }, "human", T0).items.A!.weight,
    0.5,
  );
});

test("an item is not edited to such a weight", () => {
  const s = addItem(state(), { id: "A", title: "a", weight: 1 }, "human", T0);
  for (const weight of BAD) assert.throws(() => editItem(s, "A", { weight }, "human", T0), refused);
  assert.equal(editItem(s, "A", { weight: 2 }, "human", T0).items.A!.weight, 2);
});

test("a follow-up with such a weight refuses the handoff", () => {
  const s = start(openJob([{ item: { id: "A", title: "a" } }])).state;
  for (const weight of BAD)
    assert.throws(() => finish(s, "A", { follow_ups: [{ id: "X", title: "x", weight }] }), refused);
});

/** A state as an older release may have stored it: the weights are written past the check. */
function stored(weights: Record<string, number>, tokens: number): DriveWorkflow {
  const s = openJob(
    Object.keys(weights).map((id) => ({ item: { id, title: id } })),
    { budget: { tokens } },
  );
  const items = { ...s.items };
  for (const [id, weight] of Object.entries(weights)) items[id] = { ...items[id]!, weight };
  return { ...s, items };
}

test("a stored weight of that kind counts as 1: it passes no budget and gives none back", () => {
  for (const weight of BAD) {
    const none = next(stored({ X: weight }, 19_999), drive(), { now: T0 });
    assert.deepEqual(none.briefs, [], String(weight));
    assert.equal(none.reason, "budget-exhausted");
    const one = next(stored({ X: weight, P: 1, Q: 1 }, 45_000), drive(), { now: T0 });
    assert.equal(one.briefs.length, 2, String(weight));
  }
});

test("a stored weight of that kind is no sample for an estimate", () => {
  let s = stored({ A: 1, B: 1 }, 1_000_000);
  s = start(s).state;
  s = finish(s, "A", {}, drive(), 3000).state;
  for (const weight of BAD) {
    const items = { ...s.items, A: { ...s.items.A!, weight } };
    assert.equal(estimateTokens({ ...s, items }, 1), 20_000, String(weight));
  }
});

test("nothing starts once the token budget is spent, however small its estimate", () => {
  let s = openJob(
    [
      { item: { id: "A", title: "a", weight: 1 } },
      { item: { id: "B", title: "b", weight: 0.001 } },
    ],
    {
      budget: { tokens: 21_000 },
    },
  );
  s = start(s, drive(), 1).state;
  s = finish(s, "A", {}, drive(), 21_000).state;
  const items = { ...s.items, B: { ...s.items.B!, weight: 0.00001 } };
  assert.equal(estimateTokens({ ...s, items }, 0.00001), 0);
  assert.deepEqual(start({ ...s, items }).briefs, []);
});

test("an estimate of the methodology below 0, or none at all, gives no budget back", () => {
  const base = drive();
  for (const tokens of [-50_000, NaN]) {
    const m = {
      ...base,
      plannerOptions: (s: DriveWorkflow) => ({
        ...base.plannerOptions(s),
        tokensOf: (i: { id: string }) => (i.id === "X" ? tokens : 20_000),
      }),
    };
    const s = stored({ X: 1, P: 1, Q: 1 }, 25_000);
    const started = next(s, m, { now: T0 }).briefs.map((b) => b.item.id);
    assert.equal(started.filter((id) => id !== "X").length, 1, String(tokens));
  }
});

test("completing keeps working in a state with such a weight", () => {
  const s = start(stored({ X: 0 }, 50_000)).state;
  const done = complete(
    s,
    drive(),
    { item: "X", role: "implementer", produced: [], notes: "n", do_not: [], open_questions: [] },
    {
      item: "X",
      role: "implementer",
      model: "m",
      tokensIn: 5,
      tokensOut: 0,
      durationMs: 1,
      startedAt: T0,
      endedAt: T0,
    },
    T0,
  ).state;
  assert.equal(done.items.X!.status, "done");
});

test("a stored weight of that kind takes nothing from the points of a sprint", () => {
  const { state: empty } = init({
    methodology: scrum(),
    config: { productGoal: "g", definitionOfDone: [], sprintBudget: { tokens: 1000 } },
    now: T0,
  });
  let s = empty;
  for (const id of ["A", "B"]) s = addItem(s, { id, title: id, weight: 3 }, "human", T0);
  const sprint = {
    id: "sprint-1",
    goal: "g",
    budget: { tokens: 1000 },
    spent: { tokens: 0, turns: 0, wallclockMs: 0 },
    startedAt: T0,
    committed: ["A", "B"],
    carryover: [],
  };
  for (const weight of BAD) {
    const items = { ...s.items, B: { ...s.items.B!, weight } };
    const open = { ...s, items, iterations: [sprint] };
    assert.equal(dailyReport(open).remainingWeight, 3, String(weight));
    assert.equal(scrumMetrics(open).current["committedWeight"], 3, String(weight));
  }
  // closed with both done
  const done = {
    A: { ...s.items.A!, status: "done" as const },
    B: { ...s.items.B!, status: "done" as const, weight: -5 },
  };
  const closed = closeSprint({ ...s, items: done, iterations: [sprint] }, "cancel", T0);
  const { payload } = closed.events.find((e) => e.type === "sprint.closed")!;
  assert.equal((payload as { doneWeight: number }).doneWeight, 3);
});
