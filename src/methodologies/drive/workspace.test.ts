// Workspace and disk (spec 33.6): which paths are refused, what the removal plan lists and what the
// host's report changes.
import { test } from "node:test";
import assert from "node:assert/strict";
import { WorkflowError } from "../../core/errors.ts";
import { clearBlocker, raiseBlocker } from "../../core/items/blockers.ts";
import { moveItem } from "../../core/items/move.ts";
import { releaseItem } from "../../core/items/release.ts";
import type { Verdict } from "../../core/types.ts";
import { call, finish, openJob, start, T0 } from "./fixtures.ts";
import type { DriveWorkflow } from "./hooks.ts";
import { drive } from "./index.ts";
import type { DriveJob } from "./state.ts";
import type { NewDriveUnit } from "./units.ts";
import type { WorkspaceEntry } from "./workspace.ts";
import type { Removal } from "./workspace-plan.ts";

const ROOT = "/scratch/job1";
type Kind = WorkspaceEntry["kind"];
const unit = (id: string, ...paths: Array<[string, Kind]>): NewDriveUnit => ({
  item: { id, title: id },
  unit: { workspace: paths.map(([path, kind]) => ({ path, kind })) },
});
const open = (units: NewDriveUnit[], job: Partial<DriveJob> = {}, config = {}) =>
  openJob(units, { config, job: { id: "job1", goal: "g", workspace_root: ROOT, ...job } });
const m = drive();
const report = (s: DriveWorkflow) =>
  m.report!(s)["workspace"] as {
    remove: Removal[];
    kept: Array<Removal & { reason: string }>;
    removedBytes: number;
  };
const plan = (s: DriveWorkflow) => report(s).remove.map((r) => r.path);
const answer = (s: DriveWorkflow, ...results: Array<Record<string, unknown>>) =>
  call(s, m, "cleanup", { results });
const gone = (item: string, path: string, bytes = 1) => ({ item, path, outcome: "removed", bytes });
const keep = (item: string, path: string, reason = "needed") => ({
  item,
  path,
  outcome: "kept",
  reason,
});
const refused =
  (message: RegExp, code = "invalid-input") =>
  (e: unknown) =>
    e instanceof WorkflowError && e.code === code && message.test(e.message);
const release = (s: DriveWorkflow, item: string) =>
  call(s, m, "release", { item, reason: "worker died" });

const T = `${ROOT}/a/tmp`;
const W = `${ROOT}/a/wt`;
const E = `${ROOT}/a/proof`;

test("a path that is not plainly below the root is refused", () => {
  for (const path of [
    ROOT, // the root itself
    `${ROOT}/`,
    `${ROOT}/.`,
    "/scratch",
    "/",
    "/scratch/job10/x", // a neighbour with the same start
    "/scratch/job10x",
    "/scratch/JOB1/x",
    "/etc/passwd",
    "a/tmp",
    "",
    " ",
    `${ROOT}/..`,
    `${ROOT}/../job2`,
    `${ROOT}/a/../../job2`,
    `${ROOT}/a/./b`,
    `${ROOT}//b`,
    `${ROOT}/a/`,
    `${ROOT}/a...`,
    `${ROOT}/a `,
    ` ${ROOT}/a`,
    `${ROOT}/a/ /b`,
    `${ROOT}/a\\..\\..\\x`,
    `${ROOT}/a\n/etc`,
    `${ROOT}/a\0b`,
    `${ROOT}/link -> /etc`,
    `${ROOT}/%2e%2e/x`,
    `${ROOT}/\u2024\u2024/x`,
    `${ROOT}/cafe\u0301`,
    `${ROOT}/*`,
    `${ROOT}/{a,b}`,
    `${ROOT}/$HOME`,
    `${ROOT}/a;b`,
    `${ROOT}/-rf`,
    `${ROOT}/~`,
    `${ROOT}/a/.git`,
    `${ROOT}/.GIT/objects`,
    `${ROOT}/.workflow/state.json`,
    `file://${ROOT}/a`,
    `C:${ROOT}/a`,
  ])
    assert.throws(() => open([unit("A", [path, "temp"])]), refused(/./), JSON.stringify(path));
  for (const path of [T, `${ROOT}/a-1_b.c+d@e=f,g`, `${ROOT}/.cache/x`])
    assert.ok(open([unit("A", [path, "temp"])]));
  const win = open([unit("A", ["C:/work/j/tmp", "temp"])], { workspace_root: "C:/work/j" });
  assert.equal(win.items["A"]!.status, "todo");
});

