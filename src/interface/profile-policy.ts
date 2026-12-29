// ADLC D1 (ex-workflow #63, docs/adlc/specs/D1-spec.md section 6): the `action` rows of the profiles
// make the policy for approvals stricter, never looser.
import {
  actionRule,
  authorizationPolicy,
  type AuthorizationPolicy,
} from "../common/adlc/authorization-policy.ts";
import { rejection } from "../common/adlc/checked.ts";
import type { Checked, Rejection } from "../common/adlc/types.ts";
import { combine, type Share } from "../common/profiles/combine.ts";
import { readProfile } from "../common/profiles/read.ts";
import type { Practice, Profile } from "../common/profiles/types.ts";
import { failInput } from "../core/errors.ts";

type Action = Extract<Practice, { kind: "action" }>;
const actionsOf = (rows: readonly Practice[]) =>
  rows.filter((p): p is Action => p.kind === "action");

function must<T>(read: Checked<T>): T {
  if (read.ok) return read.value;
  const why = read.rejections.map((r) => `${r.path} ${r.message}`).join("; ");
  return failInput(`tightenPolicy: ${why}`, "correct the policy or the profiles");
}

/** Every profile as a checked copy: a row that is none would be dropped without a word. */
function readAll(profiles: unknown): Profile[] {
  if (!Array.isArray(profiles))
    return must({ ok: false, rejections: [rejection("invalid-shape", "/profiles", "no list")] });
  const out: Profile[] = [];
  const bad: Rejection[] = [];
  for (let i = 0; i < profiles.length; i++) {
    const read = readProfile(profiles[i]);
    if (read.ok) out.push(read.value);
    else bad.push(...read.rejections.map((r) => ({ ...r, path: `/profiles/${i}${r.path}` })));
  }
  return must(bad.length ? { ok: false, rejections: bad } : { ok: true, value: out });
}

/**
 * `base` with the stricter of its rule and every row for each action a profile names. The policy
 * belongs to the job, so all profiles of the binding count, also those of another item.
 */
export function tightenPolicy(
  base: AuthorizationPolicy,
  profiles: readonly Profile[],
): AuthorizationPolicy {
  const policy = must(authorizationPolicy(base));
  const rows = readAll(profiles).map((p) => actionsOf(p.practices));
  const named = [...new Set(rows.flat().map((r) => r.action))];
  const now = named.map(
    (action): Action => ({ kind: "action", action, ...actionRule(policy, action) }),
  );
  // the table of section 4 joins them, as it does for a plan
  const shares = [now, ...rows].map(
    (practices): Share => ({ source: "policy", practices, from: "low" }),
  );
  const { requirements } = must(combine(shares));
  const actions = { ...policy.actions };
  for (const { practice } of requirements)
    if (practice.kind === "action") {
      const { issuer, use, maxTtlMs } = practice;
      actions[practice.action] = { issuer, use, maxTtlMs };
    }
  return must(authorizationPolicy({ actions }));
}
