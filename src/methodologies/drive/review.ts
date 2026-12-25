// Rule module `review` (spec 33.3; rules: 33.8). Reviews that cover a batch of units.
// The hooks it may define are listed in hooks.ts.
import { fail } from "../../core/errors.ts";
import { addItem, editItem } from "../../core/items/record.ts";
import { moveItem } from "../../core/items/move.ts";
import { hasCapability, roleOf, rolesWith } from "../../core/roles/lookup.ts";
import { appendEvent } from "../../core/state.ts";
import type { Violation, WorkItem } from "../../core/types.ts";
import { independenceConflicts } from "../../common/independence.ts";
import { is, type ChecksOf } from "./fields.ts";
import type { DriveContext, DriveModule, DriveWorkflow } from "./hooks.ts";
import { unitOf, writeDrive } from "./record.ts";

/** The module's fields of a unit. */
export interface ReviewUnit {
  /** Items this unit reviews. */
  reviews?: string[];
}
/** The module's fields of the job. */
export interface ReviewJob {}
/** The module's fields at the top of `ext.drive`. */
export interface ReviewRecord {}
/** `config.review`. With neither key no review opens by itself. */
export interface ReviewConfig {
  /** Open a review when this many finished units have none. */
  everyMerges?: number;
  /** Open a review when the oldest finished unit without one has waited this long. */
  everyMs?: number;
}

/** Recorded as the author of what this module changes. */
const BY = "drive";
/** Before new units, after questions: what a review finds changes the work that follows. */
const PRIORITY = Number.MAX_SAFE_INTEGER - 1;

const isOpen = (i: WorkItem) => i.status !== "done" && i.status !== "dropped";
/** An open item nobody is working on. */
const isWaiting = (i: WorkItem) => isOpen(i) && i.status !== "in_progress";
const endOf = (i: WorkItem) => Date.parse(i.transitions.at(-1)!.at);
const names = (items: readonly WorkItem[]) => items.map((i) => i.id).join(", ");

/** The items a unit reviews, each once; empty for a unit that is no review. */
const membersOf = ({ state, drive }: DriveContext, id: string): WorkItem[] =>
  [...new Set(unitOf(drive, id).reviews)].map(
    (member) =>
      (Object.hasOwn(state.items, member) ? state.items[member] : undefined) ??
      fail(
        "unknown-item",
        `"${id}" reviews the unknown item "${member}"`,
        "add that unit first, or take it out of reviews",
        { items: [member] },
      ),
  );

const reviewsIn = (ctx: DriveContext): WorkItem[] =>
  Object.values(ctx.state.items).filter((i) => unitOf(ctx.drive, i.id).reviews?.length);

