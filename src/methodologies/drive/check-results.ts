// Named checks and their results (module `checks`, spec 33.7). A result belongs to one tree and one
// command: it answers for nothing else, and the same question is not asked twice.
import { fail } from "../../core/errors.ts";
import type { Handoff, Violation, WorkItem } from "../../core/types.ts";
import { is, recordCheck, type ChecksOf } from "./fields.ts";
import type { DriveCeremony, DriveContext } from "./hooks.ts";
import { unitOf, writeDrive } from "./record.ts";

export interface NamedCheck {
  command: string;
  /** It judges other work, so a pass counts only with a mutation run that it caught something in. */
  checker?: boolean;
}
/** Faults put in on purpose, and how many of them the check noticed. */
export interface MutationRun {
  made: number;
  caught: number;
}
/** What is known about one check on one tree. */
export interface CheckResult {
  check: string;
  tree: string;
  /** The command that ran; a result of an earlier command does not count. */
  command: string;
  /** The last run. */
  passed: boolean;
  runs: number;
  /** Runs that failed. With `passed` it shows a check that does not always answer the same. */
  failures: number;
  mutants?: MutationRun;
  by: string;
  at: string;
}

const MUTANTS = recordCheck({ made: is.whole, caught: is.whole } satisfies ChecksOf<MutationRun>, [
  "made",
  "caught",
]);
export const CHECK = recordCheck(
  { command: is.text, checker: is.flag } satisfies ChecksOf<NamedCheck>,
  ["command"],
);
export const RESULT = recordCheck(
  {
    check: is.text,
    tree: is.text,
    command: is.text,
    passed: is.flag,
    runs: is.count,
    failures: is.whole,
    mutants: MUTANTS,
    by: is.text,
    at: is.text,
  } satisfies ChecksOf<CheckResult>,
  ["check", "tree", "command", "passed", "runs", "failures", "by", "at"],
);
const INPUT = recordCheck({ check: is.text, tree: is.text, passed: is.flag, mutants: MUTANTS }, [
  "check",
  "tree",
]);

const checkOf = ({ drive }: DriveContext, name: string): NamedCheck => {
  const all = drive.job.checks ?? {};
  return Object.hasOwn(all, name)
    ? all[name]!
    : fail(
        "invalid-input",
        `no check ${JSON.stringify(name)}; the job has: ${Object.keys(all).join(", ") || "(none)"}`,
        "add it to job.checks with the ceremony open or update",
      );
};

/** The result of a check on a tree, unless it came from another command. */
function resultOf(ctx: DriveContext, name: string, tree: string): CheckResult | undefined {
  const { command } = checkOf(ctx, name);
  return ctx.drive.check_results?.find(
    (r) => r.check === name && r.tree === tree && r.command === command,
  );
}

type Standing =
  | { is: "passed" }
  /** Not known yet: something must run. */
  | { is: "due"; need: "run" | "mutation run" }
  /** Known, and not good: running it again on this tree is no way out. */
  | { is: "failed"; why: string };

function standing(ctx: DriveContext, name: string, tree: string): Standing {
  const result = resultOf(ctx, name, tree);
  if (!result) return { is: "due", need: "run" };
  if (!result.passed) return { is: "failed", why: "failed" };
  if (checkOf(ctx, name).checker) {
    const { made, caught } = result.mutants ?? { made: 0, caught: 0 };
    if (made === 0) return { is: "due", need: "mutation run" };
    if (caught === 0) return { is: "failed", why: `caught none of ${made} mutants` };
  }
  return { is: "passed" };
}

const WORDS = {
  run: "has not run",
  "mutation run": "has no mutation run, and a checker needs one",
} as const;

/** Why the named checks do not all count as passed on the tree of the call. */
function unmet(ctx: DriveContext, names: readonly string[], who: string, item?: string) {
  if (names.length === 0) return [];
  const about = item === undefined ? {} : { item };
  const { tree } = ctx.facts;
  if (tree === undefined)
    return [
      {
        rule: "drive-checks",
        severity: "error" as const,
        ...about,
        message: `${who} must pass ${names.join(", ")}, and the call does not say on which tree`,
        fix: "pass the hash of the tree: drive({ tree })",
      },
    ];
  return [...new Set(names)].flatMap((name): Violation[] => {
    const now = standing(ctx, name, tree);
    if (now.is === "passed") return [];
    return [
      {
        rule: "drive-checks",
        severity: "error",
        ...about,
        message: `check "${name}" ${now.is === "due" ? WORDS[now.need] : now.why} on tree ${tree}`,
        fix:
          now.is === "due"
            ? `run ${JSON.stringify(checkOf(ctx, name).command)} and record it with the ceremony "check"`
            : "correct the work or the check, and record the result of the new tree",
      },
    ];
  });
}

function complete(ctx: DriveContext, item: WorkItem, handoff: Handoff): Violation[] {
  const verdict = handoff.verdict ?? "done";
  if (verdict !== "done" && verdict !== "needs-review") return [];
  return unmet(ctx, unitOf(ctx.drive, item.id).checks ?? [], `"${item.id}"`, item.id);
}
const close = (ctx: DriveContext): Violation[] =>
  unmet(ctx, ctx.drive.job.close_checks ?? [], "the job");

