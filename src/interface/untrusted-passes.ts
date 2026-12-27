// The passes of a guarded gate that no `gate.trusted` event confirms (ADLC C5, ex-workflow #61,
// docs/adlc/specs/C5-spec.md section 7, D44), read from the event log, and what the policy itself
// reads from the log.
import { EVIDENCE_ITEM_FIELDS } from "../common/adlc/acceptance.ts";
import { failInput } from "../core/errors.ts";
import type { Event, WorkItem, WorkflowState } from "../core/types.ts";
import { changesPlan, sameData } from "./config-events.ts";
import {
  gateSettings,
  trustedOptions,
  type TrustedEvidenceOptions,
  type TrustedEvidenceSettings,
} from "./trusted-evidence-options.ts";

type State = WorkflowState<string>;

const isObj = (x: unknown): x is Record<string, unknown> =>
  typeof x === "object" && x !== null && !Array.isArray(x);
export const payloadOf = (e: Event | undefined): Record<string, unknown> =>
  isObj(e?.payload) ? e.payload : {};
export const itemOf = (state: State, id: unknown): WorkItem | undefined =>
  typeof id === "string" && Object.hasOwn(state.items, id) ? state.items[id] : undefined;
export const guardedGateOf = (state: State, stage: unknown, o: TrustedEvidenceSettings) => {
  const gate = state.stages.find((s) => s.id === stage)?.gate?.id;
  return gate !== undefined && o.gates.includes(gate) ? gate : undefined;
};

/** Has the item always been of this type? An edit to `question` must not be a way past a gate. */
export const always = (state: State, item: WorkItem | undefined, type: WorkItem["type"]): boolean =>
  item?.type === type &&
  !state.events.some((e) => {
    const { id, changed } = payloadOf(e);
    return (
      e.type === "item.edited" &&
      id === item.id &&
      !(Array.isArray(changed) && !changed.includes("type"))
    );
  });

/** Gate and item of a pass that cannot be named. */
const UNKNOWN = "?";
interface Pass {
  item: string;
  gate: string;
  seq: number;
}
/** A pass that waits for its confirmation; `to` = the place of the stage the move went to. */
type OpenPass = Pass & { to?: number };

const nameOf = (x: unknown) => (typeof x === "string" ? x : UNKNOWN);
const rankOf = (state: State, stage: unknown) => state.stages.findIndex((s) => s.id === stage);
const gatesBetween = (state: State, from: number, to: number, o: TrustedEvidenceSettings) =>
  state.stages.slice(from, Math.max(from, to)).flatMap((s) => {
    const gate = guardedGateOf(state, s.id, o);
    return gate === undefined ? [] : [gate];
  });

/** An approved change request goes from its first stage to the end; it is no delivery. */
const approvedChange = (state: State, item: WorkItem | undefined, seq: number): boolean =>
  always(state, item, "change-request") &&
  state.events.some((e) => {
    const { change, decision } = payloadOf(e);
    return (
      e.type === "change.decided" && e.seq > seq && change === item!.id && decision === "approve"
    );
  });

/** The guarded gates a move goes past: the one of the stage it leaves and those it jumps over. */
function gatesPassed(
  state: State,
  item: WorkItem | undefined,
  move: { from: unknown; to: Record<string, unknown>; seq: number },
  o: TrustedEvidenceSettings,
): string[] {
  const { from, to, seq } = move;
  if (to.status === "dropped" || (to.stage === from && to.status !== "done")) return [];
  if (always(state, item, "question")) return [];
  const start = rankOf(state, from);
  // the stage was renamed or removed since, so nobody can say which gate it had
  if (start < 0) return [UNKNOWN];
  const listed = rankOf(state, to.stage);
  let end = to.status === "done" ? Math.max(listed, start + 1) : listed;
  if (listed < 0 || approvedChange(state, item, seq)) end = start + 1;
  return gatesBetween(state, start, end, o);
}

/** The guarded gates that a new item never met because it was put behind them. */
function gatesSkipped(
  state: State,
  item: WorkItem | undefined,
  stage: unknown,
  o: TrustedEvidenceSettings,
): string[] {
  if (always(state, item, "question")) return [];
  const rank = rankOf(state, stage);
  return rank < 0 ? [UNKNOWN] : gatesBetween(state, 0, rank, o);
}

/**
 * Every pass of a guarded gate after event `since` that no `gate.trusted` event of the same step
 * and of these options confirms: `complete()` or `decide()` with the unwrapped methodology or under
 * other settings, `moveItem`, a ceremony, an item added behind the gate, an edit of its stage or
 * status. A move that brings an item back to a stage it had reached through a trusted pass is no
 * pass. What cannot be read, or left a stage that no longer exists, is listed with the gate `?`.
 */
