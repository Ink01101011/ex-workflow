// ADLC C5 (ex-workflow #61, spec C5 sections 4 and 5): an authorization in the state, from the request
// to its one use or its end. Every function returns a new state or refuses. The use counts from the
// moment the host has stored the state of `consumeAuthorization`, under the lock, with a CAS.
import type { AttemptRecord } from "../common/adlc/attempt.ts";
import {
  actionRule,
  authorizationPolicy,
  grantOf,
  type ActionRule,
} from "../common/adlc/authorization-policy.ts";
import {
  addRequest,
  endRecord,
  issueRecord,
  readBook,
  useRecord,
  type AuthorizationBook,
  type AuthorizationRecord,
} from "../common/adlc/authorization.ts";
import { RELEVANT_ITEM_FIELDS } from "../common/adlc/canonical.ts";
import { accept, refuse, rejection } from "../common/adlc/checked.ts";
import type {
  AttemptIdentity,
  AttemptRef,
  AttemptState,
  AuthorizationGrant,
  AuthorizationRequest,
  Checked,
  Rejection,
  RejectionCode,
  Timestamp,
  WorkflowRevision,
} from "../common/adlc/types.ts";
import { decide, raisePending } from "../core/gates.ts";
import { runOf } from "../core/items/requeue.ts";
import { appendEvent } from "../core/state.ts";
import type { PendingHuman, WorkflowState } from "../core/types.ts";
import {
  AUTHORIZATION_KEY,
  checkCurrent,
  issuerProblems,
  type AuthorizationSetup,
  type Current,
} from "./authorization-current.ts";
import { readExt, writeExt } from "./ext.ts";

type WorkerActor = Pick<AttemptIdentity, "actor" | "role">;

const REF_KEYS = ["runId", "dispatchId", "itemId", "attemptId"] as const;
const PENDING: readonly AttemptState[] = ["issued", "running"];
const STATES: readonly string[] = [...PENDING, "completed", "timed-out", "cancelled", "crashed"];
const SEQ = /^seq:(\d+)$/;
const UTC_MS = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const MAX_NOTE = 500;

/**
 * Writes a `requested` record and asks for the decision. An open record for the same item, action and
 * resource is superseded. The entry names no item: one with an item would end the run (D16).
 */
export function requestAuthorization<N extends string>(
  state: WorkflowState<N>,
  setup: AuthorizationSetup<N>,
  input: {
    grantId: string;
    action: string;
    resource: string;
    identity: AttemptIdentity;
    workflowRevision: WorkflowRevision;
    by: string;
  },
  current: Current,
): Checked<WorkflowState<N>> {
  const absent = absentProblems({ input, current });
  if (absent.length) return refuse(absent);
  const read = readBook(readExt(state, AUTHORIZATION_KEY));
  if (!read.ok) return read;
  const { grantId, action, resource, identity, workflowRevision, by } = input;
  if (!isObject(identity)) return refuse([malformed("/identity", "the request has no identity")]);
  const { runId, dispatchId, itemId, attemptId, role, actor } = identity;
  const ref: AttemptRef = { runId, dispatchId, itemId, attemptId };
  const rule = ruleOf(setup, action);
  if (!rule.ok) return rule;
  const problems = firstOf(
    () => itemProblems(state, itemId),
    () => attemptProblems(ref, current.attempt, PENDING),
    () => timeProblems(current.now),
  );
  if (problems.length) return refuse(problems);
  const digests = checkCurrent(state, setup, itemId, current);
  if (!digests.ok) return digests;
  const changed = changeProblems(state, itemId, workflowRevision);
  if (changed.length) return refuse(changed);
  const { now } = current;
  const record: AuthorizationRecord = {
    grantId,
    status: "requested",
    resource,
    action,
    actor,
    role,
    attempt: ref,
    run: runOf(state.items[itemId]!),
    ...digests.value,
    workflowRevision,
    use: rule.value.use,
    uses: 0,
    requestedBy: by,
    requestedAt: now,
    pendingId: "",
  };
  let s = state;
  let book = read.value;
  for (const r of read.value.records) {
    if (!isOpen(r) || r.attempt.itemId !== itemId) continue;
    if (r.action !== action || r.resource !== resource) continue;
    const ended = supersede(s, book, r, by, `replaced by grant ${JSON.stringify(grantId)}`, now);
    if (!ended.ok) return ended;
    ({ state: s, book } = ended.value);
  }
  s = raisePending(s, { kind: "decision", question: questionOf(record) }, now);
  const pendingId = s.pending.at(-1)!.id;
  const added = addRequest(book, { ...record, pendingId });
  if (!added.ok) return added;
  const payload = { ...about(record), pending: pendingId };
  s = appendEvent(s, "authorization.requested", by, payload, now);
  return accept(writeExt(s, AUTHORIZATION_KEY, added.value));
}

