// Rule module `workspace` (spec 33.3; rules: 33.6). What a unit leaves on disk, and the room it needs.
// The engine deletes nothing: it says what may be deleted, and the host reports back what it did.
import { atWork } from "../../core/items/running.ts";
import { violation } from "../../core/violation.ts";
import { fail, failInput } from "../../core/errors.ts";
import { getItem } from "../../core/items/record.ts";
import { is, listCheck, mapCheck, recordCheck, type ChecksOf } from "./fields.ts";
import type { DriveCeremony, DriveContext, DriveModule } from "./hooks.ts";
import { writeDrive } from "./record.ts";
import { absolutePath, rootPath, within } from "./workspace-paths.ts";
import {
  assertPaths,
  cleanupOf,
  entriesOf,
  mayGo,
  openReviewOf,
  removalPlan,
  resultOf,
  stays,
} from "./workspace-plan.ts";
import { MAX_TEXT } from "./workspace-text.ts";

export interface WorkspaceEntry {
  /** Absolute, below the job's `workspace_root`, with `/` between its parts. */
  path: string;
  /** `evidence` is never offered for removal. */
  kind: "temp" | "build" | "worktree" | "evidence";
}
/** What the host did with a path. */
export interface WorkspaceResult {
  outcome: "removed" | "kept";
  /** Size of what was removed, or of what stays. */
  bytes?: number;
  /** Why it stays. */
  reason?: string;
}
export interface WorkspaceCleanup {
  /** The run of the item this is about, counted from 1; 0 before the first. */
  run: number;
  /** Set when that run ended this way. */
  stopped?: "partial" | "released";
  /** By path. A later run forgets what was removed, not what was kept. */
  results?: Record<string, WorkspaceResult>;
}
/** The module's fields of a unit. */
export interface WorkspaceUnit {
  /** Paths the unit creates outside the change itself. */
  workspace?: WorkspaceEntry[];
}
/** The module's fields of the job. */
export interface WorkspaceJob {
  /** Absolute folder that holds every workspace path of the job. */
  workspace_root?: string;
}
/** The module's fields at the top of `ext.drive`. */
export interface WorkspaceRecord {
  /** By item id. */
  cleanup?: Record<string, WorkspaceCleanup>;
}
/** `config.workspace`. */
export interface WorkspaceConfig {
  /** Nothing starts with less free disk than this; no limit when left out. */
  minFreeDiskBytes?: number;
}

const RESULT = {
  outcome: is.oneOf("removed", "kept"),
  bytes: is.whole,
  reason: is.text,
} satisfies ChecksOf<WorkspaceResult>;

/** Refuses a report that the state contradicts, so that a plan is never answered for a running unit. */
function assertResult(ctx: DriveContext, id: string, path: string, r: WorkspaceResult): void {
  const refuse = (why: string, fix: string): never =>
    failInput(`"${path}" of "${id}" ${why}`, fix, { items: [id] });
  const item = getItem(ctx.state, id);
  const entry = entriesOf(ctx, id).find((e) => e.path === path);
  if (!entry)
    return refuse("is not a declared workspace path", "report paths as the plan names them");
  if (entry.kind === "evidence") refuse("is evidence, which always stays", "leave it out");
  if (resultOf(ctx, id, path)?.outcome === "removed")
    refuse("is already recorded as removed", "leave it out");
  if (r.outcome === "kept") {
    if (r.reason === undefined) refuse("is kept without a reason", 'pass "reason"');
    return;
  }
  if (r.bytes === undefined)
    refuse("is removed without its size", 'pass "bytes"; 0 when nothing was there');
  if (!mayGo(ctx, item, entry)) {
    const review = openReviewOf(ctx, id);
    refuse(
      `may not be removed: the unit is ${item.status}${review ? `, its review "${review}" is open` : ""}`,
      "delete only what the current plan lists; keep it, or finish or drop the unit first",
    );
  }
  if (entriesOf(ctx, id).some((e) => e.path !== path && within(e.path, path) && stays(ctx, id, e)))
    refuse("holds a path that is kept", "report the inner path first");
}

const RESULTS = listCheck(
  recordCheck({ item: is.text, path: absolutePath, ...RESULT }, ["item", "path", "outcome"]),
);

const cleanup: DriveCeremony = {
  capability: "facilitate",
  run(ctx, input) {
    const problem = recordCheck({ results: RESULTS }, ["results"])(input);
    if (problem !== undefined)
      failInput(`cleanup input${problem}`, 'correct the input of the ceremony "cleanup"');
    const results = input["results"] as Array<WorkspaceResult & { item: string; path: string }>;
    if (results.length === 0)
      fail("no-op", "cleanup reports nothing", "pass one result for each path of the plan");
    assertPaths(ctx);
    let now = ctx;
    const named = new Set<string>();
    for (const { item, path, ...result } of results) {
      if (named.has(path))
        failInput(`"${path}" is reported twice`, "pass one result for each path");
      named.add(path);
      assertResult(now, item, path, result);
      const mine = cleanupOf(now, item);
      const drive = {
        ...now.drive,
        cleanup: {
          ...now.drive.cleanup,
          [item]: { ...mine, results: { ...mine.results, [path]: result } },
        },
      };
      now = { ...now, drive };
    }
    return { state: writeDrive(ctx.state, now.drive), data: { results } };
  },
};

