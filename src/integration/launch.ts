// ADLC C3 (ex-workflow #62, docs/adlc/specs/C3-spec.md section 6, `planLaunch`): from one loaded state
// to the attempts that may start. `next()` stays the only planner; an attempt is `issued` with its
// reservation, and only its launch, with the start grant consumed in the same write, lets it run.
import type { ContractId, Timestamp } from "../common/adlc/types.ts";
import { next, synthesizeBrief } from "../core/brief.ts";
import { isOpen } from "../core/items/dependents.ts";
import { runOf } from "../core/items/requeue.ts";
import { atWork } from "../core/items/running.ts";
import type { PlanReason, Skipped } from "../core/planner.ts";
import type { Brief, Methodology, WorkflowState } from "../core/types.ts";
import { authorizationsOf, type AuthorizationSetup } from "../interface/authorization-current.ts";
import { consumeAuthorization } from "../interface/authorization.ts";
import { recordDispatch } from "../interface/evidence-state.ts";
import {
  actorProblem,
  heldTokens,
  hostProblems,
  reservationFor,
  withHeldTokens,
} from "./admission.ts";
import { issueRecordedAttempt, launchAttempt, noteRefused } from "./attempts.ts";
import { blockerProblems, openBlockers } from "./blocked.ts";
import { settleLeft } from "./charge.ts";
import { currentOf, envelopeOf, setupOf, workersOfItem } from "./current.ts";
import { askGrant, closeStale } from "./grants.ts";
import { guardProblems, passProblems, startProblems } from "./guard.ts";
import { trustStart } from "./ingest.ts";
import { ATTEMPT_MS } from "./limits.ts";
import type { IntegratedOptions } from "./options.ts";
import type { CapabilityFacts, DigestPort, IdPort, StartOrder } from "./ports.ts";
import { settleAnswers } from "./questions.ts";
import { capProblem } from "./role-caps.ts";
import {
  instantAfter,
  readRecord,
  refused,
  writeRecord,
  type Attempt,
  type Decision,
  type Hold,
  type IntegratedRecord,
  type Refusal,
} from "./record.ts";
import { endUnstarted, rejectionOf } from "./unstarted.ts";

export interface PlanInput<N extends string> {
  options: IntegratedOptions<N>;
  facts: CapabilityFacts;
  holder: ContractId;
  /** how many new attempts may be made */
  places: number;
  /** how many starts the host takes now; a queued attempt has its place and needs only this */
  capacity: number;
  now: Timestamp;
  newId: IdPort["next"];
  sha256: DigestPort["sha256"];
}
export interface LaunchPlan {
  orders: StartOrder[];
  holds: Hold[];
  asked: Array<{ item: string; attemptId: ContractId; grantId: ContractId; pending: string }>;
  denied: Array<{ item: string; attemptId: ContractId; refusals: Refusal[] }>;
  /** items that were not dispatched, or whose queued attempt was left as it is, and why; and each item
   * that an open blocker holds */
  refused: Array<{ item: string; refusals: Refusal[] }>;
  skipped: Skipped[];
  reason?: PlanReason;
}

interface Context<N extends string> {
  input: PlanInput<N>;
  forItem: ReturnType<typeof watchCallbacks>["forItem"];
  setup: AuthorizationSetup<N>;
  /** of a run that needs a grant; undefined when the host cannot give one */
  lane: Attempt["lane"] | undefined;
}
type Asked = LaunchPlan["asked"][number];
type Step<N extends string> =
  | { kind: "launched"; state: WorkflowState<N>; order: StartOrder; hold: Hold }
  | { kind: "asked"; state: WorkflowState<N>; asked: Asked }
  | { kind: "denied"; state: WorkflowState<N>; refusals: Refusal[] }
  | { kind: "refused"; refusals: Refusal[] }
  | { kind: "waits" };

/**
 * The options with an eye on the callbacks of the operator: one that throws is about one item. What
 * the engine or the runtime throws goes on to the caller, also when `forItem` does the work.
 */
