import { test } from "node:test";
import assert from "node:assert/strict";
import { next } from "./brief.ts";
import { WorkflowError } from "./errors.ts";
import { addItem } from "./items/record.ts";
import { moveItem } from "./items/move.ts";
import { stages, T0 } from "./items/fixtures.ts";
import { preview } from "./preview.ts";
import { createState } from "./state.ts";
import type { ItemStatus, Methodology, PlannerOptions, Role, WorkflowState } from "./types.ts";

const dev: Role = {
  id: "dev",
  name: "Dev",
  modelTier: "small",
  capabilities: ["deliver", "review"],
  canApprove: [],
  inputs: [],
  outputs: [],
  do_not: [],
};
const method = (po: Partial<PlannerOptions> = {}): Methodology => ({
  name: "kanban",
  vocabulary: {} as Methodology["vocabulary"],
  validateConfig: (c) => c,
  defaultStages: () => stages,
  defaultRoles: () => [dev],
  requiredCapabilities: [],
  exclusiveCapabilities: [],
  plannerOptions: () => ({ schedulerMode: "throughput", ...po }),
  candidates: (s) => Object.values(s.items).filter((i) => i.status === "todo"),
  invariants: () => [],
  ceremonies: {},
  rules: [],
  metrics: () => ({}),
  humanDefaults: { gates: "none" },
});
/** `graph` maps an id to its dependencies; set directly, so it may hold a cycle. */
function graphOf(
  graph: Record<string, string[]>,
  status: Record<string, ItemStatus> = {},
): WorkflowState {
  let s = createState({ methodology: "kanban", config: {}, stages, roles: [dev], now: T0 });
  for (const id of Object.keys(graph)) s = addItem(s, { id, title: id, weight: 1 }, "po", T0);
  const items = Object.fromEntries(
    Object.values(s.items).map((i) => [
      i.id,
      { ...i, dependsOn: graph[i.id]!, status: status[i.id] ?? i.status },
    ]),
  );
  return { ...s, items };
}

test("B depends on A: batches [[A],[B]], A ready, B held by A", () => {
  assert.deepEqual(preview(graphOf({ A: [], B: ["A"] }), method(), { now: T0 }), {
    batches: [["A"], ["B"]],
    ready: ["A"],
    held: [{ id: "B", by: ["A"], reason: "dependency" }],
    width: 1,
    skipped: [],
  });
});

test("a diamond, a dependency listed twice, and finished work", () => {
  const s = graphOf(
    { Z: [], D: ["B", "C", "B"], B: ["A"], C: ["A", "Z"], A: [], X: [] },
    { Z: "done", X: "dropped" },
  );
  const p = preview(s, method(), { now: T0 });
  assert.deepEqual(p.batches, [["A"], ["B", "C"], ["D"]]);
  assert.equal(p.width, 2);
  assert.deepEqual(p.held.find((h) => h.id === "D")!.by, ["B", "C"]);
});

test("work under way stays in the batches but is not ready again", () => {
  const s = moveItem(
    graphOf({ A: [], B: ["A"], C: [] }),
    "A",
    { status: "in_progress" },
    "dev",
    T0,
  );
  const p = preview(s, method(), { now: T0 });
  assert.deepEqual(p.batches, [["A", "C"], ["B"]]);
  assert.deepEqual(p.ready, ["C"]);
  assert.deepEqual(p.skipped, []);
});

test("behind a dropped item nothing is in a batch; held says who waits for whom", () => {
  const p = preview(graphOf({ A: [], B: ["A"], C: ["B"] }, { A: "dropped" }), method());
  assert.deepEqual(p, {
    batches: [],
    ready: [],
    held: [
      { id: "B", by: ["A"], reason: "dependency" },
      { id: "C", by: ["B"], reason: "dependency" },
    ],
    width: 0,
    skipped: [],
  });
});

test("a cycle is refused exactly where next refuses it", () => {
  const cyclic = graphOf({ A: ["B"], B: ["A"], C: [] });
  const refused = (e: unknown) => e instanceof WorkflowError && e.code === "planner-error";
  assert.throws(() => next(cyclic, method(), { now: T0 }), refused);
  assert.throws(() => preview(cyclic, method(), { now: T0 }), refused);
  // among items the methodology does not offer, next goes on; so does preview, and shows them held
  const offersC = { ...method(), candidates: (s: WorkflowState) => [s.items["C"]!] };
  assert.equal(next(cyclic, offersC, { now: T0 }).briefs.length, 1);
  const p = preview(cyclic, offersC, { now: T0 });
  assert.deepEqual(p.ready, ["C"]);
  assert.deepEqual(p.batches, [["C"]]);
  assert.deepEqual(
    p.held.map((h) => [h.id, h.by]),
    [
      ["A", ["B"]],
      ["B", ["A"]],
    ],
  );
});

test("every unblocked item is ready or skipped with a reason, and ready is what next starts", () => {
  const s = graphOf({ A: [], B: [], C: [], D: ["A"] });
  for (const [m, opts] of [
    [method(), { now: T0 }],
    [method(), { now: T0, max: 1 }],
    [method({ concurrencyCap: 2 }), { now: T0 }],
    [method({ concurrencyCap: 1 }), { now: T0, items: ["B", "C"] }],
    [method(), { now: T0, items: [] }],
  ] as const) {
    const o = { ...opts, ...("items" in opts ? { items: [...opts.items] } : {}) } as {
      now: string;
      items?: string[];
    };
    const p = preview(s, m, o);
    assert.deepEqual(
      p.ready,
      next(s, m, o).briefs.map((b) => b.item.id),
    );
    const answered = new Set([...p.ready, ...p.skipped.map((x) => x.id)]);
    assert.deepEqual(answered, new Set(o.items ?? ["A", "B", "C"]));
    assert.equal(answered.size, p.ready.length + p.skipped.length);
    assert.ok(p.skipped.every((x) => x.detail.length > 0));
  }
  const capped = preview(s, method({ concurrencyCap: 2 }), { now: T0 });
  assert.deepEqual(
    capped.skipped.map((x) => x.reason),
    ["later-call"],
  );
});

test("a chain of 5,000 items does not overflow the stack", () => {
  const n = 5000;
  const first = graphOf({ I0: [] });
  const items = { ...first.items };
  for (let i = 1; i < n; i++)
    items[`I${i}`] = { ...items["I0"]!, id: `I${i}`, dependsOn: [`I${i - 1}`] };
  const offersFirst = { ...method(), candidates: (s: WorkflowState) => [s.items["I0"]!] };
  const p = preview({ ...first, items }, offersFirst, { now: T0 });
  assert.equal(p.batches.length, n);
  assert.equal(p.width, 1);
});