test("a root is absolute, plain and not a top folder", () => {
  for (const workspace_root of [
    "/",
    "//",
    "/tmp",
    "/tmp/",
    "C:/",
    "C:/work",
    "tmp/job",
    "~/job",
    "/a/../b",
    "/a/b/",
    "/a/b/.",
    "\\\\srv\\share",
    "//srv/share",
    "/a/b\nc",
    "/a/b\\..\\c",
    "/w/job/.git",
    "/w/.GIT/worktrees/x",
    "/w/job/.workflow",
    "/w/GIT~1/x",
    "/w/.g\u200cit/x",
  ])
    assert.throws(() => open([], { workspace_root }), refused(/workspace_root/), workspace_root);
  assert.ok(open([], { workspace_root: "/Work files/งาน/job" }));
  assert.throws(() => openJob([unit("A", [T, "temp"])]), refused(/has no root to lie in/));
});

test("no two entries may share or hold each other's paths", () => {
  const pairs: Array<[NewDriveUnit[], RegExp]> = [
    [[unit("A", [T, "temp"]), unit("B", [T, "temp"])], /of "B" is already declared by "A"/],
    [
      [unit("A", [T, "temp"]), unit("B", [T.toUpperCase().replace("/SCRATCH/JOB1", ROOT), "temp"])],
      /already declared/,
    ],
    [[unit("A", [T, "temp"], [T, "evidence"])], /already declared by "A"/],
    [
      [unit("A", [`${ROOT}/a`, "temp"]), unit("B", [T, "temp"])],
      /of "B" \(temp\) lies in .* of "A"/,
    ],
    [
      [unit("A", [T, "temp"]), unit("B", [`${ROOT}/a`, "temp"])],
      /of "A" \(temp\) lies in .* of "B"/,
    ],
    [[unit("A", [W, "worktree"]), unit("B", [`${W}/dist`, "build"])], /of "B" \(build\)/],
    [[unit("A", [T, "temp"], [`${T}/x/log`, "evidence"])], /\(evidence\) lies in/],
    [[unit("A", [W, "worktree"], [`${W}/log`, "evidence"])], /\(evidence\) lies in/],
    [[unit("A", [T, "temp"], [`${T}/wt`, "worktree"])], /\(worktree\) lies in/],
    [[unit("A", [E, "evidence"], [`${E}/tmp`, "temp"])], /\(temp\) lies in/],
    // the folder between them is another unit's
    [[unit("A", [`${W}/x/y`, "temp"], [W, "worktree"]), unit("B", [`${W}/x`, "temp"])], /lies in/],
  ];
  for (const [units, message] of pairs) assert.throws(() => open(units), refused(message));
  assert.ok(open([unit("A", [T, "temp"]), unit("B", [`${T}2`, "temp"])]));
  // through update as well, and the state given is not changed
  const s = open([unit("A", [T, "temp"]), unit("B")]);
  const before = structuredClone(s);
  assert.throws(
    () => call(s, m, "update", { units: { B: { workspace: [{ path: T, kind: "temp" }] } } }),
    refused(/already declared by "A"/),
  );
  // moving the root away from under the entries
  assert.throws(
    () => call(s, m, "update", { job: { workspace_root: "/scratch/job2" } }),
    refused(/not below the workspace root/),
  );
  assert.deepEqual(s, before);
});

