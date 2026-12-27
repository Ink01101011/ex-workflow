// ADLC D1 (ex-workflow #63, docs/adlc/specs/D1-spec.md section 5): the plan of an item in
// `state.ext["adlc-profiles"]`. A plan is frozen until another one is recorded; at every use it is
// derived again and must be the stored one.
import { accept, refuse, rejection } from "../common/adlc/checked.ts";
import type { Checked, Rejection, RejectionCode, Timestamp } from "../common/adlc/types.ts";
import { readPlanBook } from "../common/profiles/book.ts";
import { readOperator } from "../common/profiles/operator.ts";
import { resolvePlan } from "../common/profiles/resolve.ts";
import { quoted } from "../common/profiles/text.ts";
import { weakened } from "../common/profiles/weaker.ts";
import type {
  OperatorWord,
  PlanBook,
  PlanRecord,
  Profile,
  ProfileRef,
  ResolvedPlan,
} from "../common/profiles/types.ts";
import { deepFreeze } from "../common/deep-freeze.ts";
import { riskEscalation, type RiskLevel } from "../common/risk/escalation.ts";
import { workersOf } from "../common/workers.ts";
import { isReserved } from "../core/errors.ts";
import { hasCapability, roleOf } from "../core/roles/lookup.ts";
import { appendEvent } from "../core/state.ts";
import type { Event, WorkItem, WorkflowState } from "../core/types.ts";
import { sameData } from "./config-events.ts";
import { readExt, writeExt } from "./ext.ts";

export const PROFILES_KEY = "adlc-profiles";

export interface PlanInput {
  item: string;
  /** Who records the plan: `human`, `system` for the host, or a registered role. */
  by: string;
  operator?: OperatorWord;
}
export interface PlanSource {
  /** Every version a stored plan may name. */
  profiles: readonly Profile[];
  /** The versions new plans use. */
  active: readonly ProfileRef[];
}

const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
/** No plan is replaced under a run or under an open question (D7). */
const STATUSES: readonly string[] = ["todo", "blocked", "review"];

const no = (code: RejectionCode, path: string, message: string) =>
  refuse<never>([rejection(code, path, message)]);

/**
 * The last good reading of a stored book. A start asks for the plan of every waiting item, and each
 * reading compares the whole book with the log. As in the event index, a log that was changed in
 * place is read again.
 */
const readings = new WeakMap<
  object,
  { events: readonly Event[]; n: number; last: unknown; book: PlanBook }
>();

function bookOf(state: WorkflowState<string>): Checked<PlanBook> {
  const { events } = state;
  const stored: unknown = readExt(state, PROFILES_KEY);
  const key = typeof stored === "object" && stored !== null ? stored : undefined;
  const known = key && readings.get(key);
  if (known && known.events === events && known.n === events.length && known.last === events.at(-1))
    return accept(known.book);
  const read = readPlanBook(stored, events);
  if (!read.ok) return read;
  const book = deepFreeze(read.value);
  if (key) readings.set(key, { events, n: events.length, last: events.at(-1), book });
  return accept(book);
}

/** The present plan of an item; `undefined` when none was recorded. */
export function planOf(
  state: WorkflowState<string>,
  itemId: string,
): Checked<PlanRecord | undefined> {
  const book = bookOf(state);
  if (!book.ok) return book;
  const { items } = book.value;
  return accept(Object.hasOwn(items, itemId) ? items[itemId]!.at(-1) : undefined);
}

/**
 * Resolves the plan of an item from the active profiles and stores it with one event. The plan the
 * item has already gives the state as it is. `fits` is the check against the binding of the site.
 */
export function recordPlan<N extends string>(
  state: WorkflowState<N>,
  input: PlanInput,
  source: PlanSource,
  fits: (plan: ResolvedPlan) => Rejection[],
  now: Timestamp,
): Checked<{ state: WorkflowState<N>; plan: ResolvedPlan }> {
  try {
    return record(state, input, source, fits, now);
  } catch {
    return no("invalid-shape", "/", "the input cannot be read");
  }
}