export function watchCallbacks<N extends string>(given: IntegratedOptions<N>) {
  let thrown: { error: unknown } | undefined;
  const watch = <A extends unknown[], R>(call: (...args: A) => R): ((...args: A) => R) =>
    typeof call === "function"
      ? (...args) => {
          try {
            return call(...args);
          } catch (error) {
            thrown ??= { error };
            throw error;
          }
        }
      : call;
  const { actorFor, modelFor, startGrant, facts, kindsFor } = given;
  const options: IntegratedOptions<N> = {
    ...given,
    actorFor: watch(actorFor),
    modelFor: watch(modelFor),
    startGrant: watch(startGrant),
    facts: watch(facts),
    ...(kindsFor ? { kindsFor: watch(kindsFor) } : {}),
  };
  /** `otherwise`: with the message, when a callback threw, also when C5 caught it */
  function forItem<T>(work: () => T, otherwise: (message: string) => T): T {
    thrown = undefined;
    try {
      const done = work();
      if (!thrown) return done;
    } catch (error) {
      if (!thrown) throw error;
    }
    const { error } = thrown as { error: unknown };
    return otherwise(error instanceof Error ? error.message : String(error));
  }
  return { options, forItem };
}

const LEASE_MS = 120_000;
const SKEW_MS = 30_000;

const no = (refusals: Refusal[]) => ({ kind: "refused" as const, refusals });
const threw = (message: string) => no(refused("engine-refused", "", message).refusals);
const lastOf = (state: WorkflowState<string>) => state.events.at(-1)?.seq ?? 0;
/** A count that is no number from 1 is none. */
const whole = (n: number) => (n >= 1 ? Math.floor(n) : 0);

/** The lane of a run that needs a grant; undefined when the host does not enforce and nobody said it may. */
function laneOf(
  facts: CapabilityFacts,
  options: { advisory?: boolean },
): Attempt["lane"] | undefined {
  if (facts.grants === "enforced") return "enforced";
  return options.advisory === true ? "advisory" : undefined;
}

function recordOf(state: WorkflowState<string>): IntegratedRecord {
  const read = readRecord(state);
  // the plan began with a valid record, so this is a mistake of the runtime: nothing may be saved
  if (!read.ok || !read.value) throw new TypeError("planLaunch: its own record is not valid");
  return read.value;
}

/** The lease and `running`, and the order for the host. Its dispatch is in the evidence book already. */
function launch<N extends string>(
  state: WorkflowState<N>,
  { input, setup }: Context<N>,
  attemptId: ContractId,
): Step<N> {
  const { options, facts, holder, now } = input;
  const { attemptMs = ATTEMPT_MS, leaseMs = LEASE_MS, skewMs = SKEW_MS } = options;
  const { tableId } = facts;
  const launched = launchAttempt(recordOf(state), {
    attemptId,
    holder,
    tableId,
    now,
    times: { leaseMs, skewMs },
    attemptMs,
  });
  if (!launched.ok) return no(launched.refusals);
  const attempt = launched.value.attempts[attemptId]!;
  const { model, lane } = attempt;
  const s = writeRecord(state, launched.value);
  const envelope = envelopeOf(s, setup, attempt);
  const fence = attempt.lease!.token;
  return {
    kind: "launched",
    state: s,
    order: { envelope, key: envelope.reservation.key, fence, model, lane, tableId },
    hold: { attemptId, holder, token: fence },
  };
}

/** Asks for the start grant and stores its id with the attempt. */
function askStart<N extends string>(
  state: WorkflowState<N>,
  { input, setup }: Context<N>,
  attempt: Attempt,
  need: { action: string; resource: string },
): Step<N> {
  const { action, resource } = need;
  const got = askGrant(state, setup, attempt, { action, resource, by: "system" }, input);
  if (!got.ok) return no(got.refusals);
  const { grantId, pending } = got.value;
  const { attemptId, itemId } = attempt.ref;
  const record = recordOf(got.value.state);
  const attempts = { ...record.attempts, [attemptId]: { ...attempt, startGrant: grantId } };
  return {
    kind: "asked",
    state: writeRecord(got.value.state, { ...record, attempts }),
    asked: { item: itemId, attemptId, grantId, pending },
  };
}

