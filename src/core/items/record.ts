import { assertId, fail, failInput, idsOf } from "../errors.ts";
import { appendEvent } from "../state.ts";
import { requireRole } from "../roles/require.ts";
import type { ItemPatch, NewItem, WorkItem, WorkflowState } from "../types.ts";
import { validWeight } from "../weight.ts";
import { atWork } from "./running.ts";
import { assertItemFields } from "./field-types.ts";
import { stageOf } from "./stage.ts";

export type { ItemPatch };

export function putItem<N extends string>(
  state: WorkflowState<N>,
  item: WorkItem,
): WorkflowState<N> {
  return { ...state, items: { ...state.items, [item.id]: item } };
}

/** Replace one item with `fn(item)`; no event. */
export function patchItem<N extends string>(
  state: WorkflowState<N>,
  id: string,
  fn: (item: WorkItem) => WorkItem,
): WorkflowState<N> {
  return putItem(state, fn(getItem(state, id)));
}

export function getItem(state: WorkflowState<string>, id: string): WorkItem;
export function getItem(state: WorkflowState, id: string): WorkItem;
export function getItem(state: WorkflowState<string>, id: string): WorkItem {
  // as a key the list ["A"] is the text "A"
  const it = typeof id === "string" && Object.hasOwn(state.items, id) ? state.items[id] : undefined;
  if (!it)
    fail(
      "unknown-item",
      `item ${JSON.stringify(id)} does not exist`,
      `add it with addItem first; known items: ${idsOf(state.items)}`,
      { items: [id] },
    );
  return it;
}

function assertKnownItems(state: WorkflowState<string>, ids: string[], what: string): void {
  const missing = ids.filter((d) => !Object.hasOwn(state.items, d));
  if (missing.length)
    fail(
      "unknown-item",
      `${what} refers to unknown item(s) ${missing.join(", ")}`,
      "add those items first or remove the reference",
      { items: missing },
    );
}

/** A weight of 0 or less would start work that no budget pays for, or give budget back. */
function assertWeight(id: string, of: ItemPatch): void {
  if (of.weight !== undefined && validWeight(of.weight) === undefined)
    failInput(
      `item "${id}" has the weight ${String(of.weight)}`,
      "give a number above 0, or leave weight out",
      { items: [id] },
    );
}

export function addItem<N extends string>(
  state: WorkflowState<N>,
  input: NewItem,
  by: string,
  now?: string,
): WorkflowState<N>;
export function addItem(
  state: WorkflowState,
  input: NewItem,
  by: string,
  now?: string,
): WorkflowState;
export function addItem<N extends string>(
  state: WorkflowState<N>,
  input: NewItem,
  by: string,
  now?: string,
): WorkflowState<N> {
  assertId(input.id, "item id");
  if (typeof input.title !== "string")
    failInput(`item "${input.id}".title must be a text`, "give the item a title");
  assertItemFields(input.id, input, true);
  if (Object.hasOwn(state.items, input.id))
    fail(
      "duplicate-item",
      `item "${input.id}" already exists`,
      "use editItem to change it, or pick a new id",
      { items: [input.id] },
    );
  const firstStage = state.stages[0];
  if (!firstStage)
    fail("config-invalid", "state has no stages", "create the state with at least one stage");
  const stageId = input.stage ?? firstStage.id;
  stageOf(state, stageId);
  assertKnownItems(state, input.dependsOn ?? [], `item "${input.id}".dependsOn`);
  if (input.affects) assertKnownItems(state, input.affects, `item "${input.id}".affects`);
  if (input.parent !== undefined)
    assertKnownItems(state, [input.parent], `item "${input.id}".parent`);
  if (input.role !== undefined) requireRole(state, input.role);
  assertWeight(input.id, input);

  // a default holds also for a key that is there and undefined
  const { stage: _s, type = "task", acceptance = [], dependsOn = [], ...rest } = input;
  const item: WorkItem = {
    type,
    acceptance,
    dependsOn,
    ...rest,
    id: input.id,
    title: input.title,
    stage: stageId,
    status: "todo",
    evidence: [],
    blockers: [],
    transitions: [],
  };
  const next = putItem(state, item);
  return appendEvent(
    next,
    "item.added",
    by,
    {
      id: item.id,
      type: item.type,
      stage: item.stage,
      weight: item.weight ?? null,
      priority: item.priority ?? null,
      phase: item.phase ?? null,
      parent: item.parent ?? null,
    },
    now,
  );
}

export function editItem<N extends string>(
  state: WorkflowState<N>,
  id: string,
  patch: ItemPatch,
  by: string,
  now?: string,
): WorkflowState<N>;
export function editItem(
  state: WorkflowState,
  id: string,
  patch: ItemPatch,
  by: string,
  now?: string,
): WorkflowState;
export function editItem<N extends string>(
  state: WorkflowState<N>,
  id: string,
  patch: ItemPatch,
  by: string,
  now?: string,
): WorkflowState<N> {
  const item = getItem(state, id);
  assertItemFields(id, patch);
  if (patch.dependsOn) assertKnownItems(state, patch.dependsOn, `item "${id}".dependsOn`);
  if (patch.affects) assertKnownItems(state, patch.affects, `item "${id}".affects`);
  if (patch.parent !== undefined) assertKnownItems(state, [patch.parent], `item "${id}".parent`);
  if (patch.role !== undefined) requireRole(state, patch.role);
  assertWeight(id, patch);
  // a question is done with an answer alone: as one, work would pass every policy and gate
  const asks = (type: string) => type === "question";
  if (patch.type !== undefined && asks(patch.type) !== asks(item.type))
    failInput(
      `item "${id}" cannot become a question, nor stop being one`,
      "add a new item of that type",
      { items: [id] },
    );
  // the gate would not learn who finished the work
  if (patch.role !== undefined && patch.role !== item.role && atWork(item))
    failInput(
      `item "${id}" is in progress as "${item.role}"`,
      'complete it (verdict "partial" if unfinished) or call releaseItem, then change its role',
      { items: [id] },
    );
  const changed = (Object.keys(patch) as Array<keyof ItemPatch>).filter(
    (k) =>
      JSON.stringify(patch[k]) !== JSON.stringify(item[k]) &&
      // undefined clears an optional field, and is left out for one that every item has
      (patch[k] !== undefined || !["type", "title", "acceptance", "dependsOn"].includes(k)),
  );
  if (changed.length === 0)
    fail(
      "no-op",
      `editItem("${id}") changes nothing`,
      "pass at least one field with a different value",
      { items: [id] },
    );
  const updated: WorkItem = { ...item };
  for (const k of changed) (updated as unknown as Record<string, unknown>)[k] = patch[k];
  const next = putItem(state, updated);
  return appendEvent(next, "item.edited", by, { id, changed }, now);
}
