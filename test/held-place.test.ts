// Spec 33.10 on built-in methodologies: a card that its stage's WIP limit refuses takes no place.
import { test } from "node:test";
import assert from "node:assert/strict";
import { addItem, init, next, preview } from "../src/index.ts";
import type { Methodology, WorkflowState } from "../src/index.ts";
import { moveItem } from "../src/core/items/move.ts";
import { DEFAULT_COLUMNS } from "../src/methodologies/kanban/config.ts";
import { kanban } from "../src/methodologies/kanban/index.ts";
import { kanbanRoles } from "../src/methodologies/kanban/roles.ts";
import { scrum } from "../src/methodologies/scrum/index.ts";

const T0 = "2026-12-25T00:00:00.000Z";
const card = (s: WorkflowState, id: string, priority: number) =>
  addItem(s, { id, title: id, weight: 1, priority, acceptance: ["ok"] }, "po", T0);
function starts(s: WorkflowState, m: Methodology) {
  const r = next(s, m, { now: T0 });
  const ids = r.briefs.map((b) => b.item.id);
  assert.deepEqual(preview(s, m, { now: T0 }).ready, ids);
  return { ids, refused: r.skipped.map((x) => [x.id, x.reason]) };
}

test("scrum: a full in-progress stage does not keep a finished item from its review", () => {
  const m = scrum() as Methodology;
  let s = init({
    methodology: m,
    config: {
      sprintBudget: { turns: 9 },
      productGoal: "g",
      definitionOfDone: [],
      inProgressWipLimit: 1,
    },
    now: T0,
  }).state;
  for (const [id, priority] of [
    ["X", 9],
    ["B", 5],
    ["R", 1],
  ] as const)
    s = card(s, id, priority);
  s = m.ceremonies["plan"]!(s, {
    by: "scrum-master",
    now: T0,
    goal: "g",
    items: ["X", "B", "R"],
  }).state;
  s = moveItem(s, "X", { stage: "in_progress", status: "in_progress" }, "developer", T0);
  s = moveItem(s, "R", { stage: "review", status: "review" }, "developer", T0);
  assert.deepEqual(starts(s, m), { ids: ["R"], refused: [["B", "wip"]] });
});

test("kanban: cards that wait for a full column do not use the worker's places", () => {
  const m = kanban() as Methodology;
  const columns = DEFAULT_COLUMNS.map((c) => (c.id === "dev" ? { ...c, wipLimit: 1 } : c));
  const roles = kanbanRoles().map((r) => (r.id === "worker" ? { ...r, maxConcurrent: 2 } : r));
  let s = init({ methodology: m, config: { columns }, roles, now: T0 }).state;
  for (const [id, priority] of [
    ["X", 9],
    ["A", 8],
    ["B", 7],
    ["R", 1],
  ] as const)
    s = card(s, id, priority);
  s = moveItem(s, "X", { stage: "dev", status: "in_progress" }, "worker", T0);
  s = { ...s, items: { ...s.items, X: { ...s.items["X"]!, role: "worker" } } };
  for (const id of ["A", "B"]) s = moveItem(s, id, { stage: "ready", status: "todo" }, "human", T0);
  s = moveItem(s, "R", { stage: "review", status: "review" }, "human", T0);
  assert.deepEqual(starts(s, m), {
    ids: ["R"],
    refused: [
      ["A", "wip"],
      ["B", "wip"],
    ],
  });
});
