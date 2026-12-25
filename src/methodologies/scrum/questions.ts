import { hasUnrecordedRun } from "../../core/items/unknown-run.ts";
import type { Iteration, WorkItem, WorkflowState } from "../../core/types.ts";

const isOpen = (i: WorkItem) => i.status !== "done" && i.status !== "dropped";

/**
 * The open questions that travel with `ids`: raised by one of them or by such a question in turn, or
 * waited for (`dependsOn`) by one of them. A question about a question so moves with the work at the
 * end of the chain, which could otherwise wait for it for ever.
 */
export function questionsOf(state: WorkflowState, ids: readonly string[]): string[] {
  const questions = Object.values(state.items).filter((i) => i.type === "question" && isOpen(i));
  const reached = new Set(ids);
  // a Set visits what is added while it is walked
  for (const id of reached)
    for (const q of questions)
      if (q.parent === id || state.items[id]?.dependsOn.includes(q.id)) reached.add(q.id);
  const given = new Set(ids);
  return questions.filter((i) => reached.has(i.id) && !given.has(i.id)).map((i) => i.id);
}

/**
 * Open questions of the sprint that no open item asked or waits for: their work was dropped, or
 * finished without them. A question planned by itself, one without a parent and one with a run that
 * is not recorded are not among them.
 */
export function orphanQuestions(state: WorkflowState, sprint: Iteration): string[] {
  const open = Object.values(state.items).filter(isOpen);
  const stands = (i: WorkItem) =>
    i.type !== "question" || i.parent === undefined || sprint.committed.includes(i.id);
  const roots = open.filter(stands).map((i) => i.id);
  const wanted = new Set([...roots, ...questionsOf(state, roots)]);
  return open
    .filter(
      (i) =>
        i.iteration === sprint.id &&
        !wanted.has(i.id) &&
        i.status !== "in_progress" &&
        !hasUnrecordedRun(state, i),
    )
    .map((i) => i.id);
}
