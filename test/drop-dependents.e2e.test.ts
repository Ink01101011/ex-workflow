// A drop with open dependents in each methodology (design spec 33.12)
import { test } from "node:test";
import assert from "node:assert/strict";
import { addItem, dropItem, getItem, init, next } from "../src/index.ts";
import type { DependentsChoice, Methodology, WorkflowState } from "../src/index.ts";
import { drive } from "../src/methodologies/drive/index.ts";
import { experimentation } from "../src/methodologies/experimentation/index.ts";
import { investigation } from "../src/methodologies/investigation/index.ts";
import { kanban } from "../src/methodologies/kanban/index.ts";
import { scrum } from "../src/methodologies/scrum/index.ts";
import { waterfall } from "../src/methodologies/waterfall/index.ts";

const T0 = "2026-12-25T00:00:00.000Z";

function chainIn<N extends string>(m: Methodology<unknown, N>, config: object, by: string) {
  let s = init({ methodology: m, config, now: T0 }).state;
  for (const [id, dependsOn] of [
    ["A", []],
    ["B", ["A"]],
    ["C", ["B"]],
  ] as const)
    s = addItem(
      s,
      {
        id,
        title: id,
        weight: 1,
        acceptance: ["ok"],
        dependsOn: [...dependsOn],
        ...(m.name === "waterfall" ? { phase: "requirements" } : {}),
      },
      by,
      T0,
    );
  return s;
}
function threeChoices<N extends string>(m: Methodology<unknown, N>, config: object, by: string) {
  const s = chainIn(m, config, by);
  const drop = (dependents?: DependentsChoice) => {
    const input = { item: "A", by, reason: "cut", ...(dependents ? { dependents } : {}) };
    const after = dropItem(s, m, input, T0).state;
    const again = JSON.parse(JSON.stringify(after)) as WorkflowState<N>;
    assert.deepEqual(next(again, m, { now: T0 }).skipped, next(after, m, { now: T0 }).skipped);
    return ["A", "B", "C"].map((id) => {
      const { status, dependsOn } = getItem(again, id);
      return `${status}<${dependsOn.join()}`;
    });
  };
  assert.throws(() => drop(), /B depend on it/, m.name);
  const was = getItem(s, "A").status;
  assert.deepEqual(drop("release"), ["dropped<", `${was}<`, `${was}<B`], m.name);
  assert.deepEqual(drop("drop"), ["dropped<", "dropped<A", "dropped<B"], m.name);
  assert.deepEqual(drop("keep"), ["dropped<", `${was}<A`, `${was}<B`], m.name);
}

test("all six methodologies take the three choices", () => {
  threeChoices(
    scrum(),
    { sprintBudget: { turns: 9 }, productGoal: "g", definitionOfDone: [] },
    "product-owner",
  );
  threeChoices(kanban(), {}, "human");
  threeChoices(waterfall(), { phases: [{ id: "requirements" }] }, "project-manager");
  threeChoices(
    investigation(),
    { question: "why", maxRounds: 2, budget: { turns: 5 } },
    "investigator",
  );
  threeChoices(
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
  );
  threeChoices(drive(), {}, "planner");
});