/**
 * The only way to approve (D17): checks what is current and who decides, then closes the entry with
 * `decide()`. An error of the methodology's own `afterDecide` goes to the caller; nothing is stored.
 */
export function issueAuthorization<N extends string>(
  state: WorkflowState<N>,
  setup: AuthorizationSetup<N>,
  input: {
    grantId: string;
    decision: "approve" | "reject";
    by: string;
    actor?: string;
    note: string;
    /** required to approve */
    expiresAt?: Timestamp;
    workers: readonly WorkerActor[];
  },
  current: Current,
): Checked<WorkflowState<N>> {
  const absent = absentProblems({ input, current });
  if (absent.length) return refuse(absent);
  const found = find(state, input.grantId);
  if (!found.ok) return found;
  const { book, record } = found.value;
  const { grantId, decision, by, actor, note, workers } = input;
  const rule = ruleOf(setup, record.action);
  if (!rule.ok) return rule;
  const problems = firstOf(
    () => decisionProblems(decision, note),
    () =>
      record.status === "requested"
        ? []
        : [unsupported("/status", `grant "${grantId}" is ${record.status}, not requested`)],
    () =>
      entryOf(state, record)
        ? []
        : [unsupported("/pendingId", `the question of grant "${grantId}" is not open any more`)],
    () => itemProblems(state, record.attempt.itemId, record.run),
    () => attemptProblems(record.attempt, current.attempt, PENDING),
    () => currentProblems(state, setup, record, current),
    () => changeProblems(state, record.attempt.itemId, record.workflowRevision),
    () => issuerProblems(state, rule.value, record, issuer(by, actor), workers),
  );
  if (problems.length) return refuse(problems);
  const { now } = current;
  let next: AuthorizationBook;
  if (decision === "approve") {
    const issued = issueRecord(
      book,
      grantId,
      {
        issuedBy: by,
        ...(actor === undefined ? {} : { issuerActor: actor }),
        expiresAt: input.expiresAt as Timestamp,
      },
      now,
    );
    if (!issued.ok) return issued;
    next = issued.value;
    const outside = ruleProblems(
      rule.value,
      next.records.find((r) => r.grantId === grantId)!,
      "invalid-shape",
    );
    if (outside.length) return refuse(outside);
  } else {
    const reason = note === "" ? "no reason given" : note;
    const ended = endRecord(book, grantId, "rejected", { by, reason }, now);
    if (!ended.ok) return ended;
    next = ended.value.book;
  }
  let s = decide(state, record.pendingId, decision, by, note, now, setup.methodology);
  const payload = { ...about(record), pending: record.pendingId, actor: actor ?? null };
  s =
    decision === "approve"
      ? appendEvent(
          s,
          "authorization.issued",
          by,
          { ...payload, expiresAt: input.expiresAt, use: record.use },
          now,
        )
      : appendEvent(s, "authorization.rejected", by, { ...payload, note }, now);
  return accept(writeExt(s, AUTHORIZATION_KEY, next));
}

/**
 * The one use of a grant. The steps are those of section 5 in their order; all problems of one step
 * are listed. The effect may start only after the returned state is stored.
 */
