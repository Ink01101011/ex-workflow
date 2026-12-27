// ADLC C3 (ex-workflow #62, docs/adlc/specs/C3-spec.md section 7, "Verify again", and D16): a run that
// brings fresh evidence while its item waits at a gate. Only a person starts one; it moves no item.
import { readEvidenceBook, type ItemEvidence } from "../common/adlc/evidence-book.ts";
import type { ContractId } from "../common/adlc/types.ts";
import { synthesizeBrief } from "../core/brief.ts";
import { remaining } from "../core/budget.ts";
import { runOf } from "../core/items/requeue.ts";
import { atWork } from "../core/items/running.ts";
import { waitsSince } from "../core/items/waiting.ts";
import { stageOf } from "../core/items/stage.ts";
import { openIteration, resourceCapsFor } from "../core/planner.ts";
import { roleOf } from "../core/roles/lookup.ts";
import type { Iteration, Methodology, Role, WorkItem, WorkflowState } from "../core/types.ts";
import { independentIn } from "../interface/evidence-independence.ts";
import { EVIDENCE_KEY, recordDispatch } from "../interface/evidence-state.ts";
import { readExt } from "../interface/ext.ts";
import {
  actorProblem,
  heldTokens,
  hostProblems,
  reservationFor,
  withHeldTokens,
} from "./admission.ts";
import { personProblems } from "./answer.ts";
import { blockerProblems } from "./blocked.ts";
import { issueRecordedAttempt, launchAttempt } from "./attempts.ts";
import { currentOf, envelopeOf, setupOf } from "./current.ts";
import { guardOf, guardProblems, passProblems, startProblems } from "./guard.ts";
import { trustStart } from "./ingest.ts";
import { watchCallbacks, type PlanInput } from "./launch.ts";
import { giveUpLeases } from "./lease.ts";
import { boundPorts } from "./bounded.ts";
import { ATTEMPT_MS } from "./limits.ts";
import type { IntegratedOptions } from "./options.ts";
import type { CapabilityFacts, HostPorts, StartOrder } from "./ports.ts";
import {
  instantAfter,
  readRecord,
  refused,
  writeRecord,
  type Answer,
  type Attempt,
  type Decision,
  type IntegratedRecord,
  type Refusal,
} from "./record.ts";
import { updateState } from "./update.ts";

type Ask = { item: string; role: string; by: string };

const LEASE_MS = 120_000;
const SKEW_MS = 30_000;

const isOpen = (a: Attempt) => a.state === "issued" || a.state === "running";
const openIn = (record: IntegratedRecord | undefined): Attempt[] =>
  Object.values(record?.attempts ?? {}).filter(isOpen);
const refusal = (refusals: Refusal[]) => ({ answer: { ok: false as const, refusals } });

const noPlace = (message: string) => refused("unsupported-transition", "/item", message).refusals;
const over = (message: string) => refused("over-budget", "/item", message).refusals;

/** The open iteration that will carry the charge of the run; without one it would be free. */
function carrierOf(state: WorkflowState<string>, item: WorkItem): Iteration | undefined {
  const open = openIteration(state);
  return open && (item.iteration === open.id || open.committed.includes(item.id))
    ? open
    : undefined;
}

/** They have no iterations at all: a run of theirs is booked, and no budget carries it. */
const WITHOUT_ITERATIONS: readonly string[] = ["kanban"];

/** Why the item is not one that waits for an answer at a gate. */
function placeProblems(state: WorkflowState<string>, item: WorkItem): Refusal[] {
  if (state.methodology === "drive") return noPlace("a unit of drive has no stage gate");
  const asked = state.pending.some(
    (p) => p.kind === "gate" && p.item === item.id && waitsSince(state, item, p.id),
  );
  if (item.status !== "awaiting_human" || !asked)
    return noPlace(`"${item.id}" does not wait for an answer at a gate`);
  return carrierOf(state, item) || WITHOUT_ITERATIONS.includes(state.methodology)
    ? []
    : noPlace("no open iteration can carry its charge");
}

