import { test } from "node:test";
import assert from "node:assert/strict";
import { createState, appendEvent } from "./state.ts";
import { addItem } from "./items/record.ts";
import { moveItem } from "./items/move.ts";
import { synthesizeBrief, next } from "./brief.ts";
import { complete } from "./complete.ts";
import type { BriefContext, Gate, Methodology, Role, Stage } from "./types.ts";

const T0 = "2026-10-19T00:00:00.000Z";
const gate: Gate = { id: "g", requires: ["human"], evidence: [], onFail: { action: "block" } };
const stages: Stage[] = [
  { id: "todo", name: "To do", entryPolicy: [], exitPolicy: [], gate },
  { id: "done", name: "Done", entryPolicy: [], exitPolicy: [] },
];
const dev: Role = {
  id: "dev",
  name: "Dev",
  modelTier: "small",
  capabilities: ["deliver"],
  canApprove: [],
  inputs: ["spec"],
  outputs: ["code"],
  do_not: ["no force-push"],
};
const m = (): Methodology => ({
  name: "kanban",
  vocabulary: {} as Methodology["vocabulary"],
  validateConfig: (c) => c,
  defaultStages: () => stages,
  defaultRoles: () => [dev],
  requiredCapabilities: ["deliver"],
  exclusiveCapabilities: [],
  plannerOptions: () => ({ schedulerMode: "throughput" }),
  candidates: (s) => Object.values(s.items).filter((i) => i.status === "todo"),
  invariants: (_s, i) => [`finish ${i.id} within budget`],
  ceremonies: {},
  rules: [],
  metrics: () => ({}),
  humanDefaults: { gates: "none" },
});

test("synthesizeBrief merges role do_not with upstream handoffs and exposes the gate ahead", () => {
  let s = createState({ methodology: "kanban", config: {}, stages, roles: [dev], now: T0 });
  s = addItem(s, { id: "A", title: "a", role: "dev" }, "po", T0);
  s = moveItem(s, "A", { stage: "done", status: "done" }, "dev", T0);
  s = appendEvent(
    s,
    "item.completed",
    "dev",
    {
      id: "A",
      role: "dev",
      verdict: "done",
      produced: [{ kind: "code", ref: "src/a.ts" }],
      notes: "A done",
      do_not: ["do not rename a()"],
      open_questions: [],
    },
    T0,
  );
  s = addItem(
    s,
    { id: "B", title: "b", dependsOn: ["A"], role: "dev", acceptance: ["passes"] },
    "po",
    T0,
  );
  s = {
    ...s,
    iterations: [
      {
        id: "S1",
        goal: "g",
        budget: { tokens: 1000 },
        spent: { tokens: 100, turns: 1, wallclockMs: 0 },
        startedAt: T0,
        committed: ["B"],
        carryover: [],
      },
    ],
  };
  const b = synthesizeBrief(s, m(), s.items["B"]!);
  assert.equal(b.role.id, "dev");
  assert.equal(b.modelTier, "small");
  assert.deepEqual(b.do_not, ["no force-push", 'From "A" (dev): do not rename a()']);
  assert.deepEqual(b.upstream, [
    { item: "A", by: "dev", produced: [{ kind: "code", ref: "src/a.ts" }], notes: "A done" },
  ]);
  assert.deepEqual(b.priorHandoffs, []);
  assert.deepEqual(b.relatedBugs, []);
  assert.deepEqual(b.invariants, ["finish B within budget"]);
  assert.deepEqual(b.budgetRemaining, { tokens: 900 });
  assert.equal(b.gateAhead?.id, "g");
  assert.deepEqual(b.acceptance, ["passes"]);
});

test("priorHandoffs carries earlier completions of the same item; relatedBugs lists open bugs touching it or its deps", () => {
  let s = createState({ methodology: "kanban", config: {}, stages, roles: [dev], now: T0 });
  s = addItem(s, { id: "A", title: "a", role: "dev" }, "po", T0);
  s = addItem(s, { id: "B", title: "b", role: "dev", dependsOn: ["A"] }, "po", T0);
  s = appendEvent(
    s,
    "item.completed",
    "dev",
    {
      id: "B",
      role: "dev",
      verdict: "rework",
      produced: [],
      notes: "tests missing",
      do_not: [],
      open_questions: [],
    },
    T0,
  );
  s = addItem(
    s,
    { id: "BUG1", title: "a() returns null", type: "bug", affects: ["A"], role: "dev" },
    "po",
    T0,
  );
  assert.throws(
    () =>
      addItem(
        s,
        { id: "BUG2", title: "unrelated", type: "bug", affects: ["Z"], role: "dev" },
        "po",
        T0,
      ),
    (e: unknown) => (e as { code?: string }).code === "unknown-item",
  );
  const b = synthesizeBrief(s, m(), s.items["B"]!);
  assert.equal(b.priorHandoffs.length, 1);
  assert.equal(b.priorHandoffs[0]!.verdict, "rework");
  assert.equal(b.priorHandoffs[0]!.notes, "tests missing");
  assert.deepEqual(b.relatedBugs, [{ id: "BUG1", title: "a() returns null", affects: ["A"] }]);
  const bug = synthesizeBrief(s, m(), s.items["BUG1"]!);
  assert.deepEqual(bug.relatedBugs, []);
});

