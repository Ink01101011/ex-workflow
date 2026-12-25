import { test } from "node:test";
import assert from "node:assert/strict";
import { correctAccounting } from "../../core/accounting.ts";
import { raiseBlocker, clearBlocker } from "../../core/items/blockers.ts";
import { moveItem } from "../../core/items/move.ts";
import { next as nextBrief } from "../../core/brief.ts";
import { complete } from "../../core/complete.ts";
import { releaseItem } from "../../core/items/release.ts";
import { WorkflowError } from "../../core/errors.ts";
import type { Handoff } from "../../core/types.ts";
import { DRIVE_DEFINITIONS } from "../../schema/generated.ts";
import { validate } from "../../schema/index.ts";
import { call, openJob, start, T0, type Drive } from "./fixtures.ts";
import type { DriveWorkflow } from "./hooks.ts";
import { drive } from "./index.ts";
import type { DriveState, DriveUnit } from "./state.ts";
import { runsCheck, type DriveAccounting, type RunFacts } from "./usage-runs.ts";

const m: Drive = drive();
const T1 = "2026-12-25T01:00:00.000Z";
const T2 = "2026-12-25T02:00:00.000Z";
const T3 = "2026-12-25T03:00:00.000Z";
const u = (id: string, unit: DriveUnit = {}, ...dependsOn: string[]) => ({
  item: { id, title: id, dependsOn },
  unit,
});
const est = (tokens: number, durationMs?: number): DriveUnit => ({
  estimate: durationMs === undefined ? { tokens } : { tokens, durationMs },
});
const refused = (code: string, message: RegExp) => (e: unknown) =>
  e instanceof WorkflowError && e.code === code && message.test(e.message) && e.fix !== "";
const spent = (s: DriveWorkflow) => s.iterations[0]!.spent;
const runsOf = (s: DriveWorkflow) => (s.ext!["drive"] as DriveState).runs ?? [];
interface Row {
  run: string;
  tokens?: number | "unknown";
  [key: string]: unknown;
}
const reportOf = (s: DriveWorkflow) =>
  m.report!(s)["usage"] as {
    tokens: Record<string, number>;
    runs: Row[];
    unknown: string[];
    overEstimate: string[];
  };
const row = (s: DriveWorkflow, run: string) => reportOf(s).runs.find((r) => r.run === run)!;

interface End {
  tokensIn?: number;
  tokensOut?: number;
  durationMs?: number;
  model?: string;
  estimate?: boolean;
  verdict?: Handoff["verdict"];
  run?: RunFacts;
  at?: string;
}
/** Ends the running item as a host does, through JSON. */
function end(state: DriveWorkflow, item: string, given: End = {}): DriveWorkflow {
  const { verdict = "done", at = T0, tokensIn = 100, tokensOut = 0, ...rest } = given;
  const role = state.items[item]!.role!;
  const acc: DriveAccounting = {
    item,
    role,
    model: "m1",
    durationMs: 1000,
    startedAt: T0,
    endedAt: at,
    tokensIn,
    tokensOut,
    ...rest,
  };
  const handoff: Handoff = {
    item,
    role,
    verdict,
    produced: [],
    notes: "n",
    do_not: [],
    open_questions: [],
  };
  return complete(JSON.parse(JSON.stringify(state)), m, handoff, acc, at).state;
}
/** Starts what is ready; the named items must be running then. */
function go(state: DriveWorkflow, ...items: string[]): DriveWorkflow {
  const s = start(state, m).state;
  for (const id of items) assert.equal(s.items[id]!.status, "in_progress", id);
  return s;
}
const again = (state: DriveWorkflow, item: string, given: End) => end(go(state, item), item, given);
const release = (s: DriveWorkflow, item: string) => call(s, m, "release", { item, reason: "died" });
const fix = (s: DriveWorkflow, input: Record<string, unknown>) => call(s, m, "usage", input);

/** Lines, report and the job's budget must tell the same story, whatever happened. */
function balanced(s: DriveWorkflow) {
  const { tokens } = reportOf(s);
  assert.equal(
    spent(s).tokens,
    tokens["actual"]! + tokens["estimated"]! + tokens["unknownCharged"]!,
  );
  assert.ok(!s.accounting.some((a) => "run" in a));
}

