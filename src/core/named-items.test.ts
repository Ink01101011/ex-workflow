import { test } from "node:test";
import assert from "node:assert/strict";
import { next } from "./brief.ts";
import { WorkflowError } from "./errors.ts";
import { addItem } from "./items/record.ts";
import { moveItem } from "./items/move.ts";
import { plan } from "./planner.ts";
import { createState } from "./state.ts";
import type { Methodology, NewItem, PlannerOptions, Role, Stage, WorkflowState } from "./types.ts";

const T0 = "2026-12-25T00:00:00.000Z";
const role = (id: string, extra: Partial<Role> = {}): Role => ({
  id,
  name: id,
  modelTier: "small",
  capabilities: ["deliver", "review"],
  canApprove: [],
  inputs: [],
  outputs: [],
  do_not: [],
  ...extra,
});
const stage = (id: string, extra: Partial<Stage> = {}): Stage => ({
  id,
  name: id,
  entryPolicy: [],
  exitPolicy: [],
  ...extra,
});
const method = (po: Partial<PlannerOptions> = {}): Methodology => ({
  name: "kanban",
  vocabulary: {} as Methodology["vocabulary"],
  validateConfig: (c) => c,
  defaultStages: () => [],
  defaultRoles: () => [],
  requiredCapabilities: [],
  exclusiveCapabilities: [],
  plannerOptions: () => ({ schedulerMode: "throughput", ...po }),
  candidates: (s) =>
    Object.values(s.items).filter((i) => i.status === "todo" || i.status === "review"),
  invariants: () => [],
  ceremonies: {},
  rules: [],
  metrics: () => ({}),
  humanDefaults: { gates: "none" },
});
function board(
  items: Array<Partial<NewItem> & { id: string }>,
  { dev = role("dev"), work = stage("work") } = {},
): WorkflowState {
  let s = createState({
    methodology: "kanban",
    config: {},
    stages: [stage("queue"), work, stage("done")],
    roles: [dev],
    now: T0,
  });
  for (const i of items) s = addItem(s, { title: i.id, weight: 1, ...i }, "po", T0);
  return s;
}
const started = (r: { dispatched: Array<{ id: string }> }) => r.dispatched.map((d) => d.id);
const refusals = (r: { skipped: Array<{ id: string; reason: string }> }) =>
  r.skipped.map((x) => [x.id, x.reason]);
const three = () =>
  board([
    { id: "A", priority: 9 },
    { id: "B", priority: 5 },
    { id: "C", priority: 1 },
  ]);

test("items starts only the named items; the others are neither started nor reported", () => {
  const s = three();
  const res = plan(s, method(), { now: T0, items: ["C"] });
  assert.deepEqual(started(res), ["C"]);
  assert.deepEqual(res.skipped, []);
  assert.equal(res.reason, undefined);
  assert.equal(res.state.items["A"], s.items["A"]);
  assert.equal(res.state.items["B"], s.items["B"]);
  assert.deepEqual(
    next(s, method(), { now: T0, items: ["C"] }).briefs.map((b) => b.item.id),
    ["C"],
  );
});

test("a named item starts even when a cap puts items nobody named before it", () => {
  const res = plan(three(), method({ concurrencyCap: 1 }), { now: T0, items: ["C"] });
  assert.deepEqual(started(res), ["C"]);
  const dev = role("dev", { maxConcurrent: 1 });
  const byRole = board([{ id: "A", priority: 9 }, { id: "C" }], { dev });
  assert.deepEqual(started(plan(byRole, method(), { now: T0, items: ["C"] })), ["C"]);
});

test("the planner orders the named items, not the list; an item named twice starts once", () => {
  const res = plan(three(), method(), { now: T0, items: ["C", "A", "C", "A"] });
  assert.deepEqual(started(res), ["A", "C"]);
  assert.deepEqual(res.skipped, []);
  const open = board([{ id: "A" }, { id: "B", dependsOn: ["A"] }]);
  const twice = plan(open, method(), { now: T0, items: ["B", "B"] });
  assert.deepEqual(refusals(twice), [["B", "dependency"]]);
});

