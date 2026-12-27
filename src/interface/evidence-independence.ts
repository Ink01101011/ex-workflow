// ADLC C5 (ex-workflow #61, docs/adlc/specs/C5-spec.md section 6, D34): who may review an item. The
// engine can only say that a reviewer is independent when it knows every worker it must differ from.
import type { ItemEvidence, WorkerActor } from "../common/adlc/evidence-book.ts";
import { authorsOf } from "../core/authors.ts";
import { eventIndex } from "../core/event-index.ts";
import type { WorkItem, WorkflowState } from "../core/types.ts";

/**
 * The workers of every run that made a role an author, or undefined when one of these runs has no
 * dispatch record of that role. A run lasts from its transition into work to the next transition of
 * the item; everyone who was sent to work in it counts, under any role.
 */
function authorWorkers(
  state: WorkflowState<string>,
  item: WorkItem,
  entry: ItemEvidence,
): WorkerActor[] | undefined {
  const { transitions } = item;
  const at = eventIndex(state).transitions.get(item.id) ?? [];
  // the runs cannot be placed in the log, so nobody can say which record belongs to which
  if (at.length !== transitions.length) return undefined;
  const seqOf = (k: number) => state.events[at[k] ?? -1]?.seq ?? Infinity;
  // authorsOf only passes `by` on: with a number in its place it names the runs, not the roles
  const numbered = transitions.map((t, k) => ({ ...t, by: String(k) }));
  const out: WorkerActor[] = [];
  for (const n of authorsOf(state, { ...item, transitions: numbered })) {
    const k = Number(n);
    const workers = entry.dispatches
      .filter((d) => d.seq > seqOf(k) && d.seq < seqOf(k + 1))
      .map((d) => d.worker);
    if (!workers.some((w) => w.role === transitions[k]!.by)) return undefined;
    out.push(...workers);
  }
  return out;
}

/** Who delivered what the item stands for: the current subject and every one since the last rework. */
function deliverers(
  state: WorkflowState<string>,
  item: WorkItem,
  entry: ItemEvidence,
): WorkerActor[] {
  const rework = state.events[eventIndex(state).rework.get(item.id) ?? -1]?.seq ?? 0;
  return entry.subjects
    .filter((s, i) => s.seq > rework || i === entry.subjects.length - 1)
    .map((s) => s.by);
}

/**
 * The test for a reviewer of `item` in its stage: a registered role that is no author's and no
 * deliverer's, and an actor that never worked under such a role. When a run of an author has no
 * recorded worker, nobody passes.
 */
export function independentIn(
  state: WorkflowState<string>,
  item: WorkItem,
  entry: ItemEvidence,
): (reviewer: WorkerActor) => boolean {
  const workers = authorWorkers(state, item, entry);
  if (!workers) return () => false;
  const made = [...workers, ...deliverers(state, item, entry)];
  // every role of authorsOf is among them, or authorWorkers had answered undefined
  const roles = made.map((w) => w.role);
  const actors = [...made, ...entry.dispatches.map((d) => d.worker)]
    .filter((w) => roles.includes(w.role))
    .map((w) => w.actor);
  return ({ actor, role }) =>
    Object.hasOwn(state.roles, role) && !roles.includes(role) && !actors.includes(actor);
}
