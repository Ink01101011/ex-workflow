// When a review opens, and for which finished units (spec 33.8).
import { addItem } from "../../core/items/record.ts";
import { rolesWith } from "../../core/roles/lookup.ts";
import type { WorkItem } from "../../core/types.ts";
import type { DriveContext } from "./hooks.ts";
import { BY, membersOf, reviewsIn, withDrive } from "./review-units.ts";
import { workersOn } from "./review-who.ts";

/** Before new units, after questions: what a review finds changes the work that follows. */
const PRIORITY = Number.MAX_SAFE_INTEGER - 1;

const endOf = (i: WorkItem) => Date.parse(i.transitions.at(-1)!.at);

/** Finished units that no review covers. A dropped review covers what was finished before the drop. */
export function unreviewed(ctx: DriveContext): WorkItem[] {
  const covered = new Set<string>();
  const reviews = reviewsIn(ctx);
  for (const r of reviews) {
    covered.add(r.id);
    for (const m of membersOf(ctx, r.id))
      if (r.status !== "dropped" || (m.status === "done" && endOf(m) <= endOf(r)))
        covered.add(m.id);
  }
  return Object.values(ctx.state.items).filter(
    (i) => i.status === "done" && i.type !== "question" && !covered.has(i.id),
  );
}

export function isDue(
  { config }: DriveContext,
  waiting: readonly WorkItem[],
  now: string | undefined,
) {
  const { everyMerges, everyMs } = config.review;
  if (waiting.length === 0) return false;
  if (everyMerges !== undefined && waiting.length >= everyMerges) return true;
  if (everyMs === undefined || now === undefined) return false;
  return Date.parse(now) - Math.min(...waiting.map(endOf)) >= everyMs;
}

/**
 * Opens a review of the finished units: one, unless no role may do all of them. Then the units are
 * split, so that a unit without a reviewer keeps only itself waiting.
 */
export function openReviews(ctx: DriveContext, units: readonly WorkItem[], at: string) {
  const able = rolesWith(ctx.state, "review").map((r) => r.id);
  const opened: Record<string, string[]> = {};
  let now = ctx;
  let left = units;
  while (left.length > 0) {
    const shares = able.map((id) => left.filter((u) => !workersOn(u).includes(id)));
    const most = Math.max(...shares.map((x) => x.length));
    const batch = most === 0 ? left : shares.find((x) => x.length === most)!;
    let n = 1;
    while (Object.hasOwn(now.state.items, `review-${n}`)) n++;
    const id = `review-${n}`;
    const reviews = batch.map((u) => u.id);
    const state = addItem(
      now.state,
      {
        id,
        title: `Review of ${reviews.join(", ")}`,
        dependsOn: reviews,
        iteration: ctx.drive.job.id,
        priority: PRIORITY,
      },
      BY,
      at,
    );
    now = withDrive(
      { ...now, state },
      {
        ...now.drive,
        units: { ...now.drive.units, [id]: { reviews } },
        review_links: { ...now.drive.review_links, [id]: reviews },
      },
    );
    opened[id] = reviews;
    left = left.filter((u) => !batch.includes(u));
  }
  return { state: now.state, opened };
}