/** Ends a queued attempt whose start is refused; its item is in the queue again. */
function deny<N extends string>(
  state: WorkflowState<N>,
  { input }: Context<N>,
  attempt: Attempt,
  refusals: Refusal[],
): Step<N> {
  const { attemptId } = attempt.ref;
  const codes = refusals.map((r) => r.code);
  // after a rejection nobody tried to use the grant
  const noted = rejectionOf(state, attempt)
    ? state
    : noteRefused(state, attemptId, { type: "authorization.denied", codes }, input.now);
  const why = `was not allowed to start: ${refusals.map((r) => r.message).join("; ")}`;
  const ended = endUnstarted(
    noted,
    attemptId,
    undefined,
    { outcome: "denied", why, ask: false },
    input.now,
  );
  if (!ended.answer.ok) return no(ended.answer.refusals);
  return { kind: "denied", state: ended.state!, refusals };
}

/** One queued attempt: launched with a grant that is current in this state, or left, or ended. */
function advance<N extends string>(
  state: WorkflowState<N>,
  context: Context<N>,
  attemptId: ContractId,
  room: boolean,
): Step<N> {
  const { input, setup, lane } = context;
  const record = recordOf(state);
  const attempt = record.attempts[attemptId]!;
  const { ref, actor, inputDigest, profileRevision } = attempt;
  // `next()` of an older release, or of another hand, may have started its item
  const blocked = [
    ...blockerProblems(state.items[ref.itemId]!),
    ...startProblems(state, input.options, ref.itemId),
  ];
  if (blocked.length) return deny(state, context, attempt, blocked);
  const book = authorizationsOf(state, ref.itemId);
  const grant = book.ok ? book.value.find((r) => r.grantId === attempt.startGrant) : undefined;
  if (grant?.status === "requested") {
    if (state.pending.some((p) => p.id === grant.pendingId)) return { kind: "waits" };
    // closed past `issueAuthorization`, which gives no grant (C5 D17); a rejection is one all the same
    if (!rejectionOf(state, attempt))
      return room ? askStart(state, context, attempt, grant) : { kind: "waits" };
  }
  // approved by a clock that is ahead of this one: it is good in a moment, and a person gave it
  if (grant?.status === "issued" && Date.parse(input.now) < Date.parse(grant.issuedAt!))
    return { kind: "waits" };
  // a lane is for good: the order may not promise what the host does not do any more
  if (lane !== "enforced" && attempt.lane !== lane)
    return deny(state, context, attempt, [
      {
        code: "unsupported-host",
        path: "/facts/grants",
        message: "the host does not enforce grants",
      },
    ]);
  const current = currentOf(state, setup, attempt, input.now, input.sha256);
  if (!current.ok) return deny(state, context, attempt, current.rejections);
  const item = state.items[ref.itemId]!;
  const need = input.options.startGrant(synthesizeBrief(state, setup.methodology, item));
  const used = consumeAuthorization(
    state,
    setup,
    {
      grantId: attempt.startGrant ?? "",
      // the digests of the dispatch: an approval for another text does not start this attempt
      request: {
        action: need?.action ?? "",
        resource: need?.resource ?? "",
        actor,
        attempt: ref,
        inputDigest,
        profileRevision,
      },
      purpose: "start",
      workers: workersOfItem(record, ref.itemId),
    },
    current.value,
  );
  if (!used.ok) return deny(state, context, attempt, used.rejections);
  return room ? launch(used.value.state, context, attemptId) : { kind: "waits" };
}

