import { test } from "node:test";
import assert from "node:assert/strict";
import { decide, raisePending } from "../gates.ts";
import type { Methodology, WorkflowState } from "../types.ts";
import { next, synthesizeBrief } from "../brief.ts";
import { answerQuestion } from "./answer.ts";
import { raiseBlocker } from "./blockers.ts";
import { addItem, getItem } from "./record.ts";
import { T0, code, flow, waiting } from "./run.fixtures.ts";

const seen: unknown[] = [];
const m: Methodology = {
  ...flow,
  afterLeave(s, id, exit) {
    seen.push([id, getItem(s, id).status, exit]);
    return s;
  },
};
const asked = () =>
  addItem(
    waiting({ type: "question", role: "lead" }),
    { id: "B", title: "b", dependsOn: ["A"] },
    "po",
    T0,
  );
const answer = (s: WorkflowState) =>
  answerQuestion(s, m, { item: "A", by: "Ada", text: "yes" }, T0);

test("an answer tells the methodology only about a run that it ended", () => {
  assert.equal(getItem(answer(asked()), "A").status, "done");
  assert.deepEqual(seen, []);
  const run = next(asked(), m, { now: T0 }).state;
  const s = answer(raiseBlocker({ ...run, iterations: [] }, "A", "x", "po", "po", T0));
  assert.deepEqual(seen, [["A", "done", { run: true, charged: false }]]);
  assert.deepEqual(
    s.events.slice(-4).map((e) => e.type),
    ["item.released", "blocker.cleared", "item.transition", "item.answered"],
  );
  const brief = synthesizeBrief(s, m, { ...getItem(s, "B"), role: "dev" });
  assert.deepEqual(brief.upstream, [{ item: "A", by: "Ada", produced: [], notes: "yes" }]);
});

test("a decision about an answered question can no longer be made", () => {
  const s = answer(raisePending(asked(), { kind: "gate", item: "A", question: "?" }, T0));
  assert.deepEqual(s.pending, []);
  assert.throws(
    () => decide(s, "p1", "approve", "human", "", T0, m),
    (e) => code(e) === "unknown-pending",
  );
});
