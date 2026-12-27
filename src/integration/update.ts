// ADLC C3 (ex-workflow #62, docs/adlc/specs/C3-spec.md sections 1 and 3): load, decide, save. The one
// way the runtime changes the state.
import type { WorkflowState } from "../core/types.ts";
import type { StateStorePort } from "./ports.ts";
import { refused, type Answer, type Decision } from "./record.ts";

const MAX_CONFLICTS = 20;
const MAX_THROWS = 3;

/**
 * Saves what `decide` made of a fresh state and gives its answer only after the save. After a conflict
 * everything is decided again from a new load, at most 20 times, then the refusal is `conflict`. A save
 * that throws may have written: the same, at most 3 times, and the next load shows what is stored; then
 * the error goes to the caller, for whom it stays open whether the last save wrote. An error of `load`
 * or of `decide` goes to the caller at once.
 */
export async function updateState<T, N extends string>(
  store: StateStorePort<N>,
  decide: (state: WorkflowState<N>) => Decision<T, N>,
): Promise<Answer<T>> {
  let conflicts = 0;
  let throws = 0;
  for (;;) {
    const { state, revision } = await store.load();
    const decision = decide(state);
    if (decision.state === undefined) return decision.answer;
    try {
      const saved = await store.save(decision.state, revision);
      if (saved.kind === "saved") return decision.answer;
    } catch (error) {
      if (++throws > MAX_THROWS) throw error;
      continue;
    }
    if (++conflicts > MAX_CONFLICTS)
      return refused("conflict", "/state", "other writers changed the state each time");
  }
}