test("each cap refuses a named item with its own reason", () => {
  const all = { now: T0, items: ["A", "B", "C"] };
  const max = plan(three(), method(), { ...all, max: 1 });
  assert.deepEqual(started(max), ["A"]);
  assert.deepEqual(refusals(max), [
    ["B", "concurrency-cap"],
    ["C", "concurrency-cap"],
  ]);
  assert.match(max.skipped[0]!.detail, /at most 1 item/);
  assert.equal(max.reason, "wip-full");

  const cap = plan(three(), method({ concurrencyCap: 2 }), all);
  assert.deepEqual(started(cap), ["A", "B"]);
  assert.deepEqual(refusals(cap), [["C", "concurrency-cap"]]);

  const work = stage("work", { wipLimit: 1 });
  const wip = plan(
    board([{ id: "A", priority: 2 }, { id: "B" }], { work }),
    method({ dispatchStage: "work" }),
    {
      now: T0,
      items: ["A", "B"],
    },
  );
  assert.deepEqual(refusals(wip), [["B", "wip"]]);

  const dev = role("dev", { maxConcurrent: 1 });
  const busy = moveItem(
    board([{ id: "A", role: "dev" }, { id: "B" }], { dev }),
    "A",
    { status: "in_progress" },
    "dev",
    T0,
  );
  const byRole = plan(busy, method(), { now: T0, items: ["B"] });
  assert.deepEqual(started(byRole), []);
  assert.deepEqual(byRole.skipped, [
    { id: "B", reason: "resource-cap", detail: 'resource class "dev" is at its cap of 1' },
  ]);

  const entry = stage("work", { entryPolicy: [{ kind: "estimate-present" }] });
  const bare = addItem(board([], { work: entry }), { id: "A", title: "a" }, "po", T0);
  const policy = plan(bare, method({ dispatchStage: "work" }), { now: T0, items: ["A"] });
  assert.deepEqual(refusals(policy), [["A", "entry-policy"]]);
  assert.equal(policy.reason, "policy-blocked");

  const spent: WorkflowState = {
    ...three(),
    iterations: [
      {
        id: "I",
        goal: "g",
        budget: { turns: 1 },
        spent: { tokens: 0, turns: 0, wallclockMs: 0 },
        startedAt: T0,
        committed: ["A", "B", "C"],
        carryover: [],
      },
    ],
  };
  const budget = plan(spent, method(), { now: T0, items: ["C", "B"] });
  assert.deepEqual(started(budget), ["B"]);
  assert.deepEqual(refusals(budget), [["C", "budget"]]);
});

test("a named item with an open or dropped dependency is refused, naming the dependency", () => {
  const s = board([{ id: "A" }, { id: "B", dependsOn: ["A"] }]);
  const open = plan(s, method(), { now: T0, items: ["B"] });
  assert.deepEqual(started(open), []);
  assert.deepEqual(open.skipped, [
    { id: "B", reason: "dependency", detail: 'waits for "A" (todo)' },
  ]);
  assert.equal(open.reason, "no-candidates");
  // naming both does not make B ready: A is only started, not done
  const both = plan(s, method(), { now: T0, items: ["B", "A"] });
  assert.deepEqual(started(both), ["A"]);
  assert.deepEqual(refusals(both), [["B", "dependency"]]);

  const dropped = moveItem(s, "A", { status: "dropped" }, "po", T0);
  const res = plan(dropped, method(), { now: T0, items: ["B"] });
  assert.deepEqual(res.skipped, [
    { id: "B", reason: "dependency", detail: 'waits for "A" (dropped)' },
  ]);
  assert.equal(res.state, dropped); // nothing to resolve: no event, as without names
});

test("a named item the methodology does not offer is refused with its status", () => {
  const s = moveItem(three(), "A", { status: "in_progress" }, "dev", T0);
  const res = plan(s, method(), { now: T0, items: ["A", "B"] });
  assert.deepEqual(started(res), ["B"]);
  assert.equal(res.skipped[0]!.reason, "not-candidate");
  assert.match(res.skipped[0]!.detail, /in_progress/);
  const event = res.state.events.at(-1)!;
  assert.deepEqual((event.payload as { skipped: unknown }).skipped, res.skipped);
});

test("unknown ids are all refused by name, before anything starts", () => {
  for (const s of [three(), board([])])
    assert.throws(
      () => plan(s, method(), { now: T0, items: ["A", "nope", "toString", "nope"] }),
      (e: unknown) =>
        e instanceof WorkflowError &&
        e.code === "unknown-item" &&
        /nope, toString/.test(e.message) &&
        e.items?.includes("nope") === true,
    );
});

test("an empty list starts nothing and leaves the state as it is", () => {
  const s = three();
  const res = plan(s, method(), { now: T0, items: [] });
  assert.equal(res.state, s);
  assert.deepEqual([res.dispatched, res.skipped, res.reason], [[], [], "no-candidates"]);
});

test("a cycle is refused as without names, also when the named item is not in it", () => {
  let s = three();
  s = { ...s, items: { ...s.items, A: { ...s.items["A"]!, dependsOn: ["B"] } } };
  s = { ...s, items: { ...s.items, B: { ...s.items["B"]!, dependsOn: ["A"] } } };
  for (const items of [undefined, ["A"], ["C"]])
    assert.throws(
      () => plan(s, method(), items ? { now: T0, items } : { now: T0 }),
      (e: unknown) => e instanceof WorkflowError && e.code === "planner-error",
    );
});
