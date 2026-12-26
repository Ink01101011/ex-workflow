import { isOpen } from "./dependents.ts";
import { atWork } from "./running.ts";
import { failInput, failTransition } from "../errors.ts";
import { eventIndex } from "../event-index.ts";
import { appendEvent } from "../state.ts";
import type { Methodology, WorkflowState } from "../types.ts";
import { moveItem } from "./move.ts";
import { closeOpenEnds } from "./open-ends.ts";
import { getItem } from "./record.ts";
import { endUnknownRun, hasUnrecordedRun } from "./unknown-run.ts";

export interface AnswerInput {
  item: string;
  /** Who answers; any name, because no role does it. */
  by: string;
  text: string;
}

/**
 * Close an open question with a person's answer. Nothing ran, so there is no accounting line and no
 * charge; the briefs of the items that wait for the question carry the text as its handoff. A
 * question in progress is refused: its run has to be recorded first. A run that was stopped past
 * `complete()` is recorded here, as `dropItem` does.
 */
export function answerQuestion<N extends string>(
  state: WorkflowState<N>,
  methodology: Methodology<unknown, N>,
  { item: id, by, text }: AnswerInput,
  at: string,
): WorkflowState<N> {
  const item = getItem(state, id);
  const about = { items: [id] };
  if (item.type !== "question")
    failInput(
      `item "${id}" is a ${item.type}, not a question`,
      "name an open question; other work is finished with complete()",
      about,
    );
  if (!isOpen(item))
    failTransition(
      `question "${id}" is already ${item.status}`,
      "only an open question can be answered; add a new item for what changed",
      about,
    );
  if (atWork(item))
    failTransition(
      `question "${id}" is being worked on by "${item.role}"`,
      "release it first, so that its run is recorded, then answer it; or wait for the answer of that run",
      about,
    );
  const left = hasUnrecordedRun(state, item)
    ? endUnknownRun(state, item, by, "question answered", at)
    : { state, exit: undefined };
  const closed = closeOpenEnds(left.state, id, by, "question answered", at);
  const last = state.stages[state.stages.length - 1]!.id;
  const next = appendEvent(
    moveItem(closed, id, { stage: last, status: "done" }, by, at),
    "item.answered",
    by,
    { id, text },
    at,
  );
  return (left.exit && methodology.afterLeave?.(next, id, left.exit, at)) ?? next;
}

/** The answer a person gave to the question, if one did, and who it was. */
export function answerTo(
  state: WorkflowState<string>,
  id: string,
): { by: string; text: string } | undefined {
  const event = state.events[eventIndex(state).answered.get(id) ?? -1];
  return event && { by: event.by, text: (event.payload as { text: string }).text };
}
