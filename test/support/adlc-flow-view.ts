// What the flow cases of ADLC C3 (#62) share: a clock, a digest and the short view of a state that a
// case records. Pure, and compiled to Python like the case runner.
import { addItem } from "../../src/core/items/record.ts";
import { init } from "../../src/core/methodology.ts";
import type { Methodology, WorkflowState } from "../../src/core/types.ts";
import { authorizationsOf } from "../../src/interface/authorization-current.ts";
import { readRecord } from "../../src/integration/record.ts";
import { kanban } from "../../src/methodologies/kanban/index.ts";

export const SRM = "service-request-manager";

export const instant = (seconds: number): string =>
  new Date(Date.parse("2026-12-27T09:00:00.000Z") + seconds * 1000).toISOString();

/** Stands in for sha256, which the pure core never computes: the same text, the same digest. */
export function caseDigest(text: string): string {
  let out = "";
  for (let lane = 1; lane <= 8; lane++) {
    let h = lane;
    for (let i = 0; i < text.length; i++) h = (h * 131 + text.charCodeAt(i) + lane) % 2147483647;
    out += h.toString(16).padStart(8, "0");
  }
  return `sha256:${out}`;
}

/** A kanban board with these items committed. */
export function caseBoard(ids: string[]): WorkflowState<string> {
  const m = kanban() as unknown as Methodology<unknown, string>;
  const now = instant(0);
  let s = init({ methodology: m, config: {}, now }).state;
  for (const id of ids) s = addItem(s, { id, title: `card ${id}`, acceptance: ["A"] }, SRM, now);
  return m.ceremonies["replenishment"]!(s, { by: SRM, now, items: ids }).state;
}

/** The parts of a state that the rules of C3 are about. */
export function caseView(state: WorkflowState<string>): unknown {
  const read = readRecord(state);
  const record = read.ok ? read.value : undefined;
  const book = authorizationsOf(state);
  const view = {
    attempts: Object.values(record?.attempts ?? {}).map((a) => ({
      item: a.ref.itemId,
      state: a.state,
      outcome: a.outcome ?? null,
      why: a.why ?? null,
      lane: a.lane,
      cancel: a.cancel ? `${a.cancel.by}: ${a.cancel.reason}` : null,
      effects: Object.keys(a.effects ?? {}),
      received: a.receipt !== undefined,
      late: a.late !== undefined,
      refused: a.refused?.count ?? 0,
      asked: a.pending !== undefined,
    })),
    ledger: Object.values(record?.ledger.lines ?? {}).map((l) => ({
      status: l.status,
      charged: l.charged,
    })),
    grants: (book.ok ? book.value : []).map((r) => ({
      status: r.status,
      uses: r.uses,
      ended: r.ended?.reason ?? null,
    })),
    items: Object.values(state.items).map((i) => `${i.id} ${i.status}`),
    booked: state.accounting.map((a) => a.tokensIn + a.tokensOut),
    questions: state.pending.length,
    noted: state.events
      .filter((e) => e.type === "attempt.refused" || e.type === "authorization.denied")
      .map((e) => (e.payload as { codes: string[] }).codes),
  };
  return JSON.parse(JSON.stringify(view));
}
