// ADLC C3 (ex-workflow #62, docs/adlc/specs/C3-spec.md section 5): what `complete()` does not book. The
// line of a run whose item left, or of a verify attempt; usage that arrives late; a run that never was.
import { accountingKey, type LedgerLine } from "../common/adlc/ledger.ts";
import type { ContractId, Digest, Timestamp, Usage } from "../common/adlc/types.ts";
import { usageToAccounting } from "../common/adlc/usage.ts";
import { runOf } from "../core/items/requeue.ts";
import { atWork } from "../core/items/running.ts";
import { endUnknownRun, hasUnrecordedRun } from "../core/items/unknown-run.ts";
import { rolesWith } from "../core/roles/lookup.ts";
import { appendEvent } from "../core/state.ts";
import type { Accounting, Iteration, Methodology, WorkflowState } from "../core/types.ts";
import { correctAccounting } from "../interface/accounting.ts";
import { readExt } from "../interface/ext.ts";
import type { DriveRun } from "../methodologies/drive/usage-runs.ts";
import { endAttempt } from "./attempts.ts";
import { errorCode } from "./error-code.ts";
import { nextSeal } from "./fence.ts";
import { askPerson } from "./questions.ts";
import {
  instantAfter,
  readRecord,
  refused,
  writeRecord,
  type Attempt,
  type Decision,
  type IntegratedRecord,
} from "./record.ts";
import { withEffects } from "./report-check.ts";

type Known = Exclude<Usage, { kind: "unknown" }>;
type Figures = Pick<Accounting, "tokensIn" | "tokensOut" | "durationMs" | "model">;

const isDrive = (state: WorkflowState<string>) => state.methodology === "drive";
const total = (a: { tokensIn: number; tokensOut: number }) => a.tokensIn + a.tokensOut;
const linesOf = (state: WorkflowState<string>, itemId: string) =>
  state.accounting.flatMap((a, i) => (a.item === itemId ? [i] : []));

/** The accounting line of a run. Unknown usage is the whole reservation, visibly not measured (D3). */
export function lineFor(
  attempt: Attempt,
  usage: Usage,
  reserved: number,
  times: { startedAt: Timestamp; endedAt: Timestamp },
  drive: boolean,
): Accounting {
  const { startedAt, endedAt } = times;
  const line = usageToAccounting(
    { ...attempt.ref, role: attempt.role, actor: attempt.actor },
    usage,
    startedAt,
    endedAt,
  );
  // the engine takes 0 tokens only with the mark; the book of `drive` has no such run
  if (line && total(line) === 0 && !drive) return { ...line, estimate: true };
  if (line && total(line) > 0) return line;
  return {
    item: attempt.ref.itemId,
    role: attempt.role,
    model: usage.model || attempt.model,
    tokensIn: reserved,
    tokensOut: 0,
    durationMs: Math.max(0, Date.parse(endedAt) - Date.parse(startedAt)),
    startedAt,
    endedAt,
    estimate: true,
  };
}

/** The iteration that carried the item at that time: the rule of `correctAccounting`. */
function carrierOf(state: WorkflowState<string>, itemId: string, at: string) {
  const item = state.items[itemId]!;
  return state.iterations
    .filter(
      (it) =>
        (it.committed.includes(itemId) || item.iteration === it.id) &&
        it.startedAt <= at &&
        (it.endedAt === undefined || at <= it.endedAt),
    )
    .at(-1);
}

function spend<N extends string>(
  state: WorkflowState<N>,
  owner: Iteration | undefined,
  tokens: number,
  wallclockMs: number,
  turns: number,
): WorkflowState<N> {
  const iterations = state.iterations.map((it) => {
    if (it !== owner) return it;
    const spent = {
      tokens: Math.max(0, it.spent.tokens + tokens),
      turns: it.spent.turns + turns,
      wallclockMs: Math.max(0, it.spent.wallclockMs + wallclockMs),
    };
    return { ...it, spent };
  });
  return { ...state, iterations };
}

/** The stored attempt with its record; throws without one: a charge must not get lost silently. */
function storedAttempt(state: WorkflowState<string>, attemptId: ContractId) {
  const read = readRecord(state);
  const record = read.ok ? read.value : undefined;
  if (!record || !Object.hasOwn(record.attempts, attemptId))
    throw new TypeError(`no valid record of attempt "${attemptId}"`);
  return { record, attempt: record.attempts[attemptId]! };
}

