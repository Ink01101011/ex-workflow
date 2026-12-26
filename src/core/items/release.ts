import { atWork } from "./running.ts";
import { failInput, failTransition } from "../errors.ts";
import { applyAction } from "../methodology.ts";
import { nowOf } from "../state.ts";
import type { ApplyResult, Methodology, WorkflowState } from "../types.ts";
import { getItem } from "./record.ts";
import { returnToQueue } from "./requeue.ts";
import { endUnknownRun } from "./unknown-run.ts";

export interface ReleaseInput {
  item: string;
  /** Who takes the item back (the host or a coordinator, not the worker that stopped answering). */
  by: string;
  reason: string;
}

/**
 * Take back an in-progress item whose worker will not hand off (it died, or was stopped). The item
 * returns to where it was dispatched from and can be started again. The run is recorded in the
 * `item.released` event with unknown usage: it costs its iteration one turn, and no accounting line
 * is written, because an unknown figure is never recorded as 0 tokens. The methodology's `afterLeave`
 * runs, not its `afterComplete`.
 */
export function releaseItem<N extends string>(
  state: WorkflowState<N>,
  methodology: Methodology<unknown, N>,
  input: ReleaseInput,
  now?: string,
): ApplyResult<N>;
export function releaseItem(
  state: WorkflowState,
  methodology: Methodology,
  input: ReleaseInput,
  now?: string,
): ApplyResult;
export function releaseItem<N extends string>(
  state: WorkflowState<N>,
  methodology: Methodology<unknown, N>,
  input: ReleaseInput,
  now?: string,
): ApplyResult<N> {
  const { item: id, by, reason } = input;
  const item = getItem(state, id);
  if (!atWork(item))
    failTransition(
      `item "${id}" is ${item.status}, not in_progress`,
      "only a dispatched item can be released",
      { items: [id] },
    );
  if (typeof reason !== "string" || reason.trim() === "")
    failInput(`releasing "${id}" needs a reason`, "say why the run was given up", {
      items: [id],
    });
  const at = nowOf(now);
  return applyAction(
    state,
    methodology,
    { type: "item.release", by, payload: { item: id, reason } },
    (s) => {
      const left = endUnknownRun(returnToQueue(s, id, by, at), item, by, reason, at);
      return methodology.afterLeave?.(left.state, id, left.exit, at) ?? left.state;
    },
  );
}
