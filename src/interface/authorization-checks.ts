// ADLC C5 (ex-workflow #61, spec C5 sections 4 and 5): the checks of one authorization step. Each
// returns its problems and writes nothing.
import type { AttemptRecord } from "../common/adlc/attempt.ts";
import {
  actionRule,
  authorizationPolicy,
  type ActionRule,
} from "../common/adlc/authorization-policy.ts";
import {
  readBook,
  type AuthorizationBook,
  type AuthorizationRecord,
} from "../common/adlc/authorization.ts";
import { RELEVANT_ITEM_FIELDS } from "../common/adlc/canonical.ts";
import { accept, refuse, rejection } from "../common/adlc/checked.ts";
import type {
  AttemptRef,
  AttemptState,
  Checked,
  Rejection,
  RejectionCode,
} from "../common/adlc/types.ts";
import { runOf } from "../core/items/requeue.ts";
import type { WorkflowState } from "../core/types.ts";
import {
  AUTHORIZATION_KEY,
  checkCurrent,
  type AuthorizationSetup,
  type Current,
} from "./authorization-current.ts";
import { changesConfig } from "./config-events.ts";
import { readExt } from "./ext.ts";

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
const MAX_NOTE = 500;

/** The problems of the first step that has any; a later step runs only when the earlier ones passed. */
export function firstOf(...steps: (() => Rejection[])[]): Rejection[] {
  for (const step of steps) {
    const problems = step();
    if (problems.length) return problems;
  }
  return [];
}

/** A whole argument that is missing: a refusal, not a throw at the first read. */
export function absentProblems(given: Record<string, unknown>): Rejection[] {
  return Object.keys(given)
    .filter((name) => !isObject(given[name]))
    .map((name) => malformed(`/${name}`, `${name} is missing`));
}

export function find(
  state: WorkflowState<string>,
  grantId: string,
): Checked<{ book: AuthorizationBook; record: AuthorizationRecord }> {
  const book = readBook(readExt(state, AUTHORIZATION_KEY));
  if (!book.ok) return book;
  const record = book.value.records.find((r) => r.grantId === grantId);
  if (record) return accept({ book: book.value, record });
  return refuse([
    rejection("unknown-key", "/grantId", `no authorization ${JSON.stringify(grantId)} in the book`),
  ]);
}

/** The rule of an action, from a policy that is checked again: the host may have built it by hand. */
export function ruleOf<N extends string>(
  setup: AuthorizationSetup<N>,
  action: string,
): Checked<ActionRule> {
  const policy = authorizationPolicy(setup?.policy);
  if (policy.ok) return accept(actionRule(policy.value, action));
  return refuse(policy.rejections.map((r) => rejection(r.code, `/policy${r.path}`, r.message)));
}

/** The item is in progress, and in the run the record was made for (D19). */
export function itemProblems(
  state: WorkflowState<string>,
  itemId: string,
  run?: number,
): Rejection[] {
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
  if (!isObject(attempt) || !isObject(attempt.ref) || !STATES.includes(attempt.state as string))
    return [denied("/attempt", "the current attempt is missing or malformed")];
  return [];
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

export function currentProblems<N extends string>(
  state: WorkflowState<N>,
  setup: AuthorizationSetup<N>,
  record: AuthorizationRecord,
  current: Current,
): Rejection[] {
  const digests = checkCurrent(state, setup, record.attempt.itemId, current);
  if (!digests.ok) return digests.rejections;
  return digestProblems(record, digests.value, `grant "${record.grantId}"`);
}

export function digestProblems(
  given: { inputDigest: string; profileRevision: string } | undefined,
  current: { inputDigest: string; profileRevision: string },
  who: string,
): Rejection[] {
  const out: Rejection[] = [];
  for (const key of ["inputDigest", "profileRevision"] as const)
    if (given?.[key] !== current[key])
      out.push(denied(`/${key}`, `${who} is not for the current ${key}`));
  return out;
}

/** A relevant event after the position: it counts also when the text is the old one again (D11). */
export function changeProblems(
  state: WorkflowState<string>,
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
  const hit = state.events.find((e) => {
    if (e.seq <= since) return false;
    if (changesConfig(e)) return true;
    if (e.type !== "item.edited") return false;
    const p = e.payload as { id?: unknown; changed?: unknown } | null;
    if (p?.id !== itemId) return false;
    // an edit that does not say what it changed counts
    return !Array.isArray(p.changed) || p.changed.some((k) => RELEVANT_ITEM_FIELDS.includes(k));
  });
  return hit ? [denied("/revision", `${hit.type} at seq:${hit.seq} came after ${revision}`)] : [];
}

/** The record keeps to the rule as it is now: a stricter policy also binds what was approved before. */
export function ruleProblems(
  rule: ActionRule,
  record: AuthorizationRecord,
  code: RejectionCode,
): Rejection[] {
  const out: Rejection[] = [];
  if (record.use !== rule.use)
    out.push(rejection(code, "/use", `"${record.action}" is for use "${rule.use}"`));
  if (Date.parse(record.expiresAt!) - Date.parse(record.issuedAt!) > rule.maxTtlMs)
    out.push(rejection(code, "/expiresAt", `the lifetime is above ${rule.maxTtlMs} ms`));
  return out;
}

export function decisionProblems(decision: unknown, note: unknown): Rejection[] {
  const out: Rejection[] = [];
  if (decision !== "approve" && decision !== "reject")
    out.push(malformed("/decision", 'the decision is neither "approve" nor "reject"'));
  if (typeof note !== "string" || note.length > MAX_NOTE)
    out.push(malformed("/note", `the note is not a text of at most ${MAX_NOTE} characters`));
  return out;
}

export function timeProblems(now: unknown): Rejection[] {
  if (typeof now === "string" && UTC_MS.test(now) && !Number.isNaN(Date.parse(now))) return [];
  return [denied("/now", "the current time is not a UTC timestamp")];
}

export const denied = (path: string, why: string) => rejection("grant-denied", path, why);
export const malformed = (path: string, why: string) => rejection("invalid-shape", path, why);
export const unsupported = (path: string, why: string) =>
  rejection("unsupported-transition", path, why);

export function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null;
}
