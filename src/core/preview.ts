import { openDependencies } from "./items/dependencies.ts";
import { isOpen } from "./items/dependents.ts";
import { plan, type PlanOptions, type Skipped } from "./planner.ts";
import type { Methodology, MethodologyName, WorkItem, WorkflowState } from "./types.ts";

/** An open item that waits for other items. */
export interface Held {
  id: string;
  /** The items it waits for. */
  by: string[];
  reason: "dependency";
}

export interface Preview {
  /**
   * Every open item (not done, not dropped) by dependency order, limits not counted: the items of a
   * batch wait only for earlier batches. An item that can never start as the graph stands (behind
   * a dropped item or a cycle) is in no batch, only in `held`.
   */
  batches: string[][];
  /** What `next()` with the same options would start, in that order. */
  ready: string[];
  held: Held[];
  /** Size of the largest batch: how many items the graph alone lets run at once. */
  width: number;
  /**
   * Items that would not start although their dependencies are done, the options name them, or they
   * were kept
   * waiting by a drop.
   */
  skipped: Skipped[];
}

function openItems(state: WorkflowState<string>): WorkItem[] {
  return Object.values(state.items).filter(isOpen);
}

/** Layers `items` by dependency without recursion, so a long chain cannot overflow the stack. */
function layers(items: WorkItem[], waitsFor: Map<string, string[]>): string[][] {
  const dependents = new Map<string, string[]>();
  const missing = new Map<string, number>();
  for (const [id, deps] of waitsFor) {
    missing.set(id, deps.length);
    for (const d of deps) {
      const list = dependents.get(d);
      if (list) list.push(id);
      else dependents.set(d, [id]);
    }
  }
  const layerOf = new Map<string, number>();
  let current = items.map((i) => i.id).filter((id) => missing.get(id) === 0);
  let depth = 0;
  while (current.length > 0) {
    const following: string[] = [];
    for (const id of current) {
      layerOf.set(id, depth);
      for (const d of dependents.get(id) ?? []) {
        const left = missing.get(d)! - 1;
        missing.set(d, left);
        if (left === 0) following.push(d);
      }
    }
    current = following;
    depth += 1;
  }
  const batches: string[][] = Array.from({ length: depth }, () => []);
  for (const i of items) {
    const layer = layerOf.get(i.id);
    if (layer !== undefined) batches[layer]!.push(i.id);
  }
  return batches;
}

/**
 * What `next()` would do and what waits for what, without doing it: the state is not changed and
 * no event is written. It refuses (throws) exactly where `next()` would refuse to plan.
 */
export function preview<N extends string>(
  state: WorkflowState<N>,
  methodology: Methodology<unknown, N>,
  opts?: PlanOptions,
): Preview;
export function preview(
  state: WorkflowState,
  methodology: Methodology,
  opts?: PlanOptions,
): Preview;
export function preview<N extends string = MethodologyName>(
  state: WorkflowState<N>,
  methodology: Methodology<unknown, N>,
  opts: PlanOptions = {},
): Preview {
  // the planner itself answers, and the state it returns is dropped: two copies of its limits
  // would come to disagree
  const { dispatched, skipped: refused } = plan(state, methodology, opts);
  const ready = dispatched.map((d) => d.id);
  const skipped = [...refused];
  if (opts.items === undefined) {
    const answered = new Set([...ready, ...refused.map((s) => s.id)]);
    for (const i of methodology.candidates(state)) {
      if (answered.has(i.id) || openDependencies(state, i).length > 0) continue;
      skipped.push({
        id: i.id,
        reason: "later-call",
        detail: "the scheduler puts other items first and a cap leaves no room for it in this call",
      });
    }
  }

  const items = openItems(state);
  const waitsFor = new Map(items.map((i) => [i.id, openDependencies(state, i)]));
  const held: Held[] = [];
  for (const [id, by] of waitsFor)
    if (by.length > 0) held.push({ id, by: [...by], reason: "dependency" });
  const batches = layers(items, waitsFor);
  const width = batches.reduce((most, b) => Math.max(most, b.length), 0);
  return { batches, ready, held, width, skipped };
}
