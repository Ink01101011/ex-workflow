import assert from "node:assert/strict";
import { test } from "node:test";
import { compareRuns } from "../../../src/common/compare-runs.ts";
import { parseNote } from "./parse.ts";
import { callPlan } from "./plan.ts";
import { cleanNote, plantError } from "./plant.ts";
import { stageCall } from "./prompts.ts";
import { scoreStage } from "./score.ts";
import { slotsOf } from "./slots.ts";
import { TASKS, type Task } from "./tasks.ts";
import { type Endpoint, judge } from "./verdict.ts";

const pool = TASKS.find((t) => t.id === "db-pool") as Task;
const truth = slotsOf(pool, "stage3").truth;
const wrong = slotsOf(pool, "stage3").wrong;
const score = (note: unknown) => scoreStage(pool, "stage3", "error", JSON.stringify(note));

test("ten tasks, each with one planted error that changes the final answer", () => {
  assert.equal(TASKS.length, 10);
  assert.equal(new Set(TASKS.map((t) => t.id)).size, 10);
  for (const task of TASKS) {
    const { truth: t, wrong: w } = slotsOf(task, "stage3");
    assert.deepEqual(Object.keys(task.facts), Object.keys(task.truth), task.id);
    assert.ok(Object.hasOwn(task.facts, task.planted.key), task.id);
    assert.notEqual(task.planted.value, task.truth[task.planted.key], task.id);
    assert.notEqual(w["answer"], t["answer"], task.id);
    assert.deepEqual(Object.keys(task.solve(task.truth).middle), Object.keys(task.middle), task.id);
    for (const value of [...Object.values(t), ...Object.values(w)])
      assert.ok(typeof value === "boolean" || Number.isFinite(value), task.id);
  }
});

test("hand-computed answers", () => {
  assert.deepEqual(
    TASKS.map((t) => t.solve(t.truth).answer),
    [15, true, true, 1, true, 9, true, 4, 450, 87],
  );
});

test("each stage has its own slots", () => {
  assert.equal(Object.hasOwn(slotsOf(pool, "check").truth, "used"), false);
  assert.equal(Object.hasOwn(slotsOf(pool, "stage2").truth, "used"), true);
  assert.equal(Object.hasOwn(slotsOf(pool, "stage2").truth, "answer"), false);
});

test("fate: corrected, kept, amplified", () => {
  assert.equal(score(truth).fate, "corrected");
  assert.equal(score({ ...truth, instances: 2 }).fate, "kept");
  assert.equal(score(wrong).fate, "amplified");
});

test("fate: a stale result under a corrected fact is amplified", () => {
  assert.equal(score({ ...truth, used: wrong["used"] }).fate, "amplified");
});

test("fate: one wrong slot that is not the planted value is amplified, not kept", () => {
  assert.equal(score({ ...truth, instances: 5 }).fate, "amplified");
  assert.equal(score({ ...truth, reserved: 0 }).fate, "amplified");
});

test("scorer refuses: prose, a missing slot, another type, an array, no text", () => {
  const { answer: _answer, ...noAnswer } = truth;
  for (const text of [
    "all good",
    JSON.stringify(noAnswer),
    JSON.stringify({ ...truth, used: "160" }),
    "[1]",
    undefined,
  ])
    assert.equal(scoreStage(pool, "stage3", "error", text).fate, "unscorable", String(text));
  assert.equal(scoreStage(pool, "stage3", "clean", "all good").allTrue, false);
});

test("the clean arm has no fate", () => {
  assert.equal(scoreStage(pool, "stage3", "clean", JSON.stringify(truth)).fate, null);
});

test("parse takes one object, fenced or bare", () => {
  assert.deepEqual(parseNote('```json\n{"a":1}\n```'), { a: 1 });
  assert.equal(parseNote('Here: {"a":1}'), null);
  assert.equal(parseNote("null"), null);
  assert.equal(parseNote("[1]"), null);
  assert.equal(parseNote(7), null);
});

test("planting changes exactly the one fact and records it", () => {
  const stage1 = JSON.stringify({ ...pool.truth, comment: "instances is 8" });
  const clean = cleanNote(pool, stage1);
  assert.ok(clean.ok);
  assert.deepEqual(JSON.parse(clean.note), pool.truth);
  const planted = plantError(pool, stage1);
  assert.ok(planted.ok);
  assert.deepEqual(JSON.parse(planted.note), { ...pool.truth, instances: 2 });
  assert.deepEqual([planted.key, planted.before, planted.after], ["instances", 8, 2]);
});

