// The ceremony `drop` and the units that wait (spec 33.12).
import { test } from "node:test";
import assert from "node:assert/strict";
import { WorkflowError } from "../../core/errors.ts";
import { editItem } from "../../core/items/record.ts";
import type { NewItem } from "../../core/types.ts";
import { call, finish, openJob, start, T0 } from "./fixtures.ts";
import type { DriveWorkflow } from "./hooks.ts";
import { drive } from "./index.ts";

const m = drive();
const unit = (id: string, dependsOn: string[] = [], own: object = {}) => ({
  item: { id, title: `T-${id}`, dependsOn } as NewItem,
  unit: own,
});
const drop = (s: DriveWorkflow, item: string, dependents?: unknown) =>
  call(s, m, "drop", { item, reason: "cut", ...(dependents === undefined ? {} : { dependents }) });
const refused = (code: string, message: RegExp) => (e: unknown) =>
  e instanceof WorkflowError && e.code === code && message.test(e.message) && e.fix !== "";
const statuses = (s: DriveWorkflow) => Object.values(s.items).map((i) => `${i.id}:${i.status}`);
const path = (id: string) => ({ workspace: [{ path: `/w/job/${id}`, kind: "worktree" }] });
const reload = (s: DriveWorkflow) => JSON.parse(JSON.stringify(s)) as DriveWorkflow;

test("the ceremony takes the choice, records it, and the job goes on", () => {
  const units = [unit("A"), unit("B", ["A"]), unit("C", ["B"])];
  assert.throws(() => drop(openJob(units), "A"), refused("invalid-transition", /B depend/));
  assert.throws(() => drop(openJob(units), "A", "no"), refused("invalid-input", /dependents must/));
  let s = drop(openJob(units), "A", { B: "release" });
  const { data } = s.events.at(-1)!.payload as { data: object };
  assert.deepEqual(data, { item: "A", reason: "cut", by: "planner", dependents: { B: "release" } });
  const r = start(reload(s));
  assert.match(r.briefs[0]!.invariants.join("\n"), /without the result of "A" \(T-A\)/);
  s = finish(start(finish(r.state, "B").state).state, "C").state;
  assert.equal(call(s, m, "close").iterations[0]!.outcome, "completed");
  assert.deepEqual(statuses(drop(openJob(units), "A", "drop")), [
    "A:dropped",
    "B:dropped",
    "C:dropped",
  ]);
});

test("a kept unit is named by next and by close; a cancelled job closes over it", () => {
  const s = drop(openJob([unit("A"), unit("B", ["A"])]), "A", "keep");
  assert.deepEqual(
    start(s).skipped.map((x) => [x.id, x.detail]),
    [["B", 'waits for "A" (dropped)']],
  );
  assert.throws(
    () => call(s, m, "close"),
    refused("rule-violation", /B \(todo, waits for A, which was dropped\)/),
  );
  const end = call(s, m, "close", { cancel: true, reason: "x" });
  assert.equal(end.iterations[0]!.outcome, "cancelled");
  assert.throws(() => drop(end, "B"), refused("invalid-input", /is closed/));
  const freed = editItem(s, "B", { dependsOn: [] }, "planner", T0);
  assert.equal(start(freed).briefs[0]!.item.id, "B");
});

test("the modules see each unit that leaves: waiting reviews, paths and rows", () => {
  let s = openJob(
    [
      unit("A", [], path("A")),
      unit("B", [], path("B")),
      unit("Z"),
      unit("R", ["A", "B", "Z"], { reviews: ["A", "B", "Z"] }),
    ],
    {
      job: {
        id: "job1",
        goal: "g",
        workspace_root: "/w/job",
        done_rows: { r: { text: "t", n: 0, of: 1, closes: "B" } },
      },
    },
  );
  // B ran once, and only then came to wait for A
  s = finish(start(s, m, 2).state, "B", { verdict: "partial", notes: "half" }).state;
  s = call(s, m, "release", { item: "A", reason: "died" });
  s = editItem(s, "B", { dependsOn: ["A"] }, "planner", T0);
  // the review is not one of those who wait: it needs no choice
  const after = drop(s, "A", { B: "drop" });
  assert.deepEqual(statuses(after), ["A:dropped", "B:dropped", "Z:todo", "R:todo"]);
  assert.deepEqual(after.items["R"]!.dependsOn, ["Z"]);
  const { remove } = m.report!(after)["workspace"] as { remove: Array<{ item: string }> };
  assert.deepEqual(
    remove.map((r) => r.item),
    ["A", "B"],
  );
  assert.throws(() => call(after, m, "close"), refused("rule-violation", /"B" is dropped/));
});

test("the worktree of a dropped unit stays while a review that runs may read it", () => {
  let s = openJob(
    [unit("A", [], path("A")), unit("B"), unit("R", ["B"], { reviews: ["A", "B"] })],
    { job: { id: "job1", goal: "g", workspace_root: "/w/job" } },
  );
  s = call(start(s, m, 1).state, m, "release", { item: "A", reason: "died" });
  const plan = (state: DriveWorkflow) =>
    (m.report!(state)["workspace"] as { remove: Array<{ item: string }> }).remove.map(
      (r) => r.item,
    );
  const waiting = drop(s, "A");
  assert.deepEqual(plan(waiting), ["A"]);
  const running = structuredClone(waiting);
  running.items["R"]!.status = "in_progress";
  assert.deepEqual(plan(running), []);
});

test("a review that goes with its last unit asks for what waits for the review", () => {
  const s = openJob([unit("A"), unit("R", ["A"], { reviews: ["A"] }), unit("X", ["R"])]);
  assert.throws(() => drop(s, "A"), refused("invalid-transition", /"R" would go with it, and X/));
  const free = drop(s, "A", "release");
  assert.deepEqual(statuses(free), ["A:dropped", "R:dropped", "X:todo"]);
  assert.match(start(free).briefs[0]!.invariants.join("\n"), /without the result of "R"/);
  assert.deepEqual(statuses(drop(s, "A", "drop")), ["A:dropped", "R:dropped", "X:dropped"]);
  assert.deepEqual(statuses(drop(s, "A", { X: "keep" })), ["A:dropped", "R:dropped", "X:todo"]);
});

test("a new unit or a follow-up that depends on a dropped one is refused and names it", () => {
  const s = drop(openJob([unit("A"), unit("B")]), "A");
  assert.throws(
    () => call(s, m, "add", { units: [unit("C", ["B", "A"])] }),
    (e) => refused("invalid-input", /"C" could never start: it depends on A/)(e),
  );
  const run = start(s).state;
  const follow = (dependsOn: string[]) =>
    finish(run, "B", { follow_ups: [{ id: "F", title: "f", dependsOn }] }).state;
  assert.throws(() => follow(["A"]), refused("rule-violation", /"F" could never start/));
  assert.equal(follow(["B"]).items["F"]!.status, "todo");
  assert.equal(call(s, m, "add", { units: [unit("C", ["B"])] }).items["C"]!.status, "todo");
});
