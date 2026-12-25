import { fail } from "../errors.ts";
import { applyAction } from "../methodology.ts";
import { appendEvent, nowOf } from "../state.ts";
import type { ApplyResult, Methodology, Violation, WorkItem, WorkflowState } from "../types.ts";
import { dependentsOf, isOpen, readChoices, type DependentsChoice } from "./dependents.ts";
import { moveItem } from "./move.ts";
import { closeOpenEnds } from "./open-ends.ts";
import { editItem, getItem } from "./record.ts";
import { endUnknownRun, hasUnrecordedRun } from "./unknown-run.ts";

export interface DropInput {
  item: string;
  by: string;
  reason: string;
  /**
   * What happens to the open items that wait for it: one choice for all, or one per item id.
   * Required when there are any. What waits for an item that is dropped with it is dropped too,
   * unless it is named with another choice.
   */
  dependents?: DependentsChoice | Record<string, DependentsChoice>;
}

/** What a methodology does around each item that leaves; asked item by item, before the item is dropped. */
export interface DropSteps<N extends string> {
  /** Items that cannot stay without this one and are dropped with it; `before` takes them off it. */
  leavesWith?(state: WorkflowState<N>, item: WorkItem): string[];
  /** Removes what would hold the item. */
  before?(state: WorkflowState<N>, item: WorkItem): WorkflowState<N>;
}

interface Leaving {
  id: string;
  /** The item it is dropped with; none for the one the caller named. */
  with?: string;
  /** For what waits for it in turn, when the caller does not say. */
  otherwise?: DependentsChoice;
}

function assertDroppable(item: WorkItem, first: string): void {
  if (item.status !== "in_progress") return;
  if (item.id === first)
    fail(
      "invalid-transition",
      `item "${item.id}" is in progress and cannot be dropped`,
      "complete it, or release it with releaseItem, so that its run is recorded; then drop it",
      { items: [item.id] },
    );
  fail(
    "invalid-transition",
    `item "${first}" cannot be dropped: "${item.id}" would go with it and is in progress`,
    `complete or release "${item.id}" first, or choose "release" or "keep" for it`,
    { items: [item.id] },
  );
}

function dropOne<N extends string>(
  state: WorkflowState<N>,
  methodology: Methodology<unknown, N>,
  item: WorkItem,
  { by, reason }: DropInput,
  about: { with?: string; dependents?: Record<string, DependentsChoice> },
  at: string,
): ApplyResult<N> {
  const { id } = item;
  return applyAction(
    state,
    methodology,
    { type: "item.drop", by, payload: { item: id, reason } },
    (s) => {
      const left = hasUnrecordedRun(s, item)
        ? endUnknownRun(s, item, by, reason, at)
        : { state: s, exit: { run: false, charged: false } };
      const closed = closeOpenEnds(left.state, id, by, "item dropped", at);
      const gone = appendEvent(
        moveItem(closed, id, { status: "dropped" }, by, at),
        "item.dropped",
        by,
        { id, reason, from: item.status, ...about },
        at,
      );
      return methodology.afterLeave?.(gone, id, left.exit, at) ?? gone;
    },
  );
}

/** `dropItem` with the steps of a methodology that keeps records of its own beside the items. */
export function dropWith<N extends string>(
  state: WorkflowState<N>,
  methodology: Methodology<unknown, N>,
  input: DropInput,
  now?: string,
  steps: DropSteps<N> = {},
): ApplyResult<N> {
  const { item: first, by, reason } = input;
  const item0 = getItem(state, first);
  if (!isOpen(item0))
    fail(
      "invalid-transition",
      `item "${first}" is already ${item0.status}`,
      "only an open item can be dropped",
      { items: [first] },
    );
  assertDroppable(item0, first);
  if (typeof reason !== "string" || reason.trim() === "")
    fail("invalid-input", `dropping "${first}" needs a reason`, "say why it will not be done", {
      items: [first],
    });
  const choices = readChoices(input.dependents);
  const at = nowOf(now);
  const warnings: Violation[] = [];
  const dropped: string[] = [];
  let s = state;
  const leaving: Leaving[] = [{ id: first }];
  // the list grows while it is walked
  for (const { id, with: cause, otherwise } of leaving) {
    if (!isOpen(getItem(s, id))) continue;
    assertDroppable(getItem(s, id), first);
    const along = steps.leavesWith?.(s, getItem(s, id)) ?? [];
    if (steps.before) s = steps.before(s, getItem(s, id));
    const chosen = dependentsOf(s, id).map((d) => [d, choices.of(d, otherwise)] as const);
    const unsaid = chosen.flatMap(([d, choice]) => (choice === undefined ? [d] : []));
    if (unsaid.length)
      fail(
        "invalid-transition",
        cause === undefined
          ? `item "${id}" cannot be dropped: open item(s) ${unsaid.join(", ")} depend on it`
          : `item "${first}" cannot be dropped: "${id}" would go with it, and ${unsaid.join(", ")} depend on that`,
        'say in dependents what happens to them, for all or per item id: "release" (they go on without it), "drop" (they go too) or "keep" (they wait for another dependency)',
        { items: unsaid },
      );
    const res = dropOne(
      s,
      methodology,
      getItem(s, id),
      input,
      {
        ...(cause === undefined ? {} : { with: cause }),
        ...(chosen.length
          ? { dependents: Object.fromEntries(chosen) as Record<string, DependentsChoice> }
          : {}),
      },
      at,
    );
    warnings.push(...res.warnings);
    s = res.state;
    dropped.push(id);
    for (const other of along) leaving.push({ id: other, with: id });
    for (const [d, choice] of chosen) {
      if (choice === "drop") leaving.push({ id: d, with: id, otherwise: "drop" });
      if (choice !== "release") continue;
      const patch = { dependsOn: getItem(s, d).dependsOn.filter((x) => x !== id) };
      const freed = applyAction(
        s,
        methodology,
        { type: "item.edit", by, payload: { id: d, patch } },
        (x) => editItem(x, d, patch, by, at),
      );
      warnings.push(...freed.warnings);
      s = freed.state;
    }
  }
  choices.assertUsed();
  for (const id of dropped) {
    const questions = Object.values(s.items)
      .filter((i) => i.type === "question" && i.parent === id && isOpen(i))
      .map((i) => i.id);
    if (questions.length)
      warnings.push({
        rule: "dropped-item-questions",
        severity: "warning",
        item: id,
        message: `"${id}" is dropped but its question(s) ${questions.join(", ")} are still open`,
        fix: "drop them too when nobody needs the answer",
      });
  }
  return { state: s, warnings };
}

/**
 * Drop an item that will not be done, with a reason. No model or usage is asked for. When open items
 * wait for it, `dependents` says what happens to them; without it the drop is refused and names them.
 * An item in progress is refused, also one that would go with it: complete or release it first, so
 * that its run is recorded. A run that was stopped by a blocker or a decision raised past
 * `complete()` is recorded here as `releaseItem` does. Open blockers and pending decisions of the
 * item are closed with it; its open questions are named in a warning. A refusal changes nothing.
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
  return dropWith(state, methodology, input, now);
}