export function consumeAuthorization<N extends string>(
  state: WorkflowState<N>,
  setup: AuthorizationSetup<N>,
  input: {
    grantId: string;
    request: AuthorizationRequest;
    /** `start`: permission to run the attempt; `effect`: one privileged action inside it (D24) */
    purpose: "start" | "effect";
    workers: readonly WorkerActor[];
  },
  current: Current,
): Checked<{ state: WorkflowState<N>; grant: AuthorizationGrant }> {
  const absent = absentProblems({ input, current });
  if (absent.length) return refuse(absent);
  const found = find(state, input.grantId);
  if (!found.ok) return found;
  const { book, record } = found.value;
  const { grantId, request, purpose, workers } = input;
  const grant = grantOf(record);
  if (!grant.ok) return grant;
  if (purpose !== "start" && purpose !== "effect")
    return refuse([malformed("/purpose", 'the purpose is neither "start" nor "effect"')]);
  const itemId = record.attempt.itemId;
  const before = firstOf(
    () => itemProblems(state, itemId, record.run),
    () =>
      attemptProblems(record.attempt, current.attempt, [
        purpose === "start" ? "issued" : "running",
      ]),
  );
  if (before.length) return refuse(before);
  const digests = checkCurrent(state, setup, itemId, current);
  if (!digests.ok) return digests;
  const old = digestProblems(request, digests.value, "the request");
  if (old.length) return refuse(old);
  const { now } = current;
  const used = useRecord(book, grantId, request, now);
  if (!used.ok) return used;
  const rule = ruleOf(setup, record.action);
  if (!rule.ok) return rule;
  const after = firstOf(
    () => changeProblems(state, itemId, record.workflowRevision),
    () => [
      ...issuerProblems(
        state,
        rule.value,
        record,
        issuer(record.issuedBy!, record.issuerActor),
        workers,
      ),
      ...ruleProblems(rule.value, record, "grant-denied"),
    ],
  );
  if (after.length) return refuse(after);
  const payload = { ...about(record), purpose, uses: record.uses + 1 };
  const s =
    record.use === "once"
      ? appendEvent(state, "authorization.consumed", record.actor, payload, now)
      : appendEvent(state, "authorization.used", record.actor, payload, now);
  return accept({ state: writeExt(s, AUTHORIZATION_KEY, used.value), grant: grant.value });
}

/**
 * Takes a permission back; anybody may. `started`: the grant was used before, so its effect may have
 * started and the host has to reconcile it; nothing is undone here.
 */
export function revokeAuthorization<N extends string>(
  state: WorkflowState<N>,
  input: { grantId: string; by: string; reason: string },
  now: Timestamp,
): Checked<{ state: WorkflowState<N>; started: boolean }> {
  const absent = absentProblems({ input });
  if (absent.length) return refuse(absent);
  const found = find(state, input.grantId);
  if (!found.ok) return found;
  const { book, record } = found.value;
  const { grantId, by, reason } = input;
  const ended = endRecord(book, grantId, "revoked", { by, reason }, now);
  if (!ended.ok) return ended;
  const { started } = ended.value;
  let s = closeEntry(state, record, by, reason, now);
  s = appendEvent(s, "authorization.revoked", by, { ...about(record), reason, started }, now);
  return accept({ state: writeExt(s, AUTHORIZATION_KEY, ended.value.book), started });
}

/**
 * Marks every open record of the item that no longer matches `current` as superseded and closes its
 * entry. An issued grant that has expired counts too: it cannot be used any more.
 */