export function untrustedPasses(
  state: WorkflowState<string>,
  options: TrustedEvidenceOptions,
  since = 0,
): Pass[] {
  const o = trustedOptions(options, "untrustedPasses");
  if (!Number.isSafeInteger(since) || since < 0)
    failInput("untrustedPasses: since must be an event position", "pass 0 or the seq of an event");
  const out: Pass[] = [];
  const open = new Map<string, OpenPass[]>();
  /** Item id -> gate it passed trusted -> the furthest stage it was in since. */
  const reached = new Map<string, Map<string, number>>();
  const list = ({ item, gate, seq }: Pass) => {
    if (seq > since) out.push({ item, gate, seq });
  };
  /** The step of the item ends: what is not confirmed by now stays so. */
  const close = (id: string) => {
    open.get(id)?.forEach(list);
    open.delete(id);
  };
  const moved = (id: string, from: unknown, to: Record<string, unknown>, seq: number) => {
    close(id);
    const trusted = reached.get(id) ?? new Map<string, number>();
    const rank = rankOf(state, to.stage);
    const gates = gatesPassed(state, itemOf(state, id), { from, to, seq }, o);
    const back = (gate: string) =>
      to.status !== "done" && rank >= 0 && rank <= (trusted.get(gate) ?? -1);
    open.set(
      id,
      gates.filter((gate) => !back(gate)).map((gate) => ({ item: id, gate, seq, to: rank })),
    );
    for (const [gate, furthest] of trusted) {
      const own = state.stages.findIndex((s) => s.gate?.id === gate);
      // work in front of the gate makes something the gate has not seen
      if (to.status === "in_progress" && rank <= own) trusted.delete(gate);
      else if (!gates.includes(gate) && rank > furthest) trusted.set(gate, rank);
    }
  };
  for (const e of state.events) {
    const p = payloadOf(e);
    const { type, seq } = e;
    const move = type === "item.transition" ? p : p.transition;
    // decide() names the item by `item`, the other events of an item by `id`
    const id = nameOf(
      type === "item.added" || type === "item.edited" || isObj(move) ? p.id : p.item,
    );
    if (isObj(move)) {
      if (typeof p.id === "string" && isObj(move.from) && isObj(move.to))
        moved(id, move.from.stage, move.to, seq);
      else list({ item: UNKNOWN, gate: UNKNOWN, seq });
    } else if (type === "item.added") {
      for (const gate of gatesSkipped(state, itemOf(state, id), p.stage, o))
        list({ item: id, gate, seq });
    } else if (type === "item.edited") {
      // no patch has these keys; whoever set them moved the item without a move
      const { changed } = p;
      if (!Array.isArray(changed) || changed.includes("stage") || changed.includes("status"))
        list({ item: id, gate: UNKNOWN, seq });
      // what passed is not what the item asks for now
      if (!Array.isArray(changed) || changed.some((k) => EVIDENCE_ITEM_FIELDS.includes(k)))
        reached.delete(id);
    } else if (type === "pending.decided") {
      // an answer about an item that already moved on does not confirm that move
      close(id);
    } else if (type === "item.rework") {
      reached.delete(nameOf(p.id));
    } else if (type === "gate.failed" || type === "evidence.subject") {
      reached.delete(id);
    } else if (changesPlan(e, id)) {
      // the evidence of that pass is stale since, so a way back up is a new pass
      reached.delete(id);
    } else if (type === "gate.passed" && o.gates.includes(p.gate as string)) {
      const gate = p.gate as string;
      const now = open.get(id) ?? [];
      if (!now.some((x) => x.gate === gate)) open.set(id, [...now, { item: id, gate, seq }]);
    } else if (type === "gate.trusted" && o.gates.includes(p.gate as string)) {
      const gate = p.gate as string;
      if (!sameData(p.settings, gateSettings(o, gate))) continue;
      const now = open.get(id) ?? [];
      const to = now.find((x) => x.gate === gate)?.to;
      if (to !== undefined) reached.set(id, new Map(reached.get(id)).set(gate, to));
      open.set(
        id,
        now.filter((x) => x.gate !== gate && x.gate !== UNKNOWN),
      );
    }
  }
  for (const id of open.keys()) close(id);
  // no Array#toSorted: it needs Node 20
  // oxlint-disable-next-line unicorn/no-array-sort
  return out.sort((a, b) => a.seq - b.seq);
}
