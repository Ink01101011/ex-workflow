import { addSpent } from "../budget.ts";
import { openIteration } from "../planner.ts";
import type { WorkItem, WorkflowState } from "../types.ts";

/** Charges a run to the open iteration when it committed or holds the item, and says whether it did. */
export function charge<N extends string>(
  state: WorkflowState<N>,
  item: WorkItem,
  usage: Parameters<typeof addSpent>[1],
): { state: WorkflowState<N>; charged: boolean } {
  const it = openIteration(state);
  if (!it || (!it.committed.includes(item.id) && item.iteration !== it.id))
    return { state, charged: false };
  const iterations = state.iterations.map((x) =>
    x.id === it.id ? { ...x, spent: addSpent(x.spent, usage) } : x,
  );
  return { state: { ...state, iterations }, charged: true };
}
