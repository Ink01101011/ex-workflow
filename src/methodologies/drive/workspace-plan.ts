// What the host may delete, and which declared paths are refused (spec 33.6).
import { fail } from "../../core/errors.ts";
import { getItem } from "../../core/items/record.ts";
import { lastDispatch } from "../../core/items/requeue.ts";
import type { Handoff, WorkItem } from "../../core/types.ts";
import type { DriveContext } from "./hooks.ts";
import { unitOf } from "./record.ts";
import type { WorkspaceCleanup, WorkspaceEntry, WorkspaceResult } from "./workspace.ts";
import { above, keyOf, outsideRoot, within } from "./workspace-paths.ts";

/** One path the host may delete, after its own checks (spec 33.6). */
export interface Removal extends WorkspaceEntry {
  item: string;
}

export const entriesOf = (ctx: DriveContext, id: string) => unitOf(ctx.drive, id).workspace ?? [];

function cleanupOf(ctx: DriveContext, id: string): WorkspaceCleanup {
  const all = ctx.drive.cleanup ?? {};
  return Object.hasOwn(all, id) ? all[id]! : {};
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
    fail("invalid-input", `workspace path "${path}" of "${id}" ${why}`, fix, { items: [id] });
  const seen = new Map<string, Removal>();
  for (const id of Object.keys(ctx.drive.units))
    for (const entry of entriesOf(ctx, id)) {
      const { path, kind } = entry;
      if (root === undefined)
        return refuse(id, path, "has no root to lie in", "set job.workspace_root first");
      const outside = outsideRoot(path, root);
      if (outside !== undefined)
        refuse(id, path, outside, "declare a path of the unit's own below job.workspace_root");
      if (repo !== undefined && within(repo, path))
        refuse(id, path, `holds the job's repository "${repo}"`, "declare a folder of its own");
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
  const disposable = (path: string): Removal | undefined =>
    [keyOf(path), ...above(keyOf(path))]
      .map((k) => seen.get(k))
      .find((e) => (e?.kind === "temp" || e?.kind === "build") && !stays(ctx, e.item, e));
  for (const id of Object.keys(ctx.drive.units)) {
    const brief = unitOf(ctx.drive, id).brief_path;
    if (brief === undefined) continue;
    const holder = disposable(brief);
    if (holder)
      refuse(holder.item, holder.path, `holds the brief of "${id}"`, "keep briefs out of it");
  }
  for (const { type, payload } of ctx.state.events) {
    if (type !== "item.completed") continue;
    const { id, produced } = payload as { id: string; produced: Handoff["produced"] };
    for (const { ref } of produced) {
      const holder = disposable(ref);
      if (holder)
        refuse(
          holder.item,
          holder.path,
          `holds "${ref}", which "${id}" handed off`,
          "copy it to a path that stays, for example one of kind evidence, and hand that off",
        );
    }
  }
}

/** May the path go, as far as the item is concerned? What was reported about it is not looked at. */
export function mayGo(ctx: DriveContext, item: WorkItem, { kind }: WorkspaceEntry): boolean {
  if (kind === "evidence") return false;
  // an item that never ran has made nothing
  if (item.status === "done" || item.status === "dropped") return lastDispatch(item) !== undefined;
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

/**
 * What the host may delete now: paths of units that ended, or whose last run ended with `partial` or
 * a release. A path inside another comes first. It holds for this state only: a unit that starts
 * takes its paths back.
 */
export function removalPlan(ctx: DriveContext): Removal[] {
  assertPaths(ctx);
  const out: Removal[] = [];
  for (const id of Object.keys(ctx.drive.units)) {
    const item = getItem(ctx.state, id);
    for (const e of entriesOf(ctx, id))
      if (mayGo(ctx, item, e) && !resultOf(ctx, id, e.path) && !stays(ctx, id, e))
        out.push({ item: id, path: e.path, kind: e.kind });
  }
  const depth = (r: Removal) => r.path.split("/").length;
  return out.sort((a, b) => depth(b) - depth(a));
}