const withAttempt = (record: IntegratedRecord, attempt: Attempt): IntegratedRecord => ({
  ...record,
  attempts: { ...record.attempts, [attempt.ref.attemptId]: attempt },
});
const withLine = (record: IntegratedRecord, line: LedgerLine): IntegratedRecord => ({
  ...record,
  ledger: { lines: { ...record.ledger.lines, [line.key]: line } },
});

/**
 * Adds the line of an ended attempt that `complete()` cannot book, and charges the iteration that
 * carried its item then. An attempt gets one line, ever.
 */
export function chargeBeside<N extends string>(
  state: WorkflowState<N>,
  attemptId: ContractId,
  line: Accounting,
  turn: boolean,
): WorkflowState<N> {
  const { record, attempt } = storedAttempt(state, attemptId);
  if (attempt.line !== undefined) return state;
  const owner = carrierOf(state, line.item, line.endedAt);
  const charged = spend(state, owner, total(line), line.durationMs, turn ? 1 : 0);
  const next = { ...charged, accounting: [...state.accounting, line] };
  const n = linesOf(next, line.item).length;
  return writeRecord(next, withAttempt(record, { ...attempt, line: n }));
}

/** Rewrites a line that `correctAccounting` cannot: it refuses 0 tokens. The event is the same. */
function setToZero<N extends string>(
  state: WorkflowState<N>,
  itemId: string,
  line: number,
  figures: Pick<Figures, "durationMs" | "model">,
  now: Timestamp,
): WorkflowState<N> {
  const index = linesOf(state, itemId)[line - 1]!;
  const old = state.accounting[index]!;
  const pick = ({ tokensIn, tokensOut, durationMs, model }: Figures) => ({
    tokensIn,
    tokensOut,
    durationMs,
    model,
  });
  const before = pick(old);
  const after = pick({ tokensIn: 0, tokensOut: 0, ...figures });
  const delta = { tokens: -total(old), durationMs: after.durationMs - old.durationMs };
  const owner = carrierOf(state, itemId, old.endedAt);
  const s = spend(state, owner, delta.tokens, delta.durationMs, 0);
  return appendEvent(
    {
      ...s,
      accounting: s.accounting.map((a, i) =>
        i === index ? { ...a, ...after, estimate: true } : a,
      ),
    },
    "accounting.corrected",
    "system",
    { item: itemId, line, iteration: owner?.id ?? null, before, after, delta },
    now,
  );
}

/** The line that the runtime booked, while it is still the estimate; a person may have corrected it. */
function estimateOf(state: WorkflowState<string>, attempt: Attempt): number | undefined {
  const { line, ref } = attempt;
  if (line === undefined) return undefined;
  const index = linesOf(state, ref.itemId)[line - 1];
  return index !== undefined && state.accounting[index]!.estimate === true ? line : undefined;
}

const runsOf = (state: WorkflowState<string>, itemId: string): DriveRun[] =>
  (readExt<{ runs?: DriveRun[] }>(state, "drive")?.runs ?? []).filter((r) => r.item === itemId);

/** The ceremony `usage` of `drive` for the run of the attempt; the given state when it is not found. */
function correctInDrive<N extends string>(
  state: WorkflowState<N>,
  methodology: Methodology<unknown, N>,
  attempt: Attempt,
  usage: Known,
  now: Timestamp,
): WorkflowState<N> {
  const { itemId } = attempt.ref;
  const { tokensIn, tokensOut, durationMs } = usage;
  const runs = runsOf(state, itemId);
  const { startedAt } = exitOf(state, attempt);
  const own = runs.find((r) =>
    attempt.line === undefined ? r.startedAt === startedAt : r.line === attempt.line,
  );
  // an exit that is not settled yet gets the next id when the ceremony settles it
  const run = own?.id ?? `${itemId}#${runs.length + 1}`;
  const give = (model: string) =>
    methodology.ceremonies["usage"]!(state, {
      by: rolesWith(state, "facilitate")[0]?.id ?? "system",
      now,
      run,
      tokensIn,
      tokensOut,
      durationMs,
      model,
    }).state;
  let next: WorkflowState<N>;
  try {
    next = give(usage.model);
  } catch (error) {
    // a model the job does not allow: the run was real, so it is paid under the one it was asked to use
    if (errorCode(error) !== "accounting-invalid") throw error;
    next = give(attempt.model);
  }
  if (own) return next;
  // the next id can be the run of somebody else
  const line = runsOf(next, itemId).find((r) => r.id === run)?.line ?? 0;
  const index = linesOf(next, itemId)[line - 1];
  return index !== undefined && next.accounting[index]!.startedAt === startedAt ? next : state;
}

