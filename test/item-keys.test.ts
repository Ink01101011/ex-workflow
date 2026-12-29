// FX-1: a patch or a new item from input cannot write what only the engine writes. Before, `refine`
// with `patch: { status: "done", stage: "done" }` finished an item with no evidence.
import { test } from "node:test";
import assert from "node:assert/strict";
import { next } from "../src/core/brief.ts";
import { complete } from "../src/core/complete.ts";
import { WorkflowError } from "../src/core/errors.ts";
import { addItem, editItem, getItem } from "../src/core/items/record.ts";
import { init } from "../src/core/methodology.ts";
import type { Handoff, ItemPatch, NewItem, WorkflowState } from "../src/core/types.ts";
import { importDrive } from "../src/methodologies/drive/import.ts";
import { scrum } from "../src/methodologies/scrum/index.ts";
import { itemPatchSchema, newItemSchema } from "../src/schema/index.ts";

const NOW = "2026-12-29T10:00:00.000Z";
const PO = "product-owner";
const m = scrum();

/** What only the engine writes, each with a value of the right type, and a key that is none. */
const ENGINE: Record<string, unknown> = {
  id: "Z",
  stage: "done",
  status: "done",
  transitions: [],
  evidence: [{ kind: "test-output", ref: "ci", by: PO, at: NOW }],
  blockers: [],
  bogus: "x",
};

function backlog(): WorkflowState {
  const config = { productGoal: "p", sprintBudget: { tokens: 90000 }, definitionOfDone: [] };
  const state = init({ methodology: m, config, now: NOW }).state;
  return addItem(state, { id: "A", title: "A", weight: 1, acceptance: ["ok"] }, PO, NOW);
}
const names = (key: string) => (e: unknown) =>
  e instanceof WorkflowError && e.code === "invalid-input" && e.message.includes(`"${key}"`);
const ceremony = (name: string, state: WorkflowState, input: object) => () =>
  m.ceremonies[name]!(state, { ...input, by: name === "review" ? "human" : PO, now: NOW });

test("refine and editItem patch only the fields of ItemPatch", () => {
  const s = backlog();
  for (const [key, value] of Object.entries(ENGINE))
    for (const given of [value, undefined]) {
      const patch = { title: "n", [key]: given } as ItemPatch;
      assert.throws(() => editItem(s, "A", patch, PO, NOW), names(key), `editItem ${key}`);
      const refine = ceremony("refine", s, { items: [{ id: "A", patch }] });
      assert.throws(refine, names(key), `refine ${key}`);
    }
  assert.equal(getItem(s, "A").status, "todo");
});

test("a new item from input holds only the fields of NewItem", () => {
  const s = backlog();
  const planned = m.ceremonies["plan"]!(s, {
    by: "scrum-master",
    now: NOW,
    goal: "g",
    items: ["A"],
  }).state;
  // `id` and `stage` are fields of a new item
  for (const [key, value] of Object.entries(ENGINE)) {
    if (key === "id" || key === "stage") continue;
    const item = { id: "N", title: "N", [key]: value } as NewItem;
    assert.throws(() => addItem(s, item, PO, NOW), names(key), `addItem ${key}`);
    const split = ceremony("refine", s, { split: [{ from: "A", into: [item] }] });
    assert.throws(split, names(key), `split ${key}`);
    assert.throws(ceremony("review", planned, { feedback: [item] }), names(key), `review ${key}`);
  }
  // a key that is left undefined is left out
  const loose = { id: "N", title: "N", status: undefined, stage: undefined } as unknown as NewItem;
  assert.equal(getItem(addItem(s, loose, PO, NOW), "N").status, "todo");
});

test("importDrive takes no engine field with an item", () => {
  for (const [key, value] of Object.entries(ENGINE)) {
    if (key === "id") continue;
    const item = { id: "A", title: "A", [key]: value } as NewItem;
    const units = [{ item, status: "todo" as const }];
    assert.throws(
      () => importDrive({ job: { id: "j", goal: "g" }, units, now: NOW }),
      (e) => e instanceof WorkflowError && e.message.includes(`"${key}"`),
      key,
    );
  }
});

