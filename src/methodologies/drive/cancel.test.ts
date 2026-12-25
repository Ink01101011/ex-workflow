// A job is not cancelled over a running unit (spec 33.16).
import { test } from "node:test";
import assert from "node:assert/strict";
import { WorkflowError } from "../../core/errors.ts";
import { raiseBlocker } from "../../core/items/blockers.ts";
import { releaseItem } from "../../core/items/release.ts";
import { call, openJob, start, T0 } from "./fixtures.ts";
import type { DriveWorkflow } from "./hooks.ts";
import { drive } from "./index.ts";

const m = drive();
const open = () => openJob(["A", "B", "C"].map((id) => ({ item: { id, title: id } })));
const cancel = (s: DriveWorkflow) => call(s, m, "close", { cancel: true, reason: "r" });
const release = (s: DriveWorkflow, item: string) =>
  call(s, m, "release", { item, reason: "stopped" });

test("cancel is refused while units run; it names them and the way out", () => {
  const s = start(open(), m, 2).state;
  const before = structuredClone(s);
  assert.throws(
    () => cancel(s),
    (e) =>
      e instanceof WorkflowError &&
      e.code === "rule-violation" &&
      e.message.endsWith('job "job1" cannot be cancelled while units run: A, B') &&
      /release them.*ceremony release/.test(e.fix),
  );
  assert.deepEqual(s, before);
  assert.throws(
    () => cancel(release(s, "A")),
    (e) => e instanceof WorkflowError && e.message.endsWith("run: B"),
  );
  assert.equal(cancel(release(release(s, "A"), "B")).iterations[0]!.outcome, "cancelled");
});

test("only a unit in progress counts, however it left that", () => {
  let s = start(open(), m, 2).state;
  s = releaseItem(s, m, { item: "A", by: "human", reason: "died" }, T0).state;
  s = raiseBlocker(s, "B", "r", "human", "human", T0);
  assert.equal(cancel(s).iterations[0]!.outcome, "cancelled");
});
