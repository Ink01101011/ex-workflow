// Rule module `claims` (spec 33.3; rules: 33.4). What a unit claims: paths and machine slots. A claim
// lasts while the unit is in progress and is read from the items, so every way to end a run frees it.
import { firstClash } from "./claim-paths.ts";
import { claimsView } from "./claim-view.ts";
import { holdFor, lineUp } from "./claim-rules.ts";
import { is, type ChecksOf } from "./fields.ts";
import type { DriveContext, DriveModule } from "./hooks.ts";

/** The module's fields of a unit. */
export interface ClaimsUnit {
  /** Repository paths the unit will change; a folder claims all that is in it. */
  touches?: string[];
  /**
   * `unit` (default): nobody else may work on the paths meanwhile. `job`: the unit works on the
   * branch of the job, and other `job` units may share its paths.
   */
  touches_scope?: "unit" | "job";
  /** The load the unit puts on the machine; `alone`: nothing else may run meanwhile. */
  slot?: "heavy" | "light" | "alone";
}
/** The module's fields of the job. */
export interface ClaimsJob {}
/** The module's fields at the top of `ext.drive`. */
export interface ClaimsRecord {}
/** `config.claims`; a limit that is left out does not apply. */
export interface ClaimsConfig {
  /** Heavy units that may run at once. */
  heavySlots?: number;
  /** Light units that may run at once. */
  lightSlots?: number;
  /** Free memory a unit with slot `heavy` or `alone` needs to start. */
  minFreeMemoryBytes?: number;
  /** Idle CPU, above 0 to 100, a unit with slot `heavy` or `alone` needs to start. */
  minIdleCpuPercent?: number;
  /** A unit that has waited longer than this is not passed any more by units that came later. */
  maxWaitMs?: number;
}

/** Running units that claim the same path: a claim was changed, or a unit started past the planner. */
function runningClashes(ctx: DriveContext) {
  const { running, sharedPath } = claimsView(ctx);
  return running.flatMap((a, i) =>
    running.slice(i + 1).flatMap((b) => {
      const clash = sharedPath(a.id, b.id);
      return clash ? [{ items: [a.id, b.id], path: clash.mine }] : [];
    }),
  );
}

export const claims: DriveModule = {
  id: "claims",
  unit: {
    touches: is.texts,
    touches_scope: is.oneOf("unit", "job"),
    slot: is.oneOf("heavy", "light", "alone"),
  } satisfies ChecksOf<ClaimsUnit>,
  job: {} satisfies ChecksOf<ClaimsJob>,
  record: {} satisfies ChecksOf<ClaimsRecord>,
  config: {
    heavySlots: is.count,
    lightSlots: is.count,
    minFreeMemoryBytes: is.amount,
    minIdleCpuPercent: (v) =>
      is.amount(v) ?? ((v as number) <= 100 ? undefined : " must be at most 100"),
    maxWaitMs: is.amount,
  } satisfies ChecksOf<ClaimsConfig>,
  hold: holdFor,
  order: lineUp,
  brief(ctx, item) {
    const { running, unit, paths } = claimsView(ctx);
    const mine = unit(item.id);
    if (!mine.touches?.length) return [];
    return [
      `This unit claims: ${mine.touches.join(", ")}. Ask the planner before you change another path.`,
      ...(mine.touches_scope === "job" ? running : [])
        .filter((o) => o.id !== item.id && firstClash(paths(item.id), paths(o.id)))
        .map(
          (o) =>
            `Unit "${o.id}" works on the same paths of the job's branch now: ${unit(o.id).touches!.join(", ")}`,
        ),
    ];
  },
  report(ctx) {
    const { running, waiting, unit } = claimsView(ctx);
    const used = (slot: string) => running.filter((i) => unit(i.id).slot === slot).length;
    const { heavySlots, lightSlots } = ctx.config.claims;
    return {
      slots: {
        heavy: { used: used("heavy"), limit: heavySlots ?? null },
        light: { used: used("light"), limit: lightSlots ?? null },
        alone: { used: used("alone"), limit: 1 },
      },
      held: waiting.flatMap((i) => {
        const hold = holdFor(ctx, i);
        return hold ? [{ id: i.id, by: hold.by ?? null, reason: hold.reason }] : [];
      }),
      clashes: runningClashes(ctx),
    };
  },
};
