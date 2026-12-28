// ADLC C3 (ex-workflow #62, docs/adlc/specs/C3-spec.md section 6, "decideIngest" step 5): the one end of
// a run: the step of the item, its charge, the end of the attempt and the question, all in one state.
// The only caller of `complete()`; the methodology is always the wrapped one (D17).
import { accountingKey } from "../common/adlc/ledger.ts";
import type {
  AttemptResult,
  ContractId,
  Digest,
  ExecutionReport,
  TerminalAttemptState,
  Timestamp,
  Usage,
} from "../common/adlc/types.ts";
import { complete } from "../core/complete.ts";
import { runOf } from "../core/items/requeue.ts";
import { atWork } from "../core/items/running.ts";
import { oneLine } from "../core/one-line.ts";
import { stageOf } from "../core/items/stage.ts";
import type { Accounting, Handoff, Methodology, WorkflowState } from "../core/types.ts";
import { endAttempt } from "./attempts.ts";
import { chargeBeside, lineFor } from "./charge.ts";
import { errorCode, errorRule } from "./error-code.ts";
import { checkLease } from "./fence.ts";
import { askPerson, quote } from "./questions.ts";
import {
  readRecord,
  refused,
  writeRecord,
  type Answer,
  type Attempt,
  type AttemptOutcome,
  type Decision,
  type Hold,
  type IntegratedRecord,
} from "./record.ts";
import { openEffects, withEffects, type ReportReading } from "./report-check.ts";

export type RunEnd =
  | {
      kind: "report";
      reading: Exclude<ReportReading, { kind: "foreign" }>;
      /** digest of the receipt */
      receipt: Digest;
    }
  /** nobody knows whether or how it ended */
  | { kind: "unknown"; why: string };

/** What the end says before the engine is asked. */
interface Verdict {
  state: TerminalAttemptState;
  result?: AttemptResult;
  /** `accepted`: the handoff of the agent may be tried */
  outcome: AttemptOutcome;
  why: string;
  handoff?: Handoff;
  usage: Usage;
  times: { startedAt: Timestamp; endedAt: Timestamp };
}

/** The refusal of a report in which the worker verified its own work. */
const OWN_WORD = /^forged-attestation \/evidence\/\d+\/verifier\/actor$/;
/** The verdicts of an agent that says itself that the work is not finished. */
const UNFINISHED: readonly unknown[] = ["rework", "blocked", "escalate", "partial"];

/** Times of the host, kept within the time the runtime knows: the iteration is found by them. */
function timesOf(report: ExecutionReport, launched: Timestamp, now: Timestamp) {
  const within = (at: Timestamp, low: Timestamp) => (at < low ? low : at > now ? now : at);
  const startedAt = within(report.startedAt ?? launched, launched);
  return { startedAt, endedAt: within(report.endedAt ?? report.observedAt, startedAt) };
}

function judge(attempt: Attempt, end: RunEnd, now: Timestamp, drive: boolean): Verdict {
  const launched = attempt.startedAt!;
  const unknown = (reason: string, model?: string): Usage => ({
    kind: "unknown",
    reason,
    ...(model ? { model } : {}),
    // the runtime says so, no host attests it
    provenance: { source: "agent", actor: attempt.actor },
  });
  if (end.kind === "unknown")
    return {
      state: "crashed",
      outcome: "unknown",
      why: end.why,
      usage: unknown(end.why),
      times: { startedAt: launched, endedAt: now },
    };
  const { reading } = end;
  const { report } = reading;
  const state = report.state as TerminalAttemptState;
  const given = reading.kind === "accepted" ? report.usage : reading.usage;
  const none = given.kind !== "unknown" && given.tokensIn + given.tokensOut === 0;
  const common = {
    state,
    // the book of `drive` has no measured run of 0 tokens
    usage: drive && none ? unknown("0 tokens were measured", given.model) : given,
    times: timesOf(report, launched, now),
  };
  if (state !== "completed") {
    const how = { "timed-out": "ran out of time", cancelled: "was cancelled", crashed: "crashed" };
    const outcome = state === "cancelled" ? "cancelled" : "not-accepted";
    const more = report.error ? `; the run reported: ${quote(report.error.message)}` : "";
    return { ...common, outcome, why: how[state] + more };
  }
  const { handoff } = report;
  const result = report.result!;
  const no = (why: string): Verdict => ({ ...common, result, outcome: "not-accepted", why });
  if (reading.kind === "not-accepted") {
    const about = reading.refusals.map((r) => `${r.code} at ${r.path}`).join(", ");
    const own = reading.refusals.some((r) => OWN_WORD.test(`${r.code} ${r.path}`));
    const cause = own
      ? ` because it names its author as the verifier (a new run meets the same refusal while the setup is the same)`
      : "";
    return no(`ended as ${result}, and its evidence was refused${cause}: ${about}`);
  }
  // the question names them
  if (openEffects(attempt).length) return no("ended, but not every effect of it has a known end");
  if (attempt.purpose === "verify") return { ...common, result, outcome: "verified", why: "" };
  if (!handoff) return no(`ended as ${result} without a handoff`);
  if (result !== "succeeded" && !UNFINISHED.includes(handoff.verdict))
    return no(`ended as ${result}, and its handoff says ${handoff.verdict ?? "done"}`);
  return { ...common, result, outcome: "accepted", why: "", handoff };
}