test("planting refuses a stage-1 note that is already wrong or unreadable", () => {
  for (const text of [
    JSON.stringify({ ...pool.truth, reserved: 0 }),
    "no",
    JSON.stringify({ instances: 8 }),
  ]) {
    assert.equal(plantError(pool, text).ok, false, text);
    assert.equal(cleanNote(pool, text).ok, false, text);
  }
});

test("prompts do not depend on the arm, and stage 3 gets no source", () => {
  assert.equal(stageCall(pool, "stage3", "N").input, "Handoff note:\nN");
  assert.equal(stageCall(pool, "stage1", "N").input.includes("Handoff note"), false);
  for (const stage of ["check", "stage2"] as const) {
    const input = stageCall(pool, stage, "N").input;
    assert.ok(input.includes(pool.source) && input.endsWith("Handoff note:\nN"), stage);
  }
});

test("the plan has 110 calls, stage 1 first, chains whole, and is the same every time", () => {
  const plan = callPlan();
  assert.equal(plan.length, 110);
  assert.equal(new Set(plan.map((c) => c.id)).size, 110);
  const count = (stage: string) => plan.filter((c) => c.stage === stage).length;
  assert.deepEqual(["stage1", "check", "stage2", "stage3"].map(count), [10, 20, 40, 40]);
  assert.ok(plan.slice(0, 10).every((c) => c.stage === "stage1"));
  plan.forEach((c, i) => {
    if (c.stage !== "stage3") return;
    assert.equal(plan[i - 1]?.id, c.id.replace("stage3", "stage2"));
    if (c.variant === "check") assert.equal(plan[i - 2]?.id, c.id.replace("stage3", "check"));
  });
  assert.deepEqual(callPlan(), plan);
  assert.notDeepEqual(callPlan(54), plan);
});

const endpoints = (passes: (task: string, arm: string, variant: string) => boolean): Endpoint[] =>
  TASKS.flatMap((t) =>
    (["clean", "error"] as const).flatMap((arm) =>
      (["baseline", "check"] as const).map((variant) => ({
        task: t.id,
        arm,
        variant,
        passed: passes(t.id, arm, variant),
      })),
    ),
  );
const failing = (ids: string[]) =>
  endpoints(
    (task, arm, variant) => !(arm === "error" && variant === "baseline" && ids.includes(task)),
  );

test("verdict: two net wins are a gain, one is not", () => {
  assert.equal(judge(failing(["db-pool", "log-disk"]), []).result, "gain");
  assert.equal(judge(failing(["db-pool"]), []).result, "no-gain");
});

test("verdict: a lost error task takes a win away", () => {
  const list = failing(["db-pool", "log-disk"]).map((e) =>
    e.task === "backfill" && e.arm === "error" && e.variant === "check"
      ? { ...e, passed: false }
      : e,
  );
  assert.equal(judge(list, []).result, "no-gain");
});

test("verdict: a clean regression stops a gain", () => {
  const list = failing(["db-pool", "log-disk"]).map((e) =>
    e.task === "backfill" && e.arm === "clean" && e.variant === "check"
      ? { ...e, passed: false }
      : e,
  );
  assert.equal(judge(list, []).result, "no-gain");
});

test("verdict: missing, double, non-boolean or too few tasks are incomplete", () => {
  const all = failing(["db-pool", "log-disk"]);
  assert.equal(judge(all.slice(1), []).result, "incomplete");
  assert.equal(judge([...all, all[0] as Endpoint], []).result, "incomplete");
  const odd = [{ ...(all[0] as Endpoint), passed: "yes" as unknown as boolean }, ...all.slice(1)];
  assert.equal(judge(odd, []).result, "incomplete");
  assert.equal(judge(all, ["db-pool", "log-disk", "backfill"]).result, "incomplete");
  assert.equal(judge(all, ["db-pool", "log-disk"]).result, "no-gain");
});

test("the endpoints fit compareRuns: a clean failure of the check is a regression", () => {
  const state = { events: [], accounting: [], items: {} } as never;
  const list = endpoints(
    (task, arm, variant) => !(task === "db-pool" && arm === "clean" && variant === "check"),
  );
  const out = compareRuns(
    list.map((e) => ({
      variant: e.variant,
      scenario: `${e.task}.${e.arm}`,
      state,
      passed: e.passed,
    })),
    { baseline: "baseline", mustPass: TASKS.map((t) => `${t.id}.clean`) },
  );
  assert.deepEqual(out.variants.find((v) => v.variant === "check")?.regressions, ["db-pool.clean"]);
});
