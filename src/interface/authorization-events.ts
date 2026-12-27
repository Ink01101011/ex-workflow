// ADLC C5 (ex-workflow #61, spec C5 section 3.2, D11): which events say that the brief or the profile
// of one item may have changed, also when the text is the old one again. An event that does not tell
// counts; one that shows it changed nothing does not.
import { RELEVANT_ITEM_FIELDS } from "../common/adlc/canonical.ts";
import { eventIndex } from "../core/event-index.ts";
import type { Event, Methodology, WorkItem, WorkflowState } from "../core/types.ts";
import type { AuthorizationSetup } from "./authorization-current.ts";
import { changesConfig, changesDrive, changesPlan, sameData } from "./config-events.ts";

type Payload = Record<string, unknown>;

/** `stage` is no field of an edit by its type, but `editItem` does not refuse it. */
const EDITS: readonly unknown[] = [...RELEVANT_ITEM_FIELDS, "stage"];
const SNAPSHOT = "context-snapshot";
/** What a brief takes from the last completion of another item; the brief of a question takes more. */
const RESULT_KEYS = ["role", "produced", "notes", "do_not"];
const PARENT_KEYS = [...RESULT_KEYS, "open_questions"];

/** The first event after position `since` that may have moved a text of the item. */
export function relevantEvent<N extends string>(
  state: WorkflowState<N>,
  setup: AuthorizationSetup<N>,
  item: WorkItem,
  since: number,
): Event | undefined {
  const { methodology, factsChanged } = setup;
  const cited = citedPaths(state, methodology, item);
  const recorders = cited ? item.evidence.filter((e) => e.kind === SNAPSHOT).map((e) => e.by) : [];
  const sources = [
    ...item.dependsOn,
    ...(item.type === "bug" || item.type === "change-request" ? (item.affects ?? []) : []),
  ];
  const parent = item.type === "question" ? item.parent : undefined;

  const moves = (e: Event, at: number): boolean => {
    if (changesConfig(e) || e.type === "agreement.retired" || changesDrive(e, item.id)) return true;
    if (changesPlan(e, item.id)) return true;
    if (factsChanged && says(factsChanged, e, item)) return true;
    const p = isObject(e.payload) ? e.payload : undefined;
    const own = !p || p.id === item.id;
    switch (e.type) {
      case "item.edited":
        return own && (!Array.isArray(p?.changed) || p.changed.some((k) => EDITS.includes(k)));
      case "item.transition":
        return own && (stageOf(p?.from) === undefined || stageOf(p?.from) !== stageOf(p?.to));
      case "item.completed":
        if (!p) return true;
        if (p.id === parent) return !repeats(state, at, PARENT_KEYS);
        return sources.includes(p.id as string) && !repeats(state, at, RESULT_KEYS);
      // the role cannot be registered again with another definition before it is retired
      case "role.retired":
        return !p || p.role === item.role || recorders.includes(p.role as string);
      case "item.evidence":
        return cited !== undefined && own && !sameSnapshot(state, item, at);
      case "repo.changed":
        return (
          cited !== undefined &&
          (!Array.isArray(p?.paths) || p.paths.some((x) => cited.includes(x)))
        );
      default:
        return false;
    }
  };
  return state.events.find((e, at) => e.seq > since && moves(e, at));
}

/** The paths the current context cites; undefined when briefs of this methodology have no context. */
function citedPaths<N extends string>(
  state: WorkflowState<N>,
  methodology: Methodology<unknown, N>,
  item: WorkItem,
): unknown[] | undefined {
  if (!methodology.briefContext) return undefined;
  return (methodology.briefContext(state, item)?.assumptions ?? []).map((a) => a.source?.path);
}

/** Only a clear `false` of the caller's hook means that nothing changed. */
function says(hook: (event: Event, item: WorkItem) => boolean, event: Event, item: WorkItem) {
  try {
    return hook(event, item) !== false;
  } catch {
    return true;
  }
}

/** The completion at `at` gives the brief the same as the one before it did. */
function repeats(state: WorkflowState<string>, at: number, keys: string[]): boolean {
  const payload = state.events[at]!.payload as Payload;
  const all = eventIndex(state).completed.get(payload.id) ?? [];
  const before = state.events[all[all.indexOf(at) - 1] ?? -1]?.payload;
  return (
    isObject(before) && keys.every((key) => sameData([payload[key] ?? null], [before[key] ?? null]))
  );
}

/**
 * The evidence recorded at `at` is no snapshot, or repeats the snapshot before it. The event has no
 * data, so the entry is found as `freshEvidence` finds it: counted from the end.
 */
function sameSnapshot(state: WorkflowState<string>, item: WorkItem, at: number): boolean {
  const payload = state.events[at]!.payload;
  if (!isObject(payload) || payload.kind === undefined) return false;
  if (payload.kind !== SNAPSHOT) return true;
  const events = eventIndex(state).evidence.get(item.id) ?? [];
  const all = item.evidence;
  const k = events.indexOf(at) + all.length - events.length;
  const entry = all[k];
  const before = all
    .slice(0, Math.max(0, k))
    .filter((e) => e.kind === SNAPSHOT)
    .at(-1);
  if (!entry || !before) return false;
  return entry.ref === before.ref && sameData([entry.data ?? null], [before.data ?? null]);
}

const stageOf = (v: unknown): unknown => (isObject(v) ? v.stage : undefined);

function isObject(v: unknown): v is Payload {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}
