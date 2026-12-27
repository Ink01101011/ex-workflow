// ADLC C5 (ex-workflow #61, docs/adlc/specs/C5-spec.md section 6, D34): who may review an item. The
// engine can only say that a reviewer is independent when it knows every worker it must differ from.
import type { DispatchRecord, ItemEvidence, WorkerActor } from "../common/adlc/evidence-book.ts";
import { authorsOf } from "../core/authors.ts";
import { eventIndex, sinceRework } from "../core/event-index.ts";
import { atWork } from "../core/items/running.ts";
import type { Event, Transition, WorkItem, WorkflowState } from "../core/types.ts";
import { sameData } from "./config-events.ts";

/** Is this the event that wrote the transition? A `blocker.*` event holds it in its payload. */
function wrote(e: Event | undefined, t: Transition | undefined): boolean {
  if (!e || !t) return false;
  const p = e.payload as { from?: unknown; to?: unknown; transition?: unknown } | null;
  const step = (e.type === "item.transition" ? p : p?.transition) as typeof p;
  return e.by === t.by && e.at === t.at && sameData([step?.from, step?.to], [t.from, t.to]);
}

/**
 * The first transition from which on the log can place each one: 0 when it has an event for every
 * transition. An older state may lack some; then only what came after the last rework can be
 * placed, and only when the events since then, and the one before, are those of the last transitions.
 */
function placedFrom(
  state: WorkflowState<string>,
  item: WorkItem,
  at: readonly number[],
): number | undefined {
  const all = item.transitions;
  if (at.length === all.length) return 0;
  const after = sinceRework(eventIndex(state), item.id, at);
  if (after === undefined) return undefined;
  const first = all.length - after;
  for (let k = first - 1; k < all.length; k++)
    if (!wrote(state.events[at[k - all.length + at.length] ?? -1], all[k])) return undefined;
  return first;
}

/** The state with a log in which each transition has its event, and the rework before `first`. */
function relogged(state: WorkflowState<string>, item: WorkItem, first: number) {
  const event = (type: string, k: number): Event => ({
    seq: k,
    at: "",
    type,
    by: "",
    payload: { id: item.id },
  });
  const events = item.transitions.map((_, k) => event("item.transition", k));
  events.splice(first, 0, event("item.rework", first));
  return { ...state, events };
}

/**
 * The workers of every run that made a role an author, or undefined when one of these runs has no
 * dispatch record of that role. A run lasts from its transition into work to the next transition of
 * the item. Everyone who was sent to work in it counts, under any role, except another role that
 * was sent for nothing but the review.
 */
function authorWorkers(
  state: WorkflowState<string>,
  item: WorkItem,
  entry: ItemEvidence,
  reviewKind: string | readonly string[] | undefined,
): WorkerActor[] | undefined {
  const reviews = typeof reviewKind === "string" ? [reviewKind] : (reviewKind ?? []);
  const { transitions } = item;
  const at = eventIndex(state).transitions.get(item.id) ?? [];
  const first = placedFrom(state, item, at);
  // the runs cannot be placed in the log, so nobody can say which record belongs to which
  if (first === undefined) return undefined;
  const lacking = transitions.length - at.length;
  const seqOf = (k: number) => state.events[at[k - lacking] ?? -1]?.seq ?? Infinity;
  // authorsOf only passes `by` on: with a number in its place it names the runs, not the roles
  const numbered = { ...item, transitions: transitions.map((t, k) => ({ ...t, by: String(k) })) };
  const out: WorkerActor[] = [];
  for (const n of authorsOf(first === 0 ? state : relogged(state, item, first), numbered)) {
    const k = Number(n);
    // work from before the rework that was not sent back, in a run nobody can place
    if (k < first) return undefined;
    const author = transitions[k]!.by;
    const workers = entry.dispatches
      .filter((d) => d.seq > seqOf(k) && d.seq < seqOf(k + 1))
      .filter((d) => d.worker.role === author || !onlyFor(d, reviews))
      .map((d) => d.worker);
    if (!workers.some((w) => w.role === author)) return undefined;
    out.push(...workers);
  }
  return out;
}