test("a path that holds the repository, a brief or handed-off proof is refused", () => {
  const holding = [unit("A", [T, "temp"])];
  for (const repo of [T, `${T}/repo`, `${T.toUpperCase()}/repo`])
    assert.throws(() => open(holding, { repo }), refused(/holds the job's repository/), repo);
  assert.ok(open(holding, { repo: `${ROOT}/a` }));
  assert.throws(
    () => open([...holding, { item: { id: "B", title: "B" }, unit: { brief_path: `${T}/B.md` } }]),
    refused(/holds the brief of "B"/),
  );
  const produced = [{ kind: "log", ref: `${T}/run.log` }];
  const running = start(open([...holding, unit("B", [E, "evidence"])])).state;
  assert.throws(
    () => finish(running, "A", { produced }),
    refused(/run\.log", which "A" handed off/),
  );
  assert.throws(() => finish(running, "B", { produced }), refused(/which "B" handed off/));
  // a path that is kept may hold it
  const kept = answer(running, keep("A", T));
  assert.equal(finish(kept, "A", { produced }).state.items["A"]!.status, "done");
  // evidence cannot be turned into a temp path afterwards
  const s = finish(running, "B", { produced: [{ kind: "log", ref: `${E}/x` }] }).state;
  assert.throws(
    () => call(s, m, "update", { units: { B: { workspace: [{ path: E, kind: "temp" }] } } }),
    refused(/holds .* which "B" handed off/),
  );
});

test("another spelling does not bring the repository, a brief or proof into the plan", () => {
  const holding = [unit("A", [T, "temp"])];
  const spelled = [
    `${ROOT}/a//tmp/x`,
    `${ROOT}/x/../a/tmp/x`,
    `${ROOT}/a/./tmp/x`,
    `file://${ROOT}/a/tmp/x`,
    `file://localhost${ROOT}/a/%74mp/x`,
    `${ROOT}/a/tmp/x/`,
    "a/tmp/x",
    "~/job1/a/tmp/x",
  ];
  for (const text of spelled) {
    assert.throws(() => open(holding, { repo: text }), refused(/holds the job's repository/), text);
    assert.throws(
      () => open([...holding, { item: { id: "B", title: "B" }, unit: { brief_path: text } }]),
      refused(/holds the brief of "B"/),
      text,
    );
    assert.throws(
      () => finish(start(open(holding)).state, "A", { produced: [{ kind: "log", ref: text }] }),
      refused(/which "A" handed off/),
      text,
    );
  }
  // the repository is refused for every kind, and a folder above it too
  for (const kind of ["temp", "build", "worktree", "evidence"] as const)
    assert.throws(
      () => open([unit("A", [`${ROOT}/a`, kind])], { repo: `${ROOT}/x/../a/repo` }),
      refused(/holds the job's repository/),
    );
  // relative texts are read from the repository and from the unit's own worktree
  const s = start(
    open([unit("A", [W, "worktree"], [`${W}/dist`, "build"]), unit("B", [T, "temp"])], {
      repo: `/scratch/x/../repo`,
    }),
  ).state;
  const off = (item: string, ref: string) => finish(s, item, { produced: [{ kind: "f", ref }] });
  assert.throws(() => off("A", "dist/out.js"), refused(/dist" of "A" holds "dist\/out\.js"/));
  assert.ok(off("B", "dist/out.js"));
  assert.throws(() => off("A", "../job1/a/tmp/x"), refused(/tmp" of "B"/));
  assert.ok(off("A", "src/a.ts"));
  // a text too long to compare is refused at every handoff, also while no path can go
  const tooLong = (e: unknown) =>
    e instanceof WorkflowError &&
    e.rule === "drive-workspace" &&
    /6000 characters: too long/.test(e.message);
  assert.throws(() => off("A", "x/".repeat(3000)), tooLong);
  const kept = start(open([unit("A", [E, "evidence"])])).state;
  assert.throws(
    () => finish(kept, "A", { produced: [{ kind: "f", ref: "x/".repeat(3000) }] }),
    tooLong,
  );
});

test("the plan lists what a unit leaves, by how it ended", () => {
  const all = (): NewDriveUnit =>
    unit("A", [T, "temp"], [`${ROOT}/a/dist`, "build"], [W, "worktree"], [E, "evidence"]);
  const ended = (verdict: Verdict) =>
    finish(start(open([all()])).state, "A", {
      verdict,
      open_questions: verdict === "escalate" ? ["?"] : [],
    }).state;
  const waiting = [T, `${ROOT}/a/dist`];
  const finished = [...waiting, W];
  assert.deepEqual(plan(open([all()])), []);
  assert.deepEqual(plan(start(open([all()])).state), []);
  assert.deepEqual(plan(ended("done")), finished);
  assert.deepEqual(plan(ended("needs-review")), finished);
  assert.deepEqual(plan(ended("partial")), waiting);
  assert.deepEqual(plan(release(start(open([all()])).state, "A")), waiting);
  for (const v of ["blocked", "escalate", "rework"] as const)
    assert.deepEqual(plan(ended(v)), [], v);
  // dropped: after a run everything; without one not the worktree, which has to be asked for by a run
  assert.deepEqual(plan(call(ended("partial"), m, "drop", { item: "A", reason: "r" })), finished);
  assert.deepEqual(plan(call(open([all()]), m, "drop", { item: "A", reason: "r" })), waiting);
  assert.deepEqual(report(ended("done")).remove[0], { item: "A", path: T, kind: "temp" });
});

test("the temp and build paths of a dropped unit that never ran are offered and owed", () => {
  const units = [unit("A", [T, "temp"], [`${ROOT}/a/dist`, "build"], [W, "worktree"])];
  const s = call(open(units), m, "drop", { item: "A", reason: "r" });
  assert.deepEqual(plan(s), [T, `${ROOT}/a/dist`]);
  assert.throws(() => call(s, m, "close"), refused(/neither removed nor kept/, "rule-violation"));
  assert.throws(() => answer(s, gone("A", W)), refused(/may not be removed: the unit is dropped/));
  const clean = answer(s, gone("A", T, 0), gone("A", `${ROOT}/a/dist`, 0));
  assert.equal(call(clean, m, "close").iterations[0]!.outcome, "completed");
  // a finished unit without a run still has made nothing
  const done = moveItem(open(units), "A", { status: "done" }, "human", T0);
  assert.deepEqual(plan(done), []);
});

test("a unit that runs again takes its paths back", () => {
  let s = release(start(open([unit("A", [T, "temp"])])).state, "A");
  assert.deepEqual(plan(s), [T]);
  s = start(s).state;
  assert.deepEqual(plan(s), []);
  assert.throws(
    () => answer(s, gone("A", T)),
    refused(/may not be removed: the unit is in_progress/),
  );
  // escalate after a partial run: the older end no longer counts
  s = finish(s, "A", { verdict: "escalate", open_questions: ["?"] }).state;
  assert.deepEqual(plan(s), []);
});

test("a release past the ceremonies, a restart and a blocker leave nothing to delete", () => {
  let s = releaseItem(
    start(open([unit("A", [T, "temp"]), unit("B")])).state,
    m,
    { item: "A", by: "human", reason: "died" },
    T0,
  ).state;
  s = start(s).state;
  s = finish(s, "B").state;
  assert.deepEqual(plan(s), []);
  s = raiseBlocker(s, "A", "r", "human", "human", T0);
  assert.deepEqual(plan(s), []);
});

test("a deleted path is asked for again after the next run; a kept one is not", () => {
  const K = `${ROOT}/a/keep`;
  let s = release(start(open([unit("A", [T, "temp"], [K, "temp"])])).state, "A");
  s = answer(s, gone("A", T, 10), keep("A", K));
  assert.deepEqual(plan(s), []);
  assert.throws(() => answer(s, gone("A", T)), refused(/already recorded as removed/));
  const again = start(s);
  assert.match(again.briefs[0]!.invariants.join("\n"), /a\/tmp .*deleted after an earlier run/);
  assert.match(again.briefs[0]!.invariants.join("\n"), /a\/keep \(stays\)/);
  s = finish(again.state, "A").state;
  assert.deepEqual(plan(s), [T]);
  s = answer(s, gone("A", T, 5));
  assert.equal(report(s).removedBytes, 15);
  assert.deepEqual(report(s).kept, [
    { item: "A", path: K, kind: "temp", outcome: "kept", reason: "needed" },
  ]);
  // a drop without a new run does not ask again
  let d = release(start(open([unit("A", [T, "temp"])])).state, "A");
  d = call(answer(d, gone("A", T)), m, "drop", { item: "A", reason: "r" });
  assert.deepEqual(plan(d), []);
  // one straight out of a run does
  d = release(start(open([unit("A", [T, "temp"]), unit("B")])).state, "A");
  d = moveItem(start(answer(d, gone("A", T))).state, "A", { status: "dropped" }, "human", T0);
  assert.deepEqual(plan(finish(d, "B").state), [T]);
});

test("what is recorded about a run does not speak for the next one", () => {
  const first = release(start(open([unit("A", [T, "temp"])])).state, "A");
  const again = (s: DriveWorkflow) => raiseBlocker(start(s).state, "A", "r", "human", "human", T0);
  // deleted after the first run, and there again after the second
  const dropped = call(again(answer(first, gone("A", T))), m, "drop", { item: "A", reason: "r" });
  assert.deepEqual(plan(dropped), [T]);
  assert.throws(
    () => call(dropped, m, "close"),
    refused(/neither removed nor kept/, "rule-violation"),
  );
  assert.deepEqual(plan(answer(dropped, gone("A", T))), []);
  // not deleted, and the second run ended in a blocker: nothing is offered
  const cleared = clearBlocker(again(first), "A", "A-b1", "human", T0);
  assert.equal(cleared.items["A"]!.status, "todo");
  assert.deepEqual(plan(cleared), []);
  // what is kept stays kept
  const kept = call(again(answer(first, keep("A", T))), m, "drop", { item: "A", reason: "r" });
  assert.deepEqual(plan(kept), []);
  // released, started and blocked before the job was settled
  let late = releaseItem(
    start(open([unit("A", [T, "temp"]), unit("B")])).state,
    m,
    { item: "A", by: "human", reason: "died" },
    T0,
  ).state;
  late = finish(again(late), "B").state;
  assert.deepEqual(plan(clearBlocker(late, "A", "A-b1", "human", T0)), []);
});

test("a finished unit's worktree waits while a review of the unit is open", () => {
  const units = [
    unit("A", [W, "worktree"], [T, "temp"]),
    { item: { id: "R", title: "R", role: "reviewer" }, unit: { reviews: ["A"] } },
  ];
  const s = finish(start(open(units)).state, "A").state;
  assert.deepEqual(plan(s), [T]);
  assert.throws(() => answer(s, gone("A", W)), refused(/unit is done, its review "R" is open/));
  assert.deepEqual(plan(call(s, m, "drop", { item: "R", reason: "r" })), [W, T]);
  const running = start(s).state;
  assert.deepEqual(plan(running), [T]);
  assert.deepEqual(plan(finish(running, "R", { verdict: "partial", notes: "half" }).state), [T]);
  assert.deepEqual(plan(finish(running, "R").state), [W, T]);
});

test("a worktree waits for what is kept inside it, and comes after what is not", () => {
  const B = `${W}/dist`;
  const s = finish(start(open([unit("A", [W, "worktree"], [B, "build"])])).state, "A").state;
  assert.deepEqual(plan(s), [B, W]);
  const kept = answer(s, keep("A", B));
  assert.deepEqual(plan(kept), []);
  assert.throws(() => answer(kept, gone("A", W)), refused(/holds a path that is kept/));
  assert.deepEqual(plan(answer(kept, gone("A", B), gone("A", W))), []);
  assert.deepEqual(plan(answer(s, gone("A", B))), [W]);
  // an unfinished unit gives up the build in its worktree, not the worktree
  const half = release(start(open([unit("A", [W, "worktree"], [B, "build"])])).state, "A");
  assert.deepEqual(plan(half), [B]);
  assert.throws(() => answer(half, gone("A", W)), refused(/may not be removed: the unit is todo/));
});

test("the job closes when every path is removed or kept with a reason", () => {
  const s = finish(start(open([unit("A", [T, "temp"], [E, "evidence"])])).state, "A").state;
  assert.throws(
    () => call(s, m, "close"),
    refused(
      /temp path "\/scratch\/job1\/a\/tmp" of "A" is neither removed nor kept/,
      "rule-violation",
    ),
  );
  assert.equal(call(answer(s, gone("A", T)), m, "close").iterations[0]!.outcome, "completed");
  assert.equal(call(answer(s, keep("A", T)), m, "close").iterations[0]!.outcome, "completed");
  const cancelled = call(s, m, "close", { cancel: true, reason: "r" });
  assert.deepEqual(plan(cancelled), [T]);
});

test("a report the state contradicts is refused as a whole", () => {
  const s = finish(
    start(open([unit("A", [T, "temp"], [E, "evidence"]), unit("B")]), m).state,
    "A",
  ).state;
  const bad: Array<[Record<string, unknown>[], RegExp, string?]> = [
    [[], /reports nothing/, "no-op"],
    [[gone("Z", T)], /Z/, "unknown-item"],
    [[gone("B", T)], /of "B" is not a declared workspace path/],
    [[gone("A", `${ROOT}/other`)], /not a declared/],
    [[gone("A", `${T}/x`)], /not a declared/],
    [[gone("A", `${T}/`)], /results\[0\]\.path/],
    [[gone("A", E)], /is evidence/],
    [[keep("A", E)], /is evidence/],
    [[gone("A", T), keep("A", T)], /reported twice/],
    [[{ item: "A", path: T, outcome: "removed" }], /without its size/],
    [[{ item: "A", path: T, outcome: "kept" }], /without a reason/],
    [[{ ...gone("A", T), bytes: -1 }], /bytes/],
    [[{ ...gone("A", T), bytes: 1.5 }], /bytes/],
    [[gone("A", T), gone("B", T)], /./],
  ];
  for (const [results, message, code] of bad)
    assert.throws(() => answer(s, ...results), refused(message, code), JSON.stringify(results));
  assert.throws(
    () => call(s, m, "cleanup", { results: [gone("A", T)] }, "implementer"),
    refused(/./, "missing-capability"),
  );
  const done = answer(s, gone("A", T, 7));
  assert.deepEqual(done.events.at(-1)!.payload, {
    ceremony: "cleanup",
    data: { results: [gone("A", T, 7)] },
  });
  assert.deepEqual(plan(s), [T]);
  // stored and loaded
  assert.deepEqual(plan(JSON.parse(JSON.stringify(done)) as DriveWorkflow), []);
});

test("a changed state file cannot put a foreign path into the plan", () => {
  const s = finish(start(open([unit("A", [T, "temp"])])).state, "A").state;
  for (const path of ["/etc", ROOT, `${ROOT}/../x`, `${ROOT}/a/..`]) {
    const edited = JSON.parse(JSON.stringify(s)) as DriveWorkflow;
    (edited.ext!["drive"] as { units: { A: { workspace: WorkspaceEntry[] } } }).units.A.workspace =
      [{ path, kind: "temp" }];
    assert.throws(() => plan(edited), refused(/./), path);
  }
});

test("under the minimum of free disk, or without the figure, nothing starts", () => {
  const s = open([unit("A"), unit("B")], {}, { workspace: { minFreeDiskBytes: 100 } });
  const briefs = (freeDiskBytes?: number) =>
    start(s, drive(freeDiskBytes === undefined ? {} : { freeDiskBytes }));
  assert.equal(briefs(100).briefs.length, 2);
  for (const free of [99, 0, -1, Number.NaN, Number.POSITIVE_INFINITY, undefined]) {
    const r = briefs(free);
    assert.deepEqual(r.briefs, [], String(free));
    assert.match(r.skipped[0]!.detail, /free disk is/);
  }
  assert.match(briefs().skipped[0]!.detail, /not known/);
  // without a minimum the figure is not asked for
  assert.equal(start(open([unit("A")])).briefs.length, 1);
  assert.throws(
    () => m.validateConfig({ workspace: { minFreeDiskBytes: 0 } }),
    refused(/minFreeDiskBytes/, "config-invalid"),
  );
});
