// What the rules of `claims` read from a state (spec 33.4): who runs, who waits, and since when.
import { atWork } from "../../core/items/running.ts";
import { openDependencies } from "../../core/items/dependencies.ts";
import { isTerminalStage } from "../../core/items/stage.ts";
import type { WorkItem } from "../../core/types.ts";
import { claimedPath, firstClash } from "./claim-paths.ts";
import type { ClaimsUnit } from "./claims.ts";
import type { DriveContext } from "./hooks.ts";
import { unitOf } from "./record.ts";

export interface ClaimsView {
  /** Units in progress. Questions are answered, not delivered: they claim nothing. */
  running: readonly WorkItem[];
  /** Units that nothing but a rule or a limit keeps from starting. */
  waiting: readonly WorkItem[];
  /** Those of them that run alone. */
  waitingAlone: readonly WorkItem[];
  unit(id: string): ClaimsUnit;
  paths(id: string): readonly string[];
  /** The paths over which two units would clash; two units on the job's branch share theirs. */
  sharedPath(a: string, b: string): { mine: string; theirs: string } | undefined;
  /** When the unit became ready, in milliseconds. */
  since(item: WorkItem): number;
  /** Who came first; units that came together stand by priority, then in the order they were added. */
  compare(a: WorkItem, b: WorkItem): number;
}

function makeView({ state, drive }: DriveContext): ClaimsView {
  const units = Object.values(state.items).filter((i) => i.type !== "question");
  const paths = new Map<string, string[]>();
  const sinceOf = new Map<string, number>();
  let added: Map<string, string> | undefined;
  let position: Map<string, number> | undefined;

  const unit = (id: string): ClaimsUnit => unitOf(drive, id);
  const pathsOf = (id: string) => {
    let own = paths.get(id);
    if (!own) paths.set(id, (own = (unit(id).touches ?? []).map(claimedPath)));
    return own;
  };
  const addedAt = (id: string) => {
    if (!added) {
      added = new Map();
      for (const { type, payload, at } of state.events)
        if (type === "item.added") added.set((payload as { id: string }).id, at);
    }
    return added.get(id);
  };
  const since = (item: WorkItem) => {
    let at = sinceOf.get(item.id);
    if (at === undefined) {
      const times = [
        addedAt(item.id),
        // it came back to the queue, and the last thing it waited for was done
        item.transitions.at(-1)?.at,
        ...item.dependsOn.map((d) => state.items[d]?.transitions.at(-1)?.at),
      ];
      at = 0;
      for (const t of times) if (t !== undefined) at = Math.max(at, Date.parse(t) || 0);
      sinceOf.set(item.id, at);
    }
    return at;
  };
  const place = (id: string) => {
    position ??= new Map(Object.keys(state.items).map((key, i) => [key, i]));
    return position.get(id)!;
  };
  const waiting = units.filter(
    (i) =>
      i.status === "todo" &&
      !isTerminalStage(state, i.stage) &&
      i.blockers.every((b) => b.clearedAt) &&
      openDependencies(state, i).length === 0,
  );
  return {
    running: units.filter(atWork),
    waiting,
    waitingAlone: waiting.filter((i) => unit(i.id).slot === "alone"),
    unit,
    paths: pathsOf,
    sharedPath: (a, b) =>
      unit(a).touches_scope === "job" && unit(b).touches_scope === "job"
        ? undefined
        : firstClash(pathsOf(a), pathsOf(b)),
    since,
    compare: (a, b) =>
      since(a) - since(b) || (b.priority ?? 0) - (a.priority ?? 0) || place(a.id) - place(b.id),
  };
}

const views = new WeakMap<DriveContext, ClaimsView>();

/** The view of a context, made once: the hooks ask for it once per waiting unit. */
export function claimsView(ctx: DriveContext): ClaimsView {
  let view = views.get(ctx);
  if (!view) views.set(ctx, (view = makeView(ctx)));
  return view;
}
