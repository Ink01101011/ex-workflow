import { openDependencies } from "../../core/items/dependencies.ts";
import type { WorkItem } from "../../core/types.ts";
import type { DriveContext, DriveModule } from "./hooks.ts";

/**
 * The order in which the planner looks at the ready units: by priority, then as added; then each
 * module's `order`. Units that a module holds go last. This does not change what starts (a held unit
 * takes no place, spec 33.10); it lets the plan end when the places are taken, before it has written
 * every held unit into its event.
 */
export function readyOrder(
  modules: readonly DriveModule[],
  ctx: DriveContext,
  candidates: readonly WorkItem[],
): WorkItem[] {
  let line = candidates.filter((i) => openDependencies(ctx.state, i).length === 0);
  // a stable sort: equal units keep the order they were added in
  line.sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0));
  for (const m of modules) if (m.order) line = m.order(ctx, line);
  const held = new Set(
    line.filter((i) => i.type !== "question" && modules.some((m) => m.hold?.(ctx, i))),
  );
  return [...line.filter((i) => !held.has(i)), ...held];
}
