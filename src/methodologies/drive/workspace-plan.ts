// What the host may delete, and which declared paths are refused (spec 33.6).
import { failInput, WorkflowError } from "../../core/errors.ts";
import { getItem } from "../../core/items/record.ts";
import type { Handoff, WorkItem } from "../../core/types.ts";
import type { DriveContext } from "./hooks.ts";
import { unitOf } from "./record.ts";
import type { WorkspaceCleanup, WorkspaceEntry, WorkspaceResult } from "./workspace.ts";
import { above, keyOf, outsideRoot, within } from "./workspace-paths.ts";
import { absoluteFolders, foldersOf, MAX_TEXT, onTheWay, placesBelow } from "./workspace-text.ts";

/** One path the host may delete, after its own checks (spec 33.6). */
export interface Removal extends WorkspaceEntry {
  item: string;
}

export const entriesOf = (ctx: DriveContext, id: string) => unitOf(ctx.drive, id).workspace ?? [];

/** How often the item was started; what was recorded about an earlier run no longer counts. */
export const runsOf = (item: WorkItem): number =>
  item.transitions.filter((t) => t.to.status === "in_progress" && t.from.status !== "in_progress")
    .length;

/** What is recorded about the item's latest run, and what is kept from any run. */
export function cleanupOf(ctx: DriveContext, id: string): WorkspaceCleanup {
  const run = runsOf(getItem(ctx.state, id));
  const all = ctx.drive.cleanup ?? {};
  const own = Object.hasOwn(all, id) ? all[id]! : { run };
  if (own.run === run) return own;
  const kept = Object.entries(own.results ?? {}).filter(([, r]) => r.outcome === "kept");
  return { run, ...(kept.length ? { results: Object.fromEntries(kept) } : {}) };
}
export const resultOf = (
  ctx: DriveContext,
  id: string,
  path: string,
): WorkspaceResult | undefined => {
  const results = cleanupOf(ctx, id).results ?? {};
  return Object.hasOwn(results, path) ? results[path] : undefined;
};

/** Refuses the record unless every declared path is below the root and belongs to one entry only. */
export function assertPaths(ctx: DriveContext): void {
  const { workspace_root: root, repo } = ctx.drive.job;
  const refuse = (id: string, path: string, why: string, fix: string): never =>
    failInput(`workspace path "${path}" of "${id}" ${why}`, fix, { items: [id] });
  const seen = new Map<string, Removal>();
  for (const id of Object.keys(ctx.drive.units))
    for (const entry of entriesOf(ctx, id)) {
      const { path, kind } = entry;
      if (root === undefined)
        return refuse(id, path, "has no root to lie in", "set job.workspace_root first");
      const outside = outsideRoot(path, root);
      if (outside !== undefined)
        refuse(id, path, outside, "declare a path of the unit's own below job.workspace_root");
      const same = seen.get(keyOf(path));
      if (same)
        refuse(id, path, `is already declared by "${same.item}"`, "give each unit its own path");
      seen.set(keyOf(path), { item: id, path, kind });
    }
  for (const [key, inner] of seen)
    for (const dir of above(key)) {
      const outer = seen.get(dir);
      if (!outer) continue;
      const own = outer.item === inner.item && outer.kind === "worktree";
      if (own && (inner.kind === "temp" || inner.kind === "build")) continue;
      refuse(
        inner.item,
        inner.path,
        `(${inner.kind}) lies in "${outer.path}" (${outer.kind}) of "${outer.item}"`,
        "declare paths that do not hold each other; only a unit's own temp and build paths may lie in its worktree",
      );
    }
  if (root === undefined || seen.size === 0) return;
  const top = foldersOf(root);
  const worktreesOf = (id: string) =>
    Object.hasOwn(ctx.state.items, id)
      ? entriesOf(ctx, id).flatMap((e) => (e.kind === "worktree" ? [foldersOf(e.path)] : []))
      : [];
  /** Refuses the entry `holds` accepts when the text may name it or something in it. */
  const protect = (
    text: string,
    what: string,
    bases: string[][],
    holds: (e: Removal) => boolean,
    fix: string,
  ): void => {
    if (text.length > MAX_TEXT)
      failInput(
        `${what.slice(0, 80)}... has ${text.length} characters: too long to compare with the workspace paths`,
        `use at most ${MAX_TEXT}`,
      );
    for (const place of placesBelow(text, top, bases))
      for (const dir of onTheWay(place)) {
        const holder = seen.get(keyOf(root) + dir);
        if (holder && holds(holder)) refuse(holder.item, holder.path, `holds ${what}`, fix);
      }
  };
  const goes = (e: Removal) => (e.kind === "temp" || e.kind === "build") && !stays(ctx, e.item, e);
  if (repo !== undefined)
    protect(
      repo,
      `the job's repository "${repo}"`,
      [],
      () => true,
      "declare a folder of its own, or give job.repo as an absolute path",
    );
  if (![...seen.values()].some(goes)) return;
  const home = repo === undefined ? [] : absoluteFolders(repo);
  for (const id of Object.keys(ctx.drive.units)) {
    const brief = unitOf(ctx.drive, id).brief_path;
    if (brief !== undefined)
      protect(
        brief,
        `the brief of "${id}", "${brief}"`,
        [...home, ...worktreesOf(id)],
        goes,
        "keep briefs out of it",
      );
  }
  for (const { type, payload } of ctx.state.events) {
    if (type !== "item.completed") continue;
    const { id, produced } = payload as { id: string; produced: Handoff["produced"] };
    if (produced.length === 0) continue;
    const bases = [...home, ...worktreesOf(id)];
    for (const { ref } of produced)
      protect(
        ref,
        `"${ref}", which "${id}" handed off`,
        bases,
        goes,
        "copy it to a path that stays, for example one of kind evidence, and hand that off",
      );
  }
}

