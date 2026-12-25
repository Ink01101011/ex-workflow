// preview() on every built-in methodology: it leaves the state alone and says what next() does.
import { test } from "node:test";
import assert from "node:assert/strict";
import { addItem, init, next, preview } from "../src/index.ts";
import type { Methodology, WorkflowState } from "../src/index.ts";
import { deepFreeze } from "../src/common/deep-freeze.ts";
import { moveItem } from "../src/core/items/move.ts";
import { experimentation } from "../src/methodologies/experimentation/index.ts";
import { investigation } from "../src/methodologies/investigation/index.ts";
import { kanban } from "../src/methodologies/kanban/index.ts";
import { scrum } from "../src/methodologies/scrum/index.ts";
import { waterfall } from "../src/methodologies/waterfall/index.ts";

const T0 = "2026-12-25T00:00:00.000Z";
interface Run {
  m: Methodology;
  state: WorkflowState;
}
const start = (m: Methodology, config: unknown): WorkflowState =>
  init({ methodology: m, config, now: T0 }).state;
const ceremony = (run: Run, name: string, input: { by: string; [key: string]: unknown }): Run => ({
  m: run.m,
  state: run.m.ceremonies[name]!(run.state, { now: T0, ...input }).state,
});
const pair = (s: WorkflowState, extra: object = {}): WorkflowState => {
  const a = addItem(s, { id: "A", title: "a", weight: 1, acceptance: ["ok"], ...extra }, "po", T0);
  return addItem(
    a,
    { id: "B", title: "b", weight: 1, acceptance: ["ok"], dependsOn: ["A"], ...extra },
    "po",
    T0,
  );
};

const RUNS: Record<string, () => Run> = {
  scrum: () => {
    const m = scrum() as Methodology;
    const state = pair(
      start(m, { sprintBudget: { turns: 9 }, productGoal: "g", definitionOfDone: [] }),
    );
    return ceremony({ m, state }, "plan", { by: "scrum-master", goal: "g", items: ["A", "B"] });
  },
  kanban: () => {
    const m = kanban() as Methodology;
    let state = pair(start(m, {}));
    for (const id of ["A", "B"])
      state = moveItem(state, id, { stage: "ready", status: "todo" }, "human", T0);
    return { m, state };
  },
  waterfall: () => {
    const m = waterfall() as Methodology;
    const state = pair(start(m, {}), { phase: "requirements" });
    return ceremony({ m, state }, "kickoff", { by: "project-manager", phase: "requirements" });
  },
  investigation: () => {
    const m = investigation() as Methodology;
    const state = start(m, { question: "why", maxRounds: 3, budget: { turns: 9 } });
    let run = ceremony({ m, state }, "intake", { by: "investigator", item: "Q" });
    run = ceremony(run, "hypotheses", {
      by: "investigator",
      hypotheses: [
        { id: "a", claim: "A", falsifiedBy: "not A" },
        { id: "b", claim: "B", falsifiedBy: "not B" },
      ],
    });
    return ceremony(run, "preregister", {
      by: "investigator",
      experiment: {
        id: "e1",
        procedureRef: "proc",
        predictions: [
          { hypothesis: "a", prediction: "yes" },
          { hypothesis: "b", prediction: "no" },
        ],
      },
    });
  },
  experimentation: () => {
    const m = experimentation() as Methodology;
    let state = start(m, {
      objective: "latency",
      direction: "minimize",
      tieBreak: "candidate-id",
      concurrencyCap: 1,
      maxCandidates: 2,
      candidateBudget: { turns: 5 },
      totalBudget: { turns: 12 },
    });
    for (const id of ["A", "B"])
      state = addItem(state, { id, title: id, acceptance: ["bench"] }, "coordinator", T0);
    const baseSha = "1".repeat(40);
    let run = ceremony({ m, state }, "freeze", {
      by: "coordinator",
      baseSha,
      harness: "h1",
      candidates: ["A", "B"].map((id) => ({ id, item: id, author: "builder" })),
    });
    for (const id of ["A", "B"])
      run = ceremony(run, "provision", {
        by: "coordinator",
        candidate: id,
        workspace: `w-${id}`,
        baseSha,
        isolated: true,
      });
    return run;
  },
};

for (const [name, build] of Object.entries(RUNS)) {
  test(`${name}: preview changes nothing and its ready list is what next starts`, () => {
    const { m, state } = build();
    const before = structuredClone(state);
    deepFreeze(state); // a write anywhere below the state throws
    const p = preview(state, m, { now: T0 });
    assert.deepEqual(state, before);
    assert.ok(p.ready.length > 0, "the scenario must have something to start");
    assert.deepEqual(
      p.ready,
      next(state, m, { now: T0 }).briefs.map((b) => b.item.id),
    );
    const only = preview(state, m, { now: T0, items: [p.ready[0]!] });
    assert.deepEqual(only.ready, [p.ready[0]!]);
    assert.deepEqual(state, before);
  });
}

for (const name of ["scrum", "kanban", "waterfall"]) {
  test(`${name}: an item that waits for another is held and in the next batch`, () => {
    const { m, state } = RUNS[name]!();
    const p = preview(state, m, { now: T0 });
    assert.deepEqual(p.batches, [["A"], ["B"]]);
    assert.deepEqual(p.held, [{ id: "B", by: ["A"], reason: "dependency" }]);
  });
}

test("experimentation: the candidate over the concurrency cap is skipped with a reason", () => {
  const { m, state } = RUNS["experimentation"]!();
  const p = preview(state, m, { now: T0 });
  assert.equal(p.ready.length, 1);
  assert.deepEqual(
    p.skipped.map((x) => x.reason),
    ["later-call"],
  );
  const both = preview(state, m, { now: T0, items: ["A", "B"] });
  assert.deepEqual(
    both.skipped.map((x) => x.reason),
    ["concurrency-cap"],
  );
});