/** Was the run sent to bring evidence of these kinds and nothing else? Unknown is no. */
const onlyFor = ({ kinds }: DispatchRecord, reviews: readonly string[]): boolean =>
  kinds !== undefined && kinds.length > 0 && kinds.every((k) => reviews.includes(k));

/**
 * Who delivered what the item stands for: the current subject and every one since the last rework,
 * and the present commit or artifact at any time.
 */
function deliverers(
  state: WorkflowState<string>,
  item: WorkItem,
  entry: ItemEvidence,
): WorkerActor[] {
  const rework = state.events[eventIndex(state).rework.get(item.id) ?? -1]?.seq ?? 0;
  const now = entry.subjects.at(-1);
  return entry.subjects
    .filter(
      (s) => s.seq > rework || s.commit === now?.commit || s.artifactDigest === now?.artifactDigest,
    )
    .map((s) => s.by);
}

/** Everyone whose own work the item is (D34); undefined when a run of an author has no worker. */
function makersOf(
  state: WorkflowState<string>,
  item: WorkItem,
  entry: ItemEvidence,
  reviewKind: string | readonly string[] | undefined,
): WorkerActor[] | undefined {
  const workers = authorWorkers(state, item, entry, reviewKind);
  return workers && [...workers, ...deliverers(state, item, entry)];
}

/** The actors of these workers, and everyone who was sent for the item under a role of theirs. */
function actorsOf(entry: ItemEvidence, made: readonly WorkerActor[]): string[] {
  const roles = made.map((w) => w.role);
  return [...made, ...entry.dispatches.map((d) => d.worker)]
    .filter((w) => roles.includes(w.role))
    .map((w) => w.actor);
}

/**
 * The test for the role that assesses the risk of `item` in its stage: it made nothing of the item
 * (D41a). An assessment names no actor, so only roles are compared: a role that was
 * ever sent for the item under an actor of a maker is one of theirs. When the runs of the authors are
 * not all known, every role that was ever at work on the item, or sent to it, counts as a maker.
 */
export function assessorIn(
  state: WorkflowState<string>,
  item: WorkItem,
  entry: ItemEvidence,
  reviewKind?: string | readonly string[],
): (role: string) => boolean {
  const made = makersOf(state, item, entry, reviewKind);
  const sent = entry.dispatches.map((d) => d.worker);
  if (made) {
    const actors = actorsOf(entry, made);
    const theirs = [...made, ...sent.filter((w) => actors.includes(w.actor))].map((w) => w.role);
    return (role) => !theirs.includes(role);
  }
  const known = [
    ...item.transitions.filter((t) => atWork(t.to)).map((t) => t.by),
    ...[...sent, ...deliverers(state, item, entry)].map((w) => w.role),
  ];
  return (role) => !known.includes(role);
}

/**
 * The test for a reviewer of `item` in its stage: a registered role that is no author's and no
 * deliverer's, and an actor that never worked under such a role. When a run of an author has no
 * recorded worker, nobody passes. `reviewKind`: the kinds a review brings, from the policy.
 */
export function independentIn(
  state: WorkflowState<string>,
  item: WorkItem,
  entry: ItemEvidence,
  reviewKind?: string | readonly string[],
): (reviewer: WorkerActor) => boolean {
  const made = makersOf(state, item, entry, reviewKind);
  if (!made) return () => false;
  // every role of authorsOf is among them, or authorWorkers had answered undefined
  const roles = made.map((w) => w.role);
  const actors = actorsOf(entry, made);
  return ({ actor, role }) =>
    Object.hasOwn(state.roles, role) && !roles.includes(role) && !actors.includes(actor);
}