/** An open review that reads the item. A dropped item is read only by a review that already runs. */
export function openReviewOf(ctx: DriveContext, id: string): string | undefined {
  const dropped = getItem(ctx.state, id).status === "dropped";
  return Object.keys(ctx.drive.units).find((r) => {
    const { status } = getItem(ctx.state, r);
    const reads = dropped ? status === "in_progress" : status !== "done" && status !== "dropped";
    return reads && unitOf(ctx.drive, r).reviews?.includes(id);
  });
}

/** May the path go, as far as the item is concerned? What was reported about it is not looked at. */
export function mayGo(ctx: DriveContext, item: WorkItem, { kind }: WorkspaceEntry): boolean {
  if (kind === "evidence") return false;
  if (item.status === "done" || item.status === "dropped") {
    // the host may have prepared the folders of a unit that was then dropped; a worktree is asked
    // for by a run, and a review may still read it
    if (kind !== "worktree") return item.status === "dropped" || runsOf(item) > 0;
    return runsOf(item) > 0 && openReviewOf(ctx, item.id) === undefined;
  }
  // the worktree of an unfinished unit may hold its only copy of the work
  if (kind === "worktree") return false;
  const waits = item.status === "todo" || item.status === "review";
  return waits && cleanupOf(ctx, item.id).stopped !== undefined;
}

/** The entry stays because the host said so, or because something in it stays. */
export const stays = (ctx: DriveContext, id: string, { path }: WorkspaceEntry): boolean =>
  entriesOf(ctx, id).some(
    (e) => within(e.path, path) && resultOf(ctx, id, e.path)?.outcome === "kept",
  );

/** Would the report of a kept path as removed be refused for what the path holds? */
function holdsNeeded(ctx: DriveContext, id: string, path: string): boolean {
  const mine = cleanupOf(ctx, id);
  const { [path]: _kept, ...results } = mine.results!;
  const cleanup = { ...ctx.drive.cleanup, [id]: { ...mine, results } };
  try {
    assertPaths({ ...ctx, drive: { ...ctx.drive, cleanup } });
    return false;
  } catch (e) {
    if (e instanceof WorkflowError) return true;
    throw e;
  }
}

/** Is the entry still to be asked for? `listKept`: also when the host kept it, unless it must stay. */
function isAsked(ctx: DriveContext, id: string, entry: WorkspaceEntry, listKept: boolean) {
  const outcome = resultOf(ctx, id, entry.path)?.outcome;
  if (!listKept) return outcome === undefined && !stays(ctx, id, entry);
  // what is kept inside goes first and is reported first
  const inner = entriesOf(ctx, id).some(
    (e) =>
      e.path !== entry.path &&
      within(e.path, entry.path) &&
      resultOf(ctx, id, e.path)?.outcome === "kept",
  );
  if (inner || outcome === "removed") return false;
  return outcome === undefined || !holdsNeeded(ctx, id, entry.path);
}

/**
 * What the host may delete now: paths of units that ended, or whose last run ended with `partial` or
 * a release. A path inside another comes first. It holds for this state only: a unit that starts
 * takes its paths back. A kept path is left out unless `listKept`.
 */
export function removalPlan(ctx: DriveContext, listKept = false): Removal[] {
  assertPaths(ctx);
  const out: Removal[] = [];
  for (const id of Object.keys(ctx.drive.units)) {
    const item = getItem(ctx.state, id);
    for (const e of entriesOf(ctx, id))
      if (mayGo(ctx, item, e) && isAsked(ctx, id, e, listKept))
        out.push({ item: id, path: e.path, kind: e.kind });
  }
  const depth = (r: Removal) => r.path.split("/").length;
  return out.sort((a, b) => depth(b) - depth(a));
}