test("null is no text of an item, and no reason is the same as none", () => {
  const s = backlog();
  for (const key of ["title", "description", "parent", "deadline"]) {
    const patch = { [key]: null } as ItemPatch;
    assert.throws(() => editItem(s, "A", patch, PO, NOW), WorkflowError, `editItem ${key}`);
    const item = { id: "N", title: "N", ...patch } as NewItem;
    assert.throws(() => addItem(s, item, PO, NOW), WorkflowError, `addItem ${key}`);
  }
  const planned = m.ceremonies["plan"]!(s, {
    by: "scrum-master",
    now: NOW,
    goal: "g",
    items: ["A"],
  }).state;
  ceremony("cancel", planned, { reason: null })();
});

// core carries no schema, so its list is held to the one of the command line here
test("core and the command line allow the same keys", () => {
  for (const [schema, isNew] of [
    [itemPatchSchema, false],
    [newItemSchema, true],
  ] as const) {
    const name = isNew ? "NewItem" : "ItemPatch";
    const listed = Object.keys(
      (schema.definitions![name] as { properties: Record<string, unknown> }).properties,
    );
    const s = backlog();
    for (const key of [...listed, ...Object.keys(ENGINE)]) {
      let refusedKey = false;
      try {
        // a value of no field: the key is judged by its name, or its value is refused
        const of = { id: "N", title: "N", [key]: null } as never;
        if (isNew) addItem(s, of, PO, NOW);
        else editItem(s, "A", { [key]: null } as never, PO, NOW);
      } catch (e) {
        refusedKey = (e as Error).message.includes(`"${key}" cannot be set`);
      }
      assert.equal(refusedKey, !listed.includes(key), `${name}.${key}`);
    }
  }
});

const plan = (state: WorkflowState) =>
  m.ceremonies["plan"]!(state, { by: "scrum-master", now: NOW, goal: "g", items: ["A"] }).state;
const dispatch = (state: WorkflowState) => next(state, m, { now: NOW }).state;
/** Completes the running item `id` under the role that holds it. */
function finish(state: WorkflowState, id: string, more: Partial<Handoff> = {}): WorkflowState {
  const role = getItem(state, id).role!;
  const handoff = { item: id, role, produced: [], notes: "n", do_not: [], open_questions: [] };
  const usage = { model: "m", tokensIn: 1, tokensOut: 1, durationMs: 1 };
  const line = { item: id, role, ...usage, startedAt: NOW, endedAt: NOW };
  return complete(state, m, { ...handoff, ...more }, line, NOW).state;
}

// a question is done with an answer alone, so a patch of the type passed policies and gates
test("no patch turns work into a question or a question into work", () => {
  const s = addItem(backlog(), { id: "Q", title: "q", type: "question" }, PO, NOW);
  const refused = (e: unknown) => e instanceof WorkflowError && /a question/.test(e.message);
  const patches = [
    ["A", "question"],
    ["Q", "task"],
    ["Q", ""],
  ] as Array<[string, "task"]>;
  for (const [id, type] of patches) {
    assert.throws(() => editItem(s, id, { type }, PO, NOW), refused, `${id} ${type}`);
    const items = [{ id, patch: { type } }];
    assert.throws(ceremony("refine", s, { items }), refused, `refine ${id} ${type}`);
  }
  const running = dispatch(plan(s));
  assert.throws(() => editItem(running, "A", { type: "question" }, PO, NOW), refused);
});

test("the other types change, and a question may be sent with the type it has", () => {
  const s = addItem(backlog(), { id: "Q", title: "q", type: "question" }, PO, NOW);
  for (const type of ["bug", "story", "epic", "change-request", "deliverable"] as const)
    assert.equal(getItem(editItem(s, "A", { type }, PO, NOW), "A").type, type);
  const same = editItem(s, "Q", { type: "question", title: "q2" }, PO, NOW);
  assert.equal(getItem(same, "Q").title, "q2");
});

test("a question that escalate raised is still answered, and its item goes on", () => {
  let s = finish(dispatch(plan(backlog())), "A", {
    verdict: "escalate",
    open_questions: ["which?"],
  });
  s = finish(dispatch(s), "A-q1", { notes: "the first" });
  assert.equal(getItem(s, "A-q1").status, "done");
  assert.equal(getItem(dispatch(s), "A").status, "in_progress");
});