/** The new attempt of an item that `next()` has just started: launched, or queued with its question. */
function dispatch<N extends string>(
  state: WorkflowState<N>,
  context: Context<N>,
  brief: Brief,
  workflowRevision: string,
): Step<N> {
  const { input, setup, lane } = context;
  const { options, now, newId, sha256 } = input;
  const item = state.items[brief.item.id]!;
  const unplanned = startProblems(state, options, item.id);
  if (unplanned.length) return no(unplanned);
  const need = options.startGrant(brief);
  if (need && !lane)
    return no(
      refused(
        "unsupported-host",
        "/facts/grants",
        "its start needs a grant, and the host does not enforce grants",
      ).refusals,
    );
  const read = readRecord(state);
  // the first attempt of all brings the run id of the host with it
  if (!read.ok) return no(read.refusals);
  const record = read.value!;
  const actor = options.actorFor(item, brief.role);
  const conflict = actorProblem(state, record, item.id, { actor, role: brief.role.id });
  if (conflict.length) return no(conflict);
  const ref = {
    runId: record.runId,
    dispatchId: newId("dispatch"),
    itemId: item.id,
    attemptId: newId("attempt"),
  };
  const draft: Attempt = {
    ref,
    purpose: "work",
    role: brief.role.id,
    actor,
    model: options.modelFor(item, brief.role),
    state: "issued",
    at: now,
    inputDigest: "",
    profileRevision: "",
    workflowRevision,
    run: runOf(item),
    lane: lane ?? "advisory",
  };
  const current = currentOf(state, setup, draft, now, sha256);
  if (!current.ok) return no(current.rejections);
  const attempt: Attempt = {
    ...draft,
    inputDigest: current.value.brief.digest,
    profileRevision: current.value.profile.digest,
  };
  const { attemptMs = ATTEMPT_MS } = options;
  const reservation = reservationFor(state, setup.methodology, item.id, ref, attemptMs);
  const issued = issueRecordedAttempt(record, attempt, reservation);
  if (!issued.ok) return no(issued.refusals);
  // in the write of `next()`, also when the start waits: a run without its worker leaves the item
  // without an independent reviewer for good, and an attempt that never started harms nobody
  const kinds = options.kindsFor?.(item, brief.role);
  const dispatched = recordDispatch(
    writeRecord(state, issued.value),
    { attempt: ref, worker: { actor, role: brief.role.id }, ...(kinds ? { kinds } : {}) },
    now,
  );
  if (!dispatched.ok) return no(dispatched.rejections);
  const s = dispatched.value;
  return need ? askStart(s, context, attempt, need) : launch(s, context, ref.attemptId);
}

/**
 * The state as `next()` sees it. In `drive` a question without an item stops the whole job; one about
 * a grant is about one attempt only, whose item is in progress already.
 */
function withoutGrantQuestions<N extends string>(state: WorkflowState<N>): WorkflowState<N> {
  const book = authorizationsOf(state);
  const asked = new Map<string, string>();
  if (book.ok)
    for (const r of book.value) if (r.status === "requested") asked.set(r.pendingId, r.grantId);
  const isAsked = (p: WorkflowState<N>["pending"][number]) => {
    const grantId = asked.get(p.id);
    if (grantId === undefined || p.kind !== "decision") return false;
    // an entry that asks something else is not it, whatever its id
    return p.item === undefined && p.gate === undefined && p.question.endsWith(` Grant ${grantId}`);
  };
  return { ...state, pending: state.pending.filter((p) => !isAsked(p)) };
}

/** `next()`, and an attempt for each item it starts. An item that is refused is planned without. */
function dispatchNew<N extends string>(
  state: WorkflowState<N>,
  context: Context<N>,
  max: number,
): {
  state: WorkflowState<N>;
  steps: Array<[string, Step<N>]>;
  skipped: Skipped[];
  reason?: PlanReason;
} {
  const { input, setup } = context;
  const read = readRecord(state);
  const stored = read.ok ? read.value : undefined;
  const held = withHeldTokens(setup.methodology, heldTokens(stored));
  const out = new Map<string, Refusal[]>();
  // the planner does not see the checks that are under way, and each takes a place of its role
  const full = new Map<string, Skipped>();
  const planner: Methodology<unknown, N> = {
    ...held,
    candidates: (s) =>
      held
        .candidates(s)
        .filter((i) => !out.has(i.id) && !full.has(i.id) && !openBlockers(i).length),
  };
  const workflowRevision = `seq:${lastOf(state)}`;
  for (;;) {
    // nothing of a try that met a refusal is kept: its item was never dispatched
    const planned = next(withoutGrantQuestions(state), planner, { max, now: input.now });
    const { briefs } = planned;
    const taken = briefs.some(({ item, role }, n) => {
      const later = briefs.slice(n).map((b) => b.item.id);
      const detail = capProblem(planned.state, stored, role, later);
      if (detail) full.set(item.id, { id: item.id, reason: "resource-cap", detail });
      return detail !== undefined;
    });
    if (taken) continue;
    const skipped = [...planned.skipped, ...full.values()];
    const reason = full.size ? "wip-full" : planned.reason;
    const rest = { skipped, ...(reason ? { reason } : {}) };
    const notes = [...out].map(([id, refusals]): [string, Step<N>] => [id, no(refusals)]);
    // a plan that starts nothing is not written: the loop asks often
    if (!briefs.length) return { state, steps: notes, ...rest };
    let s = writeRecord(
      { ...planned.state, pending: state.pending },
      stored ?? { v: 1, runId: input.newId("run"), fence: 0, attempts: {}, ledger: { lines: {} } },
    );
    const steps: Array<[string, Step<N>]> = [];
    for (const brief of briefs) {
      const from = s;
      const step = context.forItem(() => dispatch(from, context, brief, workflowRevision), threw);
      if (step.kind === "refused") {
        out.set(brief.item.id, step.refusals);
        break;
      }
      if (step.kind !== "waits") s = step.state;
      steps.push([brief.item.id, step]);
    }
    if (steps.length === briefs.length) return { state: s, steps: [...notes, ...steps], ...rest };
  }
}

