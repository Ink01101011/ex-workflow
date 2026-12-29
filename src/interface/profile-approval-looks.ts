// ADLC E5 (ex-workflow #67, docs/adlc/specs/E5-spec.md section 5): the looks at a candidate, on every
// item: those that said no, and those of which nobody knows what they said.
import type { DispatchRecord, EvidenceBook } from "../common/adlc/evidence-book.ts";
import type { Digest } from "../common/adlc/types.ts";
import { candidateText, PROMOTION_KINDS } from "../common/profiles/candidate.ts";
import { union } from "../common/profiles/combine.ts";
import type { PromotionBook } from "../common/profiles/promotion.ts";
import { quoted } from "../common/profiles/text.ts";
import { eventIndex } from "../core/event-index.ts";
import { isOpen } from "../core/items/dependents.ts";
import type { WorkflowState } from "../core/types.ts";
import { itemOf } from "./untrusted-passes.ts";

type State = WorkflowState<string>;
const KINDS: readonly string[] = Object.values(PROMOTION_KINDS);

/** The time in which an item had a candidate: after its record and before the next one. */
export interface Held {
  item: string;
  after: number;
  until: number;
}

/** Every time in which any item had a candidate with this text. */
export function heldWith(book: PromotionBook, text: string): Held[] {
  const out: Held[] = [];
  for (const [item, records] of Object.entries(book.candidates))
    for (const [i, record] of records.entries()) {
      const said = candidateText(record);
      if (said.ok && said.value === text)
        out.push({ item, after: record.seq, until: records[i + 1]?.seq ?? Infinity });
    }
  return out;
}

interface Look {
  item: string;
  run: string;
  /** The kinds of the gate that failed in it. */
  failed: string[];
  /** It ended, or brought evidence of such a kind, without a verdict. */
  unclear: boolean;
}

/**
 * What the ended runs on this artifact said, on any item. Nobody knows what a run without `kinds`
 * was sent for, so it was sent for each kind.
 */
function looksAt({ items }: EvidenceBook, digest: Digest): Look[] {
  const out: Look[] = [];
  for (const [item, { dispatches, reports }] of Object.entries(items))
    for (const { id, artifactDigest, outcome, evidence } of reports) {
      if (artifactDigest !== digest) continue;
      const kinds = dispatches.find((d) => d.id === id)?.kinds;
      const sent = KINDS.filter((kind) => kinds === undefined || kinds.includes(kind));
      const said = (result: string) =>
        KINDS.filter((kind) => evidence.some((e) => e.kind === kind && e.result === result));
      // evidence can say succeeded inside a run that failed
      const bad = [...said("failed"), ...(outcome === "failed" ? sent : [])];
      const failed = KINDS.filter((kind) => bad.includes(kind));
      const lost = outcome !== "succeeded" && outcome !== "failed" && sent.length > 0;
      out.push({ item, run: id, failed, unclear: lost || said("inconclusive").length > 0 });
    }
  return out;
}

/**
 * The runs that said no to this artifact, on any item, whatever came after them (V10). A crash, a
 * timeout and `inconclusive` say nothing.
 */
export function failedLooks(evidence: EvidenceBook, digest: Digest): string[] {
  return looksAt(evidence, digest).flatMap(({ item, run, failed }) =>
    failed.map((kind) => `"${kind}" failed in run "${run}" on item "${item}"`),
  );
}

/** How many runs on one of these artifacts ended without a verdict: they may be repeated (V10). */
export function unclearLooks(evidence: EvidenceBook, digests: readonly Digest[]): number {
  return union(digests, [])
    .flatMap((digest) => looksAt(evidence, digest))
    .filter((look) => look.unclear && look.failed.length === 0).length;
}

/** The times in which an item stood for the digest: a report on it is stored only then. */
function stoodFor({ items }: EvidenceBook, digest: Digest | undefined): Held[] {
  return Object.entries(items).flatMap(([item, { subjects }]) =>
    subjects.flatMap(({ artifactDigest, seq }, i) =>
      artifactDigest === digest
        ? [{ item, after: seq, until: subjects[i + 1]?.seq ?? Infinity }]
        : [],
    ),
  );
}

/** A run that may have looked at a candidate, and why nobody knows what it saw. */
export interface OpenLook {
  run: string;
  item: string;
  /** Its item takes no report any more, so its end can never be stored. */
  closed: boolean;
  why: string;
}

/**
 * The runs that may have looked at the candidate and have no stored end (V15), on every item that had
 * it or stood for its digest. A report that was refused, or that comes after the item was closed, is
 * stored nowhere: only the lack of it is seen. A run belongs to the text that its item stood for when
 * it was sent. One for a kind of the gate that was sent before the item had any subject belongs to
 * each text that comes after it, for nobody knows which one it looks at. One without `kinds` does
 * not: it is that of the worker, who often writes the candidate.
 */
export function openLooks(
  state: State,
  book: EvidenceBook,
  held: readonly Held[],
  digest: Digest | undefined,
): OpenLook[] {
  const out: OpenLook[] = [];
  const times = [...held, ...stoodFor(book, digest)];
  for (const [item, { dispatches, reports, subjects }] of Object.entries(book.items)) {
    const own = times.filter((t) => t.item === item);
    if (own.length === 0) continue;
    const over = endedWithWork(state, item, dispatches);
    const first = subjects[0]?.seq ?? Infinity;
    const there = itemOf(state, item);
    const closed = there !== undefined && !isOpen(there);
    for (const { id, kinds, seq } of dispatches) {
      const gate = kinds?.filter((k) => KINDS.includes(k));
      const early = gate !== undefined && seq < first;
      if (!own.some((t) => seq < t.until && (seq > t.after || early))) continue;
      if (reports.some((r) => r.id === id) || over.includes(id)) continue;
      if (gate?.length === 0) continue;
      const sent = gate
        ? `was sent for ${gate.map(quoted).join(", ")}`
        : "may have been sent for any kind, for nobody said what";
      const why = `run "${id}" on item "${item}" ${sent}, and has no stored end`;
      out.push({ run: id, item, closed, why });
    }
  }
  return out;
}

/**
 * The runs without `kinds` that handed in the work of the item. Such a run is that of the worker, who
 * brings a handoff and maybe no report. A hand-in names no run, so it ends the first one that its role
 * was sent into since the hand-in before; any other one beside it stays open.
 */
function endedWithWork(
  state: State,
  item: string,
  dispatches: readonly DispatchRecord[],
): string[] {
  const out: string[] = [];
  let last = 0;
  for (const at of eventIndex(state).completed.get(item) ?? []) {
    const { seq, by } = state.events[at]!;
    const first = dispatches.find((d) => d.seq > last && d.seq < seq && d.worker.role === by);
    if (first && first.kinds === undefined) out.push(first.id);
    last = seq;
  }
  return out;
}
