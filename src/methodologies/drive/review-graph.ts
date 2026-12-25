// The place of a review in the graph of the job (spec 33.8): it follows its units.
import { isOpen } from "../../core/items/dependents.ts";
import { failInput } from "../../core/errors.ts";
import { moveItem } from "../../core/items/move.ts";
import { editItem } from "../../core/items/record.ts";
import { appendEvent } from "../../core/state.ts";
import type { WorkItem } from "../../core/types.ts";
import type { DriveContext, DriveWorkflow } from "./hooks.ts";
import { unitOf } from "./record.ts";
import { allDropped, BY, membersOf, withDrive } from "./review-units.ts";

/** Open items that wait for the review, except reviews of it: they are dropped or adjusted with it. */
export const dependentsOf = (ctx: DriveContext, id: string): WorkItem[] =>
  Object.values(ctx.state.items).filter(
    (i) => isOpen(i) && i.dependsOn.includes(id) && !unitOf(ctx.drive, i.id).reviews?.includes(id),
  );

function reaches({ items }: DriveWorkflow, from: string, target: string): boolean {
  const seen = new Set([from]);
  for (const id of seen) {
    if (id === target) return true;
    for (const d of items[id]?.dependsOn ?? []) seen.add(d);
  }
  return false;
}

/** An open review depends on its units, so the graph orders it; on a dropped one only when none is left. */
function dependenciesOf(ctx: DriveContext, review: WorkItem, linked: readonly string[]): string[] {
  const members = membersOf(ctx, review.id);
  const ids = members.map((m) => m.id);
  const gone = allDropped(members)
    ? []
    : members.filter((m) => m.status === "dropped").map((m) => m.id);
  const missing = members
    .filter((m) => m.status !== "dropped" && !review.dependsOn.includes(m.id))
    .map((m) => m.id);
  const loop = missing.find((id) => reaches(ctx.state, id, review.id));
  if (loop !== undefined)
    failInput(
      loop === review.id
        ? `"${loop}" reviews itself`
        : `"${review.id}" reviews "${loop}", which waits for "${review.id}"`,
      `take "${loop}" out of reviews, or remove the dependency`,
      { items: [review.id, loop] },
    );
  const left = linked.filter((id) => !ids.includes(id));
  return [...review.dependsOn.filter((id) => !gone.includes(id) && !left.includes(id)), ...missing];
}

/** Brings one review in step with its `reviews`, or refuses what `reviews` says. */
export function sync(ctx: DriveContext, id: string, at: string): DriveContext {
  const item = ctx.state.items[id]!;
  const wanted = membersOf(ctx, id).map((m) => m.id);
  const links = ctx.drive.review_links ?? {};
  const linked = Object.hasOwn(links, id) ? links[id]! : undefined;
  const changed =
    linked?.length !== wanted.length || !wanted.every((member) => linked.includes(member));
  if (!isOpen(item)) {
    if (changed)
      failInput(
        `"${id}" is ${item.status}, so what it reviews cannot change`,
        "add a new unit for the review",
        { items: [id] },
      );
    return ctx;
  }
  if (item.type === "question")
    failInput(`the question "${id}" cannot be a review`, "add a unit for the review", {
      items: [id],
    });
  const dependsOn = dependenciesOf(ctx, item, linked ?? []);
  let now = ctx;
  if (JSON.stringify(dependsOn) !== JSON.stringify(item.dependsOn))
    now = { ...now, state: editItem(now.state, id, { dependsOn }, BY, at) };
  if (changed) {
    const { [id]: _old, ...others } = links;
    now = withDrive(now, {
      ...now.drive,
      review_links: wanted.length ? { ...others, [id]: wanted } : others,
    });
  }
  return now;
}

export function dropReview(state: DriveWorkflow, review: WorkItem, at: string): DriveWorkflow {
  return appendEvent(
    moveItem(state, review.id, { status: "dropped" }, BY, at),
    "item.dropped",
    BY,
    { id: review.id, reason: "every unit it reviews is dropped", from: review.status },
    at,
  );
}