for (const [scope, second, total] of [
  ["cumulative", 80_000, 180_000],
  ["segment", 180_000, 280_000],
] as const)
  test(`two runs of 100k and 180k as ${scope} give ${total}`, () => {
    const run = { agent_id: "a", scope };
    let s = go(openJob([u("A")]), "A");
    s = end(s, "A", { tokensIn: 100_000, verdict: "partial", run });
    s = again(s, "A", { tokensIn: 170_000, tokensOut: 10_000, durationMs: 1500, run });
    assert.equal(spent(s).tokens, total);
    assert.equal(spent(s).turns, 2);
    assert.equal(spent(s).wallclockMs, scope === "cumulative" ? 1500 : 2500);
    assert.deepEqual(
      s.accounting.map((a) => a.tokensIn + a.tokensOut),
      [100_000, second],
    );
    assert.equal(s.accounting[1]!.tokensOut, 10_000);
    assert.deepEqual(reportOf(s).tokens, { actual: total, estimated: 0, unknownCharged: 0 });
    balanced(s);
  });

test("the largest cumulative reading is the total; a lower one adds nothing", () => {
  const run: RunFacts = { agent_id: "a", scope: "cumulative" };
  let s = end(go(openJob([u("A")]), "A"), "A", { tokensIn: 180, verdict: "partial", run });
  s = again(s, "A", { tokensIn: 100, verdict: "partial", run });
  assert.equal(spent(s).tokens, 180);
  s = again(s, "A", { tokensIn: 200, run });
  assert.equal(spent(s).tokens, 200);
  balanced(s);
});

test("an agent that goes on with another unit is charged there for its own part; other agents are apart", () => {
  let s = go(openJob([u("A"), u("B"), u("C")]), "A", "B", "C");
  s = end(s, "A", { tokensIn: 100, run: { agent_id: "a" } });
  s = end(s, "C", { tokensIn: 500, run: { agent_id: "c", scope: "cumulative" } });
  s = end(s, "B", {
    tokensIn: 150,
    tokensOut: 30,
    run: { agent_id: "a", scope: "cumulative", toolUses: 7 },
  });
  assert.equal(row(s, "B#1").tokens, 80);
  assert.equal(row(s, "C#1").tokens, 500);
  assert.equal(spent(s).tokens, 680);
  balanced(s);
});

test("an agent's runs count in the order they ended, not the order they were named", () => {
  let s = go(openJob([u("A"), u("B")]), "A", "B");
  for (const item of ["A", "B"]) s = call(s, m, "assign", { item, agent_id: "a" });
  s = end(s, "B", { tokensIn: 100, run: { scope: "cumulative" } });
  s = end(s, "A", { tokensIn: 150, run: { scope: "cumulative" } });
  assert.deepEqual([row(s, "A#1").tokens, row(s, "B#1").tokens], [50, 100]);
});

test("two releases made past the ceremonies are two runs, the first with its agent", () => {
  let s = call(go(openJob([u("A", est(500)), u("B")]), "A"), m, "assign", {
    item: "A",
    agent_id: "a",
  });
  const dies = (now: string) =>
    releaseItem(s, m, { item: "A", by: "human", reason: "died" }, now).state;
  s = dies(T1);
  s = nextBrief(s, m, { now: T2 }).state;
  s = end(dies(T3), "B", { at: T3 });
  assert.deepEqual(
    runsOf(s).map((r) => [r.id, r.agent_id, r.startedAt, r.endedAt]),
    [
      ["A#1", "a", T0, T1],
      ["A#2", undefined, T2, T3],
      ["B#1", undefined, undefined, undefined],
    ],
  );
  assert.equal(spent(s).tokens, 1100);
});

test("tool calls and waiting time follow the scope of the run", () => {
  const run: RunFacts = { agent_id: "a", scope: "cumulative", toolUses: 10, waitedMs: 5 };
  let s = end(go(openJob([u("A")]), "A"), "A", { verdict: "partial", run });
  s = again(s, "A", { tokensIn: 300, run: { ...run, toolUses: 25, waitedMs: 9, note: "resumed" } });
  const { toolUses, waitedMs, note } = row(s, "A#2");
  assert.deepEqual([toolUses, waitedMs, note], [15, 4, "resumed"]);
  assert.equal("toolUses" in row(end(go(openJob([u("A")]), "A"), "A"), "A#1"), false);
});

