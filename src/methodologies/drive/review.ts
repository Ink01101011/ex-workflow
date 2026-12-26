// Rule module `review` (spec 33.3; rules: 33.8). Reviews that cover a batch of units.
// The hooks it may define are listed in hooks.ts.
import { atWork } from "../../core/items/running.ts";
import { violation } from "../../core/violation.ts";
import { isOpen } from "../../core/items/dependents.ts";
import { fail, failInput } from "../../core/errors.ts";
import { editItem } from "../../core/items/record.ts";
import { oneLine } from "../../core/one-line.ts";
import type { Violation, WorkItem } from "../../core/types.ts";
import { is, mapCheck, type ChecksOf } from "./fields.ts";
import type { DriveContext, DriveModule } from "./hooks.ts";
import { dependentsOf, dropReview, sync } from "./review-graph.ts";
import { isDue, openReviews, unreviewed } from "./review-open.ts";
import { allDropped, BY, membersOf, names, reviewsIn } from "./review-units.ts";
import { agentsOn, assertOtherAgent, refusal, reviewerFor } from "./review-who.ts";

/** The module's fields of a unit. */
export interface ReviewUnit {
  /** Items this unit reviews. */
  reviews?: string[];
}
/** The module's fields of the job. */
export interface ReviewJob {}
/** The module's fields at the top of `ext.drive`. */
export interface ReviewRecord {
  /** By review: the units its dependencies were last set from. A closed review keeps its last list. */
  review_links?: Record<string, string[]>;
}
/** `config.review`. With neither key no review opens by itself. */
export interface ReviewConfig {
  /** Open a review when this many finished units have none. */
  everyMerges?: number;
  /** Open a review when the oldest finished unit without one has waited this long. */
  everyMs?: number;
}

const OTHER_ROLE =
  "give the review a role with the capability review that worked on none of its units; register one if there is none";

function jobEnded({ state, drive }: DriveContext): boolean {
  return state.iterations.some((it) => it.id === drive.job.id && it.endedAt !== undefined);
}

function unfinished(review: WorkItem, members: readonly WorkItem[]): string | undefined {
  const open = members.filter(isOpen);
  return open.length ? `"${review.id}" reviews ${names(open)}, not finished yet` : undefined;
}

/** While a review waited for its approval, an update may have given it other units. */
function assertApprovable(ctx: DriveContext, item: WorkItem): void {
  const members = membersOf(ctx, item.id);
  if (members.length === 0) return;
  const reason =
    unfinished(item, members) ??
    // without a role nobody ran it: the person who approves is the reviewer
    (item.role === undefined ? undefined : refusal(ctx, item, item.role));
  if (reason !== undefined)
    fail("rule-violation", `the approval is refused: ${reason}`, "reject it, or change reviews", {
      items: [item.id],
      rule: "drive-review",
    });
}

export const review: DriveModule = {
  id: "review",
  unit: { reviews: is.texts } satisfies ChecksOf<ReviewUnit>,
  job: {} satisfies ChecksOf<ReviewJob>,
  record: { review_links: mapCheck(is.texts) } satisfies ChecksOf<ReviewRecord>,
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
    const agents = agentsOn(ctx, members);
    return [
      oneLine(
        `Review these finished units together: ${members.map((m) => `${m.id} (${m.title})`).join(", ")}`,
      ),
      "Hand off each finding as a follow-up whose affects names the unit it was found in",
      ...(agents.length
        ? [oneLine(`Agents that worked on them and may not do this review: ${agents.join(", ")}`)]
        : []),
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
      const early = unfinished(item, members);
      if (early !== undefined)
        refuse(early, "hand off as partial, or take the unit out of reviews");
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

  /** A review goes with its last unit; `settle` does that alone when nothing waits for the review. */
  leavesWith(ctx, item) {
    return reviewsIn(ctx)
      .filter((r) => {
        const members = membersOf(ctx, r.id);
        return (
          isOpen(r) &&
          !atWork(r) &&
          members.some((m) => m.id === item.id) &&
          members.every((m) => m.id === item.id || m.status === "dropped") &&
          dependentsOf(ctx, r.id).some((d) => d.id !== item.id)
        );
      })
      .map((r) => r.id);
  },

  beforeDrop(ctx, item, { at }) {
    let { state } = ctx;
    for (const r of reviewsIn(ctx)) {
      // a running one follows its units too, but ends by itself
      if (!isOpen(r) || !r.dependsOn.includes(item.id)) continue;
      if (!membersOf(ctx, r.id).some((m) => m.id === item.id)) continue;
      const dependsOn = r.dependsOn.filter((d) => d !== item.id);
      state = editItem(state, r.id, { dependsOn }, BY, at);
    }
    return state;
  },

  settle(ctx, { at, exits, mayAdd, approved }) {
    let now = ctx;
    const linked = Object.keys(ctx.drive.review_links ?? {});
    for (const id of new Set([...reviewsIn(ctx).map((r) => r.id), ...linked])) {
      now = sync(now, id, at);
      const item = now.state.items[id]!;
      const ended =
        id === approved ||
        exits.some((e) => e.item === id && (e.how === "done" || e.how === "needs-review"));
      if (id === approved) assertApprovable(now, item);
      if (ended || atWork(item)) assertOtherAgent(now, item, ended);
      // a blocked one goes when its blocker is cleared
      if (
        item.status === "todo" &&
        allDropped(membersOf(now, id)) &&
        dependentsOf(now, id).length === 0
      )
        now = { ...now, state: dropReview(now.state, item, at) };
    }
    // not for `close`, which would then refuse the job for a review that nobody stored
    if (!mayAdd || jobEnded(ctx)) return now.state;
    const waiting = unreviewed(now);
    return isDue(now, waiting, at) ? openReviews(now, waiting, at).state : now.state;
  },

  close(ctx) {
    const { everyMerges, everyMs } = ctx.config.review;
    const waiting = everyMerges === undefined && everyMs === undefined ? [] : unreviewed(ctx);
    return waiting.length
      ? [
          violation(
            "drive-review",
            `not reviewed: ${names(waiting)}`,
            'run the ceremony "review" to open their review',
          ),
        ]
      : [];
  },

  ceremonies: {
    review: {
      capability: "facilitate",
      run(ctx, input, { at }) {
        const extra = Object.keys(input)[0];
        if (extra !== undefined)
          failInput(
            `review input has the unknown key ${JSON.stringify(extra)}`,
            "pass nothing; to choose the units, add a unit with reviews",
          );
        const waiting = unreviewed(ctx);
        if (waiting.length === 0)
          fail("no-op", "no finished unit waits for a review", "finish a unit first");
        const { state, opened } = openReviews(ctx, waiting, at);
        return { state, data: { opened } };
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