/** Finished units that no review covers. A dropped review covers what was finished before the drop. */
function unreviewed(ctx: DriveContext): WorkItem[] {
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

function isDue({ config }: DriveContext, waiting: readonly WorkItem[], now: string | undefined) {
  const { everyMerges, everyMs } = config.review;
  if (waiting.length === 0) return false;
  if (everyMerges !== undefined && waiting.length >= everyMerges) return true;
  if (everyMs === undefined || now === undefined) return false;
  return Date.parse(now) - Math.min(...waiting.map(endOf)) >= everyMs;
}

/** Opens one review of the given finished units. */
function openReview({ state, drive }: DriveContext, members: readonly WorkItem[], at: string) {
  let n = 1;
  while (Object.hasOwn(state.items, `review-${n}`)) n++;
  const id = `review-${n}`;
  const reviews = members.map((m) => m.id);
  const added = addItem(
    state,
    {
      id,
      title: `Review of ${reviews.join(", ")}`,
      dependsOn: reviews,
      iteration: drive.job.id,
      priority: PRIORITY,
    },
    BY,
    at,
  );
  return {
    id,
    state: writeDrive(added, { ...drive, units: { ...drive.units, [id]: { reviews } } }),
  };
}

/** Every role that started, finished or gave back a run of the item. */
const workersOn = (item: WorkItem): string[] =>
  item.transitions
    .filter((t) => t.from.status === "in_progress" || t.to.status === "in_progress")
    .map((t) => t.by);

/** Why this role may not do the review, or nothing. */
function refusal(ctx: DriveContext, review: WorkItem, role: string): string | undefined {
  const known = roleOf(ctx.state, role);
  if (!known || !hasCapability(known, "review"))
    return `role "${role}" of "${review.id}" has no capability "review"`;
  const own = membersOf(ctx, review.id).filter(
    (m) => independenceConflicts(role, workersOn(m)).length > 0,
  );
  return own.length
    ? `role "${role}" may not do "${review.id}": it worked on ${names(own)}`
    : undefined;
}
const OTHER_ROLE =
  "give the review a role with the capability review that worked on none of its units; register one if there is none";

/** The first role that may do the review; when there is none, one that `hold` refuses by name. */
function reviewerFor(ctx: DriveContext, review: WorkItem): string {
  const able = rolesWith(ctx.state, "review").map((r) => r.id);
  return able.find((id) => refusal(ctx, review, id) === undefined) ?? able[0]!;
}

/** Open items that wait for the review, except reviews of it: they are dropped or adjusted with it. */
const dependentsOf = (ctx: DriveContext, id: string): WorkItem[] =>
  Object.values(ctx.state.items).filter(
    (i) => isOpen(i) && i.dependsOn.includes(id) && !unitOf(ctx.drive, i.id).reviews?.includes(id),
  );

const allDropped = (members: readonly WorkItem[]) =>
  members.length > 0 && members.every((m) => m.status === "dropped");

function reaches({ items }: DriveWorkflow, from: string, target: string): boolean {
  const seen = new Set([from]);
  for (const id of seen) {
    if (id === target) return true;
    for (const d of items[id]?.dependsOn ?? []) seen.add(d);
  }
  return false;
}

/** A waiting review depends on its members, dropped ones excepted, so the graph orders it. */
function align(ctx: DriveContext, review: WorkItem, at: string): DriveWorkflow {
  const members = membersOf(ctx, review.id);
  const live = members.filter((m) => m.status !== "dropped").map((m) => m.id);
  const gone = members.filter((m) => m.status === "dropped").map((m) => m.id);
  const missing = live.filter((id) => !review.dependsOn.includes(id));
  if (missing.length === 0 && !gone.some((id) => review.dependsOn.includes(id))) return ctx.state;
  const loop = missing.find((id) => reaches(ctx.state, id, review.id));
  if (loop !== undefined)
    fail(
      "invalid-input",
      loop === review.id
        ? `"${loop}" reviews itself`
        : `"${review.id}" reviews "${loop}", which waits for "${review.id}"`,
      `take "${loop}" out of reviews, or remove the dependency`,
      { items: [review.id, loop] },
    );
  const dependsOn = [...review.dependsOn.filter((id) => !gone.includes(id)), ...missing];
  return editItem(ctx.state, review.id, { dependsOn }, BY, at);
}

function dropReview(state: DriveWorkflow, review: WorkItem, at: string): DriveWorkflow {
  return appendEvent(
    moveItem(state, review.id, { status: "dropped" }, BY, at),
    "item.dropped",
    BY,
    { id: review.id, reason: "every unit it reviews is dropped", from: review.status },
    at,
  );
}

export const review: DriveModule = {
  id: "review",
  unit: { reviews: is.texts } satisfies ChecksOf<ReviewUnit>,
  job: {} satisfies ChecksOf<ReviewJob>,
  record: {} satisfies ChecksOf<ReviewRecord>,
  config: { everyMerges: is.count, everyMs: is.amount } satisfies ChecksOf<ReviewConfig>,

  roleFor(ctx, item) {
    return membersOf(ctx, item.id).length ? reviewerFor(ctx, item) : undefined;
  },

  hold(ctx, item) {
    const members = membersOf(ctx, item.id);
    if (members.length === 0) return undefined;
    if (allDropped(members))
      return {
        reason: `every unit "${item.id}" reviews is dropped`,
        fix: "drop the review; first remove the dependencies on it",
      };
    const reason = refusal(ctx, item, item.role ?? reviewerFor(ctx, item));
    return reason === undefined ? undefined : { reason, fix: OTHER_ROLE };
  },

  brief(ctx, item) {
    const members = membersOf(ctx, item.id).filter((m) => m.status !== "dropped");
    if (members.length === 0) return [];
    return [
      `Review these finished units together: ${members.map((m) => `${m.id} (${m.title})`).join(", ")}`,
      "Hand off each finding as a follow-up whose affects names the unit it was found in",
    ];
  },

  complete(ctx, item, handoff) {
    const members = membersOf(ctx, item.id);
    if (members.length === 0) return [];
    const out: Violation[] = [];
    const refuse = (message: string, fix: string) =>
      out.push({ rule: "drive-review", severity: "error", item: item.id, message, fix });
    const verdict = handoff.verdict ?? "done";
    if (verdict === "rework")
      refuse(
        `"${item.id}" is a review: rework would only repeat the review`,
        "finish it as done, with a follow-up for each finding",
      );
    if (verdict === "done" || verdict === "needs-review") {
      const reason = refusal(ctx, item, handoff.role);
      if (reason !== undefined) refuse(reason, `release the review, then ${OTHER_ROLE}`);
      const open = members.filter(isOpen);
      if (open.length)
        refuse(
          `"${item.id}" reviews ${names(open)}, not finished yet`,
          "hand off as partial, or take the unit out of reviews",
        );
    }
    for (const f of handoff.follow_ups ?? []) {
      const affects: unknown = f.affects;
      if (!Array.isArray(affects) || !members.some((m) => affects.includes(m.id)))
        refuse(
          `finding "${f.id}" names no unit of "${item.id}"`,
          `set its affects to one or more of: ${names(members)}`,
        );
    }
    return out;
  },

  beforeDrop(ctx, item, { at }) {
    let { state } = ctx;
    for (const r of reviewsIn(ctx)) {
      const members = membersOf(ctx, r.id);
      if (!isWaiting(r) || !members.some((m) => m.id === item.id)) continue;
      const waiting = dependentsOf(ctx, r.id);
      if (
        waiting.length &&
        allDropped(members.filter((m) => m.id !== item.id).concat({ ...item, status: "dropped" }))
      )
        fail(
          "invalid-transition",
          `"${item.id}" cannot be dropped: its review "${r.id}" would go with it, and ${names(waiting)} depend on that`,
          "drop those items first, or remove the dependency with editItem",
          { items: waiting.map((i) => i.id) },
        );
      if (r.dependsOn.includes(item.id))
        state = editItem(
          state,
          r.id,
          { dependsOn: r.dependsOn.filter((d) => d !== item.id) },
          BY,
          at,
        );
    }
    return state;
  },

  settle(ctx, { at, exits }) {
    let { state } = ctx;
    for (const { id } of reviewsIn(ctx)) {
      const now = { ...ctx, state };
      const r = state.items[id]!;
      const members = membersOf(now, id);
      if (!isWaiting(r)) continue;
      if (!allDropped(members)) state = align(now, r, at);
      // a blocked one goes when its blocker is cleared
      else if (r.status === "todo" && dependentsOf(now, id).length === 0)
        state = dropReview(state, r, at);
    }
    // only when something stopped: `close` settles too, and must not open work it then refuses
    if (exits.length === 0 || jobEnded(ctx)) return state;
    const now = { ...ctx, state };
    const waiting = unreviewed(now);
    return isDue(now, waiting, at) ? openReview(now, waiting, at).state : state;
  },

  close(ctx) {
    const { everyMerges, everyMs } = ctx.config.review;
    const waiting = everyMerges === undefined && everyMs === undefined ? [] : unreviewed(ctx);
    return waiting.length
      ? [
          {
            rule: "drive-review",
            severity: "error",
            message: `not reviewed: ${names(waiting)}`,
            fix: 'run the ceremony "review" to open their review',
          },
        ]
      : [];
  },

  ceremonies: {
    review: {
      capability: "facilitate",
      run(ctx, input, { at }) {
        const extra = Object.keys(input)[0];
        if (extra !== undefined)
          fail(
            "invalid-input",
            `review input has the unknown key ${JSON.stringify(extra)}`,
            "pass nothing; to choose the units, add a unit with reviews",
          );
        const waiting = unreviewed(ctx);
        if (waiting.length === 0)
          fail("no-op", "no finished unit waits for a review", "finish a unit first");
        const { id, state } = openReview(ctx, waiting, at);
        return { state, data: { review: id, reviews: waiting.map((i) => i.id) } };
      },
    },
  },

  report(ctx) {
    const waiting = unreviewed(ctx);
    const reviews = reviewsIn(ctx);
    const findings = reviews.flatMap((r) => {
      const members = membersOf(ctx, r.id).map((m) => m.id);
      return Object.values(ctx.state.items)
        .filter((i) => i.parent === r.id && i.type !== "question")
        .map((i) => ({
          id: i.id,
          review: r.id,
          units: (i.affects ?? []).filter((a) => members.includes(a)),
          status: i.status,
        }));
    });
    return {
      unreviewed: waiting.map((i) => i.id),
      due: isDue(ctx, waiting, ctx.facts.now),
      reviews: reviews.map((r) => ({
        id: r.id,
        status: r.status,
        units: membersOf(ctx, r.id).map((m) => m.id),
      })),
      findings,
    };
  },
};

function jobEnded({ state, drive }: DriveContext): boolean {
  return state.iterations.some((it) => it.id === drive.job.id && it.endedAt !== undefined);
}