/** The limits of the planner, for one more run beside those that are under way. */
function budgetProblems<N extends string>(
  state: WorkflowState<N>,
  methodology: Methodology<unknown, N>,
  record: IntegratedRecord,
  iteration: Iteration,
  tokens: number,
): Refusal[] {
  if (iteration.closing) return over(`iteration "${iteration.id}" is closing`);
  const left = remaining(iteration.budget, iteration.spent);
  const { reservedTokens } = withHeldTokens(methodology, heldTokens(record)).plannerOptions(state);
  const free = left.tokens === undefined ? undefined : left.tokens - reservedTokens!;
  if (free !== undefined && !(free > 0 && tokens <= free))
    return over(`needs ${tokens} tokens, ${Math.max(0, free)} are left`);
  const checking = openIn(record).filter((a) => a.purpose === "verify").length;
  const underWay = Object.values(state.items).filter(atWork).length + checking;
  if (left.turns !== undefined && left.turns <= underWay) return over("no turn is left");
  return left.wallclockMs === 0 ? over("the wall-clock budget is spent") : [];
}

/**
 * The limits of the planner where no iteration has a budget: the places of the stage and those of the
 * role. The item keeps its place in the column; each check that is under way takes one of its role.
 */
function flowProblems<N extends string>(
  state: WorkflowState<N>,
  methodology: Methodology<unknown, N>,
  record: IntegratedRecord,
  item: WorkItem,
  role: Role,
): Refusal[] {
  const { wipCounts = ["in_progress"], wipLimitOf } = methodology.plannerOptions(state);
  const stage = stageOf(state, item.stage);
  const checks = openIn(record).filter((a) => a.purpose === "verify");
  const others = Object.values(state.items).filter((i) => i.id !== item.id);
  const taken = others.filter((i) => i.stage === stage.id && wipCounts.includes(i.status)).length;
  const limit = wipLimitOf ? wipLimitOf(stage, item) : stage.wipLimit;
  if (limit !== undefined && taken >= limit)
    return over(`stage "${stage.id}" is at its WIP limit of ${limit}`);
  const classOf = (id: string | undefined) => {
    const r = id === undefined ? undefined : roleOf(state, id);
    return r && (r.resourceClass ?? r.id);
  };
  const own = classOf(role.id)!;
  const busy = [...others.filter(atWork), ...checks].filter((x) => classOf(x.role) === own).length;
  const caps = resourceCapsFor(state);
  const cap = Object.hasOwn(caps, own) ? caps[own]! : undefined;
  return cap !== undefined && busy >= cap
    ? over(`resource class "${own}" is at its cap of ${cap}`)
    : [];
}

/** Whoever made what is to be checked can bring no independent word about it. */
function independenceProblems<N extends string>(
  state: WorkflowState<N>,
  record: IntegratedRecord,
  item: WorkItem,
  worker: { actor: string; role: string },
  options: IntegratedOptions<N>,
  kinds: string[] | undefined,
): Refusal[] {
  const unseen = actorProblem(state, record, item.id, worker);
  if (unseen.length) return unseen;
  const book = readEvidenceBook(readExt(state, EVIDENCE_KEY), state.events);
  if (!book.ok) return book.rejections;
  const { items } = book.value;
  const none: ItemEvidence = { subjects: [], dispatches: [], reports: [] };
  const entry = Object.hasOwn(items, item.id) ? items[item.id]! : none;
  // the list of the gate, or the two would disagree about who is an author
  const reviews = guardOf(options)?.reviewKinds(state, item.id);
  // the gate asks for each kind by itself: who was sent for one review may still have made what another judges
  const brings = reviews?.filter((k) => !Array.isArray(kinds) || kinds.includes(k)) ?? [];
  const asked = brings.length ? brings : [reviews];
  if (asked.every((kind) => independentIn(state, item, entry, kind)(worker))) return [];
  const message = `"${worker.actor}" (${worker.role}) is not independent of the work on "${item.id}"`;
  return refused("actor-conflict", "/actor", message).refusals;
}

