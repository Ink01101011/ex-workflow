// The caps count the items that start (spec 33.10): an item that is refused takes no place.
import { test } from "node:test";
import assert from "node:assert/strict";
import { next } from "./brief.ts";
import { dispatchOrder, inTurn } from "./dispatch-order.ts";
import { WorkflowError } from "./errors.ts";
import { moveItem } from "./items/move.ts";
import { addItem } from "./items/record.ts";
import { plan, type PlanOptions } from "./planner.ts";
import { preview } from "./preview.ts";
import { createState } from "./state.ts";
import type {
  Methodology,
  NewItem,
  PlannerOptions,
  Policy,
  Role,
  Stage,
  WorkflowState,
} from "./types.ts";

const T0 = "2026-12-25T00:00:00.000Z";
const role = (id: string, maxConcurrent?: number): Role => ({
  id,
  name: id,
  modelTier: "small",
  capabilities: ["deliver", "review"],
  canApprove: [],
  inputs: [],
  outputs: [],
  do_not: [],
  ...(maxConcurrent === undefined ? {} : { maxConcurrent }),
});
const gate: Policy = { kind: "custom", id: "may-start", description: "may start" };
const stage = (id: string, extra: Partial<Stage> = {}): Stage => ({
  id,
  name: id,
  entryPolicy: [gate],
  exitPolicy: [],
  ...extra,
});
/** A methodology whose entry policy holds the items of `held`; `asked` lists whom it was asked for. */
function method(held: string[], po: Partial<PlannerOptions> = {}, asked: string[] = []) {
  const m: Methodology = {
    name: "kanban",
    vocabulary: {} as Methodology["vocabulary"],
    validateConfig: (c) => c,
    defaultStages: () => [],
    defaultRoles: () => [],
    requiredCapabilities: [],
    exclusiveCapabilities: [],
    plannerOptions: () => ({ schedulerMode: "level", ...po }),
    candidates: (s) => Object.values(s.items).filter((i) => i.status === "todo"),
    customPolicy(_s, item, p) {
      asked.push(item.id);
      return held.includes(item.id)
        ? [{ rule: p.id, severity: "error", item: item.id, message: "held", fix: "wait" }]
        : [];
    },
    invariants: () => [],
    ceremonies: {},
    rules: [],
    metrics: () => ({}),
    humanDefaults: { gates: "none" },
  };
  return m;
}
/** Items in order of falling priority. */
function board(
  items: Array<string | (Partial<NewItem> & { id: string })>,
  { roles = [role("dev")], stages = [stage("queue"), stage("work"), stage("done")] } = {},
): WorkflowState {
  let s = createState({ methodology: "kanban", config: {}, stages, roles, now: T0 });
  items.forEach((i, n) => {
    const item = typeof i === "string" ? { id: i } : i;
    s = addItem(s, { title: item.id, weight: 1, priority: 100 - n, ...item }, "po", T0);
  });
  return s;
}
/** What starts and what is refused; `preview` and `next` must say the same. */
function go(s: WorkflowState, m: Methodology, opts: PlanOptions = {}) {
  const o = { now: T0, ...opts };
  const res = plan(s, m, o);
  const ids = res.dispatched.map((i) => i.id);
  assert.deepEqual(preview(s, m, o).ready, ids);
  assert.deepEqual(
    next(s, m, o).briefs.map((b) => b.item.id),
    ids,
  );
  return { ids, skipped: res.skipped.map((x) => [x.id, x.reason]), reason: res.reason };
}
const policy = (...ids: string[]) => ids.map((id) => [id, "entry-policy"]);

