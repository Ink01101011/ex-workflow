import { test } from "node:test";
import assert from "node:assert/strict";
import { addItem } from "./items/record.ts";
import { moveItem } from "./items/move.ts";
import { recordPlan, type PlanRecord } from "./plan-record.ts";
import { plan } from "./planner.ts";
import { createState } from "./state.ts";
import { call, openJob, T0 } from "../methodologies/drive/fixtures.ts";
import { composeDrive } from "../methodologies/drive/methodology.ts";
import { kanban } from "../methodologies/kanban/index.ts";
import type { DriveModule } from "../methodologies/drive/hooks.ts";
import type { Methodology, PlannerOptions, WorkflowState } from "./types.ts";

const last = (s: { events: Array<{ type: string; payload: unknown }> }) =>
  s.events.filter((e) => e.type === "planner.resolved").at(-1)?.payload as PlanRecord;
const plans = (s: { events: Array<{ type: string }> }) =>
  s.events.filter((e) => e.type === "planner.resolved").length;
const ids = (n: number) => Array.from({ length: n }, (_, i) => `H${i}`);
const units = (names: string[]) => names.map((id) => ({ item: { id, title: id } }));

let reading = 0;
const holds = (): DriveModule => ({
  id: "claims",
  unit: {},
  job: {},
  record: {},
  config: {},
  hold: (_ctx, i) =>
    i.id.startsWith("H") ? { reason: `held at ${reading++}`, fix: "wait" } : undefined,
});
const m = composeDrive([holds()]);

test("a short record holds the first refusals and counts all; the answer names every one", () => {
  const r = plan(openJob(units([...ids(290), "A"]), { m }), m, { now: T0 });
  assert.deepEqual(
    r.dispatched.map((i) => i.id),
    ["A"],
  );
  assert.equal(r.skipped.length, 290);
  const event = last(r.state);
  assert.deepEqual(event.skipped, r.skipped.slice(0, 5));
  assert.deepEqual(event.skippedCount, { "entry-policy": 290 });
  assert.ok(JSON.stringify(event).length < 1000);
});

test("a record that fits is not cut and has no count", () => {
  const r = plan(openJob(units(ids(5)), { m }), m, { now: T0 });
  assert.deepEqual(last(r.state).skipped, r.skipped);
  assert.equal("skippedCount" in last(r.state), false);
});

test("a plan that starts nothing and says the same is not recorded again", () => {
  const first = plan(openJob(units(ids(8)), { m }), m, { now: T0 }).state;
  const again = plan(first, m, { now: "2026-12-25T09:00:00.000Z" });
  assert.equal(again.state, first);
  assert.equal(again.skipped.length, 8);
  // after any other event it is a new statement, and so is another answer
  const changed = call(first, m, "agree", { text: "t" });
  assert.equal(plans(plan(changed, m, { now: T0 }).state), 2);
  assert.equal(plans(plan(first, m, { now: T0, items: ["H7"] }).state), 2);
  // the same first five, but fewer in all
  const six = plan(first, m, { now: T0, items: ids(6) }).state;
  assert.deepEqual(last(six).skippedCount, { "entry-policy": 6 });
  // what the plan before started is not what this one says
  const started = plan(openJob(units([...ids(8), "A"]), { m }), m, { now: T0 }).state;
  assert.equal(plans(plan(started, m, { now: T0 }).state), 2);
  // the same refusals for another reason
  const record = { ...last(first), metrics: null };
  assert.notEqual(recordPlan(first, { ...record, reason: "wip-full" }, T0, true), first);
  assert.equal(recordPlan(first, record, T0, true), first);
  // a plan that starts something is always recorded
  const s = openJob(units(["A", "B"]), { m });
  const one = plan(s, m, { now: T0, max: 1 }).state;
  assert.equal(plans(plan(one, m, { now: T0, max: 1 }).state), 2);
});

test("without the option every plan is recorded in full, which Kanban counts", () => {
  const full = methodology({});
  let s = queue(9);
  s = plan(s, full, { now: T0 }).state;
  assert.equal(last(s).skipped.length, 9);
  s = plan(s, full, { now: T0 }).state;
  assert.equal(plans(s), 2);
});

/** `n` items that the stage has no room for. */
function queue(n: number): WorkflowState {
  const stages = [
    { id: "queue", name: "q", entryPolicy: [], exitPolicy: [] },
    { id: "work", name: "w", wipLimit: 1, entryPolicy: [], exitPolicy: [] },
  ];
  const roles = [
    {
      id: "dev",
      name: "d",
      modelTier: "medium" as const,
      capabilities: ["deliver" as const],
      canApprove: [],
      inputs: [],
      outputs: [],
      do_not: [],
    },
  ];
  let s = createState({ methodology: "kanban", config: {}, stages, roles, now: T0 });
  for (const id of ["BUSY", ...ids(n)]) s = addItem(s, { id, title: id }, "h", T0);
  return moveItem(s, "BUSY", { stage: "work", status: "in_progress" }, "dev", T0);
}
function methodology(options: Partial<PlannerOptions>): Methodology {
  return {
    ...(kanban() as Methodology),
    plannerOptions: () => ({ schedulerMode: "level", dispatchStage: "work", ...options }),
    candidates: (s) => Object.values(s.items).filter((i) => i.status === "todo"),
  };
}

test("tokensOf prices one item; without an answer the guess from the weight stays", () => {
  let s = queue(3);
  const budget = { tokens: 50_000 };
  s = {
    ...s,
    iterations: [
      {
        id: "I",
        goal: "g",
        budget,
        spent: { tokens: 0, turns: 0, wallclockMs: 0 },
        startedAt: T0,
        committed: [],
        carryover: [],
      },
    ],
  };
  const price: Record<string, number> = { H0: 45_000, H1: 1000 };
  const roomy: Partial<PlannerOptions> = {
    wipLimitOf: () => undefined,
    priorityOf: (i) => -Number(i.id.slice(1)),
  };
  const m2 = methodology({ ...roomy, tokensOf: (i) => price[i.id] });
  const r = plan(s, m2, { now: T0 });
  assert.deepEqual(
    r.dispatched.map((i) => i.id),
    ["H0", "H1"],
  );
  assert.match(r.skipped[0]!.detail, /needs about 20000 tokens, 4000 left/);
  const plain = plan(s, methodology(roomy), { now: T0 });
  assert.equal(plain.dispatched.length, 2);
  assert.match(plain.skipped[0]!.detail, /20000 tokens, 10000 left/);
});
