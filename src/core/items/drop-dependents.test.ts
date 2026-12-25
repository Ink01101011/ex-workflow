// What happens to the items that wait for a dropped one (design spec section 33.12)
import { test } from "node:test";
import assert from "node:assert/strict";
import { next, synthesizeBrief } from "../brief.ts";
import { WorkflowError } from "../errors.ts";
import { plan } from "../planner.ts";
import { preview } from "../preview.ts";
import type { ItemStatus, WorkflowState } from "../types.ts";
import { raiseBlocker } from "./blockers.ts";
import type { DropInput } from "./drop.ts";
import { dropItem } from "./drop.ts";
import { addItem, editItem, getItem, patchItem } from "./record.ts";
import { T0, flow, waiting } from "./run.fixtures.ts";

const graph = (edges: Record<string, string[]>, status: Record<string, ItemStatus> = {}) => {
  let s = waiting();
  for (const [id, dependsOn] of Object.entries(edges))
    s = addItem(s, { id, title: `T-${id}`, dependsOn }, "po", T0);
  for (const [id, to] of Object.entries(status))
    s = patchItem(s, id, (i) => ({ ...i, status: to }));
  return s;
};
const drop = (s: WorkflowState, dependents?: DropInput["dependents"], item = "A") =>
  dropItem(
    s,
    flow,
    { item, by: "po", reason: `no ${item}`, ...(dependents === undefined ? {} : { dependents }) },
    T0,
  ).state;
const statuses = (s: WorkflowState) =>
  Object.values(s.items)
    .map((i) => `${i.id}:${i.status}`)
    .join(" ");
const dropsOf = (s: WorkflowState) =>
  s.events.filter((e) => e.type === "item.dropped").map((e) => e.payload);
const refused = (
  s: WorkflowState,
  dependents: unknown,
  want: [string, string[] | undefined],
  text: RegExp,
) => {
  const before = structuredClone(s);
  assert.throws(
    () => drop(s, dependents as DropInput["dependents"]),
    (e) => {
      assert.ok(e instanceof WorkflowError, String(e));
      assert.deepEqual([e.code, e.items], [want[0], want[1]]);
      assert.match(`${e.message} | ${e.fix}`, text);
      return true;
    },
  );
  assert.deepEqual(s, before);
};
const briefOf = (s: WorkflowState, id: string) =>
  synthesizeBrief(s, flow, { ...getItem(s, id), role: "dev" });
const reload = (s: WorkflowState) => JSON.parse(JSON.stringify(s)) as WorkflowState;
const CHAIN = { B: ["A"], C: ["B"] };
const DIAMOND = { B: ["A"], C: ["A"], D: ["B", "C"] };

test("without a choice the refusal names the dependents and the three answers", () => {
  refused(
    graph(DIAMOND),
    undefined,
    ["invalid-transition", ["B", "C"]],
    /B, C depend on it \|.*"release".*"drop".*"keep"/,
  );
  // a choice that leaves one of them open is no answer for that one
  refused(graph(DIAMOND), { B: "release" }, ["invalid-transition", ["C"]], /item\(s\) C depend/);
});

test("release: the dependency goes, the event keeps the choice, the brief says what is missing", () => {
  const s = reload(drop(graph(CHAIN), "release"));
  assert.equal(statuses(s), "A:dropped B:todo C:todo");
  assert.deepEqual([getItem(s, "B").dependsOn, getItem(s, "C").dependsOn], [[], ["B"]]);
  assert.deepEqual(dropsOf(s), [
    { id: "A", reason: "no A", from: "todo", dependents: { B: "release" } },
  ]);
  const r = next(s, flow, { now: T0 });
  assert.deepEqual(
    r.briefs.map((b) => [b.item.id, b.invariants]),
    [["B", ['Starts without the result of "A" (a), dropped: no A']]],
  );
  assert.deepEqual(briefOf(s, "C").invariants, []);
});

test("drop: the chain goes with the same reason, each item once", () => {
  assert.deepEqual(dropsOf(drop(graph(CHAIN), "drop")), [
    { id: "A", reason: "no A", from: "todo", dependents: { B: "drop" } },
    { id: "B", reason: "no A", from: "todo", with: "A", dependents: { C: "drop" } },
    { id: "C", reason: "no A", from: "todo", with: "B" },
  ]);
  const s = drop(graph(DIAMOND), "drop");
  assert.equal(statuses(s), "A:dropped B:dropped C:dropped D:dropped");
  assert.equal(dropsOf(s).length, 4);
  // named alone, B takes what waits for it along
  assert.equal(statuses(drop(graph(CHAIN), { B: "drop" })), "A:dropped B:dropped C:dropped");
});