// the gate asks who did the work; a run that changed hands kept only the first name, so the role
// that finished it could approve its own work
test("the role of a run in progress stays, and may be set before or after", () => {
  const s = plan(backlog());
  assert.equal(getItem(editItem(s, "A", { role: "developer" }, PO, NOW), "A").role, "developer");
  const running = dispatch(s);
  const role = getItem(running, "A").role!;
  const other = Object.keys(running.roles).find((r) => r !== role)!;
  const refused = (e: unknown) => e instanceof WorkflowError && /in progress/.test(e.message);
  assert.throws(() => editItem(running, "A", { role: other }, PO, NOW), refused);
  const same = editItem(running, "A", { role, title: "n" }, PO, NOW);
  assert.equal(getItem(same, "A").title, "n");
  const waits = finish(running, "A", { verdict: "partial" });
  assert.equal(getItem(editItem(waits, "A", { role: other }, PO, NOW), "A").role, other);
});

// it was dispatched in the open sprint although nobody had committed it
test("a split puts its items into the backlog, whatever they say", () => {
  const s = plan(addItem(backlog(), { id: "B", title: "b" }, PO, NOW));
  const split = (more: object) =>
    ceremony("refine", s, { split: [{ from: "B", into: [{ id: "B1", title: "b1", ...more }] }] });
  for (const more of [
    { stage: "sprint", iteration: "S1" },
    { stage: "review", iteration: "S1" },
    { stage: "done" },
    { iteration: "S1" },
  ]) {
    const refused = (e: unknown) =>
      e instanceof WorkflowError && /"B1" is split off/.test(e.message);
    assert.throws(split(more), refused, JSON.stringify(more));
  }
  for (const stage of [undefined, "backlog"]) {
    const item = getItem(split({ weight: 1, stage })().state, "B1");
    assert.deepEqual([item.stage, item.iteration, item.parent], ["backlog", undefined, "B"]);
  }
});

// the item was dropped, and its question then ended `done` with an answer alone
test("work is not split into a question, and is split into other work as before", () => {
  const s = addItem(backlog(), { id: "Q", type: "question", title: "q" }, PO, NOW);
  const split = (from: string, into: object[]) =>
    ceremony("refine", s, { split: [{ from, into }] });
  const asks = { id: "A2", title: "a2", type: "question" };
  const refused = (e: unknown) =>
    e instanceof WorkflowError &&
    e.code === "invalid-input" &&
    /"A2" is split off and cannot be a question/.test(e.message);
  assert.throws(split("A", [asks]), refused);
  assert.throws(split("A", [{ id: "A1", title: "a1" }, asks]), refused);
  assert.throws(split("Q", [asks]), refused);
  const after = split("A", [
    { id: "A1", title: "a1" },
    { id: "A2", title: "a2", type: "bug" },
  ])().state;
  assert.deepEqual(
    ["A", "A1", "A2"].map((id) => [getItem(after, id).type, getItem(after, id).status]),
    [
      ["task", "dropped"],
      ["task", "todo"],
      ["bug", "todo"],
    ],
  );
  // a question that is added by itself is still a use
  const own = { id: "A3", title: "a3", type: "question" } as const;
  assert.equal(getItem(addItem(after, own, PO, NOW), "A3").type, "question");
});

test("a field that every item has cannot be cleared with undefined", () => {
  const cleared = {
    type: undefined,
    title: undefined,
    acceptance: undefined,
    dependsOn: undefined,
  };
  const patch = { ...cleared, weight: 2 } as unknown as ItemPatch;
  const s = editItem(backlog(), "A", patch, PO, NOW);
  const { type, title, acceptance, dependsOn, weight } = getItem(s, "A");
  assert.deepEqual([type, title, acceptance, dependsOn, weight], ["task", "A", ["ok"], [], 2]);
  assert.deepEqual((s.events.at(-1)!.payload as { changed: string[] }).changed, ["weight"]);
  assert.equal(getItem(dispatch(plan(s)), "A").status, "in_progress");
  const nothing = cleared as unknown as ItemPatch;
  assert.throws(() => editItem(s, "A", nothing, PO, NOW), /changes nothing/);
  const asked = addItem(s, { id: "Q", title: "q", type: "question" }, PO, NOW);
  assert.throws(() => editItem(asked, "Q", nothing, PO, NOW), /changes nothing/);

  const item = { ...cleared, id: "N", title: "n" } as unknown as NewItem;
  const added = getItem(addItem(s, item, PO, NOW), "N");
  assert.deepEqual([added.type, added.acceptance, added.dependsOn], ["task", [], []]);
  // an optional field is still cleared this way
  const dated = editItem(s, "A", { deadline: NOW }, PO, NOW);
  const undated = editItem(dated, "A", { deadline: undefined } as unknown as ItemPatch, PO, NOW);
  assert.equal(getItem(undated, "A").deadline, undefined);
});
