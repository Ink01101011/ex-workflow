// A path the host kept can be asked for again (spec 33.16).
import { test } from "node:test";
import assert from "node:assert/strict";
import { WorkflowError } from "../../core/errors.ts";
import { call, finish, openJob, start } from "./fixtures.ts";
import type { DriveWorkflow } from "./hooks.ts";
import { drive } from "./index.ts";
import type { NewDriveUnit } from "./units.ts";
import type { WorkspaceEntry } from "./workspace.ts";
import type { Removal } from "./workspace-plan.ts";

const ROOT = "/scratch/job1";
const T = `${ROOT}/a/tmp`;
const W = `${ROOT}/a/wt`;
const B = `${W}/dist`;
const m = drive();
const again = drive({ listKept: true });
const unit = (id: string, ...paths: Array<[string, WorkspaceEntry["kind"]]>): NewDriveUnit => ({
  item: { id, title: id },
  unit: { workspace: paths.map(([path, kind]) => ({ path, kind })) },
});
const open = (units: NewDriveUnit[]) =>
  openJob(units, { job: { id: "job1", goal: "g", workspace_root: ROOT } });
const report = (s: DriveWorkflow, by = m) =>
  by.report!(s)["workspace"] as { remove: Removal[]; kept: Removal[]; removedBytes: number };
const plan = (s: DriveWorkflow, by = m) => report(s, by).remove.map((r) => r.path);
const answer = (s: DriveWorkflow, ...results: Array<Record<string, unknown>>) =>
  call(s, m, "cleanup", { results });
const gone = (item: string, path: string) => ({ item, path, outcome: "removed", bytes: 3 });
const keep = (item: string, path: string) => ({ item, path, outcome: "kept", reason: "busy" });
const refused = (message: RegExp) => (e: unknown) =>
  e instanceof WorkflowError && message.test(e.message);
const done = (...units: NewDriveUnit[]) => finish(start(open(units)).state, "A").state;

test("a kept path is listed again only when the host asks, and may then be removed", () => {
  const s = answer(done(unit("A", [T, "temp"], [W, "worktree"])), keep("A", T), keep("A", W));
  const stored = JSON.parse(JSON.stringify(s)) as DriveWorkflow;
  assert.deepEqual(plan(stored), []);
  assert.deepEqual(plan(stored, drive({ listKept: false })), []);
  assert.deepEqual(plan(stored, again), [T, W]);
  // asking changes nothing: the paths are still kept, and close does not owe them
  assert.equal(report(stored, again).kept.length, 2);
  assert.equal(call(s, again, "close").iterations[0]!.outcome, "completed");
  const after = answer(s, gone("A", T));
  assert.deepEqual(plan(after, again), [W]);
  assert.deepEqual(
    report(after).kept.map((k) => k.path),
    [W],
  );
  assert.equal(report(after).removedBytes, 3);
});

test("a kept path of a unit that may not give it up is not listed", () => {
  const s = answer(done(unit("A", [T, "temp"])), keep("A", T));
  const running = answer(start(open([unit("A", [T, "temp"])])).state, keep("A", T));
  assert.deepEqual(plan(running, again), []);
  assert.deepEqual(plan(answer(s, gone("A", T)), again), []);
});

test("what holds a kept path waits until that one is reported removed", () => {
  const units = [unit("A", [W, "worktree"], [B, "build"])];
  const s = answer(done(...units), keep("A", B));
  assert.deepEqual(plan(s, again), [B]);
  assert.throws(() => answer(s, gone("A", W)), refused(/holds a path that is kept/));
  // both kept
  const both = answer(s, keep("A", W));
  assert.deepEqual(plan(both, again), [B]);
  assert.deepEqual(plan(answer(both, gone("A", B)), again), [W]);
  // the outer one alone is kept: the inner one is in the plan as ever
  const outer = answer(done(...units), keep("A", W));
  assert.deepEqual(plan(outer), [B]);
  assert.deepEqual(plan(outer, again), [B, W]);
});

test("a path kept for what it holds is never listed again", () => {
  const units = [
    unit("A", [T, "temp"], [`${ROOT}/a/other`, "temp"]),
    { item: { id: "C", title: "C" }, unit: { brief_path: `${ROOT}/a/other/C.md` } },
  ];
  const running = start(
    openJob([unit("A", [T, "temp"])], {
      job: { id: "job1", goal: "g", workspace_root: ROOT },
    }),
  ).state;
  const s = finish(answer(running, keep("A", T)), "A", {
    produced: [{ kind: "log", ref: `${T}/run.log` }],
  }).state;
  assert.deepEqual(plan(s, again), []);
  assert.throws(() => answer(s, gone("A", T)), refused(/which "A" handed off/));
  // the same for a brief, and the other kept path of the unit is listed
  const held = answer(start(open([units[0]!])).state, keep("A", T), keep("A", `${ROOT}/a/other`));
  const briefed = call(finish(held, "A").state, m, "add", { units: [units[1]!] });
  assert.deepEqual(plan(briefed, again), [T]);
});
