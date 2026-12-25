import type { WorkItem, WorkflowState } from "../types.ts";

/**
 * The dependencies `item` still waits for, each once. Only a `done` dependency is satisfied; the
 * planner and `preview` both ask here, so they cannot disagree about what is ready.
 */
export function openDependencies(state: WorkflowState<string>, item: WorkItem): string[] {
  return [...new Set(item.dependsOn)].filter((d) => state.items[d]?.status !== "done");
}