export function supersedeStale<N extends string>(
  state: WorkflowState<N>,
  setup: AuthorizationSetup<N>,
  itemId: string,
  current: Current,
): Checked<{ state: WorkflowState<N>; superseded: string[] }> {
  const absent = absentProblems({ current });
  if (absent.length) return refuse(absent);
  const read = readBook(readExt(state, AUTHORIZATION_KEY));
  if (!read.ok) return read;
  const { attempt, now } = current;
  // facts of another item, or none at all, would make every record look stale
  const facts = [...attemptShape(attempt), ...timeProblems(now)];
  if (!facts.length && attempt.ref.itemId !== itemId)
    facts.push(denied("/attempt/itemId", `the current attempt is not one of "${itemId}"`));
  if (!Object.hasOwn(state.items, itemId))
    facts.push(denied("/item", `item "${itemId}" is not in the state`));
  if (facts.length) return refuse(facts);
  let s = state;
  let book = read.value;
  const superseded: string[] = [];
  for (const r of read.value.records) {
    if (!isOpen(r) || r.attempt.itemId !== itemId) continue;
    let stale = [
      ...itemProblems(state, itemId, r.run),
      ...attemptProblems(r.attempt, attempt, PENDING),
    ];
    // an item that has left its run may have no brief to compare any more
    if (!stale.length) {
      const digests = checkCurrent(state, setup, itemId, current);
      if (!digests.ok) return digests;
      stale = [
        ...digestProblems(r, digests.value, `grant "${r.grantId}"`),
        ...changeProblems(state, itemId, r.workflowRevision),
      ];
      if (r.expiresAt !== undefined && Date.parse(now) >= Date.parse(r.expiresAt))
        stale.push(denied("/expiresAt", "expired"));
    }
    if (!stale.length) continue;
    const reason = `no longer current: ${stale.map((p) => p.path).join(", ")}`;
    const ended = supersede(s, book, r, "system", reason, now);
    if (!ended.ok) return ended;
    ({ state: s, book } = ended.value);
    superseded.push(r.grantId);
  }
  if (!superseded.length) return accept({ state, superseded });
  return accept({ state: writeExt(s, AUTHORIZATION_KEY, book), superseded });
}

// ---- the steps ---------------------------------------------------------

/** The problems of the first step that has any; a later step runs only when the earlier ones passed. */
function firstOf(...steps: (() => Rejection[])[]): Rejection[] {
  for (const step of steps) {
    const problems = step();
    if (problems.length) return problems;
  }
  return [];
}

/** A whole argument that is missing: a refusal, not a throw at the first read. */
function absentProblems(given: Record<string, unknown>): Rejection[] {
  return Object.keys(given)
    .filter((name) => !isObject(given[name]))
    .map((name) => malformed(`/${name}`, `${name} is missing`));
}

