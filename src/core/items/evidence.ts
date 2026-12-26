import { eventIndex, sinceRework } from "../event-index.ts";
import { appendEvent, nowOf } from "../state.ts";
import type { Evidence, WorkItem, WorkflowState } from "../types.ts";
import { getItem, putItem } from "./record.ts";

/** Evidence recorded at or after the item's last `item.rework` event; evidence stays stored, but earlier entries no longer count toward policies or gates. Never-reworked items keep all evidence. */
export function freshEvidence(state: WorkflowState<string>, item: WorkItem): Evidence[] {
  // Event order, not timestamps: evidence recorded by an item.evidence event AFTER the item's last
  // item.rework event is fresh. Evidence entries are appended in the same order as those events, so
  // the fresh entries are the last ones. Evidence attached by the rework completion itself
  // precedes its item.rework event and therefore does not count.
  const all = item.evidence;
  if (all.length === 0) return all;
  const index = eventIndex(state);
  const after = sinceRework(index, item.id, index.evidence.get(item.id));
  return after === undefined ? all : all.slice(Math.max(0, all.length - after));
}

export function addEvidence<N extends string>(
  state: WorkflowState<N>,
  id: string,
  evidence: Omit<Evidence, "at">,
  now?: string,
): WorkflowState<N>;
export function addEvidence(
  state: WorkflowState,
  id: string,
  evidence: Omit<Evidence, "at">,
  now?: string,
): WorkflowState;
export function addEvidence<N extends string>(
  state: WorkflowState<N>,
  id: string,
  evidence: Omit<Evidence, "at">,
  now?: string,
): WorkflowState<N> {
  const item = getItem(state, id);
  const at = nowOf(now);
  const updated: WorkItem = { ...item, evidence: [...item.evidence, { ...evidence, at }] };
  const next = putItem(state, updated);
  return appendEvent(
    next,
    "item.evidence",
    evidence.by,
    { id, kind: evidence.kind, ref: evidence.ref },
    at,
  );
}
