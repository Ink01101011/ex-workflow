// ADLC C3 (ex-workflow #62, docs/adlc/specs/C3-spec.md section 3, D4): the one question about a run
// that may have changed something outside, and what became of it. Only the word of a person lets the
// item run again, and this says who is one.
import { nameIssue } from "../common/adlc/authorization-policy.ts";
import { readEvidenceBook } from "../common/adlc/evidence-book.ts";
import type { ContractId, Timestamp } from "../common/adlc/types.ts";
import { raisePending } from "../core/gates.ts";
import { raiseBlocker } from "../core/items/blockers.ts";
import { isOpen } from "../core/items/dependents.ts";
import { moveItem } from "../core/items/move.ts";
import { atWork } from "../core/items/running.ts";
import { waits } from "../core/items/waiting.ts";
import { oneLine } from "../core/one-line.ts";
import type { WorkflowState } from "../core/types.ts";
import { EVIDENCE_KEY } from "../interface/evidence-state.ts";
import { readExt } from "../interface/ext.ts";
import { attemptsOf } from "./attempts.ts";
import {
  instantAfter,
  readRecord,
  refused,
  writeRecord,
  type Answer,
  type Attempt,
  type IntegratedRecord,
  type Refusal,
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

/** An answer to the question before this one that was not the word of a person. */
interface NoWord {
  by: string;
  why: string;
}
function questionOf(attempt: Attempt, title: string, noWord?: NoWord): string {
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
  const again = noWord
    ? ` The answer of ${quote(String(noWord.by))} did not count: ${oneLine(noWord.why)}.`
    : "";
  return (
    `Attempt ${ref.attemptId} of "${oneLine(title)}" (${ref.itemId}) ${why || `ended as ${outcome}`}. ` +
    `It may have changed things outside${effects}.${warning} Approve: plan it again. Reject: keep it stopped.${again}`
  );
}

/** Raises the question and stores it in the record; the state does not hold that record yet. */
function ask<N extends string>(
  state: WorkflowState<N>,
  record: IntegratedRecord,
  attempt: Attempt,
  now: Timestamp,
  noWord?: NoWord,
): { state: WorkflowState<N>; record: IntegratedRecord } {
  const item = state.items[attempt.ref.itemId]!;
  const question = questionOf(attempt, item.title, noWord);
  const asked = raisePending(state, { kind: "decision", item: item.id, question }, now);
  const pending = asked.pending.at(-1)!.id;
  return { state: asked, record: put(record, { ...attempt, pending }) };
}

/**
 * Asks a person about an attempt that ended, and lets its item wait. A closed item has nothing to
 * plan again, and an attempt is asked about once: the state is then the given one (`settleAnswers`
 * asks again). So it is while another hand is at work on the item: a question would stop that run, and
 * `settleAnswers` asks when it has ended. Throws for an attempt that has not ended or that no valid record holds: a question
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
  const item = state.items[attempt.ref.itemId]!;
  if (!isOpen(item) || atWork(item) || attempt.pending !== undefined) return state;
  const asked = ask(state, record, attempt, now);
  return writeRecord(asked.state, asked.record);
}

interface Word {
  decision: "approve" | "reject";
  by: string;
  note: string;
  at: Timestamp;
}
/** Everybody the state knows to have worked on the item, or on any item when none is named. */
function knownActors(state: WorkflowState<string>, itemId: string | undefined): Answer<string[]> {
  const read = readRecord(state);
  if (!read.ok) return read;
  const book = readEvidenceBook(readExt(state, EVIDENCE_KEY), state.events);
  if (!book.ok) return { ok: false, refusals: book.rejections };
  const isIts = (id: string) => itemId === undefined || id === itemId;
  const attempts = Object.values(read.value?.attempts ?? {}).filter((a) => isIts(a.ref.itemId));
  const entries = Object.entries(book.value.items).filter(([id]) => isIts(id));
  const sent = entries.flatMap(([, e]) => e.dispatches.map((d) => d.worker.actor));
  const delivered = entries.flatMap(([, e]) => e.subjects.map((s) => s.by.actor));
  return { ok: true, value: [...attempts.map((a) => a.actor), ...sent, ...delivered] };
}

/**
 * Why this is not the word of a person about the item; empty when it is. A role of the state, the
 * engine and whoever worked on the item are no such person, under either name.
 */
export function personProblems(
  state: WorkflowState<string>,
  who: { by: string; actor?: string },
  itemId: string | undefined,
): Refusal[] {
  const { by, actor } = who;
  const names: Array<[string, unknown]> = [["/by", by]];
  if (actor !== undefined) names.push(["/actor", actor]);
  for (const [path, name] of names) {
    if (typeof name !== "string" || name.trim() === "")
      return refused("invalid-shape", path, "nobody is named").refusals;
    const issue = nameIssue(name);
    if (issue) return refused("invalid-shape", path, `the name ${issue}`).refusals;
    if (name === "system" || Object.hasOwn(state.roles, name))
      return refused("actor-conflict", path, `"${name}" is not a person`).refusals;
  }
  const known = knownActors(state, itemId);
  if (!known.ok) return known.refusals;
  const worker = names.find(([, name]) => known.value.includes(name as string));
  if (!worker) return [];
  const about = itemId === undefined ? "on this job" : `on "${itemId}"`;
  return refused("actor-conflict", worker[0], `"${String(worker[1])}" worked ${about}`).refusals;
}

/**
 * The last decision about the entry, when there is one. It is a word when a person took it: whoever
 * `personProblems` refuses is none.
 */
function wordOn(
  state: WorkflowState<string>,
  pendingId: string,
  itemId: string,
  now: Timestamp,
): Word | NoWord | undefined {
  for (let i = state.events.length - 1; i >= 0; i--) {
    const { type, by, at, payload } = state.events[i]!;
    const p = payload as { id?: unknown; decision?: unknown; note?: unknown } | null;
    if (type !== "pending.decided" || p?.id !== pendingId) continue;
    const { decision, note } = p;
    if (decision !== "approve" && decision !== "reject")
      return { by, why: "it is neither approve nor reject" };
    const [problem] = personProblems(state, { by }, itemId);
    if (problem) return { by, why: problem.message };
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

/** A run that left while another hand was at work on its item: nobody has been asked about it yet. */
const isOwed = ({ outcome, startedAt, pending }: Attempt): boolean =>
  outcome === "left" && startedAt !== undefined && pending === undefined;

/**
 * Before each plan: the answers of persons are stored, and a rejection blocks the item. The question
 * about the last work attempt of an open item holds the item: one that went on by hand is put back to
 * it, and a question that is gone without the word of a person, or was not asked yet, is asked. While
 * another hand is at work on the item nothing of that happens: its run is not ours to stop. A rejection
 * and what has to be asked wait for its end, and an approval is stored. A word about a closed item or
 * an older attempt is stored and changes nothing else. An unreadable record changes nothing here: the
 * plan refuses it.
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
    if (answer || (pending === undefined && !isOwed(attempt))) continue;
    const item = s.items[ref.itemId]!;
    const last = attemptsOf(read.value, item.id)
      .filter((a) => a.purpose === "work")
      .at(-1);
    const decides = isOpen(item) && last === attempt;
    const holds = decides && !atWork(item);
    if (s.pending.some((p) => p.id === pending)) {
      if (holds && !waits(item.status))
        s = moveItem(s, item.id, { status: "awaiting_human" }, "system", now);
      continue;
    }
    const word = pending === undefined ? undefined : wordOn(s, pending, item.id, now);
    if (!word || "why" in word) {
      if (holds) ({ state: s, record } = ask(s, record, attempt, now, word));
      continue;
    }
    const { note, ...said } = word;
    // stored now, it would be forgotten when that run ends, and the item would start again
    if (word.decision === "reject" && decides && !holds) continue;
    if (word.decision === "reject" && holds) {
      const reason = note || `attempt ${ref.attemptId} was rejected without a reason`;
      s = raiseBlocker(s, item.id, reason, word.by, "system", now);
    }
    record = put(record, { ...attempt, answer: said });
  }
  if (record !== read.value) return writeRecord(s, record);
  return s;
}