const since = (a: Attempt) => Number(a.workflowRevision.slice("seq:".length));
/** The queued attempts of all items, oldest first. */
function queuedIn(state: WorkflowState<string>): Attempt[] {
  const read = readRecord(state);
  const all = read.ok && read.value ? Object.values(read.value.attempts) : [];
  // no Array#toSorted: the tests run on Node 18
  // oxlint-disable-next-line unicorn/no-array-sort
  return all.filter((a) => a.state === "issued").sort((a, b) => since(a) - since(b));
}

/**
 * What may start now. The orders may go to the host only after the state is saved. A refusal of the
 * whole plan writes nothing; one that is about an item names it and the others go on.
 */
export function planLaunch<N extends string>(
  state: WorkflowState<N>,
  input: PlanInput<N>,
): Decision<LaunchPlan, N> {
  const { options, facts, now } = input;
  if (instantAfter(now, 0) === undefined)
    return { answer: refused("invalid-shape", "/now", "the clock gave no UTC instant") };
  const early = [...guardProblems(state, options), ...hostProblems(facts, options)];
  if (early.length) return { answer: { ok: false, refusals: early } };
  const passes = passProblems(state, options, trustStart(state, options, input.sha256));
  if (passes.length) return { answer: { ok: false, refusals: passes } };
  const read = readRecord(state);
  if (!read.ok) return { answer: read };
  const grants = authorizationsOf(state);
  if (!grants.ok) return { answer: { ok: false, refusals: grants.rejections } };

  const calls = watchCallbacks(options);
  const setup = setupOf(calls.options, now);
  const context: Context<N> = {
    input: { ...input, options: calls.options },
    forItem: calls.forItem,
    setup,
    lane: laneOf(facts, options),
  };
  const plan: LaunchPlan = {
    orders: [],
    holds: [],
    asked: [],
    denied: [],
    refused: [],
    skipped: [],
  };
  const note = (item: string, step: Step<N>, attemptId: ContractId = "") => {
    if (step.kind === "launched") {
      plan.orders.push(step.order);
      plan.holds.push(step.hold);
    } else if (step.kind === "asked") plan.asked.push(step.asked);
    else if (step.kind === "denied") plan.denied.push({ item, attemptId, refusals: step.refusals });
    else if (step.kind === "refused") plan.refused.push({ item, refusals: step.refusals });
  };

  let s = settleLeft(settleAnswers(state, now), now);
  const open = grants.value.filter((r) => r.status === "requested" || r.status === "issued");
  for (const itemId of new Set(open.map((r) => r.attempt.itemId)))
    s = closeStale(s, setup, itemId, input);
  let room = whole(input.capacity);
  for (const { ref } of queuedIn(s)) {
    const from = s;
    // an approved one is left as it is: the callback may work the next time
    const step = calls.forItem(() => advance(from, context, ref.attemptId, room > 0), threw);
    note(ref.itemId, step, ref.attemptId);
    if (step.kind === "refused" || step.kind === "waits") continue;
    s = step.state;
    if (step.kind === "launched") room--;
  }
  const max = Math.min(whole(input.places), room);
  if (max > 0) {
    const fresh = dispatchNew(s, context, max);
    s = fresh.state;
    for (const [item, step] of fresh.steps) note(item, step);
    plan.skipped = fresh.skipped;
    if (fresh.reason) plan.reason = fresh.reason;
  }
  for (const item of Object.values(s.items)) {
    const blocked = isOpen(item) && !atWork(item) ? blockerProblems(item) : [];
    if (blocked.length) plan.refused.push({ item: item.id, refusals: blocked });
  }
  return { ...(s === state ? {} : { state: s }), answer: { ok: true, value: plan } };
}