function find(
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
function ruleOf<N extends string>(
  setup: AuthorizationSetup<N>,
  action: string,
): Checked<ActionRule> {
  const policy = authorizationPolicy(setup?.policy);
  if (policy.ok) return accept(actionRule(policy.value, action));
  return refuse(policy.rejections.map((r) => rejection(r.code, `/policy${r.path}`, r.message)));
}

/** The item is in progress, and in the run the record was made for (D19). */
function itemProblems(state: WorkflowState<string>, itemId: string, run?: number): Rejection[] {
  const item = Object.hasOwn(state.items, itemId) ? state.items[itemId] : undefined;
  if (item?.id !== itemId) return [denied("/item", `item "${itemId}" is not in the state`)];
  const out: Rejection[] = [];
  if (item.status !== "in_progress")
    out.push(denied("/item/status", `item "${itemId}" is ${item.status}, not in_progress`));
  if (run !== undefined && runOf(item) !== run)
    out.push(denied("/item/run", `item "${itemId}" is in run ${runOf(item)}, not ${run}`));
  return out;
}

function attemptShape(attempt: unknown): Rejection[] {
  if (!isObject(attempt) || !isObject(attempt.ref) || !STATES.includes(attempt.state as string))
    return [denied("/attempt", "the current attempt is missing or malformed")];
  return [];
}

function attemptProblems(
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

function currentProblems<N extends string>(
  state: WorkflowState<N>,
  setup: AuthorizationSetup<N>,
  record: AuthorizationRecord,
  current: Current,
): Rejection[] {
  const digests = checkCurrent(state, setup, record.attempt.itemId, current);
  if (!digests.ok) return digests.rejections;
  return digestProblems(record, digests.value, `grant "${record.grantId}"`);
}

function digestProblems(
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
function changeProblems(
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
    if (e.type === "config.changed") return true;
    if (e.type !== "item.edited") return false;
    const p = e.payload as { id?: unknown; changed?: unknown } | null;
    if (p?.id !== itemId) return false;
    // an edit that does not say what it changed counts
    return !Array.isArray(p.changed) || p.changed.some((k) => RELEVANT_ITEM_FIELDS.includes(k));
  });
  return hit ? [denied("/revision", `${hit.type} at seq:${hit.seq} came after ${revision}`)] : [];
}

/** The record keeps to the rule as it is now: a stricter policy also binds what was approved before. */
function ruleProblems(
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

function decisionProblems(decision: unknown, note: unknown): Rejection[] {
  const out: Rejection[] = [];
  if (decision !== "approve" && decision !== "reject")
    out.push(malformed("/decision", 'the decision is neither "approve" nor "reject"'));
  if (typeof note !== "string" || note.length > MAX_NOTE)
    out.push(malformed("/note", `the note is not a text of at most ${MAX_NOTE} characters`));
  return out;
}

function timeProblems(now: unknown): Rejection[] {
  if (typeof now === "string" && UTC_MS.test(now) && !Number.isNaN(Date.parse(now))) return [];
  return [denied("/now", "the current time is not a UTC timestamp")];
}

// ---- records and their entries -----------------------------------------

const isOpen = (r: AuthorizationRecord) => r.status === "requested" || r.status === "issued";

function supersede<N extends string>(
  state: WorkflowState<N>,
  book: AuthorizationBook,
  record: AuthorizationRecord,
  by: string,
  reason: string,
  now: Timestamp,
): Checked<{ state: WorkflowState<N>; book: AuthorizationBook }> {
  const ended = endRecord(book, record.grantId, "superseded", { by, reason }, now);
  if (!ended.ok) return ended;
  const s = closeEntry(state, record, by, reason, now);
  const payload = { ...about(record), reason };
  return accept({
    state: appendEvent(s, "authorization.superseded", by, payload, now),
    book: ended.value.book,
  });
}

/** What the person is asked. The names are quoted, so that none can look like a part of the text. */
function questionOf(r: AuthorizationRecord): string {
  const { runId, dispatchId, itemId, attemptId } = r.attempt;
  return (
    `Authorize ${JSON.stringify(r.action)} on ${JSON.stringify(r.resource)} ` +
    `by ${JSON.stringify(r.actor)} (${r.role}) for item ${itemId}, ` +
    `attempt ${runId}/${dispatchId}/${attemptId}? Grant ${r.grantId}`
  );
}

/** The open entry of a record; an entry that asks something else is not it, whatever its id. */
const entryOf = (state: WorkflowState<string>, r: AuthorizationRecord): PendingHuman | undefined =>
  state.pending.find(
    (p) =>
      p.id === r.pendingId &&
      p.kind === "decision" &&
      p.item === undefined &&
      p.gate === undefined &&
      p.question === questionOf(r),
  );

/** Closes the entry unanswered, with the event core writes for it. */
function closeEntry<N extends string>(
  state: WorkflowState<N>,
  record: AuthorizationRecord,
  by: string,
  reason: string,
  now: Timestamp,
): WorkflowState<N> {
  const entry = entryOf(state, record);
  if (!entry) return state;
  return appendEvent(
    { ...state, pending: state.pending.filter((p) => p !== entry) },
    "pending.dropped",
    by,
    { id: entry.id, item: null, reason },
    now,
  );
}

/** What each event says about its record. */
const about = (r: AuthorizationRecord) => ({
  grant: r.grantId,
  item: r.attempt.itemId,
  attempt: r.attempt.attemptId,
  action: r.action,
  resource: r.resource,
});

const issuer = (by: string, actor: string | undefined) =>
  actor === undefined ? { by } : { by, actor };

const denied = (path: string, why: string) => rejection("grant-denied", path, why);
const malformed = (path: string, why: string) => rejection("invalid-shape", path, why);
const unsupported = (path: string, why: string) => rejection("unsupported-transition", path, why);

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null;
}
