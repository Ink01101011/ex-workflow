import { fail } from "./errors.ts";
import { openDependencies } from "./items/dependencies.ts";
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
  const missing = [...named].filter((id) => !Object.hasOwn(state.items, id));
  if (missing.length > 0)
    fail(
      "unknown-item",
      `the items to start name unknown item(s) ${missing.join(", ")}`,
      `name existing items; known items: ${Object.keys(state.items).join(", ") || "(none)"}`,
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
    const open = openDependencies(state, item);
    if (open.length > 0)
      refused.push({
        id,
        reason: "dependency",
        detail: `waits for ${open.map((d) => `"${d}" (${state.items[d]?.status ?? "unknown"})`).join(", ")}`,
      });
  }
  return refused;
}