test("a cumulative reading needs an agent; a refused completion leaves the unit running", () => {
  const s = go(openJob([u("A")]), "A");
  assert.throws(
    () => end(s, "A", { run: { scope: "cumulative" } }),
    refused("accounting-invalid", /needs an agent_id/),
  );
  assert.equal(s.items["A"]!.status, "in_progress");
  // named when it started
  const named = call(s, m, "assign", { item: "A", agent_id: "a" });
  assert.equal(runsOf(end(named, "A", { run: { scope: "cumulative" } }))[0]!.agent_id, "a");
});

test("a released run is unknown, has no line and is charged at the unit's estimate", () => {
  let s = go(openJob([u("A", est(5000)), u("B")]), "A", "B");
  s = call(s, m, "assign", { item: "A", agent_id: "a", model: "m1" });
  s = release(release(s, "A"), "B");
  assert.equal(s.accounting.length, 0);
  assert.deepEqual(reportOf(s).unknown, ["A#1", "B#1"]);
  const a = row(s, "A#1");
  assert.deepEqual(
    [a["basis"], a.tokens, a["charged"], a["agent_id"], a["model"], a["durationMs"]],
    ["unknown", "unknown", 5000, "a", "m1", "unknown"],
  );
  // B has no estimate: the planner's guess of 20000 per unit
  assert.deepEqual(spent(s), { tokens: 25_000, turns: 2, wallclockMs: 0 });
  assert.equal(reportOf(s).overEstimate.length, 0);
  balanced(s);
});

test("a completion without figures is unknown too, and stays a placeholder in its line", () => {
  let s = go(openJob([u("A", est(5000))]), "A");
  s = end(s, "A", { tokensIn: 0, estimate: true });
  assert.equal(row(s, "A#1").tokens, "unknown");
  assert.deepEqual([s.accounting[0]!.tokensIn, s.accounting[0]!.estimate], [5000, true]);
  assert.deepEqual(spent(s), { tokens: 5000, turns: 1, wallclockMs: 1000 });
  balanced(s);
  s = fix(s, { run: "A#1", tokensIn: 700, tokensOut: 70 });
  assert.equal(row(s, "A#1")["basis"], "actual");
  assert.equal(s.accounting[0]!.estimate, undefined);
  assert.deepEqual(spent(s), { tokens: 770, turns: 1, wallclockMs: 1000 });
  balanced(s);
});

test("basis and tokens must agree, and a total is not split", () => {
  const s = go(openJob([u("A")]), "A");
  const bad = refused("accounting-invalid", /tokens with basis/);
  assert.throws(() => end(s, "A", { run: { basis: "unknown" } }), bad);
  assert.throws(() => end(s, "A", { tokensIn: 0, estimate: true, run: { basis: "actual" } }), bad);
  assert.throws(
    () => end(s, "A", { tokensOut: 5, run: { split: "unknown" } }),
    refused("accounting-invalid", /split/),
  );
  assert.throws(
    () => end(s, "A", { run: { agent: "a" } as RunFacts }),
    refused("accounting-invalid", /unknown key "agent"/),
  );
  const r = row(end(s, "A", { run: { split: "unknown" } }), "A#1");
  assert.deepEqual([r.tokens, "tokensIn" in r, "tokensOut" in r], [100, false, false]);
  const e = end(s, "A", { run: { basis: "estimated" } });
  assert.deepEqual(reportOf(e).tokens, { actual: 0, estimated: 100, unknownCharged: 0 });
  assert.equal(e.accounting[0]!.estimate, true);
});

