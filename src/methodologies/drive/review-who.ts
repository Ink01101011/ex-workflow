// Who may do a review (spec 33.8): not a role, nor a named agent, that worked on one of its units.
import { fail } from "../../core/errors.ts";
import { hasCapability, roleOf, rolesWith } from "../../core/roles/lookup.ts";
import type { WorkItem } from "../../core/types.ts";
import { independenceConflicts } from "../../common/independence.ts";
import type { DriveContext } from "./hooks.ts";
import { membersOf, names } from "./review-units.ts";
import { isRunning } from "./usage-runs.ts";

/** Every role that started, finished or gave back a run of the item. */
export const workersOn = (item: WorkItem): string[] =>
  item.transitions
    .filter((t) => t.from.status === "in_progress" || t.to.status === "in_progress")
    .map((t) => t.by);

/** Why this role may not do the review, or nothing. */
export function refusal(ctx: DriveContext, review: WorkItem, role: string): string | undefined {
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

/** The first role that may do the review; when there is none, one that `hold` refuses by name. */
export function reviewerFor(ctx: DriveContext, review: WorkItem): string {
  const able = rolesWith(ctx.state, "review").map((r) => r.id);
  return able.find((id) => refusal(ctx, review, id) === undefined) ?? able[0]!;
}

/** The agents that a run of one of these items names. */
export const agentsOn = ({ drive }: DriveContext, items: readonly WorkItem[]): string[] => [
  ...new Set(
    (drive.runs ?? []).flatMap((run) =>
      run.agent_id !== undefined && items.some((i) => i.id === run.item) ? [run.agent_id] : [],
    ),
  ),
];

/** Units that finished after the review last started: added to it, or finished, while it ran. */
function finishedSince({ state }: DriveContext, review: string): Set<string> {
  const out = new Set<string>();
  for (const { type, payload } of [...state.events].reverse()) {
    if (type !== "item.transition") continue;
    const { id, to } = payload as { id: string; to: { status: string } };
    if (id === review && to.status === "in_progress") break;
    if (to.status === "done") out.add(id);
  }
  return out;
}

/**
 * Refuses a review by an agent that has a run on one of its units: when the agent is named for the
 * running review, and when the review ends. A unit that finishes while the review runs is judged at
 * the end only, because its own completion must not fail for that. Without agent ids nothing is known.
 */
export function assertOtherAgent(ctx: DriveContext, review: WorkItem, ended: boolean): void {
  const run = (ctx.drive.runs ?? []).filter((r) => r.item === review.id).at(-1);
  const agent = run?.agent_id;
  if (agent === undefined || (!ended && !isRunning(run!))) return;
  const members = membersOf(ctx, review.id);
  let own = members.filter((m) => agentsOn(ctx, [m]).includes(agent));
  if (own.length > 0 && !ended) {
    const later = finishedSince(ctx, review.id);
    own = own.filter((m) => m.status === "done" && !later.has(m.id));
  }
  if (own.length > 0)
    fail(
      "rule-violation",
      `agent "${agent}" may not do "${review.id}": it worked on ${names(own)}`,
      "give the review to an agent that worked on none of its units",
      { items: [review.id], rule: "drive-review" },
    );
}
