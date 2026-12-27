// ADLC C3 (ex-workflow #62, docs/adlc/specs/C3-spec.md section 3, D4): the one question about a run
// that may have changed something outside, and what became of it. Only the word of a person lets the
// item run again.
import type { ContractId, Timestamp } from "../common/adlc/types.ts";
import { raisePending } from "../core/gates.ts";
import { raiseBlocker } from "../core/items/blockers.ts";
import { isOpen } from "../core/items/dependents.ts";
import { oneLine } from "../core/one-line.ts";
import type { WorkflowState } from "../core/types.ts";
import {
  instantAfter,
  readRecord,
  writeRecord,
  type Attempt,
  type IntegratedRecord,
} from "./record.ts";
import { openEffects } from "./report-check.ts";

const put = (record: IntegratedRecord, attempt: Attempt): IntegratedRecord => ({
  ...record,
  attempts: { ...record.attempts, [attempt.ref.attemptId]: attempt },
});

const MAX_QUOTE = 200;
/** As many effects are named in a question. */
const MAX_NAMED = 5;
/** Words of a run for a person: they cannot leave their quotes, start a line or hide a part of it. */
export function quote(text: string): string {
  const plain = oneLine(text)
    .replace(/[\p{Cc}\p{Cf}]/gu, "")
    .replace(/"/g, "'")
    .trim();
  // never ends in half a character
  return `"${plain.slice(0, MAX_QUOTE).replace(/[\uD800-\uDBFF]$/, "")}"`;
}

function questionOf(attempt: Attempt, title: string): string {
  const { ref, outcome, receipt } = attempt;
  const why = oneLine(attempt.why ?? "")
    .trim()
    .replace(/\.+$/, "");
  const unseen = outcome === "unknown" || (outcome === "left" && receipt === undefined);
  const warning = unseen
    ? " Nobody could confirm that it stopped: it may still be running, and approving can then put two runs at work."
    : "";
  const open = openEffects(attempt).map(quote);
  const more = open.length > MAX_NAMED ? ` and ${open.length - MAX_NAMED} more` : "";
  const effects = open.length
    ? `; nobody knows what became of ${open.slice(0, MAX_NAMED).join(", ")}${more}`
    : "";
  return (
    `Attempt ${ref.attemptId} of "${oneLine(title)}" (${ref.itemId}) ${why || `ended as ${outcome}`}. ` +
    `It may have changed things outside${effects}.${warning} Approve: plan it again. Reject: keep it stopped.`
  );
}

/** Raises the question and stores it in the record; the state does not hold that record yet. */
function ask<N extends string>(
  state: WorkflowState<N>,
  record: IntegratedRecord,
  attempt: Attempt,
  now: Timestamp,
): { state: WorkflowState<N>; record: IntegratedRecord } {
  const item = state.items[attempt.ref.itemId]!;
  const question = questionOf(attempt, item.title);
  const asked = raisePending(state, { kind: "decision", item: item.id, question }, now);
  const pending = asked.pending.at(-1)!.id;
  return { state: asked, record: put(record, { ...attempt, pending }) };
}

/**
 * Asks a person about an attempt that ended, and lets its item wait. A closed item has nothing to
 * plan again, and an attempt is asked about once: the state is then the given one (`settleAnswers`
 * asks again). Throws for an attempt that has not ended or that no valid record holds: a question
 * that got lost without a sound would let the item run again.
 */
export function askPerson<N extends string>(
  state: WorkflowState<N>,
  attemptId: ContractId,
  now: Timestamp,
): WorkflowState<N> {
  const read = readRecord(state);
  const record = read.ok ? read.value : undefined;
  const attempt =
    record && Object.hasOwn(record.attempts, attemptId) ? record.attempts[attemptId] : undefined;
  if (!record || !attempt?.outcome)
    throw new TypeError(`askPerson: no valid record of an ended attempt "${attemptId}"`);
  if (!isOpen(state.items[attempt.ref.itemId]!) || attempt.pending !== undefined) return state;
  const asked = ask(state, record, attempt, now);
  return writeRecord(asked.state, asked.record);
}

interface Word {
  decision: "approve" | "reject";
  by: string;
  note: string;
  at: Timestamp;
}
/** The decision about the entry, when a person took it: not a role of the state, and not the engine. */
function wordOn(state: WorkflowState<string>, pendingId: string, now: Timestamp): Word | undefined {
  for (let i = state.events.length - 1; i >= 0; i--) {
    const { type, by, at, payload } = state.events[i]!;
    const p = payload as { id?: unknown; decision?: unknown; note?: unknown } | null;
    if (type !== "pending.decided" || p?.id !== pendingId) continue;
    const { decision, note } = p;
    if (decision !== "approve" && decision !== "reject") return undefined;
    if (!by || by === "system" || Object.hasOwn(state.roles, by)) return undefined;
    return {
      decision,
      by,
      note: typeof note === "string" ? note.trim() : "",
      // `decide()` stores the time it was given, in any form
      at: instantAfter(at, 0) ?? now,
    };
  }
  return undefined;
}

/**
 * Before each plan: the answers of persons are stored, and a rejection blocks the item. A question
 * that is gone without one, or that a role answered, is asked again. An unreadable record changes
 * nothing here: the plan refuses it.
 */
export function settleAnswers<N extends string>(
  state: WorkflowState<N>,
  now: Timestamp,
): WorkflowState<N> {
  const read = readRecord(state);
  if (!read.ok || !read.value || instantAfter(now, 0) === undefined) return state;
  let s = state;
  let record = read.value;
  for (const attempt of Object.values(read.value.attempts)) {
    const { pending, answer, ref } = attempt;
    if (pending === undefined || answer || s.pending.some((p) => p.id === pending)) continue;
    if (!isOpen(s.items[ref.itemId]!)) continue;
    const word = wordOn(s, pending, now);
    if (!word) {
      ({ state: s, record } = ask(s, record, attempt, now));
      continue;
    }
    const { note, ...said } = word;
    if (word.decision === "reject") {
      const reason = note || `attempt ${ref.attemptId} was rejected without a reason`;
      s = raiseBlocker(s, ref.itemId, reason, word.by, "system", now);
    }
    record = put(record, { ...attempt, answer: said });
  }
  return record === read.value ? state : writeRecord(s, record);
}