test("one choice per item, also for items further down the chain", () => {
  const s = drop(graph(DIAMOND), { B: "drop", C: "release", D: "release" });
  assert.equal(statuses(s), "A:dropped B:dropped C:todo D:todo");
  assert.deepEqual([getItem(s, "C").dependsOn, getItem(s, "D").dependsOn], [[], ["C"]]);
  assert.deepEqual(briefOf(s, "D").invariants, [
    'Starts without the result of "B" (T-B), dropped: no A',
  ]);
});

test("keep: the item waits, next and preview say why, and another dependency frees it", () => {
  let s = reload(drop(graph({ ...CHAIN, Z: [] }), "keep"));
  assert.equal(statuses(s), "A:dropped B:todo C:todo Z:todo");
  const why = [{ id: "B", reason: "dependency", detail: 'waits for "A" (dropped)' }];
  const r = next(s, flow, { now: T0 });
  assert.deepEqual([r.briefs.map((b) => b.item.id), r.skipped], [["Z"], why]);
  // the plan's event does not repeat what no plan changes
  assert.deepEqual((r.state.events.at(-1)!.payload as { skipped: unknown }).skipped, []);
  const p = preview(s, flow, { now: T0 });
  assert.deepEqual([p.ready, p.held.map((h) => h.id), p.skipped], [["Z"], ["B", "C"], why]);
  // nothing else to start: still told, and told once when it is named
  const alone = drop(s, undefined, "Z");
  assert.deepEqual(next(alone, flow, { now: T0 }).skipped, why);
  assert.deepEqual(plan(alone, flow, { now: T0, items: ["B"] }).skipped, why);
  s = editItem(alone, "B", { dependsOn: [] }, "po", T0);
  // it was not released from A, so its brief does not say so
  assert.deepEqual(
    next(s, flow, { now: T0 }).briefs.map((b) => [b.item.id, b.invariants]),
    [["B", []]],
  );
});

test("a done dependent needs no choice; one in review or blocked does and follows it", () => {
  assert.equal(statuses(drop(graph(CHAIN, { B: "done" }))), "A:dropped B:done C:todo");
  const review = graph(CHAIN, { B: "review" });
  refused(review, undefined, ["invalid-transition", ["B"]], /B depend/);
  assert.equal(statuses(drop(review, "drop")), "A:dropped B:dropped C:dropped");
  assert.equal(statuses(drop(review, "release")), "A:dropped B:review C:todo");
  const blocked = raiseBlocker(graph(CHAIN), "B", "x", "po", "po", T0);
  const s = drop(blocked, "drop");
  assert.equal(statuses(s), "A:dropped B:dropped C:dropped");
  assert.ok(getItem(s, "B").blockers.every((b) => b.clearedAt));
  assert.equal(statuses(drop(blocked, "keep")), "A:dropped B:blocked C:todo");
});

test("an item in progress in the chain refuses the whole call and is named", () => {
  const s = graph(CHAIN, { C: "in_progress" });
  refused(s, "drop", ["invalid-transition", ["C"]], /"C" would go with it and is in progress/);
  // the way out that the refusal names
  assert.equal(statuses(drop(s, { B: "drop", C: "keep" })), "A:dropped B:dropped C:in_progress");
});

test("of two dependencies only the dropped one goes; two drops leave two lines", () => {
  let s = drop(graph({ B: [], C: ["A", "B"] }), "release");
  assert.deepEqual(getItem(s, "C").dependsOn, ["B"]);
  s = drop(reload(s), "release", "B");
  assert.deepEqual(briefOf(s, "C").invariants, [
    'Starts without the result of "A" (a), dropped: no A',
    'Starts without the result of "B" (T-B), dropped: no B',
  ]);
  // kept behind the first, dropped with the second
  s = drop(drop(graph({ B: [], C: ["A", "B"] }), "keep"), "drop", "B");
  assert.equal(statuses(s), "A:dropped B:dropped C:dropped");
});

test("a choice that is none, or is for an item the drop does not reach, is refused", () => {
  for (const bad of ["later", null, 1, [], ["drop"], {}, { B: "x" }])
    refused(graph(CHAIN), bad, ["invalid-input", undefined], /dependents must be/);
  refused(graph(CHAIN), { B: "release", C: "drop" }, ["invalid-input", ["C"]], /names C, which/);
  refused(graph(CHAIN), { B: "drop", X: "drop" }, ["invalid-input", ["X"]], /names X, which/);
  // one choice for all is harmless when nobody waits
  assert.equal(statuses(drop(waiting(), "drop")), "A:dropped");
});

test("open questions are named for each item that left", () => {
  let s = graph(CHAIN);
  for (const parent of ["A", "B"])
    s = addItem(s, { id: `${parent}-q`, title: "?", type: "question", parent }, "po", T0);
  const { warnings } = dropItem(
    s,
    flow,
    { item: "A", by: "po", reason: "x", dependents: "drop" },
    T0,
  );
  assert.deepEqual(
    warnings.map((w) => [w.rule, w.item]),
    [
      ["dropped-item-questions", "A"],
      ["dropped-item-questions", "B"],
    ],
  );
});