function record<N extends string>(
  state: WorkflowState<N>,
  { item: itemId, by, operator: said }: PlanInput,
  source: PlanSource,
  fits: (plan: ResolvedPlan) => Rejection[],
  now: Timestamp,
): Checked<{ state: WorkflowState<N>; plan: ResolvedPlan }> {
  const book = bookOf(state);
  if (!book.ok) return book;
  const { items } = book.value;
  const item =
    typeof itemId === "string" && Object.hasOwn(state.items, itemId)
      ? state.items[itemId]
      : undefined;
  if (item?.id !== itemId) return no("unknown-key", "/item", "there is no such item");
  if (item.type === "question")
    return no("unsupported-transition", "/item/type", "a question passes no gate and has no plan");
  if (!STATUSES.includes(item.status))
    return no("unsupported-transition", "/item/status", `item "${itemId}" is ${item.status}`);
  if (typeof by !== "string" || !(isReserved(by) || roleOf(state, by)))
    return no("unknown-key", "/by", "neither human nor system nor a registered role");
  let operator: OperatorWord | undefined;
  if (said !== undefined) {
    const word = readOperator(said);
    if (!word.ok) return word;
    operator = word.value;
    const why = operatorIssue(state, item, operator.by);
    if (why !== undefined) return no("grant-denied", "/operator/by", why);
  }
  if (typeof now !== "string" || !INSTANT.test(now) || Number.isNaN(Date.parse(now)))
    return no("invalid-shape", "/now", "not a UTC instant");
  const offered = versions(source.profiles, source.active, "/active");
  if (!offered.ok) return offered;
  const resolved = resolvePlan({ item, offered: offered.value, ...(operator ? { operator } : {}) });
  if (!resolved.ok) return resolved;
  const plan = resolved.value;
  const misfits = fits(plan);
  if (misfits.length) return refuse(misfits);
  const own = Object.hasOwn(items, itemId) ? items[itemId]! : [];
  const before = own.at(-1)?.plan;
  if (sameData(before ?? null, plan)) return accept({ state, plan });
  // else whoever may edit the item could drop a review that failed (D15)
  const gone = before ? weakened(before, plan) : [];
  if (gone.length && !operator)
    return no(
      "grant-denied",
      "/operator",
      `the plan of "${itemId}" would let go of ${gone.map((r) => quoted(r.key)).join(", ")}: an operator who made nothing of the item must give a reason, or the item goes back to what it was`,
    );

  const entry: PlanRecord = {
    plan,
    by,
    found: found(state, item),
    ...(gone.length ? { gone } : {}),
    seq: (state.events.at(-1)?.seq ?? 0) + 1,
    at: now,
  };
  const logged = appendEvent(state, "profile.resolved", by, { item: itemId, ...entry }, now);
  const next: PlanBook = { version: 1, items: { ...items, [itemId]: [...own, entry] } };
  return accept({ state: writeExt(logged, PROFILES_KEY, next), plan });
}

/**
 * Why the item may not go on with the plan it has; empty when it may. `source` is asked for exactly
 * the versions the plan names, active or not.
 */
export function planProblems(
  state: WorkflowState<string>,
  item: WorkItem,
  source: PlanSource,
): Rejection[] {
  try {
    const stored = planOf(state, item.id);
    if (!stored.ok) return stored.rejections;
    if (stored.value === undefined)
      return [rejection("invalid-shape", "/plan", `item "${item.id}" has no plan`)];
    const { plan } = stored.value;
    const offered = versions(source.profiles, plan.profiles, "/plan/profiles");
    if (!offered.ok) return offered.rejections;
    const { operator } = plan;
    const again = resolvePlan({ item, offered: offered.value, ...(operator ? { operator } : {}) });
    if (!again.ok) return again.rejections;
    if (sameData(again.value, plan)) return [];
    return [
      rejection(
        "stale-evidence",
        "/plan",
        "the item or a profile has changed since the plan was made",
      ),
    ];
  } catch {
    return [rejection("invalid-shape", "/plan", "the plan cannot be derived again")];
  }
}

/** The word `human` is a person's only as far as the host says so; a role must be able to approve. */
function operatorIssue(
  state: WorkflowState<string>,
  item: WorkItem,
  by: string,
): string | undefined {
  if (by === "human") return undefined;
  const role = roleOf(state, by);
  if (!role || !hasCapability(role, "approve-gate"))
    return `${quoted(by)} is no person and no role that may approve a gate`;
  return workersOf(state, item).includes(by) ? `role "${by}" works on "${item.id}"` : undefined;
}

/** The profiles of these refs. */
function versions(
  profiles: readonly Profile[],
  refs: readonly ProfileRef[],
  path: string,
): Checked<Profile[]> {
  const out: Rejection[] = [];
  const offered: Profile[] = [];
  for (const ref of refs) {
    const of = profiles.filter((p) => `${p.id}@${p.version}` === ref);
    if (of.length === 1) offered.push(of[0]!);
    else
      out.push(
        rejection(
          "unknown-key",
          path,
          `profile ${quoted(String(ref))} is ${of.length ? "there more than once" : "not there"}`,
        ),
      );
  }
  return out.length ? refuse(out) : accept(offered);
}

/** The level that is known when the plan is made; for the reader, the gate finds its own. */
function found(state: WorkflowState<string>, item: WorkItem): PlanRecord["found"] {
  const gate = { id: "plan", requires: [], evidence: [], onFail: { action: "block" as const } };
  const { level, why, assessment } = riskEscalation(state, item, gate, { gates: ["plan"] })!.reason;
  return {
    level: level as RiskLevel,
    assessment: why === "assessed" ? (assessment ?? null) : null,
  };
}