test("a held item takes no place, wherever it stands and whatever the cap", () => {
  const s = board(["A", "B", "C", "D"]);
  const cases: Array<[held: string[], cap: number, starts: string[], refused: string[]]> = [
    [["A"], 1, ["B"], ["A"]],
    [["A"], 2, ["B", "C"], ["A"]],
    [["B"], 1, ["A"], []],
    [["B"], 2, ["A", "C"], ["B"]],
    [["D"], 2, ["A", "B"], []],
    [["A", "B"], 2, ["C", "D"], ["A", "B"]],
    [["A", "B", "C"], 1, ["D"], ["A", "B", "C"]],
    [["A"], 9, ["B", "C", "D"], ["A"]],
    [["D"], 9, ["A", "B", "C"], ["D"]],
  ];
  for (const schedulerMode of ["level", "throughput"] as const)
    for (const [held, concurrencyCap, starts, refused] of cases) {
      const r = go(s, method(held, { schedulerMode, concurrencyCap }));
      assert.deepEqual(r.ids, starts, `${held} held, cap ${concurrencyCap}`);
      assert.deepEqual(r.skipped, policy(...refused));
      // the same through the number of one call
      assert.deepEqual(go(s, method(held, { schedulerMode }), { max: concurrencyCap }).ids, starts);
    }
});

test("all held: nothing starts, and each one says why", () => {
  const all = ["A", "B", "C"];
  assert.deepEqual(go(board(all), method(all, { concurrencyCap: 1 })), {
    ids: [],
    skipped: policy(...all),
    reason: "policy-blocked",
  });
});

test("while nothing is refused, nothing behind the cap is looked at", () => {
  const asked: string[] = [];
  const res = plan(board(["A", "B", "C"]), method(["C"], { concurrencyCap: 2 }, asked), {
    now: T0,
  });
  assert.deepEqual(asked, ["A", "B"]);
  assert.deepEqual([res.skipped, res.reason], [[], "wip-full"]);
  // the event says how the caps cut the graph, as before
  const { metrics } = res.state.events.at(-1)!.payload as { metrics: { constraintHits: unknown } };
  assert.deepEqual(metrics.constraintHits, { concurrencyCap: 1, resourceCaps: 0 });
  // with a refusal it goes on as far as the places reach
  asked.length = 0;
  plan(board(["A", "B", "C"]), method(["A"], { concurrencyCap: 1 }, asked), { now: T0 });
  assert.deepEqual(asked, ["A", "B"]);
});

test("two resource classes: the place of a held item goes to the next of its class", () => {
  const roles = [role("dev", 1), role("ops", 1)];
  const s = board(
    [
      { id: "D1", role: "dev" },
      { id: "D2", role: "dev" },
      { id: "O1", role: "ops" },
      { id: "D3", role: "dev" },
    ],
    { roles },
  );
  assert.deepEqual(go(s, method([])).ids, ["D1", "O1"]);
  const r = go(s, method(["D1"]));
  assert.deepEqual(r.ids, ["D2", "O1"]);
  assert.deepEqual(r.skipped, [
    ["D1", "entry-policy"],
    ["D3", "resource-cap"],
  ]);
  // in order: with one place it is D2, not O1, which the caps alone put beside D1
  assert.deepEqual(go(s, method(["D1"]), { max: 1 }).ids, ["D2"]);

  // a class that is full with running work leaves the place to the other class
  const busy = moveItem(s, "D3", { status: "in_progress" }, "dev", T0);
  const full = go(busy, method([], { concurrencyCap: 1 }));
  assert.deepEqual(full.ids, ["O1"]);
  assert.deepEqual(full.skipped, [
    ["D1", "resource-cap"],
    ["D2", "resource-cap"],
  ]);
});

test("a stage at its limit and a budget that is too small leave the place to the next item", () => {
  const stages = [stage("queue"), stage("work", { wipLimit: 1 }), stage("done")];
  const running = moveItem(
    board(["R", "A", "Q"], { stages }),
    "R",
    { stage: "work", status: "in_progress" },
    "dev",
    T0,
  );
  const m = method([], {
    concurrencyCap: 1,
    dispatchStage: (i) => (i.id === "A" ? "work" : undefined),
  });
  assert.deepEqual(go(running, m), { ids: ["Q"], skipped: [["A", "wip"]], reason: "wip-full" });

  const s = board([{ id: "big", weight: 9 }, "small"]);
  const budgeted: WorkflowState = {
    ...s,
    iterations: [
      {
        id: "I",
        goal: "g",
        budget: { tokens: 25_000 },
        spent: { tokens: 0, turns: 0, wallclockMs: 0 },
        startedAt: T0,
        committed: ["big", "small"],
        carryover: [],
      },
    ],
  };
  const b = go(budgeted, method([], { concurrencyCap: 1 }));
  assert.deepEqual([b.ids, b.skipped], [["small"], [["big", "budget"]]]);
});

