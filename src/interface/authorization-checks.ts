// ADLC C5 (ex-workflow #61, spec C5 sections 4 and 5): what one authorization step asks of the item,
// the attempt, the time and the log. Each returns its problems and writes nothing.
import type { AttemptRecord } from "../common/adlc/attempt.ts";
import type { AttemptRef, AttemptState, Rejection } from "../common/adlc/types.ts";
import { runOf } from "../core/items/requeue.ts";
import type { WorkflowState } from "../core/types.ts";
import type { AuthorizationSetup } from "./authorization-current.ts";
import { relevantEvent } from "./authorization-events.ts";
import { denied, isObject, malformed } from "./authorization-problems.ts";

const REF_KEYS = ["runId", "dispatchId", "itemId", "attemptId"] as const;
const STATES: readonly string[] = [
  "issued",
  "running",
  "completed",
  "timed-out",
  "cancelled",
  "crashed",
];
const SEQ = /^seq:(\d+)$/;
const UTC_MS = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

/** The item is in progress, and in the run the record was made for (D19). */
export function itemProblems(
  state: WorkflowState<string>,
  itemId: string,
  run?: number,
): Rejection[] {
  if (typeof itemId !== "string") return [denied("/item", "no item is named")];
  const item = Object.hasOwn(state.items, itemId) ? state.items[itemId] : undefined;
  if (item?.id !== itemId) return [denied("/item", `item "${itemId}" is not in the state`)];
  const out: Rejection[] = [];
  if (item.status !== "in_progress")
    out.push(denied("/item/status", `item "${itemId}" is ${item.status}, not in_progress`));
  if (run !== undefined && runOf(item) !== run)
    out.push(denied("/item/run", `item "${itemId}" is in run ${runOf(item)}, not ${run}`));
  return out;
}

export function attemptShape(attempt: unknown): Rejection[] {
  const ref = isObject(attempt) && isObject(attempt.ref) ? attempt.ref : undefined;
  const named = ref && REF_KEYS.every((key) => typeof ref[key] === "string" && ref[key] !== "");
  if (named && STATES.includes((attempt as { state?: unknown }).state as string)) return [];
  return [denied("/attempt", "the current attempt is missing or malformed")];
}

export function attemptProblems(
  ref: AttemptRef,
  attempt: AttemptRecord,
  states: readonly AttemptState[],
): Rejection[] {
  const out = attemptShape(attempt);
  if (out.length) return out;
  for (const key of REF_KEYS)
    if (ref[key] !== attempt.ref[key])
      out.push(
        denied(`/attempt/${key}`, `the current attempt has ${key} "${attempt.ref[key]}", not this`),
      );
  if (!states.includes(attempt.state))
    out.push(
      denied("/attempt/state", `the attempt is ${attempt.state}, not ${states.join(" or ")}`),
    );
  return out;
}

/**
 * A relevant event after the position: it counts also when the text is the old one again (D11). The
 * callers have checked the item, and have made its brief once.
 */
export function changeProblems<N extends string>(
  state: WorkflowState<N>,
  setup: AuthorizationSetup<N>,
  itemId: string,
  revision: unknown,
): Rejection[] {
  const digits = typeof revision === "string" ? SEQ.exec(revision)?.[1] : undefined;
  if (digits === undefined)
    return [malformed("/workflowRevision", "workflowRevision is not of the form seq:<n>")];
  const since = Number(digits);
  // a position that is still to come would hide every change until then
  if (since > (state.events.at(-1)?.seq ?? 0))
    return [malformed("/workflowRevision", `${String(revision)} is after the last event`)];
  const hit = relevantEvent(state, setup, state.items[itemId]!, since);
  return hit ? [denied("/revision", `${hit.type} at seq:${hit.seq} came after ${revision}`)] : [];
}

export function timeProblems(now: unknown): Rejection[] {
  if (typeof now === "string" && UTC_MS.test(now) && !Number.isNaN(Date.parse(now))) return [];
  return [denied("/now", "the current time is not a UTC timestamp")];
}
