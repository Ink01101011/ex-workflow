import { fail, idsOf } from "./errors.ts";
import { openDependencies } from "./items/dependencies.ts";
import type { ItemDropped } from "./items/dependents.ts";
import type { WorkItem, WorkflowState } from "./types.ts";

/** Why a named item cannot be weighed against the limits at all. */
export interface NamedRefusal {
  id: string;
  reason: "not-candidate" | "dependency";
  detail: string;
}

/** `PlanOptions.items`, each id once; every id the state does not know is refused by name. */
export function namedIds(state: WorkflowState<string>, ids: string[]): Set<string> {
  const named = new Set(ids);
  const missing = [...named].filter(
    (id) => typeof id !== "string" || !Object.hasOwn(state.items, id),
  );
  if (missing.length > 0)
    fail(
      "unknown-item",
      `the items to start name unknown item(s) ${missing.join(", ")}`,
      `name existing items; known items: ${idsOf(state.items)}`,
      { items: missing },
    );
  return named;
}

/** The named items that are not ready, in the order they were named, with the reason. */
export function refusedNamed(
  state: WorkflowState<string>,
  named: Set<string>,
  candidates: WorkItem[],
): NamedRefusal[] {
  const offered = new Set(candidates.map((c) => c.id));
  const refused: NamedRefusal[] = [];
  for (const id of named) {
    const item = state.items[id]!;
    if (!offered.has(id)) {
      refused.push({
        id,
        reason: "not-candidate",
        detail: `"${state.methodology}" does not offer it now: status "${item.status}", stage "${item.stage}"`,
      });
      continue;
    }
    if (openDependencies(state, item).length > 0) refused.push(waits(state, item));
  }
  return refused;
}

const waits = (state: WorkflowState<string>, item: WorkItem): NamedRefusal => ({
  id: item.id,
  reason: "dependency",
  detail: `waits for ${openDependencies(state, item)
    .map((d) => `"${d}" (${state.items[d]?.status ?? "unknown"})`)
    .join(", ")}`,
});

/** The candidates that wait for an item whose drop has settled what becomes of them (choice `keep`). */
export function keptWaiting(state: WorkflowState<string>, candidates: WorkItem[]): NamedRefusal[] {
  const behind = candidates.filter((i) =>
    i.dependsOn.some((d) => state.items[d]?.status === "dropped"),
  );
  if (behind.length === 0) return [];
  const told = new Set<string>();
  for (const { type, payload } of state.events) {
    if (type !== "item.dropped") continue;
    const { id, dependents } = payload as ItemDropped;
    for (const d of Object.keys(dependents ?? {})) told.add(`${id} ${d}`);
  }
  return behind
    .filter((i) => i.dependsOn.some((d) => told.has(`${d} ${i.id}`)))
    .map((i) => waits(state, i));
}