/**
 * The first late receipt with measured usage replaces the reservation that an `unknown` or `left`
 * attempt was charged: once, and never added. The given state when there is nothing to replace, or
 * the engine does not take the figures.
 */
export function chargeLate<N extends string>(
  state: WorkflowState<N>,
  methodology: Methodology<unknown, N>,
  attemptId: ContractId,
  usage: Usage,
  now: Timestamp,
): WorkflowState<N> {
  const { record, attempt } = storedAttempt(state, attemptId);
  const held = record.ledger.lines[accountingKey(attempt.ref)]!;
  if (attempt.outcome !== "unknown" && attempt.outcome !== "left") return state;
  // a released line has no usage: such a run never was
  if (usage.kind !== "actual" || held.usage?.kind !== "unknown" || attempt.sealed) return state;
  const drive = isDrive(state);
  if (drive && total(usage) === 0) return state;
  const { itemId } = attempt.ref;
  const { tokensIn, tokensOut, durationMs, model } = usage;
  const line = estimateOf(state, attempt);
  let s = state;
  try {
    if (drive && (line !== undefined || attempt.line === undefined)) {
      s = correctInDrive(state, methodology, attempt, usage, now);
      if (s === state) return state;
    } else if (line !== undefined && total(usage) === 0)
      s = setToZero(state, itemId, line, { durationMs, model }, now);
    else if (line !== undefined)
      s = correctAccounting(
        state,
        itemId,
        { tokensIn, tokensOut, durationMs, model },
        "system",
        now,
        line,
      );
  } catch (error) {
    if (errorCode(error) !== undefined) return state;
    throw error;
  }
  return writeRecord(s, withLine(record, { ...held, usage, charged: total(usage), at: now }));
}

/** How the run of the attempt left `in_progress`, and what the log says about its cost. */
function exitOf(
  state: WorkflowState<string>,
  attempt: Attempt,
): { startedAt?: string; at?: string; how?: "completed" | "released" } {
  const item = state.items[attempt.ref.itemId]!;
  const out: { startedAt?: string; at?: string; how?: "completed" | "released" } = {};
  let run = 0;
  for (const { from, to, at } of item.transitions) {
    if (atWork(to) && !atWork(from) && ++run === attempt.run) out.startedAt = at;
    if (run === attempt.run && atWork(from) && !atWork(to)) out.at = at;
  }
  const since = Number(attempt.workflowRevision.slice("seq:".length));
  let begun = false;
  for (const { seq, type, payload } of state.events) {
    const p = payload as { id?: unknown; from?: object; to?: object } | null;
    if (seq <= since || p?.id !== item.id) continue;
    if (type === "item.transition" && atWork(p.to) && !atWork(p.from)) {
      // what comes now is another run
      if (begun) break;
      begun = true;
    }
    if (type === "item.completed") out.how = "completed";
    if (type === "item.released") out.how = "released";
  }
  return out;
}

/** The receipt that told how the run of an attempt ended, and what it says of its effects. */
interface Seen {
  attemptId: ContractId;
  receipt: Digest;
  effects?: unknown;
}

const LEFT = "lost its item: another hand ended the run";

/**
 * Ends one attempt whose item left, charges what its run cost and asks a person; when another hand is
 * at work on the item by now, that waits for the end of its run (`askPerson`).
 */
