// The rules of `claims` (spec 33.4): what keeps a unit back, and in which order units are looked at.
import type { WorkItem } from "../../core/types.ts";
import { shown } from "./claim-paths.ts";
import { claimsView, type ClaimsView } from "./claim-view.ts";
import type { DriveContext, DriveHold } from "./hooks.ts";

const needsMachine = (view: ClaimsView, item: WorkItem) => {
  const { slot } = view.unit(item.id);
  return slot === "heavy" || slot === "alone";
};

/** Why the machine takes no heavy unit now. A fact the host did not measure holds; it never passes. */
function machine({ config, facts }: DriveContext): (DriveHold & { missing: boolean }) | undefined {
  const { minFreeMemoryBytes, minIdleCpuPercent } = config.claims;
  const needs = [
    { fact: "freeMemoryBytes", is: facts.freeMemoryBytes, min: minFreeMemoryBytes },
    { fact: "idleCpuPercent", is: facts.idleCpuPercent, min: minIdleCpuPercent },
  ].filter((n) => n.min !== undefined);
  const missing = needs.find((n) => !Number.isFinite(n.is));
  if (missing)
    return {
      missing: true,
      reason: `a heavy unit needs the fact ${missing.fact}, which was not measured`,
      fix: `measure it and pass drive({ ${missing.fact} })`,
    };
  const low = needs.find((n) => n.is! < n.min!);
  return (
    low && {
      missing: false,
      reason: `a heavy unit needs ${low.fact} of at least ${low.min}, measured ${low.is}`,
      fix: "wait until the machine has room, and measure again",
    }
  );
}

/** Has the unit waited longer than the limit? Nothing when the time of the call is not known. */
function aged({ config, facts }: DriveContext, view: ClaimsView, item: WorkItem) {
  const limit = config.claims.maxWaitMs;
  if (limit === undefined) return false;
  const now = Date.parse(facts.now ?? "");
  return Number.isNaN(now) ? undefined : now - view.since(item) > limit;
}

/** A unit that came earlier and that this one may not pass. It counts only while others run: they end. */
function passed(ctx: DriveContext, view: ClaimsView, item: WorkItem): DriveHold | undefined {
  if (view.running.length === 0) return undefined;
  const { slot } = view.unit(item.id);
  const room = machine(ctx);
  // without an age limit only a unit that runs alone keeps its place
  const limited = ctx.config.claims.maxWaitMs !== undefined;
  for (const first of limited ? view.waiting : view.waitingAlone) {
    const { slot: wanted, touches } = view.unit(first.id);
    if (first.id === item.id || (wanted === undefined && !touches?.length)) continue;
    // without the fact it cannot start at all, so nobody waits for it
    const canRun = !(room?.missing && needsMachine(view, first));
    if (wanted === "alone" && canRun && view.compare(first, item) < 0)
      return {
        reason: "a unit that runs alone came first",
        fix: "wait until it has run, or drop it",
        by: first.id,
      };
    // an unknown age counts as too old: without the time nobody passes
    if (!limited || aged(ctx, view, first) === false) continue;
    if (view.compare(first, item) > 0) continue;
    const path = view.sharedPath(item.id, first.id);
    if (path && canRun && view.running.some((r) => view.sharedPath(first.id, r.id)))
      return {
        reason: `it wants ${shown(path.mine)}, and an earlier unit has waited too long for ${shown(path.theirs)}`,
        fix: "wait until the earlier unit has run",
        by: first.id,
      };
    const loaded = view.running.some((r) => view.unit(r.id).slot !== undefined);
    if (slot !== undefined && wanted === "heavy" && room && !room.missing && loaded)
      return {
        reason: "an earlier heavy unit has waited too long for the machine",
        fix: "wait until the earlier unit has run",
        by: first.id,
      };
  }
  return undefined;
}

/** The hook `hold`. */
export function holdFor(ctx: DriveContext, item: WorkItem): DriveHold | undefined {
  const view = claimsView(ctx);
  const running = view.running.filter((i) => i.id !== item.id);
  const { slot } = view.unit(item.id);
  for (const other of running) {
    const path = view.sharedPath(item.id, other.id);
    if (path)
      return {
        reason: `it wants ${shown(path.mine)}, and ${shown(path.theirs)} is claimed`,
        fix: "wait until that unit ends, or narrow the touches of one of the two",
        by: other.id,
      };
  }
  const alone = running.find((i) => view.unit(i.id).slot === "alone");
  if (alone) return { reason: "a unit runs alone", fix: "wait until that unit ends", by: alone.id };
  if (slot === "alone" && running.length > 0)
    return {
      reason: `it runs alone, and ${running.length} unit(s) still run`,
      fix: "wait until they end",
      by: running[0]!.id,
    };
  const earlier = passed(ctx, view, item);
  if (earlier) return earlier;
  const { heavySlots, lightSlots } = ctx.config.claims;
  const limit = slot === "heavy" ? heavySlots : slot === "light" ? lightSlots : undefined;
  if (limit !== undefined) {
    const same = running.filter((i) => view.unit(i.id).slot === slot);
    if (same.length >= limit)
      return {
        reason: `all ${limit} ${slot} slot(s) are taken`,
        fix: "wait until one of them ends",
        by: same[0]!.id,
      };
  }
  const room = needsMachine(view, item) ? machine(ctx) : undefined;
  return room && { reason: room.reason, fix: room.fix };
}

const isUnit = (item: WorkItem) => item.type !== "question";

/**
 * The hook `order`. Priority says when a slot class has its turn; within the class the unit that came
 * first takes it. A unit that waited too long goes first, and nobody goes before a unit that runs
 * alone and came earlier.
 */
export function lineUp(ctx: DriveContext, ready: readonly WorkItem[]): WorkItem[] {
  const view = claimsView(ctx);
  let line = [...ready];
  const slotOf = (i: WorkItem) => (isUnit(i) ? view.unit(i.id).slot : undefined);
  for (const slot of ["heavy", "light", "alone"] as const) {
    const inTurn = line.filter((i) => slotOf(i) === slot).sort(view.compare);
    if (inTurn.length > 1) line = line.map((i) => (slotOf(i) === slot ? inTurn.shift()! : i));
  }
  const old = line.filter(
    (i) =>
      isUnit(i) &&
      (slotOf(i) !== undefined || view.paths(i.id).length > 0) &&
      aged(ctx, view, i) === true,
  );
  if (old.length > 0) {
    const first = new Set(old);
    line = [...old.sort(view.compare), ...line.filter((i) => !first.has(i))];
  }
  const alone = line.find((i) => slotOf(i) === "alone");
  if (!alone) return line;
  const behind = (i: WorkItem) => isUnit(i) && i !== alone && view.compare(alone, i) < 0;
  return [...line.filter((i) => i !== alone && !behind(i)), alone, ...line.filter(behind)];
}
