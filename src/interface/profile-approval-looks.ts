// ADLC E5 (ex-workflow #67, docs/adlc/specs/E5-spec.md section 5): the looks at a candidate, on every
// item: those that said no, and those of which nobody knows what they said.
import type { DispatchRecord, EvidenceBook } from "../common/adlc/evidence-book.ts";
import type { Digest } from "../common/adlc/types.ts";
import { candidateText, PROMOTION_KINDS } from "../common/profiles/candidate.ts";
import type { PromotionBook } from "../common/profiles/promotion.ts";
import { quoted } from "../common/profiles/text.ts";
import { eventIndex } from "../core/event-index.ts";
import type { WorkflowState } from "../core/types.ts";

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

/**
 * The runs that said no to this artifact, on any item, whatever came after them (V10). A crash, a
 * timeout and `inconclusive` say nothing. Nobody knows what a run without `kinds` was sent for, so
 * it was sent for each kind.
 */
export function failedLooks({ items }: EvidenceBook, digest: Digest): string[] {
  const out: string[] = [];
  for (const [item, { dispatches, reports }] of Object.entries(items))
    for (const report of reports) {
      if (report.artifactDigest !== digest) continue;
      const kinds = dispatches.find((d) => d.id === report.id)?.kinds;
      const said = report.evidence.filter((e) => e.result === "failed").map((e) => e.kind);
      // evidence can say succeeded inside a run that failed
      const ended = report.outcome === "failed";
      for (const kind of KINDS)
        if (said.includes(kind) || (ended && (kinds === undefined || kinds.includes(kind))))
          out.push(`"${kind}" failed in run "${report.id}" on item "${item}"`);
    }
  return out;
}

/**
 * The runs that may have looked at the candidate and have no stored end (V15). A report that was
 * refused, or that comes after the item was closed, is stored nowhere: only the lack of it is seen.
 */
export function openLooks(state: State, { items }: EvidenceBook, held: readonly Held[]): string[] {
  const out: string[] = [];
  for (const { item, after, until } of held) {
    if (!Object.hasOwn(items, item)) continue;
    const { dispatches, reports } = items[item]!;
    const over = endedWithWork(state, item, dispatches);
    for (const { id, kinds, seq } of dispatches) {
      if (seq < after || seq > until) continue;
      if (reports.some((r) => r.id === id) || over.includes(id)) continue;
      const gate = kinds?.filter((k) => KINDS.includes(k));
      if (gate?.length === 0) continue;
      const sent = gate
        ? `was sent for ${gate.map(quoted).join(", ")}`
        : "may have been sent for any kind, for nobody said what";
      out.push(`run "${id}" on item "${item}" ${sent}, and has no stored end`);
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