test("next plans and returns one brief per dispatched item", () => {
  let s = createState({ methodology: "kanban", config: {}, stages, roles: [dev], now: T0 });
  s = addItem(s, { id: "A", title: "a" }, "po", T0);
  const res = next(s, m(), { now: T0 });
  assert.equal(res.briefs.length, 1);
  assert.equal(res.briefs[0]!.item.status, "in_progress");
  assert.equal(res.briefs[0]!.role.id, "dev");
});

test("a question brief carries its parent's handoff and do_not; other briefs have no parent", () => {
  const lead: Role = { ...dev, id: "lead", name: "Lead", capabilities: ["escalate"], do_not: [] };
  let s = createState({ methodology: "kanban", config: {}, stages, roles: [dev, lead], now: T0 });
  s = addItem(s, { id: "A", title: "a" }, "po", T0);
  const first = next(s, m(), { now: T0 });
  assert.equal("parent" in first.briefs[0]!, false);
  s = complete(
    first.state,
    m(),
    {
      item: "A",
      role: "dev",
      verdict: "escalate",
      notes: "spec unclear at §3",
      produced: [{ kind: "code", ref: "src/a.ts" }],
      do_not: ["touch b"],
      open_questions: ["q1", "q2"],
    },
    {
      item: "A",
      role: "dev",
      model: "haiku",
      tokensIn: 10,
      tokensOut: 5,
      durationMs: 1,
      startedAt: T0,
      endedAt: T0,
    },
    T0,
  ).state;
  const q = next(s, m(), { now: T0 }).briefs.find((b) => b.item.id === "A-q1")!;
  assert.deepEqual(q.parent, {
    item: "A",
    role: "dev",
    notes: "spec unclear at §3",
    produced: [{ kind: "code", ref: "src/a.ts" }],
    open_questions: ["q1", "q2"],
    do_not: ["touch b"],
  });
  assert.ok(q.do_not.includes('From "A" (dev): touch b'));
});

// ---- #36 brief context (design spec section 27) ------------------------
test("#36: synthesizeBrief carries the methodology's briefContext; without one the brief has no context", () => {
  let s = createState({ methodology: "kanban", config: {}, stages, roles: [dev], now: T0 });
  s = addItem(s, { id: "A", title: "a", role: "dev" }, "po", T0);
  assert.equal("context" in synthesizeBrief(s, m(), s.items["A"]!), false);
  const context: BriefContext = {
    revision: "abc123",
    assumptions: [
      {
        claim: "cart totals in cents",
        required: true,
        source: { path: "src/cart.ts", hash: "h1" },
      },
      { claim: "no caching" },
    ],
    snapshot: "ctx/A.json",
    by: "scout",
    stale: [],
    unverified: ["no caching"],
  };
  const seen: string[] = [];
  const withContext: Methodology = {
    ...m(),
    briefContext: (_s, item) => {
      seen.push(item.id);
      return context;
    },
  };
  assert.deepEqual(synthesizeBrief(s, withContext, s.items["A"]!).context, context);
  assert.deepEqual(seen, ["A"]);
  // a hook answering undefined leaves the key out
  const none: Methodology = { ...m(), briefContext: () => undefined };
  assert.equal("context" in synthesizeBrief(s, none, s.items["A"]!), false);
});

test("a brief takes the latest handoff and the first answer, and names open bugs of other items", () => {
  let s = createState({ methodology: "kanban", config: {}, stages, roles: [dev], now: T0 });
  const add = (id: string, more: object = {}) => {
    s = addItem(s, { id, title: id, role: "dev", ...more }, "po", T0);
  };
  add("A");
  add("Q", { type: "question" });
  add("B", { type: "bug", dependsOn: ["A", "Q"], affects: [] });
  // an older release could store a bug that affects itself
  s = { ...s, items: { ...s.items, B: { ...s.items["B"]!, affects: ["B"] } } };
  add("open", { type: "bug", affects: ["B"] });
  add("closed", { type: "bug", affects: ["B"] });
  add("other", { type: "bug", affects: ["closed"] });
  const handoff = { id: "A", role: "dev", verdict: "done", produced: [], do_not: [] };
  for (const notes of ["first", "second"])
    s = appendEvent(s, "item.completed", "dev", { ...handoff, notes }, T0);
  for (const text of ["yes", "no"])
    s = appendEvent(s, "item.answered", "Ann", { id: "Q", text }, T0);
  for (const id of ["A", "Q", "closed"])
    s = moveItem(s, id, { stage: "done", status: "done" }, "dev", T0);
  const { briefs } = next(s, m(), { now: T0, items: ["B"] });
  const [brief] = briefs;
  assert.deepEqual(
    brief!.upstream.map((u) => [u.item, u.by, u.notes]),
    [
      ["A", "dev", "second"],
      ["Q", "Ann", "yes"],
    ],
  );
  assert.deepEqual(
    brief!.relatedBugs.map((b) => b.id),
    ["open"],
  );
  assert.deepEqual(synthesizeBrief(s, m(), s.items.B!).relatedBugs, brief!.relatedBugs);
});
