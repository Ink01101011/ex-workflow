// The passes of a guarded gate that no `gate.trusted` event confirms (ADLC C5, ex-workflow #61,
// docs/adlc/specs/C5-spec.md section 7, D44), read from the event log, and what the policy itself
// reads from the log.
import { failInput } from "../core/errors.ts";
import type { Event, WorkItem, WorkflowState } from "../core/types.ts";
import {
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

/** The guarded gates a move goes past: the one of the stage it leaves and those it jumps over. */
function gatesPassed(
  state: State,
  item: WorkItem | undefined,
  from: unknown,
  to: Record<string, unknown>,
  o: TrustedEvidenceSettings,
): string[] {
  if (to.status === "dropped" || (to.stage === from && to.status !== "done")) return [];
  if (always(state, item, "question")) return [];
  const rank = (stage: unknown) => state.stages.findIndex((s) => s.id === stage);
  const start = rank(from);
  // the stage was renamed or removed since, so nobody can say which gate it had
  if (start < 0) return [UNKNOWN];
  const listed = rank(to.stage);
  let end = to.status === "done" ? Math.max(listed, start + 1) : listed;
  if (listed < 0) end = start + 1;
  // an approved change request goes from its first stage to the end; it is no delivery
  if (always(state, item, "change-request")) end = Math.min(end, start + 1);
  return state.stages.slice(start, Math.max(start, end)).flatMap((s) => {
    const gate = guardedGateOf(state, s.id, o);
    return gate === undefined ? [] : [gate];
  });
}

/**
 * Every pass of a guarded gate after event `since` that no `gate.trusted` event of the same step
 * confirms: `complete()` or `decide()` with the unwrapped methodology, `moveItem`, a ceremony. A
 * move out of a stage that no longer exists is listed too, with the gate `?`.
 */
export function untrustedPasses(
  state: WorkflowState<string>,
  options: TrustedEvidenceOptions,
  since = 0,
): { item: string; gate: string; seq: number }[] {
  const o = trustedOptions(options, "untrustedPasses");
  if (!Number.isSafeInteger(since) || since < 0)
    failInput("untrustedPasses: since must be an event position", "pass 0 or the seq of an event");
  type Pass = { item: string; gate: string; seq: number };
  const out: Pass[] = [];
  const open = new Map<string, Pass[]>();
  for (const e of state.events) {
    if (e.seq <= since) continue;
    const p = payloadOf(e);
    const { seq } = e;
    const move = e.type === "item.transition" ? p : p.transition;
    // an answer about an item that already moved on does not confirm that move
    if (e.type === "pending.decided" && typeof p.item === "string") {
      out.push(...(open.get(p.item) ?? []));
      open.delete(p.item);
    }
    if (isObj(move)) {
      const { from, to } = move;
      if (typeof p.id !== "string" || !isObj(from) || !isObj(to)) {
        out.push({ item: UNKNOWN, gate: UNKNOWN, seq });
        continue;
      }
      const id = p.id;
      // the next move ends the step: a later pass does not confirm an earlier one
      out.push(...(open.get(id) ?? []));
      const gates = gatesPassed(state, itemOf(state, id), from.stage, to, o);
      open.set(
        id,
        gates.map((gate) => ({ item: id, gate, seq })),
      );
    } else if (e.type === "gate.passed" && o.gates.includes(p.gate as string)) {
      const id = String(p.item);
      const gate = p.gate as string;
      const now = open.get(id) ?? [];
      if (!now.some((x) => x.gate === gate)) open.set(id, [...now, { item: id, gate, seq }]);
    } else if (e.type === "gate.trusted") {
      const id = String(p.item);
      const rest = (open.get(id) ?? []).filter((x) => x.gate !== p.gate && x.gate !== UNKNOWN);
      open.set(id, rest);
    }
  }
  for (const rest of open.values()) out.push(...rest);
  // no Array#toSorted: it needs Node 20
  // oxlint-disable-next-line unicorn/no-array-sort
  return out.sort((a, b) => a.seq - b.seq);
}
