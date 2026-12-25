// Which items are reviews, and what they review (spec 33.8).
import { fail } from "../../core/errors.ts";
import type { WorkItem } from "../../core/types.ts";
import type { DriveContext } from "./hooks.ts";
import { unitOf, writeDrive } from "./record.ts";

/** Recorded as the author of what this module changes. */
export const BY = "drive";

export const isOpen = (i: WorkItem) => i.status !== "done" && i.status !== "dropped";

export const names = (items: readonly WorkItem[]) => items.map((i) => i.id).join(", ");

/** The items a unit reviews, each once; empty for a unit that is no review. */
export const membersOf = ({ state, drive }: DriveContext, id: string): WorkItem[] =>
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

export const reviewsIn = (ctx: DriveContext): WorkItem[] =>
  Object.values(ctx.state.items).filter((i) => unitOf(ctx.drive, i.id).reviews?.length);

export const allDropped = (members: readonly WorkItem[]) =>
  members.length > 0 && members.every((m) => m.status === "dropped");

/** The context after a change of the record. */
export const withDrive = (ctx: DriveContext, drive: DriveContext["drive"]): DriveContext => ({
  ...ctx,
  drive,
  state: writeDrive(ctx.state, drive),
});