function leave<N extends string>(
  given: WorkflowState<N>,
  attempt: Attempt,
  seen: Seen | undefined,
  now: Timestamp,
): WorkflowState<N> {
  const { attemptId, itemId } = attempt.ref;
  const { startedAt } = attempt;
  const item = given.items[itemId]!;
  const exit = exitOf(given, attempt);
  let state = given;
  let turn = exit.how === undefined;
  // a run that the engine would count later is counted now, by its own event, and so only once
  const same = runOf(item) === attempt.run && item.status !== "dropped";
  if (startedAt && turn && same && (isDrive(state) || hasUnrecordedRun(state, item))) {
    const ended = endUnknownRun(state, item, "system", `attempt ${attemptId} ${LEFT}`, now);
    state = ended.state;
    turn = !ended.exit.charged;
  }
  const { record } = storedAttempt(state, attemptId);
  const unknown: Usage = {
    kind: "unknown",
    reason: LEFT,
    provenance: { source: "agent", actor: attempt.actor },
  };
  const ended = endAttempt(record, attemptId, {
    state: startedAt ? "crashed" : "cancelled",
    outcome: "left",
    why: LEFT,
    usage: startedAt ? unknown : "none",
    ...(startedAt && seen ? { receipt: seen.receipt } : {}),
    now,
  });
  if (!ended.ok) throw new TypeError(`attempt "${attemptId}" cannot end: ${JSON.stringify(ended)}`);
  const over = withEffects(ended.value.attempts[attemptId]!, seen?.effects);
  state = writeRecord(state, withAttempt(ended.value, over));
  if (!startedAt) return state;
  // `drive` books by the exit; a run completed by hand has the line of that completion
  if (!isDrive(state) && exit.how !== "completed") {
    const { reserved } = ended.value.ledger.lines[accountingKey(attempt.ref)]!;
    const times = { startedAt, endedAt: exit.at ?? now };
    state = chargeBeside(state, attemptId, lineFor(attempt, unknown, reserved, times, false), turn);
  }
  return askPerson(state, attemptId, now);
}

/**
 * Ends every open work attempt whose item is no longer in its run: charged, `left`, and a person is
 * asked in the same write, or when the run of another hand has ended. One that was still queued is only released. `seen` names the receipt that
 * told how one of them ended. The given state when there is none, or the record cannot be read.
 */
export function settleLeft<N extends string>(
  state: WorkflowState<N>,
  now: Timestamp,
  seen?: Seen,
): WorkflowState<N> {
  const read = readRecord(state);
  if (!read.ok || !read.value || instantAfter(now, 0) === undefined) return state;
  let s = state;
  for (const attempt of Object.values(read.value.attempts)) {
    const item = state.items[attempt.ref.itemId]!;
    if (attempt.outcome || attempt.purpose !== "work") continue;
    if (atWork(item) && runOf(item) === attempt.run) continue;
    s = leave(s, attempt, seen?.attemptId === attempt.ref.attemptId ? seen : undefined, now);
  }
  return s;
}

/**
 * The host sealed an attempt after its end: it never ran, so its line goes to 0 tokens and the budget
 * gets them back. The turn stays counted. In `drive`, whose book takes no 0, the charge stays.
 */
export function recordSeal<N extends string>(
  state: WorkflowState<N>,
  attemptId: ContractId,
  fence: number,
  now: Timestamp,
): Decision<Attempt, N> {
  const read = readRecord(state);
  if (!read.ok) return { answer: read };
  const record = read.value;
  if (!record || !Object.hasOwn(record.attempts, attemptId))
    return {
      answer: refused("unknown-attempt", "/attemptId", "the record does not know this attempt"),
    };
  if (instantAfter(now, 0) === undefined)
    return { answer: refused("invalid-shape", "/now", "not a UTC instant") };
  const open = nextSeal(record, attemptId);
  if (!open.ok) return { answer: open };
  const attempt = record.attempts[attemptId]!;
  if (attempt.sealToken !== fence)
    return { answer: refused("stale-lease", "/fence", "another try to seal it came later") };
  const sealed: Attempt = { ...attempt, sealed: true };
  const next = withAttempt(record, sealed);
  const answer = { ok: true as const, value: sealed };
  if (isDrive(state)) return { state: writeRecord(state, next), answer };
  const line = estimateOf(state, attempt);
  const { model } = attempt;
  const s =
    line === undefined
      ? state
      : setToZero(state, attempt.ref.itemId, line, { durationMs: 0, model }, now);
  const { usage: _none, ...held } = record.ledger.lines[accountingKey(attempt.ref)]!;
  return {
    state: writeRecord(s, withLine(next, { ...held, status: "released", charged: 0, at: now })),
    answer,
  };
}
