// ADLC C5 (ex-workflow #61, spec C5 sections 4 and 5): a record of the book, the rule of its action,
// and whether they still fit each other and what is current.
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
import { accept, refuse, rejection } from "../common/adlc/checked.ts";
import type { Checked, Rejection, RejectionCode } from "../common/adlc/types.ts";
import type { WorkflowState } from "../core/types.ts";
import {
  AUTHORIZATION_KEY,
  checkCurrent,
  type AuthorizationSetup,
  type Current,
} from "./authorization-current.ts";
import { denied } from "./authorization-problems.ts";
import { readExt } from "./ext.ts";

export function find(
  state: WorkflowState<string>,
  grantId: string,
): Checked<{ book: AuthorizationBook; record: AuthorizationRecord }> {
  const book = readBook(readExt(state, AUTHORIZATION_KEY));
  if (!book.ok) return book;
  const record = book.value.records.find((r) => r.grantId === grantId);
  if (record) return accept({ book: book.value, record });
  const name = typeof grantId === "string" ? JSON.stringify(grantId) : "without an id";
  return refuse([rejection("unknown-key", "/grantId", `no authorization ${name} in the book`)]);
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
