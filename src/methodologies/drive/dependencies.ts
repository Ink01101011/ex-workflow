// What a unit waits for, changed after it was added (spec 33.16).
import { isOpen } from "../../core/items/dependents.ts";
import { failInput } from "../../core/errors.ts";
import { editItem, getItem } from "../../core/items/record.ts";
import type { DriveWorkflow } from "./hooks.ts";
import { droppedAmong, NOT_FOR_DROPPED, WAITS_FOR_DROPPED } from "./units.ts";
import { runsOf } from "./workspace-plan.ts";

/** Is `target` one of `from` or one of those it waits for, directly or through others? */
export function reaches({ items }: DriveWorkflow, from: string, target: string): boolean {
  const seen = new Set([from]);
  for (const id of seen) {
    if (id === target) return true;
    for (const d of items[id]?.dependsOn ?? []) seen.add(d);
  }
  return false;
}

/**
 * Replaces the dependencies of units that have not started, by the rules of a new unit. The lists of
 * one call are judged together, so an edge may turn round.
 */
export function setDependencies(
  state: DriveWorkflow,
  changes: ReadonlyArray<readonly [string, string[]]>,
  by: string,
  at: string,
): DriveWorkflow {
  let s = state;
  const changed: string[] = [];
  for (const [id, dependsOn] of changes) {
    const item = getItem(s, id);
    if (JSON.stringify(item.dependsOn) === JSON.stringify(dependsOn)) continue;
    const started = runsOf(item) > 0;
    if (started || !isOpen(item) || item.status === "in_progress")
      failInput(
        `"${id}" ${started ? "has been started" : `is ${item.status}`}, so its dependencies cannot change`,
        "leave depends_on out, or add the work as a new unit",
        { items: [id] },
      );
    const gone = droppedAmong(s, dependsOn);
    if (gone.length)
      failInput(`unit "${id}" ${WAITS_FOR_DROPPED(gone)}`, NOT_FOR_DROPPED, { items: gone });
    s = editItem(s, id, { dependsOn }, by, at);
    changed.push(id);
  }
  for (const id of changed)
    for (const d of s.items[id]!.dependsOn)
      if (reaches(s, d, id))
        failInput(
          d === id
            ? `"${id}" would wait for itself`
            : `"${id}" would wait for "${d}", which waits for "${id}"`,
          "remove one of the dependencies",
          { items: [...new Set([id, d])] },
        );
  return s;
}