function verify(ctx: DriveContext): void {
  for (const name of ctx.drive.job.close_checks ?? []) checkOf(ctx, name);
  for (const unit of Object.values(ctx.drive.units))
    for (const name of unit.checks ?? []) checkOf(ctx, name);
}

function brief(ctx: DriveContext, item: WorkItem): string[] {
  const { tree } = ctx.facts;
  return [...new Set(unitOf(ctx.drive, item.id).checks)].map((name) => {
    const { command, checker } = checkOf(ctx, name);
    if (tree !== undefined && standing(ctx, name, tree).is === "passed")
      return `Check "${name}" has passed on tree ${tree}: run it again only if you change the tree`;
    const extra = checker ? ", with a mutation run (mutants made, mutants caught)" : "";
    return `Check "${name}" must pass on the tree you hand over${extra}: ${command}`;
  });
}

const open = (i: WorkItem) => i.status !== "done" && i.status !== "dropped";

function report(ctx: DriveContext): Record<string, unknown> {
  const { state, drive, facts } = ctx;
  const { tree } = facts;
  const all = Object.entries(drive.job.checks ?? {});
  const units = Object.values(state.items).filter(open);
  // while a unit is open the last tree does not exist yet, so its checks are still to run
  const last = units.length === 0 ? tree : undefined;
  const now = all.map(([name]) => ({
    name,
    now: tree === undefined ? undefined : standing(ctx, name, tree),
  }));
  return {
    /** How often each check will still run: once for each open unit that names it, and at the close. */
    plan: all.map(([name, { command }]) => ({
      name,
      command,
      runs:
        units.filter((i) => unitOf(drive, i.id).checks?.includes(name)).length +
        (drive.job.close_checks?.includes(name) &&
        (last === undefined || standing(ctx, name, last).is === "due")
          ? 1
          : 0),
      recorded: (drive.check_results ?? [])
        .filter((r) => r.check === name)
        .reduce((sum, r) => sum + r.runs, 0),
    })),
    /** What is known about the tree of the call. */
    tree:
      tree === undefined
        ? null
        : {
            hash: tree,
            due: now.flatMap((x) =>
              x.now?.is === "due" ? [{ name: x.name, need: x.now.need }] : [],
            ),
            passed: now.flatMap((x) => (x.now?.is === "passed" ? [x.name] : [])),
            failed: now.flatMap((x) =>
              x.now?.is === "failed" ? [{ name: x.name, why: x.now.why }] : [],
            ),
          },
    /** Checks that both passed and failed on one tree. */
    unstable: (drive.check_results ?? [])
      .filter((r) => r.failures > 0 && r.failures < r.runs)
      .map(({ check, tree: hash, runs, failures }) => ({ check, tree: hash, runs, failures })),
  };
}

const ceremonies: Record<string, DriveCeremony> = {
  /** Records one run, `{ check, tree, passed, mutants? }`, or only the mutation run of a known result. */
  check: {
    capability: "facilitate",
    run(ctx, input, { by, at }) {
      const problem = INPUT(input);
      if (problem !== undefined)
        fail(
          "invalid-input",
          `check input${problem}`,
          'pass e.g. { "check": "lint", "tree": "<hash>", "passed": true }',
        );
      const { check, tree, passed, mutants } = input as unknown as Pick<
        CheckResult,
        "check" | "tree" | "mutants"
      > & { passed?: boolean };
      if (mutants && mutants.caught > mutants.made)
        fail(
          "invalid-input",
          `check input.mutants says ${mutants.caught} caught of ${mutants.made} made`,
          "count each mutant once",
        );
      const { command } = checkOf(ctx, check);
      const before = resultOf(ctx, check, tree);
      const verdict = passed ?? (mutants && before?.passed);
      if (verdict === undefined)
        fail(
          "invalid-input",
          `check input does not say whether "${check}" passed on tree ${tree}`,
          'pass "passed"; only a mutation run of a result that is recorded may leave it out',
        );
      // the mutation run is about the tree too, so it may be recorded apart from the check's own run
      const mutation = mutants ?? before?.mutants;
      const result: CheckResult = {
        check,
        tree,
        command,
        passed: verdict,
        runs: (before?.runs ?? 0) + (passed === undefined ? 0 : 1),
        failures: (before?.failures ?? 0) + (passed === false ? 1 : 0),
        ...(mutation && { mutants: mutation }),
        by,
        at,
      };
      // one entry per check and tree: an entry of an older command goes too, the events keep it
      const rest = (ctx.drive.check_results ?? []).filter(
        (r) => r.check !== check || r.tree !== tree,
      );
      return {
        state: writeDrive(ctx.state, { ...ctx.drive, check_results: [...rest, result] }),
        data: { check, tree, command, passed: verdict, mutants: mutants ?? null },
        warnings:
          before && before.passed !== verdict
            ? [
                {
                  rule: "drive-check-unstable",
                  severity: "warning",
                  message: `check "${check}" ${before.passed ? "passed" : "failed"} before on the same tree ${tree}; the last run counts`,
                  fix: "find out why it does not always answer the same",
                },
              ]
            : [],
      };
    },
  },
};

export const namedChecks = { verify, brief, complete, close, report, ceremonies };
