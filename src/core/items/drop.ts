import { fail } from "../errors.ts";
import { applyAction } from "../methodology.ts";
import { appendEvent, nowOf } from "../state.ts";
import type { ApplyResult, Methodology, WorkItem, WorkflowState } from "../types.ts";
import { moveItem } from "./move.ts";
import { getItem, patchItem } from "./record.ts";

export interface DropInput {
  item: string;
  by: string;
  reason: string;
}

const isOpen = (i: WorkItem) => i.status !== "done" && i.status !== "dropped";

/**
 * What happens to the open items that depend on a dropped one. This is the single place for that
 * choice: until it is decided the drop is refused, so no dependent is started or stranded silently.
 */
function settleDependents(state: WorkflowState<string>, id: string): void {
  const waiting = Object.values(state.items)
    .filter((i) => isOpen(i) && i.dependsOn.includes(id))
    .map((i) => i.id);
  if (waiting.length)
    fail(
      "invalid-transition",
      `item "${id}" cannot be dropped: open item(s) ${waiting.join(", ")} depend on it`,
      "drop those items first, or remove the dependency with editItem",
      { items: waiting },
    );
}

/** Close what still waits on the item, so nothing can bring it back after the drop. */
function settleOpenEnds<N extends string>(
  state: WorkflowState<N>,
  id: string,
  by: string,
  at: string,
): WorkflowState<N> {
  const reason = "item dropped";
  const open = getItem(state, id).blockers.filter((b) => !b.clearedAt);
  let s = open.length
    ? patchItem(state, id, (i) => ({
        ...i,
        blockers: i.blockers.map((b) => (b.clearedAt ? b : { ...b, clearedAt: at })),
      }))
    : state;
  for (const b of open)
    s = appendEvent(s, "blocker.cleared", by, { id, blocker: b.id, reason }, at);
  const pending = s.pending.filter((p) => p.item === id);
  if (pending.length) s = { ...s, pending: s.pending.filter((p) => p.item !== id) };
  for (const p of pending)
    s = appendEvent(s, "pending.dropped", by, { id: p.id, item: id, reason }, at);
  return s;
}

/**
 * Drop an item that will not be done, with a reason. No model or usage is asked for. An item in
 * progress is refused: complete or release it first, so that its run is recorded. Open blockers and
 * pending decisions of the item are closed with it; its open questions are named in a warning.
 */
export function dropItem<N extends string>(
  state: WorkflowState<N>,
  methodology: Methodology<unknown, N>,
  input: DropInput,
  now?: string,
): ApplyResult<N>;
export function dropItem(
  state: WorkflowState,
  methodology: Methodology,
  input: DropInput,
  now?: string,
): ApplyResult;
export function dropItem<N extends string>(
  state: WorkflowState<N>,
  methodology: Methodology<unknown, N>,
  input: DropInput,
  now?: string,
): ApplyResult<N> {
  const { item: id, by, reason } = input;
  const item = getItem(state, id);
  if (!isOpen(item))
    fail(
      "invalid-transition",
      `item "${id}" is already ${item.status}`,
      "only an open item can be dropped",
      { items: [id] },
    );
  if (item.status === "in_progress")
    fail(
      "invalid-transition",
      `item "${id}" is in progress and cannot be dropped`,
      "complete it, or release it with releaseItem, so that its run is recorded; then drop it",
      { items: [id] },
    );
  if (typeof reason !== "string" || reason.trim() === "")
    fail("invalid-input", `dropping "${id}" needs a reason`, "say why it will not be done", {
      items: [id],
    });
  settleDependents(state, id);
  const at = nowOf(now);
  const res = applyAction(
    state,
    methodology,
    { type: "item.drop", by, payload: { item: id, reason } },
    (s) =>
      appendEvent(
        moveItem(settleOpenEnds(s, id, by, at), id, { status: "dropped" }, by, at),
        "item.dropped",
        by,
        { id, reason, from: item.status },
        at,
      ),
  );
  const questions = Object.values(state.items)
    .filter((i) => i.type === "question" && i.parent === id && isOpen(i))
    .map((i) => i.id);
  if (questions.length === 0) return res;
  return {
    state: res.state,
    warnings: [
      ...res.warnings,
      {
        rule: "dropped-item-questions",
        severity: "warning",
        item: id,
        message: `"${id}" is dropped but its question(s) ${questions.join(", ")} are still open`,
        fix: "drop them too when nobody needs the answer",
      },
    ],
  };
}
