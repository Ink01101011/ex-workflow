// Test support for the authorization tests: item T-1 in progress on a kanban board, attempt a-1
// queued, and a digest function that stands in for the host's SHA-256.
import type { AttemptRecord } from "../common/adlc/attempt.ts";
import type { AuthorizationPolicy } from "../common/adlc/authorization-policy.ts";
import type { AttemptState, AuthorizationRequest, Checked } from "../common/adlc/types.ts";
import { deepFreeze } from "../common/deep-freeze.ts";
import { next } from "../core/brief.ts";
import { addItem, editItem } from "../core/items/record.ts";
import { init } from "../core/methodology.ts";
import type { MethodologyName, Role, WorkflowState } from "../core/types.ts";
import { currentTexts, type AuthorizationSetup, type Current } from "./authorization-current.ts";
import { consumeAuthorization, issueAuthorization, requestAuthorization } from "./authorization.ts";

type State = WorkflowState;
type Setup = AuthorizationSetup<MethodologyName>;

export const at = (minute: number): string =>
  new Date(Date.UTC(2026, 11, 27, 9, minute)).toISOString();

const role = (id: string, capabilities: Role["capabilities"]): Role => ({
  id,
  name: id,
  modelTier: "small",
  capabilities,
  canApprove: [],
  inputs: [],
  outputs: [],
  do_not: [],
});

export const policy: AuthorizationPolicy = {
  actions: {
    "git.push": { issuer: { capability: "control-change" }, use: "once", maxTtlMs: 3_600_000 },
    "ci.run": { issuer: "human", use: "attempt", maxTtlMs: 3_600_000 },
  },
};

export function makeSetup(methodology: Setup["methodology"]): Setup {
  return { methodology, policy, facts: () => ({}) };
}

/** The board after the dispatch of T-1; T-2 waits in the options. Deep-frozen. */
export function board(setup: Setup): State {
  const m = setup.methodology;
  const config = m.validateConfig({});
  const roles = [
    ...m.defaultRoles(config),
    role("lead", ["approve-gate", "control-change"]),
    role("clerk", ["control-change"]),
    role("gatekeeper", ["approve-gate"]),
  ];
  let s = init({ methodology: m, config: {}, roles, now: at(0) }).state;
  const by = "service-request-manager";
  for (const id of ["T-1", "T-2"])
    s = addItem(s, { id, title: `card ${id}`, acceptance: ["A"] }, by, at(0));
  s = m.ceremonies["replenishment"]!(s, { by, now: at(0), items: ["T-1"] }).state;
  return deepFreeze(next(s, m, { now: at(1) }).state);
}

/** Not a SHA-256: a digest of the right form that differs when the text does. */
export function digest(text: string): string {
  const parts = [1, 2, 3, 4, 5, 6, 7, 8].map((seed) => {
    let h = seed;
    for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619) >>> 0;
    return h.toString(16).padStart(8, "0");
  });
  return `sha256:${parts.join("")}`;
}

export function value<T>(r: Checked<T>): T {
  if (!r.ok) throw new Error(JSON.stringify(r.rejections));
  return r.value;
}
/** The refusal as `code path`, in order. */
export function refused(r: Checked<unknown>): string[] {
  if (r.ok) throw new Error("not refused");
  return r.rejections.map((x) => `${x.code} ${x.path}`);
}

export const ref = { runId: "run-1", dispatchId: "d-1", itemId: "T-1", attemptId: "a-1" };
export const identity = { ...ref, role: "worker", actor: "agent-7" };
export const workers = [{ actor: "agent-7", role: "worker" }];
export const seqOf = (s: State): string => `seq:${s.events.at(-1)!.seq}`;

export function currentOf(
  s: State,
  setup: Setup,
  minute: number,
  state: AttemptState = "issued",
): Current {
  const texts = value(currentTexts(s, setup, "T-1"));
  const attempt: AttemptRecord = { ref, state, at: at(1) };
  return {
    attempt,
    brief: { text: texts.brief, digest: digest(texts.brief) },
    profile: { text: texts.profile, digest: digest(texts.profile) },
    now: at(minute),
  };
}

export const target = { action: "git.push", resource: "git:o/r#main" };

export function request(s: State, setup: Setup, grantId = "g-1", over: object = {}): State {
  const input = { grantId, ...target, identity, workflowRevision: seqOf(s), by: "host", ...over };
  return deepFreeze(value(requestAuthorization(s, setup, input, currentOf(s, setup, 2))).state);
}

export function approve(s: State, setup: Setup, grantId = "g-1", over: object = {}): State {
  const input = {
    grantId,
    decision: "approve" as const,
    by: "human",
    note: "",
    expiresAt: at(13),
    workers,
    ...over,
  };
  return deepFreeze(value(issueAuthorization(s, setup, input, currentOf(s, setup, 3))));
}

/** The request a host builds from the real call and from `current`. */
export function call(current: Current, over: object = {}): AuthorizationRequest {
  return {
    ...target,
    actor: "agent-7",
    attempt: ref,
    inputDigest: current.brief.digest,
    profileRevision: current.profile.digest,
    ...over,
  };
}

export function consume(s: State, setup: Setup, current: Current, over: object = {}) {
  const input = {
    grantId: "g-1",
    request: call(current),
    purpose: "start" as const,
    workers,
    ...over,
  };
  return consumeAuthorization(s, setup, input, current);
}

export const edit = (s: State, patch: Parameters<typeof editItem>[2], id = "T-1"): State =>
  deepFreeze(editItem(s, id, patch, "service-request-manager", at(4)));
