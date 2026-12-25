import { test } from "node:test";
import assert from "node:assert/strict";
import { next } from "../brief.ts";
import { WorkflowError } from "../errors.ts";
import { decide, raisePending } from "../gates.ts";
import { preview } from "../preview.ts";
import type { WorkflowState } from "../types.ts";
import { clearBlocker, raiseBlocker } from "./blockers.ts";
import { dropItem } from "./drop.ts";
import { addItem, getItem, patchItem } from "./record.ts";
import { releaseItem } from "./release.ts";
import { T0, code, flow, started, waiting } from "./run.fixtures.ts";

const T1 = "2026-10-19T01:00:00.000Z";
const drop = (s: WorkflowState, item = "A", reason = "not needed") =>
  dropItem(s, flow, { item, by: "po", reason }, T1);
const refused = (s: WorkflowState, want: string, item?: string, reason?: string) => {
  const before = structuredClone(s);
  let seen: unknown;
  assert.throws(
    () => drop(s, item, reason),
    (e) => code((seen = e)) === want,
  );
  assert.deepEqual(s, before);
  return seen as WorkflowError;
};

test("dropItem drops an item that never ran: reason recorded, no model, no usage", () => {
  const { state: s, warnings } = drop(waiting());
  assert.equal(getItem(s, "A").status, "dropped");
  assert.deepEqual(warnings, []);
  const ev = s.events.at(-1)!;
  assert.deepEqual([ev.type, ev.by, ev.at], ["item.dropped", "po", T1]);
  assert.deepEqual(ev.payload, { id: "A", reason: "not needed", from: "todo" });
  assert.deepEqual(s.accounting, []);
  assert.deepEqual(s.iterations, waiting().iterations);
  assert.equal(next(s, flow, { now: T1 }).briefs.length, 0);
});

test("a drop with open dependents is refused and names every one of them, and only them", () => {
  let s = waiting();
  for (const [id, dependsOn] of [
    ["B", ["A"]],
    ["C", ["B"]],
    ["D", ["A"]],
    ["E", ["A"]],
  ] as const)
    s = addItem(s, { id, title: id, dependsOn: [...dependsOn] }, "po", T0);
  s = drop(s, "E").state;
  const e = refused(s, "invalid-transition");
  assert.deepEqual(e.items, ["B", "D"]);
  assert.match(e.message, /B, D depend on it/);
  // from the leaves up, the whole branch can go
  for (const id of ["C", "B", "D", "A"]) s = drop(s, id).state;
  assert.ok(Object.values(s.items).every((i) => i.status === "dropped"));
});

test("dropItem refuses an item in progress until it is released, a finished item, and an empty reason", () => {
  const s = started();
  refused(s, "invalid-transition");
  const free = releaseItem(s, flow, { item: "A", by: "host", reason: "stopped" }, T1).state;
  const gone = drop(free).state;
  assert.equal(getItem(gone, "A").status, "dropped");
  refused(gone, "invalid-transition");
  refused(free, "invalid-input", "A", " ");
  refused(free, "unknown-item", "Z");
});

test("a pending gate goes with the item; another item's pending stays", () => {
  let s = addItem(waiting(), { id: "B", title: "b" }, "po", T0);
  for (const item of ["A", "B"])
    s = raisePending(s, { kind: "gate", item, gate: "g", question: "?" }, T0);
  s = drop(s).state;
  assert.deepEqual(
    s.pending.map((p) => p.item),
    ["B"],
  );
  assert.deepEqual(
    s.events.filter((e) => e.type === "pending.dropped").map((e) => e.payload),
    [{ id: "p1", item: "A", reason: "item dropped" }],
  );
  assert.throws(
    () => decide(s, "p1", "approve", "human", "", T1),
    (e) => code(e) === "unknown-pending",
  );
});

test("open blockers are cleared with the item, so unblocking cannot bring it back", () => {
  let s = raiseBlocker(waiting(), "A", "one", "po", "dev", T0);
  s = raiseBlocker(clearBlocker(s, "A", "A-b1", "po", T0), "A", "two", "po", "dev", T0);
  s = raiseBlocker(s, "A", "three", "po", "dev", T0);
  s = drop(s).state;
  assert.deepEqual(
    getItem(s, "A").blockers.map((b) => b.clearedAt),
    [T0, T1, T1],
  );
  assert.throws(
    () => clearBlocker(s, "A", "A-b3", "po", T1),
    (e) => code(e) === "invalid-input",
  );
});

test("dropping an item names its open questions; the question itself cannot go first", () => {
  let s = addItem(waiting(), { id: "A-q1", title: "?", type: "question", parent: "A" }, "dev", T0);
  s = patchItem(s, "A", (i) => ({ ...i, dependsOn: ["A-q1"] }));
  refused(s, "invalid-transition", "A-q1");
  const res = drop(s);
  assert.deepEqual(
    res.warnings.map((w) => [w.rule, w.item]),
    [["dropped-item-questions", "A"]],
  );
  assert.match(res.warnings[0]!.message, /A-q1/);
  assert.deepEqual(drop(res.state, "A-q1").warnings, []);
});

test("preview leaves a dropped item out of every list", () => {
  const s = drop(addItem(waiting(), { id: "B", title: "b" }, "po", T0)).state;
  const p = preview(s, flow);
  assert.deepEqual(p, { batches: [["B"]], ready: ["B"], held: [], width: 1, skipped: [] });
});

test("a drop that ends an unrecorded run writes item.released first and tells the methodology", () => {
  const seen: unknown[] = [];
  const m: typeof flow = {
    ...flow,
    afterLeave(s, id, exit, now) {
      seen.push([id, getItem(s, id).status, exit, now]);
      return patchItem(s, id, (i) => ({ ...i, tags: ["hook"] }));
    },
  };
  const go = (s: WorkflowState) => dropItem(s, m, { item: "A", by: "po", reason: "cut" }, T1).state;
  const s = go(raiseBlocker(started(), "A", "x", "lead", "lead", T0));
  assert.deepEqual(getItem(s, "A").tags, ["hook"]);
  assert.deepEqual(
    s.events.slice(-4).map((e) => e.type),
    ["item.released", "blocker.cleared", "item.transition", "item.dropped"],
  );
  assert.deepEqual(s.events.at(-4)!.payload, {
    id: "A",
    role: "dev",
    reason: "cut",
    stage: "todo",
    startedAt: T0,
    usage: "unknown",
  });
  assert.equal(s.iterations[0]!.spent.turns, 1);
  go(waiting());
  releaseItem(started(), m, { item: "A", by: "host", reason: "died" }, T1);
  releaseItem({ ...started(), iterations: [] }, m, { item: "A", by: "host", reason: "died" }, T1);
  assert.deepEqual(seen, [
    ["A", "dropped", { run: true, charged: true }, T1],
    ["A", "dropped", { run: false, charged: false }, T1],
    ["A", "todo", { run: true, charged: true }, T1],
    ["A", "todo", { run: true, charged: false }, T1],
  ]);
});
