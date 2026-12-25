// `update` changes what a unit waits for (spec 33.16).
import { test } from "node:test";
import assert from "node:assert/strict";
import { WorkflowError } from "../../core/errors.ts";
import { moveItem } from "../../core/items/move.ts";
import type { NewItem } from "../../core/types.ts";
import { call, finish, openJob, start } from "./fixtures.ts";
import type { DriveWorkflow } from "./hooks.ts";
import { drive, type DriveState } from "./index.ts";

const m = drive();
const unit = (id: string, dependsOn: string[] = [], own: object = {}) => ({
  item: { id, title: id, dependsOn } as NewItem,
  unit: own,
});
const open = () => openJob([unit("A"), unit("B", ["A"]), unit("C", ["B"]), unit("D")]);
const update = (s: DriveWorkflow, units: Record<string, unknown>) =>
  call(s, m, "update", { units });
const waits = (s: DriveWorkflow, id: string) => s.items[id]!.dependsOn;
const refused = (code: string, message: RegExp) => (e: unknown) =>
  e instanceof WorkflowError && e.code === code && message.test(e.message) && e.fix !== "";
const record = (s: DriveWorkflow) => (s.ext!["drive"] as DriveState).units;

test("a unit that has not started takes new dependencies, beside its other fields", () => {
  const s = update(open(), { C: { depends_on: ["D"], verify: "v" }, D: { depends_on: ["A"] } });
  assert.deepEqual([waits(s, "C"), waits(s, "D"), waits(s, "B")], [["D"], ["A"], ["A"]]);
  assert.deepEqual(record(s)["C"], { verify: "v" });
  assert.deepEqual(record(s)["D"] ?? {}, {});
  const edited = s.events.filter((e) => e.type === "item.edited").map((e) => [e.by, e.payload]);
  assert.deepEqual(edited, [
    ["planner", { id: "C", changed: ["dependsOn"] }],
    ["planner", { id: "D", changed: ["dependsOn"] }],
  ]);
  const free = update(s, { C: { depends_on: [] } });
  assert.deepEqual(
    start(free).briefs.map((b) => b.item.id),
    ["A", "C"],
  );
});

test("the checks of a new unit: unknown, itself, a cycle, a dropped one", () => {
  const s = open();
  const before = structuredClone(s);
  const no = (units: Record<string, unknown>, code: string, message: RegExp) =>
    assert.throws(() => update(s, units), refused(code, message), JSON.stringify(units));
  no({ D: { depends_on: ["Z"] } }, "unknown-item", /Z/);
  no({ Z: { depends_on: [] } }, "unknown-item", /Z/);
  no({ D: { depends_on: ["D"] } }, "invalid-input", /"D" would wait for itself/);
  no({ A: { depends_on: ["C"] } }, "invalid-input", /"A" would wait for "C", which waits for "A"/);
  no({ A: { depends_on: ["D"] }, D: { depends_on: ["A"] } }, "invalid-input", /would wait for/);
  // only the second list of the call closes the cycle
  no({ D: { depends_on: ["A"] }, A: { depends_on: ["C"] } }, "invalid-input", /"A" would wait/);
  no({ D: { depends_on: "A" } }, "invalid-input", /depends_on/);
  assert.deepEqual(s, before);
  // judged as a whole: an edge may turn round in one call
  const turned = update(s, { B: { depends_on: [] }, A: { depends_on: ["B"] } });
  assert.deepEqual([waits(turned, "A"), waits(turned, "B")], [["B"], []]);
  const dropped = call(s, m, "drop", { item: "D", reason: "r" });
  assert.throws(
    () => update(dropped, { B: { depends_on: ["D"] } }),
    refused("invalid-input", /"B" could never start: it depends on D/),
  );
});

test("a unit that runs or is over keeps its dependencies; the same list is no change", () => {
  const running = start(open()).state;
  const cases = [
    running,
    finish(running, "A").state,
    call(open(), m, "drop", { item: "A", reason: "r", dependents: "release" }),
    moveItem(open(), "A", { status: "done" }, "human"),
  ];
  for (const s of cases) {
    assert.throws(
      () => update(s, { A: { depends_on: ["D"] } }),
      refused("invalid-input", /"A" is .*dependencies cannot change/),
    );
    const same = update(s, { A: { depends_on: [], verify: "v" } });
    assert.equal(record(same)["A"]!.verify, "v");
  }
});

test("a unit that waits again after a run takes new dependencies, and starts after them", () => {
  const running = start(open()).state;
  for (const s of [
    finish(running, "A", { verdict: "partial", notes: "half" }).state,
    call(running, m, "release", { item: "A", reason: "r" }),
  ]) {
    const next = update(s, { A: { depends_on: ["D"] } });
    assert.deepEqual(waits(next, "A"), ["D"]);
    // D runs since the first start; A starts when D is over
    assert.deepEqual(start(next).briefs, []);
    assert.deepEqual(
      start(finish(next, "D").state).briefs.map((b) => b.item.id),
      ["A"],
    );
  }
});

test("a review goes on waiting for the units it reviews", () => {
  const s = openJob([unit("A"), unit("B"), unit("R", ["A"], { reviews: ["A"] })]);
  assert.deepEqual(waits(update(s, { R: { depends_on: ["B"] } }), "R"), ["B", "A"]);
  assert.throws(
    () => update(s, { A: { depends_on: ["R"] } }),
    refused("invalid-input", /would wait for "R"/),
  );
});
