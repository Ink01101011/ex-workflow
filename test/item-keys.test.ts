// FX-1: a patch or a new item from input cannot write what only the engine writes. Before, `refine`
// with `patch: { status: "done", stage: "done" }` finished an item with no evidence.
import { test } from "node:test";
import assert from "node:assert/strict";
import { WorkflowError } from "../src/core/errors.ts";
import { addItem, editItem, getItem } from "../src/core/items/record.ts";
import { init } from "../src/core/methodology.ts";
import type { ItemPatch, NewItem, WorkflowState } from "../src/core/types.ts";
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
  const config = { productGoal: "p", sprintBudget: { tokens: 9 }, definitionOfDone: [] };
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