/** A launched verify attempt with its order. The item stays where it is, with the role it has. */
export function planVerify<N extends string>(
  state: WorkflowState<N>,
  ask: Ask,
  input: PlanInput<N>,
): Decision<StartOrder, N> {
  const { options, forItem } = watchCallbacks(input.options);
  return forItem(
    () => decideVerify(state, ask, { ...input, options }),
    (message) => ({ answer: refused("engine-refused", "/item", message) }),
  );
}

function decideVerify<N extends string>(
  state: WorkflowState<N>,
  ask: Ask,
  input: PlanInput<N>,
): Decision<StartOrder, N> {
  const { options, facts, holder, now, newId, sha256 } = input;
  if (instantAfter(now, 0) === undefined)
    return { answer: refused("invalid-shape", "/now", "the clock gave no UTC instant") };
  const read = readRecord(state);
  if (!read.ok) return { answer: read };
  const item =
    typeof ask?.item === "string" && Object.hasOwn(state.items, ask.item)
      ? state.items[ask.item]
      : undefined;
  if (!item) return { answer: refused("unknown-key", "/item", "there is no such item") };
  const role = typeof ask.role === "string" ? roleOf(state, ask.role) : undefined;
  if (!role) return { answer: refused("unknown-key", "/role", "there is no such role") };
  const early = [
    ...personProblems(state, { by: ask.by }, item.id),
    ...guardProblems(state, options),
    ...hostProblems(facts, options),
    ...placeProblems(state, item),
    ...blockerProblems(item),
    ...startProblems(state, options, item.id),
    ...passProblems(state, options, trustStart(state, options, sha256)),
  ];
  if (early.length) return refusal(early);
  if (!(Math.min(input.places, input.capacity) >= 1))
    return { answer: refused("over-budget", "/places", "there is no free place for a run") };
  const record: IntegratedRecord = read.value ?? {
    v: 1,
    runId: newId("run"),
    fence: 0,
    attempts: {},
    ledger: { lines: {} },
  };
  const other = openIn(record).find((a) => a.ref.itemId === item.id);
  if (other) {
    const message = `attempt "${other.ref.attemptId}" of "${item.id}" has not ended`;
    return { answer: refused("unsupported-transition", "/item", message) };
  }

  const setup = setupOf(options, now);
  // the run is briefed for the role that verifies, never for the one that did the work
  const items = { ...state.items, [item.id]: { ...item, role: role.id } };
  const seen: WorkflowState<N> = { ...state, items };
  const actor = options.actorFor(item, role);
  const worker = { actor, role: role.id };
  const kinds = options.kindsFor?.(item, role);
  const dependent = independenceProblems(state, record, item, worker, options, kinds);
  if (dependent.length) return refusal(dependent);
  const ref = {
    runId: record.runId,
    dispatchId: newId("dispatch"),
    itemId: item.id,
    attemptId: newId("attempt"),
  };
  const draft: Attempt = {
    ref,
    purpose: "verify",
    ...worker,
    model: options.modelFor(item, role),
    state: "issued",
    at: now,
    inputDigest: "",
    profileRevision: "",
    workflowRevision: `seq:${state.events.at(-1)?.seq ?? 0}`,
    run: runOf(item),
    lane: facts.grants === "enforced" ? "enforced" : "advisory",
  };
  const current = currentOf(seen, setup, draft, now, sha256);
  if (!current.ok) return refusal(current.rejections);
  // #61 gives a grant only to an item in progress, and this one waits
  if (options.startGrant(synthesizeBrief(seen, setup.methodology, items[item.id]!)))
    return {
      answer: refused(
        "grant-denied",
        "/role",
        `a run as "${role.id}" needs a start grant, and a verify attempt cannot get one`,
      ),
    };
  const { attemptMs = ATTEMPT_MS, leaseMs = LEASE_MS, skewMs = SKEW_MS } = options;
  const reservation = reservationFor(state, setup.methodology, item.id, ref, attemptMs);
  const iteration = carrierOf(state, item);
  const tooMuch = iteration
    ? budgetProblems(state, setup.methodology, record, iteration, reservation.tokens)
    : flowProblems(state, setup.methodology, record, item, role);
  if (tooMuch.length) return refusal(tooMuch);

  const attempt = {
    ...draft,
    inputDigest: current.value.brief.digest,
    profileRevision: current.value.profile.digest,
  };
  const issued = issueRecordedAttempt(record, attempt, reservation);
  if (!issued.ok) return { answer: issued };
  const { attemptId } = ref;
  const { tableId } = facts;
  const times = { leaseMs, skewMs };
  const launch = { attemptId, holder, tableId, now, times, attemptMs };
  const launched = launchAttempt(issued.value, launch);
  if (!launched.ok) return { answer: launched };
  const sent = recordDispatch(
    writeRecord(state, launched.value),
    { attempt: ref, worker, ...(kinds ? { kinds } : {}) },
    now,
  );
  if (!sent.ok) return refusal(sent.rejections);
  const running = launched.value.attempts[attemptId]!;
  const envelope = envelopeOf({ ...sent.value, items }, setup, running);
  const { model, lane, lease } = running;
  const order = {
    envelope,
    key: envelope.reservation.key,
    fence: lease!.token,
    model,
    lane,
    tableId,
  };
  return { state: sent.value, answer: { ok: true, value: order } };
}