/** Bytes the host has reported as removed over the whole job, read from the events. */
function removedBytes({ state }: DriveContext): number {
  let sum = 0;
  for (const { type, payload } of state.events) {
    if (type !== "drive.changed") continue;
    const { ceremony, data } = payload as { ceremony: string; data: { results?: unknown } };
    if (ceremony !== "cleanup") continue;
    for (const r of data.results as WorkspaceResult[]) if (r.outcome === "removed") sum += r.bytes!;
  }
  return sum;
}

export const workspace: DriveModule = {
  id: "workspace",
  unit: {
    workspace: listCheck(
      recordCheck({ path: absolutePath, kind: is.oneOf("temp", "build", "worktree", "evidence") }, [
        "path",
        "kind",
      ]),
    ),
  } satisfies ChecksOf<WorkspaceUnit>,
  job: { workspace_root: rootPath } satisfies ChecksOf<WorkspaceJob>,
  record: {
    cleanup: mapCheck(
      recordCheck(
        {
          run: is.whole,
          stopped: is.oneOf("partial", "released"),
          results: mapCheck(recordCheck(RESULT, ["outcome"])),
        } satisfies ChecksOf<WorkspaceCleanup>,
        ["run"],
      ),
    ),
  } satisfies ChecksOf<WorkspaceRecord>,
  config: { minFreeDiskBytes: is.count } satisfies ChecksOf<WorkspaceConfig>,

  hold({ config, facts }) {
    const min = config.workspace.minFreeDiskBytes;
    if (min === undefined) return undefined;
    const free = facts.freeDiskBytes;
    if (free === undefined || !Number.isFinite(free))
      return {
        reason: `free disk is not known; at least ${min} bytes are needed`,
        fix: "measure it and pass it as freeDiskBytes",
      };
    if (free >= min) return undefined;
    return {
      reason: `free disk is ${free} bytes; at least ${min} are needed`,
      fix: "delete what report().workspace.remove lists, or free space another way",
    };
  },

  brief(ctx, item) {
    return entriesOf(ctx, item.id).map((e) => {
      const line = `Your ${e.kind} path: ${e.path}`;
      if (e.kind === "evidence" || stays(ctx, item.id, e)) return `${line} (stays)`;
      // of the run before this one, so it is read as it was recorded
      const gone = ctx.drive.cleanup?.[item.id]?.results?.[e.path]?.outcome === "removed";
      const when = e.kind === "worktree" ? "the unit is finished" : "this run ends";
      return `${line} (may be deleted once ${when}${gone ? "; deleted after an earlier run" : ""})`;
    });
  },

  // at each handoff: a longer ref would only be refused once a unit declares a temp or build path
  complete: (_ctx, { id }, { produced }) =>
    produced.flatMap(({ ref }) =>
      ref.length > MAX_TEXT
        ? [
            violation(
              "drive-workspace",
              `the ref "${ref.slice(0, 80)}..." of "${id}" has ${ref.length} characters: too long`,
              `use at most ${MAX_TEXT}; put a long text into a file and hand off its path`,
              id,
            ),
          ]
        : [],
    ),

  settle(ctx, { exits }) {
    assertPaths(ctx);
    const all = { ...ctx.drive.cleanup };
    let changed = false;
    for (const { item: id, how } of exits) {
      if (!Object.hasOwn(all, id) && entriesOf(ctx, id).length === 0) continue;
      changed = true;
      const { run, results } = cleanupOf(ctx, id);
      // the item may have started again before this call, and even have ended that run
      const { transitions } = getItem(ctx.state, id);
      const last = transitions.filter((t) => atWork(t.from) !== atWork(t.to)).at(-1);
      const waits = last?.to.status === "todo" || last?.to.status === "review";
      const stopped = (how === "partial" || how === "released") && waits ? how : undefined;
      delete all[id];
      if (stopped || results)
        all[id] = { run, ...(stopped ? { stopped } : {}), ...(results ? { results } : {}) };
    }
    return changed ? writeDrive(ctx.state, { ...ctx.drive, cleanup: all }) : ctx.state;
  },

  close(ctx) {
    return removalPlan(ctx).map(({ item, path, kind }) =>
      violation(
        "drive-workspace",
        `the ${kind} path "${path}" of "${item}" is neither removed nor kept`,
        `delete "${path}" or keep it with a reason, and report it with the ceremony cleanup`,
        item,
      ),
    );
  },

  ceremonies: { cleanup },

  /** `remove` is the removal plan; with the fact `listKept` it has the kept paths too. */
  report: (ctx) => ({
    remove: removalPlan(ctx, ctx.facts.listKept === true),
    kept: Object.keys(ctx.drive.units).flatMap((id) =>
      entriesOf(ctx, id).flatMap((e) => {
        const r = resultOf(ctx, id, e.path);
        return r?.outcome === "kept" ? [{ item: id, ...e, ...r }] : [];
      }),
    ),
    removedBytes: removedBytes(ctx),
  }),
};
