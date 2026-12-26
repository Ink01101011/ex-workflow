import { test } from "node:test";
import assert from "node:assert/strict";
import { next } from "./brief.ts";
import { complete } from "./complete.ts";
import { addItem, getItem, patchItem } from "./items/record.ts";
import { moveItem } from "./items/move.ts";
import { raisePending } from "./gates.ts";
import { T0, acc, code, flow, handoff, started } from "./items/run.fixtures.ts";
import type { WorkflowState } from "./types.ts";

const partial = (over = {}) => handoff({ verdict: "partial", notes: "parser done", ...over });
const go = (s: WorkflowState) => next(s, flow, { now: T0 });

test("partial returns the item to todo, records the run and evidence, and the next brief shows the handoff", () => {
  const h = partial({ do_not: ["touch src/b.ts"], open_questions: ["keep v1?"] });
  const { state: s, warnings } = complete(started(), flow, h, acc(), T0);
  const a = getItem(s, "A");
  assert.deepEqual([a.stage, a.status, a.role], ["todo", "todo", "dev"]);
  assert.deepEqual(warnings, []);
  assert.equal(s.accounting.length, 1);
  assert.deepEqual(s.iterations[0]!.spent, { tokens: 150, turns: 1, wallclockMs: 1000 });
  assert.equal(s.events.at(-1)!.type, "item.completed");
  assert.equal((s.events.at(-1)!.payload as { verdict: string }).verdict, "partial");

  const again = go(s);
  assert.equal(again.briefs.length, 1);
  const b = again.briefs[0]!;
  assert.equal(b.item.id, "A");
  assert.deepEqual(b.do_not, ['From "A" (dev): touch src/b.ts']);
  assert.deepEqual(b.priorHandoffs, [
    {
      role: "dev",
      verdict: "partial",
      notes: "parser done",
      produced: h.produced,
      at: T0,
      open_questions: ["keep v1?"],
    },
  ]);
  // the evidence of the partial run still counts: this run produces nothing new
  const done = complete(again.state, flow, handoff({ produced: [] }), acc(), T0).state;
  assert.equal(getItem(done, "A").status, "review");
});

test("partial needs notes and leaves the state alone when refused", () => {
  const s = started();
  const before = structuredClone(s);
  for (const notes of ["", "  ", undefined])
    assert.throws(
      () => complete(s, flow, partial({ notes }), acc(), T0),
      (e) => code(e) === "handoff-invalid",
    );
  assert.deepEqual(s, before);
});

test("two partial runs in a row are both kept, each with its own usage", () => {
  let s = complete(started(), flow, partial({ do_not: ["x"] }), acc(), T0).state;
  s = complete(go(s).state, flow, partial({ notes: "half", do_not: ["y"] }), acc(), T0).state;
  const b = go(s).briefs[0]!;
  assert.deepEqual(
    b.priorHandoffs.map((p) => p.notes),
    ["parser done", "half"],
  );
  assert.deepEqual(b.do_not, ['From "A" (dev): x', 'From "A" (dev): y']);
  assert.equal(s.iterations[0]!.spent.turns, 2);
});

test("partial from a review stage waits for review again, for the same reviewer", () => {
  let s = complete(started(), flow, handoff({ do_not: ["dev only"] }), acc(), T0).state;
  s = go(s).state;
  assert.equal(getItem(s, "A").role, "qa");
  s = complete(s, flow, partial({ role: "qa", produced: [], do_not: ["qa"] }), acc(), T0).state;
  const a = getItem(s, "A");
  assert.deepEqual([a.stage, a.status, a.role], ["review", "review", "qa"]);
  const b = go(s).briefs[0]!;
  assert.equal(b.role.id, "qa");
  assert.deepEqual(b.do_not, ['From "A" (qa): qa']);
  // sent back later, the author is not bound by the reviewer's partial run
  s = complete(go(s).state, flow, handoff({ role: "qa", verdict: "rework" }), acc(), T0).state;
  const dev = go(s).briefs[0]!;
  assert.equal(dev.role.id, "dev");
  assert.deepEqual(dev.do_not, []);
});

test("a stage move while in progress is not a dispatch: partial goes back to the pull", () => {
  let s = started();
  for (const stage of ["review", "todo"])
    s = moveItem(s, "A", { stage, status: "in_progress" }, "host", T0);
  const a = getItem(complete(s, flow, partial(), acc(), T0).state, "A");
  assert.deepEqual([a.stage, a.status], ["todo", "todo"]);
});

test("partial while a question of the item is open: the item waits for the answer", () => {
  let s = addItem(started(), { id: "A-q1", title: "?", type: "question", role: "lead" }, "dev", T0);
  s = patchItem(s, "A", (i) => ({ ...i, dependsOn: ["A-q1"] }));
  s = complete(s, flow, partial(), acc(), T0).state;
  assert.deepEqual(
    go(s).briefs.map((b) => b.item.id),
    ["A-q1"],
  );
});

test("partial is refused while a gate is pending on the item", () => {
  const s = raisePending(started(), { kind: "gate", item: "A", gate: "qa", question: "?" }, T0);
  assert.throws(
    () => complete(s, flow, partial(), acc(), T0),
    (e) => code(e) === "invalid-transition",
  );
});