test("named items: neither a held one nor one that nobody named takes a place", () => {
  const s = board(["A", "B", "C", "D"]);
  const m = method(["B"], { concurrencyCap: 1 });
  const r = go(s, m, { items: ["D", "C", "B"] });
  assert.deepEqual(r.ids, ["C"]);
  assert.deepEqual(r.skipped, [
    ["B", "entry-policy"],
    ["D", "concurrency-cap"],
  ]);
  // B1 is before C in the order, though the caps put C beside A1, which nobody named
  const roles = [role("dev", 1), role("ops")];
  const two = board(
    [
      { id: "A1", role: "dev" },
      { id: "B1", role: "dev" },
      { id: "C", role: "ops" },
    ],
    {
      roles,
    },
  );
  assert.deepEqual(go(two, method([]), { items: ["C", "B1"], max: 1 }).ids, ["B1"]);
});

test("an item two steps behind running or dropped work is not ready and takes no place", () => {
  const s = board(["X", { id: "B", dependsOn: ["X"] }, { id: "C", dependsOn: ["B"] }, "D"]);
  for (const status of ["in_progress", "dropped"] as const)
    assert.deepEqual(
      go(moveItem(s, "X", { status }, "dev", T0), method([], { concurrencyCap: 1 })),
      { ids: ["D"], skipped: [], reason: undefined },
      status,
    );
});

test("dependencies and cycles are treated as before when an item is held", () => {
  let s = board(["A", { id: "B", dependsOn: ["A"] }, { id: "C", dependsOn: ["A"] }]);
  assert.deepEqual(go(s, method(["A"], { concurrencyCap: 1 })).ids, []);
  s = { ...s, items: { ...s.items, C: { ...s.items["C"]!, dependsOn: ["B"] } } };
  s = { ...s, items: { ...s.items, B: { ...s.items["B"]!, dependsOn: ["C"] } } };
  assert.throws(
    () => plan(s, method(["A"], { concurrencyCap: 1 }), { now: T0 }),
    (e: unknown) =>
      e instanceof WorkflowError &&
      e.code === "planner-error" &&
      assert.deepEqual(e.items, ["A", "B", "C"]) === undefined,
  );
});

test("equal items keep the order the cap alone gives them", () => {
  const equal = ["A", "B", "C", "D"].map((id) => ({ id, priority: 0 }));
  for (const schedulerMode of ["level", "throughput"] as const)
    for (const fairnessPolicy of ["none", "aging"] as const) {
      const po = { schedulerMode, fairnessPolicy };
      const one = (cap: number) => go(board(equal), method([], { ...po, concurrencyCap: cap })).ids;
      const [first, second, third] = one(3);
      const r = go(board(equal), method([first!], { ...po, concurrencyCap: 2 }));
      assert.deepEqual(r.ids, [second, third], `${schedulerMode} ${fairnessPolicy}`);
    }
});

test("inTurn asks for the whole order only when an item is refused, and gives each item once", () => {
  const nodes = ["A", "B", "C"].map((id) => ({
    id,
    data: { id },
    dependsOn: [],
    priority: id === "A" ? 9 : id === "B" ? 5 : 1,
  }));
  const order = dispatchOrder(nodes, { concurrencyCap: 2 }, new Set(["A", "B", "C"]));
  let whole = 0;
  const counted = { ...order, all: () => (whole++, order.all()) };
  assert.deepEqual([...inTurn(counted, () => false)], ["A", "B"]);
  assert.equal(whole, 0);
  const looked: string[] = [];
  for (const id of inTurn(counted, () => looked.includes("B"))) looked.push(id);
  assert.deepEqual(looked, ["A", "B", "C"]);
  assert.equal(whole, 1);
});