test("a pair that turns out to be one total keeps its sum; new figures are a pair again", () => {
  let s = end(go(openJob([u("A")]), "A"), "A", { tokensIn: 90, tokensOut: 10 });
  s = fix(s, { run: "A#1", split: "unknown" });
  assert.deepEqual([row(s, "A#1").tokens, "tokensIn" in row(s, "A#1")], [100, false]);
  assert.throws(() => fix(s, { run: "A#1", split: "unknown" }), refused("no-op", /A#1/));
  assert.throws(
    () => fix(s, { run: "A#1", tokensOut: 5, split: "unknown" }),
    refused("accounting-invalid", /split/),
  );
  s = fix(s, { run: "A#1", tokensIn: 80, tokensOut: 20 });
  assert.equal(row(s, "A#1")["tokensOut"], 20);
  balanced(s);
});

test("late usage changes the named run and not the item's previous one", () => {
  let s = go(openJob([u("A", est(5000))]), "A");
  s = end(s, "A", { tokensIn: 300, verdict: "partial" });
  s = release(go(s, "A"), "A");
  // without a name core cannot know which run is meant
  assert.throws(
    () => correctAccounting(s, "A", { tokensIn: 9 }, "human", T0),
    refused("invalid-input", /released run/),
  );
  assert.throws(() => fix(s, { tokensIn: 9 }), refused("invalid-input", /\.run is required/));
  assert.throws(
    () => fix(s, { run: "A#2", tokensIn: 900 }),
    refused("accounting-invalid", /no model/),
  );
  s = fix(s, { run: "A#2", tokensIn: 900, durationMs: 50, model: "m1" });
  assert.deepEqual(
    s.accounting.map((a) => a.tokensIn),
    [300, 900],
  );
  assert.deepEqual(spent(s), { tokens: 1200, turns: 2, wallclockMs: 1050 });
  assert.deepEqual(reportOf(s).unknown, []);
  balanced(s);
  // the next run takes the next line
  s = again(s, "A", { tokensIn: 7 });
  assert.equal(row(s, "A#3").tokens, 7);
  assert.equal(row(s, "A#2").tokens, 900);
  // and the first can still be corrected, with the event core writes for it
  s = fix(s, { run: "A#1", tokensIn: 310 });
  const e = s.events.find((x) => x.type === "accounting.corrected")!;
  assert.deepEqual(e.payload, {
    item: "A",
    line: 1,
    iteration: "job1",
    before: { tokensIn: 300, tokensOut: 0, durationMs: 1000, model: "m1" },
    after: { tokensIn: 310, tokensOut: 0, durationMs: 1000, model: "m1" },
    delta: { tokens: 10, durationMs: 0 },
  });
  assert.equal(spent(s).tokens, 1217);
  balanced(s);
});

test("correcting an earlier cumulative reading moves the later share, not the total", () => {
  const run: RunFacts = { agent_id: "a", scope: "cumulative" };
  let s = end(go(openJob([u("A")]), "A"), "A", { tokensIn: 100, verdict: "partial", run });
  s = again(s, "A", { tokensIn: 180, run });
  s = fix(s, { run: "A#1", tokensIn: 120 });
  assert.deepEqual([row(s, "A#1").tokens, row(s, "A#2").tokens, spent(s).tokens], [120, 60, 180]);
  assert.equal(s.events.filter((e) => e.type === "accounting.corrected").length, 2);
  // the second run was another agent's after all
  s = fix(s, { run: "A#2", agent_id: "b" });
  assert.deepEqual([row(s, "A#2").tokens, spent(s).tokens], [180, 300]);
  s = fix(s, { run: "A#2", agent_id: "a" });
  assert.equal(spent(s).tokens, 180);
  // the first run leaves the agent: the other one's total fills the gap
  s = fix(s, { run: "A#1", agent_id: "c" });
  assert.deepEqual([row(s, "A#1").tokens, row(s, "A#2").tokens], [120, 180]);
  s = fix(s, { run: "A#2", scope: "segment", tokensIn: 5 });
  assert.equal(spent(s).tokens, 125);
  balanced(s);
});

test("a resumed agent's total contains its unknown run, so the reservation is given back", () => {
  let s = call(go(openJob([u("A", est(5000))]), "A"), m, "assign", { item: "A", agent_id: "a" });
  s = release(s, "A");
  assert.equal(spent(s).tokens, 5000);
  s = again(s, "A", { tokensIn: 800, run: { agent_id: "a", scope: "cumulative" } });
  assert.equal(spent(s).tokens, 800);
  const r = row(s, "A#1");
  assert.deepEqual([r.tokens, r["charged"], r["coveredBy"]], ["unknown", 0, "A#2"]);
  balanced(s);
  // its own figure arrives late: the total stays
  s = fix(s, { run: "A#1", tokensIn: 300, model: "m1" });
  assert.deepEqual([row(s, "A#1").tokens, row(s, "A#2").tokens, spent(s).tokens], [300, 500, 800]);
  balanced(s);
  // a reading that was only a segment covers nothing
  let t = call(go(openJob([u("A", est(5000))]), "A"), m, "assign", { item: "A", agent_id: "a" });
  t = again(release(t, "A"), "A", { tokensIn: 800, run: { agent_id: "a", scope: "cumulative" } });
  t = fix(t, { run: "A#2", scope: "segment" });
  assert.equal(spent(t).tokens, 5800);
  balanced(t);
});

test("a correction is checked, and needs the run to have ended", () => {
  let s = call(go(openJob([u("A"), u("B")]), "A", "B"), m, "assign", { item: "A", agent_id: "a" });
  s = release(s, "B");
  assert.throws(() => fix(s, { run: "A#1", tokensIn: 1 }), refused("invalid-input", /not ended/));
  assert.throws(
    () => fix(s, { run: "Z#1", tokensIn: 1 }),
    refused("invalid-input", /no run "Z#1"/),
  );
  for (const input of [{ basis: "estimated" }, { durationMs: 5 }, { tokensIn: 0, model: "m" }])
    assert.throws(() => fix(s, { run: "B#1", ...input }), refused("accounting-invalid", /tokens/));
  for (const input of [{ tokensIn: -1 }, { tokensIn: "5" }, { basis: "unknown" }, { tokens: 5 }])
    assert.throws(() => fix(s, { run: "B#1", ...input }), refused("invalid-input", /usage input/));
  s = end(s, "A", { tokensIn: 40 });
  assert.equal(row(s, "A#1")["agent_id"], "a");
  assert.throws(() => fix(s, { run: "A#1", tokensIn: 40 }), refused("no-op", /A#1/));
  assert.throws(
    () => fix(s, { run: "A#1", tokensIn: 0 }),
    refused("accounting-invalid", /0 tokens/),
  );
  // facts beside the figures leave an unknown run unknown
  s = fix(s, { run: "B#1", agent_id: "b", model: "m2", note: "killed" });
  assert.deepEqual(
    [row(s, "B#1").tokens, row(s, "B#1")["agent_id"], row(s, "B#1")["model"]],
    ["unknown", "b", "m2"],
  );
  s = fix(s, { run: "B#1", tokensIn: 60, basis: "estimated" });
  assert.deepEqual(reportOf(s).tokens, { actual: 40, estimated: 60, unknownCharged: 0 });
  assert.throws(
    () => call(s, m, "usage", { run: "B#1", tokensIn: 1 }, "implementer"),
    refused("missing-capability", /facilitate/),
  );
  balanced(s);
});

test("a role runs only on the models of its list", () => {
  const job = { id: "job1", goal: "g", models: { implementer: ["m1", "m2"] } };
  let s = go(openJob([u("A"), u("B")], { job }), "A", "B");
  const bad = refused("accounting-invalid", /"implementer" may not run on model "m9".*m1, m2/);
  assert.throws(() => end(s, "A", { model: "m9" }), bad);
  assert.throws(() => call(s, m, "assign", { item: "A", model: "m9" }), bad);
  s = release(end(s, "A", { model: "m2" }), "B");
  assert.throws(() => fix(s, { run: "A#1", model: "m9" }), bad);
  assert.throws(() => fix(s, { run: "B#1", tokensIn: 5, model: "m9" }), bad);
  assert.throws(() => fix(s, { run: "B#1", model: "m9" }), bad);
  assert.equal(row(fix(s, { run: "A#1", model: "m1" }), "A#1")["model"], "m1");
  // a role without a list may run on any; the list can grow while the unit runs
  assert.equal(row(end(go(openJob([u("A")]), "A"), "A", { model: "x" }), "A#1")["model"], "x");
  s = call(go(s, "B"), m, "update", { job: { models: { implementer: ["m9"] } } });
  assert.equal(row(end(s, "B", { model: "m9" }), "B#2")["model"], "m9");
});

test("a model list with an unknown role or no model is refused", () => {
  const job = (models: unknown) => ({ job: { id: "job1", goal: "g", models } });
  assert.throws(
    () => openJob([], job({ implementor: ["m"] })),
    refused("invalid-input", /implementor/),
  );
  assert.throws(
    () => openJob([], job({ reviewer: [] })),
    refused("invalid-input", /"reviewer" no model/),
  );
  assert.throws(
    () => call(openJob([]), m, "update", { job: { models: { toString: ["m"] } } }),
    refused("invalid-input", /toString/),
  );
});

test("the brief names the models and the estimate, and only what is known", () => {
  const job = { id: "job1", goal: "g", models: { implementer: ["m1", "m2"] } };
  const lines = (units: ReturnType<typeof u>[], given = {}) =>
    start(openJob(units, given), m).briefs[0]!.invariants.filter((l) => /Models|Estimated/.test(l));
  assert.deepEqual(lines([u("A", est(500, 60))], { job }), [
    "Models allowed for this role: m1, m2",
    "Estimated use: 500 tokens, 60 ms; more than 2 times that is flagged",
  ]);
  assert.deepEqual(lines([u("A")]), []);
});

test("a unit above twice its estimate is flagged, exactly twice is not; runs add up", () => {
  const units = [u("A", est(100)), u("B", est(1e6, 400)), u("C"), u("D", est(100))];
  let s = go(openJob(units), "A", "B", "C", "D");
  s = end(s, "A", { tokensIn: 200, verdict: "partial" });
  s = end(s, "B", { durationMs: 801 });
  s = end(s, "C", { tokensIn: 1e9 });
  assert.deepEqual(reportOf(s).overEstimate, ["B"]);
  s = again(s, "A", { tokensIn: 1 });
  assert.deepEqual(reportOf(s).overEstimate, ["A", "B"]);
  // unknown runs are not evidence of use
  s = release(s, "D");
  for (let i = 0; i < 2; i++) s = release(go(s, "D"), "D");
  assert.deepEqual(reportOf(s).overEstimate, ["A", "B"]);
  const own = openJob([u("A", est(100))], { config: { usage: { overEstimate: 1.5 } } });
  assert.deepEqual(reportOf(end(go(own, "A"), "A", { tokensIn: 151 })).overEstimate, ["A"]);
});

test("an estimate of zero is refused", () => {
  for (const estimate of [{ tokens: 0 }, { durationMs: 0 }, { tokens: -1 }])
    assert.throws(() => openJob([u("A", { estimate })]), refused("invalid-input", /above 0/));
  assert.throws(
    () => m.validateConfig({ usage: { overEstimate: 0 } }),
    refused("config-invalid", /overEstimate/),
  );
});

test("running units keep their estimate back, and a unit whose estimate does not fit waits", () => {
  const units = [u("A", est(70_000)), u("B", est(40_000))];
  const s = openJob(units, { budget: { tokens: 100_000 } });
  // both would fit by the planner's guess of 20000 each
  const r = start(s, m);
  assert.deepEqual(
    r.briefs.map((b) => b.item.id),
    ["A"],
  );
  assert.match(r.skipped[0]!.detail, /needs about 40000 tokens, 30000 left/);
  assert.match(start(r.state, m).skipped[0]!.detail, /30000 left/);
  const after = start(end(r.state, "A", { tokensIn: 60_000 }), m);
  assert.deepEqual(
    after.briefs.map((b) => b.item.id),
    ["B"],
  );
  // without an estimate the planner decides, on what the running unit leaves
  const t = openJob([u("A", est(90_000)), u("C")], { budget: { tokens: 100_000 } });
  const first = start(t, m, 1).state;
  assert.match(start(first, m).skipped[0]!.detail, /needs about 20000 tokens, 10000 left/);
});

test("a small estimate lets a unit start near the end of the budget; without one the guess counts", () => {
  const s = openJob([u("A"), u("B", est(3000))], { budget: { tokens: 5000 } });
  const r = start(s, m);
  assert.deepEqual(
    r.briefs.map((b) => b.item.id),
    ["B"],
  );
  assert.match(r.skipped.find((x) => x.id === "A")!.detail, /needs about 20000 tokens/);
});

test("usage that arrives after a cancel is added, never taken off", () => {
  const run: RunFacts = { agent_id: "x", scope: "cumulative" };
  const cancelled = (first: End) => {
    const s = end(go(openJob([u("A"), u("B")]), "A", "B"), "A", first);
    return call(s, m, "close", { cancel: true, reason: "r" });
  };
  let s = cancelled({ tokensIn: 100_000, run });
  s = end(s, "B", { tokensIn: 150_000, durationMs: 1500, run });
  assert.deepEqual([spent(s).tokens, spent(s).wallclockMs], [150_000, 1500]);
  balanced(s);
  s = end(cancelled({ tokensIn: 100 }), "B", { tokensIn: 30 });
  assert.equal(spent(s).tokens, 130);
  s = end(cancelled({ tokensIn: 100 }), "B", { tokensIn: 0, estimate: true });
  assert.equal(spent(s).tokens, 20_100);
  balanced(s);
});

test("a reading that covers an earlier placeholder records the change of that line", () => {
  let s = go(openJob([u("A", est(1000))]), "A");
  s = end(s, "A", { tokensIn: 0, estimate: true, verdict: "partial", run: { agent_id: "a" } });
  assert.equal(s.events.filter((e) => e.type === "accounting.corrected").length, 0);
  s = again(s, "A", { tokensIn: 700, run: { agent_id: "a", scope: "cumulative" } });
  const events = s.events.filter((e) => e.type === "accounting.corrected");
  assert.deepEqual(
    events.map((e) => [e.by, e.payload]),
    [
      [
        "implementer",
        {
          item: "A",
          line: 1,
          iteration: "job1",
          before: { tokensIn: 1000, tokensOut: 0, durationMs: 1000, model: "m1" },
          after: { tokensIn: 0, tokensOut: 0, durationMs: 1000, model: "m1" },
          delta: { tokens: -1000, durationMs: 0 },
        },
      ],
    ],
  );
  balanced(s);
});

test("an endless restart of an unknown run stops at the token budget", () => {
  let s = openJob([u("A", est(40_000))], { budget: { tokens: 100_000 } });
  s = release(go(s, "A"), "A");
  s = release(go(s, "A"), "A");
  assert.deepEqual(start(s, m).briefs, []);
});

test("assign names the runner of a unit in progress, once per start", () => {
  let s = openJob([u("A")]);
  const who = { item: "A", agent_id: "a" };
  assert.throws(() => call(s, m, "assign", who), refused("invalid-transition", /todo/));
  assert.throws(() => call(s, m, "assign", { ...who, item: "Z" }), refused("unknown-item", /Z/));
  s = call(go(s, "A"), m, "assign", who);
  assert.deepEqual(row(s, "A#1"), {
    run: "A#1",
    item: "A",
    agent_id: "a",
    model: null,
    note: null,
    basis: "running",
    since: T0,
  });
  s = call(s, m, "assign", { item: "A", agent_id: "b" });
  assert.equal(runsOf(s).length, 1);
  s = end(s, "A", { run: { agent_id: "c" } });
  assert.deepEqual(
    runsOf(s).map((r) => [r.id, r.agent_id, r.line]),
    [["A#1", "c", 1]],
  );
});

test("a run that stopped without an exit is closed as unknown when the item ends again", () => {
  const stopped = () => {
    let s = call(go(openJob([u("A", est(5000))]), "A"), m, "assign", { item: "A", agent_id: "a" });
    s = raiseBlocker(s, "A", "no access", "human", "human", T1);
    return clearBlocker(s, "A", s.items["A"]!.blockers[0]!.id, "human", T2);
  };
  let s = m.ceremonies["add"]!(stopped(), { by: "planner", now: T2, units: [u("B")] }).state;
  s = moveItem(s, "A", { stage: "work", status: "in_progress" }, "planner", T3);
  s = { ...s, items: { ...s.items, A: { ...s.items["A"]!, role: "implementer" } } };
  s = end(s, "A", { at: T3 });
  assert.deepEqual(
    runsOf(s).map((r) => [r.id, r.agent_id, r.line, r.reserved]),
    [
      ["A#1", "a", undefined, 5000],
      ["A#2", undefined, 1, undefined],
    ],
  );
  balanced(s);
  // the same when the waiting item is dropped; an item that never ran leaves no run
  const d = m.ceremonies["drop"]!(stopped(), { by: "planner", now: T3, item: "A", reason: "x" });
  assert.deepEqual(reportOf(d.state).unknown, ["A#1"]);
  assert.deepEqual(runsOf(call(openJob([u("A")]), m, "drop", { item: "A", reason: "x" })), []);
});

test("an item the host moves from work to dropped leaves an unknown run", () => {
  let s = go(openJob([u("A", est(5000)), u("B")]), "A", "B");
  s = end(moveItem(s, "A", { status: "dropped" }, "human", T0), "B");
  assert.deepEqual(reportOf(s).unknown, ["A#1"]);
  assert.equal(spent(s).tokens, 5100);
});

test("a run that points at a missing line is named", () => {
  const s = end(go(openJob([u("A")]), "A"), "A");
  assert.throws(
    () => m.report!({ ...s, accounting: [] }),
    refused("invalid-input", /"A#1" names accounting line 1/),
  );
});

test("a line that core corrects is read as measured", () => {
  let s = end(go(openJob([u("A")]), "A"), "A", { tokensIn: 0, estimate: true });
  s = correctAccounting(s, "A", { tokensIn: 42 }, "human", T0, 1);
  assert.deepEqual([row(s, "A#1")["basis"], row(s, "A#1").tokens], ["actual", 42]);
  balanced(s);
});

test("any order of ends, resumes, releases and corrections keeps lines, report and budget equal", () => {
  // a fixed sequence of numbers, so a failure repeats
  let seed = 7;
  const pick = (n: number) => (seed = (seed * 48_271) % 2_147_483_647) % n;
  const agents = ["a", "b", undefined];
  const scopes = ["segment", "cumulative"] as const;
  for (let round = 0; round < 60; round++) {
    let s = openJob(["A", "B"].map((id) => u(id, est(500))));
    for (let step = 0; step < 14; step++) {
      s = start(s, m).state;
      const item = ["A", "B"][pick(2)]!;
      const agent_id = agents[pick(3)];
      const scope = agent_id === undefined ? "segment" : scopes[pick(2)]!;
      const who = agent_id === undefined ? {} : { agent_id };
      const ended = runsOf(s).filter((r) => r.line !== undefined || r.endedAt !== undefined);
      const kind = pick(4);
      if (kind === 0) {
        if (agent_id !== undefined) s = call(s, m, "assign", { item, agent_id });
        if (pick(2) === 0) s = release(s, item);
        else {
          // past the ceremonies, and started again before the job hears of it
          s = releaseItem(s, m, { item, by: "human", reason: "died" }, T0).state;
          s = call(start(s, m).state, m, "assign", { item, note: "again" });
        }
      } else if (kind === 1 && ended.length > 0) {
        const { id: run, agent_id: old } = ended[pick(ended.length)]!;
        const input = { run, tokensIn: 1 + pick(900), tokensOut: pick(90), model: "m1", ...who };
        s = fix(s, old === undefined && agent_id === undefined ? input : { ...input, scope });
      } else {
        const none = pick(5) === 0;
        const figures = { tokensIn: none ? 0 : 1 + pick(900), tokensOut: none ? 0 : pick(90) };
        s = end(s, item, {
          ...figures,
          estimate: none,
          verdict: "partial",
          run: { ...who, scope },
        });
      }
      balanced(s);
      const over = runsOf(s).filter((r) => r.line !== undefined || r.endedAt !== undefined);
      assert.equal(over.length, spent(s).turns);
      assert.equal(
        spent(s).wallclockMs,
        s.accounting.reduce((sum, a) => sum + a.durationMs, 0),
      );
      assert.ok(s.accounting.every((a) => a.tokensIn >= 0 && a.tokensOut >= 0));
    }
  }
});

test("the generated schema and the record check agree on a run", () => {
  const run = {
    id: "A#1",
    item: "A",
    agent_id: "a",
    line: 1,
    role: "r",
    model: "m",
    startedAt: T0,
    endedAt: T1,
    total: { tokensIn: 1, tokensOut: 2, durationMs: 3 },
    reserved: 4,
    coveredBy: "A#2",
    split: "unknown",
    toolUses: 5,
    waitedMs: 6,
    note: "n",
  };
  const schema = { $ref: "#/definitions/DriveRun", definitions: DRIVE_DEFINITIONS };
  const agree = (value: unknown, good: boolean) => {
    assert.equal(validate(schema, value).length === 0, good, JSON.stringify(value));
    assert.equal(runsCheck([value]) === undefined, good, JSON.stringify(value));
  };
  agree(run, true);
  agree({ ...run, zz: 1 }, false);
  for (const key of Object.keys(run)) {
    const { [key as "id"]: _gone, ...rest } = run;
    agree(rest, key !== "id" && key !== "item");
    agree({ ...run, [key]: null }, false);
  }
});