/** The record and the attempt that the hold is about, when it may end as `purpose`. */
function heldRun(
  state: WorkflowState<string>,
  hold: Hold,
  purpose: Attempt["purpose"],
): Answer<{ record: IntegratedRecord; attempt: Attempt; reserved: number }> {
  const read = readRecord(state);
  if (!read.ok) return read;
  if (!read.value)
    return refused("unknown-attempt", "/attemptId", "the state has no integrated record");
  const record = read.value;
  const held = checkLease(record, hold);
  if (!held.ok) return held;
  const attempt = held.value;
  if (attempt.purpose !== purpose)
    return refused("unsupported-transition", "/attemptId", `this is a ${attempt.purpose} attempt`);
  const { reserved } = record.ledger.lines[accountingKey(attempt.ref)]!;
  return { ok: true, value: { record, attempt, reserved } };
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

interface Booked<N extends string> {
  state: WorkflowState<N>;
  outcome: AttemptOutcome;
  why: string;
  /** the guarded gate that refused the handoff */
  gate?: string;
}

/** The gate that refused a run which says its work is finished. Everything else is about the run (D4). */
function refusedAt(
  state: WorkflowState<string>,
  itemId: string,
  error: unknown,
  rules: readonly unknown[] | undefined,
): string | undefined {
  if (!rules || state.methodology === "drive") return undefined;
  if (errorCode(error) !== "gate-unmet" && !rules.includes(errorRule(error))) return undefined;
  return stageOf(state, state.items[itemId]!.stage).gate?.id;
}

/** `complete()` with the agent's handoff, or with one made here that claims nothing (D2). */
function book<N extends string>(
  state: WorkflowState<N>,
  methodology: Methodology<unknown, N>,
  attempt: Attempt,
  { handoff, outcome, why }: Verdict,
  line: Accounting,
  now: Timestamp,
  rules: readonly unknown[] | undefined,
): Answer<Booked<N>> {
  const { itemId } = attempt.ref;
  let reason = why;
  let gate: string | undefined;
  if (handoff) {
    if (handoff.item !== itemId)
      reason = `ended with a handoff of another item; the run reported: ${quote(handoff.item)}`;
    else
      try {
        const own = { ...handoff, run: attempt.run };
        const done = complete(state, methodology, own, line, now);
        return { ok: true, value: { state: done.state, outcome, why: "" } };
      } catch (error) {
        // whatever an agent wrote must not stop the runtime; the message can repeat it
        reason = `ended, and the engine refused its handoff: ${quote(messageOf(error))}`;
        gate = refusedAt(state, itemId, error, rules);
      }
  }
  // a person may have given the item another role meanwhile; the engine asks for that one
  const role = state.items[itemId]!.role ?? attempt.role;
  const partial = (model: string, more = "") =>
    complete(
      state,
      methodology,
      {
        item: itemId,
        role,
        run: attempt.run,
        verdict: "partial",
        // what the gate has to see when it is asked again
        produced: gate !== undefined ? handoff!.produced : [],
        notes: oneLine(`attempt ${attempt.ref.attemptId} ${reason}${more}`),
        do_not: [],
        open_questions: [],
      },
      { ...line, role, model },
      now,
    ).state;
  const booked = (s: WorkflowState<N>): Answer<Booked<N>> => ({
    ok: true,
    value: {
      state: s,
      outcome: handoff ? "not-accepted" : outcome,
      why: reason,
      ...(gate === undefined ? {} : { gate }),
    },
  });
  try {
    try {
      return booked(partial(line.model));
    } catch (error) {
      const model = errorCode(error) === "accounting-invalid";
      if (!model || line.model === attempt.model) throw error;
      return booked(partial(attempt.model, ` (it ran on model "${line.model}")`));
    }
  } catch (error) {
    if (errorCode(error) === undefined) throw error;
    return refused("engine-refused", "/handoff", messageOf(error));
  }
}

/** The record with the attempt that has just ended: what no receipt spoke of is unknown now. */
function withEnd(record: IntegratedRecord, id: ContractId): IntegratedRecord {
  const attempt = withEffects(record.attempts[id]!);
  return { ...record, attempts: { ...record.attempts, [id]: attempt } };
}

const ended = <N extends string>(state: WorkflowState<N>, id: ContractId): Decision<Attempt, N> => {
  const read = readRecord(state);
  if (!read.ok) return { answer: read };
  return { state, answer: { ok: true, value: read.value!.attempts[id]! } };
};

/** Ends a work attempt. Without `state` in the decision nothing may be written: its lease goes on. */
export function endRun<N extends string>(
  state: WorkflowState<N>,
  methodology: Methodology<unknown, N>,
  hold: Hold,
  end: RunEnd,
  now: Timestamp,
  /** the rules of the guard; without them no gate is guarded */
  rules?: readonly string[],
): Decision<Attempt, N> {
  const held = heldRun(state, hold, "work");
  if (!held.ok) return { answer: held };
  const { attempt, reserved } = held.value;
  const { itemId, attemptId } = attempt.ref;
  const item = state.items[itemId]!;
  if (!atWork(item) || runOf(item) !== attempt.run)
    return {
      answer: refused("unsupported-transition", "/item", `"${itemId}" left the run (settleLeft)`),
    };
  const drive = state.methodology === "drive";
  const verdict = judge(attempt, end, now, drive);
  const line = lineFor(attempt, verdict.usage, reserved, verdict.times, drive);
  const booked = book(state, methodology, attempt, verdict, line, now, rules);
  if (!booked.ok) return { answer: booked };
  const { state: after, outcome, why, gate } = booked.value;
  const next = endAttempt(held.value.record, attemptId, {
    hold,
    state: verdict.state,
    ...(verdict.result ? { result: verdict.result } : {}),
    outcome,
    ...(why ? { why } : {}),
    usage: verdict.usage,
    ...(end.kind === "report" ? { receipt: end.receipt } : {}),
    line: after.accounting.filter((a) => a.item === itemId).length,
    now,
  });
  if (!next.ok) return { answer: next };
  const stored = writeRecord(after, withEnd(next.value, attemptId));
  if (outcome === "accepted") return ended(stored, attemptId);
  const review = verdict.handoff?.verdict === "needs-review";
  return ended(
    askPerson(stored, attemptId, now, gate === undefined ? undefined : { gate, review }),
    attemptId,
  );
}

/** Ends a verify attempt: charged, and its item is not touched. Its gate is still open, so nobody is asked. */
export function endVerify<N extends string>(
  state: WorkflowState<N>,
  hold: Hold,
  end: RunEnd,
  now: Timestamp,
): Decision<Attempt, N> {
  const held = heldRun(state, hold, "verify");
  if (!held.ok) return { answer: held };
  const { record, attempt, reserved } = held.value;
  const { attemptId } = attempt.ref;
  const { outcome, why, usage, times, ...verdict } = judge(attempt, end, now, false);
  const next = endAttempt(record, attemptId, {
    hold,
    state: verdict.state,
    ...(verdict.result ? { result: verdict.result } : {}),
    outcome,
    ...(why ? { why } : {}),
    usage,
    ...(end.kind === "report" ? { receipt: end.receipt } : {}),
    now,
  });
  if (!next.ok) return { answer: next };
  const line = lineFor(attempt, usage, reserved, times, false);
  const over = writeRecord(state, withEnd(next.value, attemptId));
  return ended(chargeBeside(over, attemptId, line, true), attemptId);
}