/**
 * Starts one verify attempt on the word of a person. Its lease is given up right after the start, so
 * the run loop takes it over; also when the save of the launch threw after it wrote, and no start went out.
 */
export async function verifyAgain<N extends string>(
  given: HostPorts<N>,
  options: IntegratedOptions<N>,
  ask: Ask,
): Promise<Answer<Attempt>> {
  // a host that hangs is one that cannot be reached
  const { ports } = boundPorts(given, (options.leaseMs ?? LEASE_MS) / 3);
  const { store, clock, ids, digest, runner } = ports;
  let facts: CapabilityFacts;
  try {
    facts = await ports.facts();
  } catch (error) {
    return refused("unsupported-host", "/facts", `the host gave no facts: ${String(error)}`);
  }
  // one that cannot tell takes nothing
  let capacity = 0;
  try {
    capacity = await runner.capacity();
  } catch {}
  const holder = ids.next("holder");
  let launched: Attempt | undefined;
  const planned = await updateState(store, (state) => {
    const read = readRecord(state);
    const decision = planVerify(state, ask, {
      options,
      facts,
      holder,
      places: (options.maxParallel ?? 1) - openIn(read.ok ? read.value : undefined).length,
      capacity,
      now: clock.now(),
      newId: (kind) => ids.next(kind),
      sha256: (text) => digest.sha256(text),
    });
    if (decision.state && decision.answer.ok)
      launched = attemptIn(decision.state, decision.answer.value.envelope.identity.attemptId);
    return decision;
  });
  if (planned.ok)
    try {
      await runner.start(planned.value);
    } catch {
      // recovery asks the host what became of it
    }
  try {
    const after = await updateState<Attempt | undefined, N>(store, (state) => {
      const read = readRecord(state);
      if (!read.ok || !read.value) return { answer: { ok: true, value: undefined } };
      const freed = giveUpLeases(read.value, holder);
      const mine = launched && freed.attempts[launched.ref.attemptId];
      const next = freed === read.value ? {} : { state: writeRecord(state, freed) };
      return { ...next, answer: { ok: true, value: mine } };
    });
    if (after.ok) launched = after.value ?? launched;
  } catch {
    // the lease then ends by the clock
  }
  return planned.ok ? { ok: true, value: launched! } : planned;
}

function attemptIn(state: WorkflowState<string>, attemptId: ContractId): Attempt | undefined {
  const read = readRecord(state);
  return read.ok ? read.value?.attempts[attemptId] : undefined;
}
