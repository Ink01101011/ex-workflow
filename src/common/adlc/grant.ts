import { accept, refuse, rejection } from "./checked.ts";
import type {
  AuthorizationGrant,
  AuthorizationRequest,
  Checked,
  Rejection,
  Timestamp,
} from "./types.ts";

const DIGEST = /^sha256:[0-9a-f]{64}$/;
const SEQ = /^seq:\d+$/;
const UTC_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z$/;
const USES = ["once", "attempt"];
const SAME_KEYS = ["resource", "action", "actor", "inputDigest", "profileRevision"] as const;
const REF_KEYS = ["runId", "dispatchId", "itemId", "attemptId"] as const;

/**
 * Fail-closed grant check, pure (`now` and the consumed grant ids are injected). Every mismatch is
 * listed as `grant-denied`: resource, action, actor, attempt, brief digest, profile revision, not
 * yet valid, expired, and a `once` grant presented again (replay). The grant's `workflowRevision`
 * is only checked for its form: an unrelated event moves it.
 */
export function checkGrant(
  grant: AuthorizationGrant,
  request: AuthorizationRequest,
  now: Timestamp,
  consumed: readonly string[],
): Checked<AuthorizationGrant> {
  const denied: Rejection[] = [];
  const deny = (path: string, why: string) => denied.push(rejection("grant-denied", path, why));
  const id = nonEmpty(grant?.grantId) ? grant.grantId : "(no id)";
  const instant = (v: unknown): number => {
    if (typeof v !== "string" || !UTC_INSTANT.test(v)) return NaN;
    return Date.parse(v);
  };
  const g = (grant ?? {}) as Partial<AuthorizationGrant>;
  const q = (request ?? {}) as Partial<AuthorizationRequest>;
  if (!nonEmpty(g.grantId)) deny("/grantId", "grant has no id (malformed grant)");
  for (const k of SAME_KEYS) {
    const wellFormed = k === "inputDigest" ? isDigest : nonEmpty;
    if (!wellFormed(g[k]) || !wellFormed(q[k]))
      deny(`/${k}`, `grant "${id}" or request has a missing or malformed ${k}`);
    else if (g[k] !== q[k])
      deny(
        `/${k}`,
        `grant "${id}" is for ${k} ${JSON.stringify(g[k])}, not ${JSON.stringify(q[k])}`,
      );
  }
  if (!isSeq(g.workflowRevision))
    deny("/workflowRevision", `grant "${id}" has no workflowRevision of the form seq:<n>`);
  const ga = isObject(g.attempt) ? g.attempt : undefined;
  const qa = isObject(q.attempt) ? q.attempt : undefined;
  if (!ga || !qa) deny("/attempt", `grant "${id}" or request has no attempt (malformed)`);
  else
    for (const k of REF_KEYS) {
      if (!nonEmpty(ga[k]) || !nonEmpty(qa[k]))
        deny(`/attempt/${k}`, `grant "${id}" or request has a missing or empty ${k} (malformed)`);
      else if (ga[k] !== qa[k])
        deny(`/attempt/${k}`, `grant "${id}" belongs to ${k} "${ga[k]}", not "${qa[k]}"`);
    }
  const t = instant(now);
  const from = instant(g.issuedAt);
  const to = instant(g.expiresAt);
  if (Number.isNaN(t)) deny("/now", "the current time is not a strict UTC instant (malformed)");
  if (Number.isNaN(from))
    deny("/issuedAt", `grant "${id}" has a malformed issuedAt (not a strict UTC instant)`);
  if (Number.isNaN(to))
    deny("/expiresAt", `grant "${id}" has a malformed expiresAt (not a strict UTC instant)`);
  if (!Number.isNaN(from) && !Number.isNaN(to) && from >= to)
    deny("/expiresAt", `grant "${id}" expires at or before it is issued (malformed)`);
  if (!Number.isNaN(t) && !Number.isNaN(from) && t < from)
    deny("/issuedAt", `grant "${id}" is not valid before ${g.issuedAt}`);
  if (!Number.isNaN(t) && !Number.isNaN(to) && t >= to)
    deny("/expiresAt", `grant "${id}" expired at ${g.expiresAt}`);
  const list: unknown = consumed;
  const listOk = Array.isArray(list) && list.every((x) => typeof x === "string");
  if (!listOk) deny("/consumed", "the consumed grant list is not an array of strings (malformed)");
  if (typeof g.use !== "string" || !USES.includes(g.use))
    deny("/use", `grant "${id}" has a missing or unknown use (malformed)`);
  else if (g.use === "once" && listOk && consumed.includes(id))
    deny("/grantId", `grant "${id}" was already used (replay)`);
  return denied.length ? refuse(denied) : accept(grant);
}

function nonEmpty(v: unknown): v is string {
  return typeof v === "string" && v.length > 0;
}
function isDigest(v: unknown): boolean {
  return typeof v === "string" && DIGEST.test(v);
}
function isSeq(v: unknown): boolean {
  return typeof v === "string" && SEQ.test(v);
}
function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null;
}
