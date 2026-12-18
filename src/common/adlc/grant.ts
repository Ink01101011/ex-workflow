import { accept, refuse, rejection } from "./checked.ts";
import type {
  AuthorizationGrant,
  AuthorizationRequest,
  Checked,
  Rejection,
  Timestamp,
} from "./types.ts";

const REF_KEYS = ["runId", "dispatchId", "itemId", "attemptId"] as const;

/**
 * Fail-closed grant check, pure (`now` and the consumed grant ids are injected). Every mismatch is
 * listed as `grant-denied`: resource, action, actor, attempt, workflow revision, not yet valid,
 * expired, and a `once` grant presented again (replay).
 */
export function checkGrant(
  grant: AuthorizationGrant,
  request: AuthorizationRequest,
  now: Timestamp,
  consumed: readonly string[],
): Checked<AuthorizationGrant> {
  const denied: Rejection[] = [];
  for (const k of ["resource", "action", "actor", "workflowRevision"] as const)
    if (grant[k] !== request[k])
      denied.push(
        rejection(
          "grant-denied",
          `/${k}`,
          `grant "${grant.grantId}" is for ${k} ${JSON.stringify(grant[k])}, not ${JSON.stringify(request[k])}`,
        ),
      );
  for (const k of REF_KEYS)
    if (grant.attempt[k] !== request.attempt[k])
      denied.push(
        rejection(
          "grant-denied",
          `/attempt/${k}`,
          `grant "${grant.grantId}" belongs to ${k} "${grant.attempt[k]}", not "${request.attempt[k]}"`,
        ),
      );
  if (now < grant.issuedAt)
    denied.push(
      rejection(
        "grant-denied",
        "/issuedAt",
        `grant "${grant.grantId}" is not valid before ${grant.issuedAt}`,
      ),
    );
  if (now >= grant.expiresAt)
    denied.push(
      rejection(
        "grant-denied",
        "/expiresAt",
        `grant "${grant.grantId}" expired at ${grant.expiresAt}`,
      ),
    );
  if (grant.use === "once" && consumed.includes(grant.grantId))
    denied.push(
      rejection("grant-denied", "/grantId", `grant "${grant.grantId}" was already used (replay)`),
    );
  return denied.length ? refuse(denied) : accept(grant);
}
