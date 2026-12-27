// ADLC C5 (ex-workflow #61, spec C5 section 4.2): who may approve which action, for how long, and
// the grant an approved record stands for.
import type { AuthorizationRecord } from "./authorization.ts";
import { accept, refuse, rejection } from "./checked.ts";
import type { AuthorizationGrant, Checked, Rejection } from "./types.ts";

export interface ActionRule {
  /** `human`, or a role that holds this capability (a person may always approve) */
  issuer: "human" | { capability: string };
  use: "once" | "attempt";
  maxTtlMs: number;
}
export interface AuthorizationPolicy {
  actions: Record<string, ActionRule>;
}

/** An action nobody listed counts as irreversible: forgetting one must not make it easier (D20). */
const UNLISTED: ActionRule = /* @__PURE__ */ Object.freeze({
  issuer: "human" as const,
  use: "once" as const,
  maxTtlMs: 900_000,
});

/** A validated, frozen copy of the host's policy. */
export function authorizationPolicy(input: unknown): Checked<AuthorizationPolicy> {
  return readable(() => policyOf(input));
}

function policyOf(input: unknown): Checked<AuthorizationPolicy> {
  if (!isPlain(input) || !isPlain(input.actions))
    return refuse([rejection("invalid-shape", "/actions", "the policy has no object of actions")]);
  const out: Rejection[] = [];
  const bad = (path: string, why: string) => out.push(rejection("invalid-shape", path, why));
  const only = (v: Record<string, unknown>, known: string[], at: string) => {
    for (const key of Object.keys(v))
      if (!known.includes(key)) bad(`${at}/${pointer(key)}`, `unknown key ${JSON.stringify(key)}`);
  };
  only(input, ["actions"], "");
  const actions: Record<string, ActionRule> = {};
  for (const action of Object.keys(input.actions)) {
    const at = `/actions/${pointer(action)}`;
    const rule: unknown = input.actions[action];
    // as a key of the copy, "__proto__" would set the prototype and list nothing
    if (action === "" || action === "__proto__") {
      bad(at, `${JSON.stringify(action)} cannot be the name of an action`);
      continue;
    }
    if (!isPlain(rule)) {
      bad(at, "the rule is not an object");
      continue;
    }
    only(rule, ["issuer", "use", "maxTtlMs"], at);
    const { issuer, use, maxTtlMs } = rule;
    let by: ActionRule["issuer"] = "human";
    if (isPlain(issuer)) {
      only(issuer, ["capability"], `${at}/issuer`);
      const capability = issuer.capability;
      if (typeof capability !== "string" || capability === "")
        bad(`${at}/issuer/capability`, "the issuer names no capability");
      else by = Object.freeze({ capability });
    } else if (issuer !== "human")
      bad(`${at}/issuer`, 'the issuer is neither "human" nor { capability }');
    if (use !== "once" && use !== "attempt") bad(`${at}/use`, "use is missing or unknown");
    if (typeof maxTtlMs !== "number" || !Number.isSafeInteger(maxTtlMs) || maxTtlMs < 1)
      bad(`${at}/maxTtlMs`, "maxTtlMs is not a whole number from 1");
    actions[action] = Object.freeze({
      issuer: by,
      use: use as ActionRule["use"],
      maxTtlMs: maxTtlMs as number,
    });
  }
  return out.length ? refuse(out) : accept(Object.freeze({ actions: Object.freeze(actions) }));
}

/** The rule of an action; the strictest one when the policy does not list it. */
export function actionRule(policy: AuthorizationPolicy, action: string): ActionRule {
  return Object.hasOwn(policy.actions, action) ? policy.actions[action]! : UNLISTED;
}

/** The grant as the contract carries it (issuedBy = "pending:<id>"); refuses a record that is not issued. */
export function grantOf(record: AuthorizationRecord): Checked<AuthorizationGrant> {
  return readable(() => grantFrom(record));
}

function grantFrom(record: AuthorizationRecord): Checked<AuthorizationGrant> {
  const { issuedAt, expiresAt } = record;
  if (record.status !== "issued" || issuedAt === undefined || expiresAt === undefined)
    return refuse([
      rejection("grant-denied", "/status", `grant "${record.grantId}" is ${record.status}`),
    ]);
  return accept({
    grantId: record.grantId,
    resource: record.resource,
    action: record.action,
    actor: record.actor,
    attempt: { ...record.attempt },
    workflowRevision: record.workflowRevision,
    inputDigest: record.inputDigest,
    profileRevision: record.profileRevision,
    issuedBy: `pending:${record.pendingId}`,
    issuedAt,
    expiresAt,
    use: record.use,
  });
}

/** A value that throws when it is read, or that no message can show, is a refusal, not a throw. */
export function readable<T>(build: () => Checked<T>): Checked<T> {
  try {
    return build();
  } catch {
    return refuse<T>([rejection("invalid-shape", "", "the value cannot be read")]);
  }
}

/** True for a C0 or C1 control character or a bidirectional formatting character. */
export function isHidden(c: number): boolean {
  return (
    c < 0x20 ||
    (c >= 0x7f && c <= 0x9f) ||
    c === 0x61c ||
    c === 0x200e ||
    c === 0x200f ||
    (c >= 0x202a && c <= 0x202e) ||
    (c >= 0x2066 && c <= 0x2069)
  );
}

function isPlain(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}
const pointer = (key: string): string => key.replace(/~/g, "~0").replace(/\//g, "~1");
