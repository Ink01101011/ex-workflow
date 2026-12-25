import { ExFlow, ExFlowRuntimeError, type ExFlowOptions, type ExNode } from "ex-flow";
import { fail } from "./errors.ts";

export interface DispatchOrder {
  ready: ReadonlySet<string>;
  /** What the caps let run side by side when every item may start: ex-flow's first batch. */
  first: string[];
  /** Every ready item, in the order of which `first` is the part that fits the caps. */
  all(): string[];
  metrics: unknown;
}

/**
 * Asks ex-flow for the order of the graph; a cycle or a duplicate id fails `planner-error`. `ready`
 * holds the ids whose dependencies are done. ex-flow alone cannot tell: when B waits for running or
 * dropped work, B is not in the graph, and C, which waits for B, has no node to wait for.
 */
export function dispatchOrder<T extends { id: string }>(
  nodes: ExNode<T>[],
  options: ExFlowOptions<T>,
  ready: ReadonlySet<string>,
): DispatchOrder {
  const resolve = (some: ExNode<T>[], opts: ExFlowOptions<T>) => {
    const flow = new ExFlow<T>(opts);
    for (const n of some) flow.addEntity(n);
    return flow.resolveExecutionDetails();
  };
  try {
    const { plan, metrics } = resolve(nodes, options);
    const first = (plan.batches[0] ?? []).map((r) => r.id);
    return {
      ready,
      first,
      metrics,
      all() {
        const free = nodes.filter((n) => ready.has(n.id));
        if (free.length === 0) return [];
        if (first.length === free.length && first.every((id) => ready.has(id))) return first;
        // a cap that leaves room for all, not no cap: ex-flow breaks ties in another way without one
        const roomy = { ...options, resourceCaps: {}, concurrencyCap: free.length };
        return (resolve(free, roomy).plan.batches[0] ?? []).map((r) => r.id);
      },
    };
  } catch (e) {
    if (e instanceof ExFlowRuntimeError) {
      fail(
        "planner-error",
        `ex-flow refused the graph: [${e.code}] ${e.message}`,
        "fix the item graph (cycles, duplicate ids) with editItem; see diagnostics in the message",
        { items: nodes.map((n) => n.id) },
      );
    }
    throw e;
  }
}

/**
 * The ready items to look at, one by one. As long as each one starts, that is `first`. The first one
 * that is refused, or is not ready, leaves its place free: from there on every other ready item is
 * looked at in order. The caller applies the caps and stops when the places are taken.
 */
export function* inTurn(order: DispatchOrder, anyRefused: () => boolean): Generator<string> {
  const seen = new Set<string>();
  for (const id of order.first) {
    if (order.ready.has(id)) {
      seen.add(id);
      yield id;
      if (!anyRefused()) continue;
    }
    yield* order.all().filter((other) => !seen.has(other));
    return;
  }
}
