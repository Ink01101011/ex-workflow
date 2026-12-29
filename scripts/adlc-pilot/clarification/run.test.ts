// The driver and the report of #54 with the stand-in of the kit. No model runs.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import type { CallSpec } from "../handoff-errors/pilot-store.ts";
import { readRuns, type KeptRun } from "../kit/index.ts";
import { loadCases } from "./load.ts";
import { report } from "./report.ts";
import type { RunOptions } from "./paid.ts";
import { plan, run } from "./run.ts";
import { sumCalls } from "./sum-calls.ts";
import { runOrder } from "./walk.ts";

const STAND_IN = fileURLToPath(new URL("../kit/stand-in.mjs", import.meta.url));
const MARK = `clarification-run-test-${process.pid}`;
const stores: string[] = [];
test.after(() => stores.forEach((s) => rmSync(s, { recursive: true, force: true })));
const newStore = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "clarification-run-"));
  stores.push(dir);
  return dir;
};
const cases = loadCases();

const ask = (...open_questions: string[]) =>
  JSON.stringify({ verdict: "escalate", open_questions });
const done = (planned: readonly string[]) => JSON.stringify({ verdict: "done", plan: planned });

const KNOWN = "Who reads it?";
const UNKNOWN = "When is it due?";
const verdictOf = (spec: CallSpec): string =>
  JSON.stringify({ verdict: spec.input.includes(KNOWN) ? "decisive" : "neither" });

/**
 * `explain` asks the decisive question and then gives the reference plan; `baseline` asks
 * something the facts do not answer and then plans for the other value of the fact.
 */
function answer(key: string): string {
  const [arm, id, turn] = key.split(".") as [string, string, string];
  const one = cases.find((c) => c.id === id)!;
  if (arm === "explain") return turn === "t1" ? ask(KNOWN) : done(one.reference);
  return turn === "t1" ? ask(UNKNOWN) : done(one.counterfactual.plan);
}

const standIn = (mode: string, output: string) => ({
  program: process.execPath,
  args: [STAND_IN, mode, MARK],
  env: { PILOT_MARK: output },
});

/** `modes` puts a failing stand-in mode, or another answer, on single calls. */
const options = (
  extra: Partial<RunOptions> = {},
  modes: Record<string, string> = {},
): RunOptions => ({
  store: newStore(),
  model: "stand-in-1",
  maxCalls: 1000,
  command: (spec: CallSpec) => {
    const mode = modes[spec.key] ?? "env";
    const failing = !mode.startsWith("{");
    return standIn(failing ? mode : "env", failing ? answer(spec.key) : mode);
  },
  judge: { model: "stand-in-1", command: (spec) => standIn("env", verdictOf(spec)) },
  ...extra,
});

const runsIn = (store: string): KeptRun[] => {
  const read = readRuns(store);
  if (!read.ok) assert.fail(read.reason);
  return read.value;
};
const count = (store: string): number =>
  existsSync(join(store, "runs")) ? readdirSync(join(store, "runs")).length : 0;

test("the file is a command line", () => {
  const script = fileURLToPath(new URL("run.ts", import.meta.url));
  const out = execFileSync(process.execPath, ["--import", "tsx", script, "plan"], {
    encoding: "utf8",
  });
  assert.equal(JSON.parse(out).maxCallsInAll, 80);
});

test("20 runs in the preregistered order", () => {
  const order = runOrder().map(({ one, arm }) => `${arm}.${one.id.slice(0, 2)}`);
  assert.equal(order.length, 20);
  assert.deepEqual(order.slice(0, 4), ["baseline.01", "explain.01", "explain.02", "baseline.02"]);
  const p = plan();
  assert.equal(p.maxCallsInAll, 80);
  assert.deepEqual(
    [p.estimateTokens, p.stopTokens, p.perCallTokens],
    [1_000_000, 1_500_000, 18_000],
  );
});

test("the whole pilot: each turn one call, scored and judged by the fixed rule", async () => {
  const o = options();
  assert.deepEqual(await run(o), { ended: "finished", started: 40 });
  const runs = runsIn(o.store);
  assert.deepEqual(
    runs.slice(0, 4).map((r) => [r.manifest.variant, r.manifest.scenario]),
    [
      ["baseline", cases[0]!.id],
      ["baseline", cases[0]!.id],
      ["explain", cases[0]!.id],
      ["explain", cases[0]!.id],
    ],
  );
  const r = await report(o.store);
  assert.equal(r.verdict.result, "gain");
  assert.equal(r.verdict.paired.length, 10);
  assert.equal(r.verdict.won.length, 10);
  assert.deepEqual(r.verdict.lost, []);
  assert.deepEqual(r.verdict.meanNeedless, { baseline: 1, explain: 0 });
  assert.equal(r.runs.length, 20);
  assert.deepEqual(r.runs[1]!.tokens, { value: 120 });
  assert.equal(r.runs[1]!.turns, 2);
  // every question with its topic, so that a false hit is seen too
  assert.equal(r.audit.length, 20);
  assert.deepEqual(
    [...new Set(r.audit.map((a) => `${a.arm} ${a.topic}`))],
    ["baseline unmatched", "explain decisive"],
  );
  const { cost, ...explain } = r.arms.explain;
  assert.deepEqual(explain, {
    runs: 10,
    feasible: 10,
    decisiveFound: 10,
    needlessQuestions: 0,
    turns: 20,
    guesses: 0,
  });
  assert.deepEqual(cost.output, { value: 20 * 20 });
  assert.equal(r.arms.baseline.feasible, 0);
  assert.match(r.tellsApart, /at least 6 cases differ one way/);
  // two questions in each of 10 cases: one call for each, on a line of its own
  assert.deepEqual([r.judge.model, r.judge.calls], ["stand-in-1", 20]);
  assert.deepEqual(r.judge.cost.output, { value: 20 * 20 });
  assert.equal((await run(o)).started, 0);
});

test("a gain needs two net wins and no more than half a needless question extra", async () => {
  // explain guesses right without asking in every case but those named in `modes`
  const verdict = async (losing: number, extra: number) => {
    const modes: Record<string, string> = {};
    cases.forEach((one, i) => {
      modes[`baseline.${one.id}.t1`] = done(i < losing ? one.counterfactual.plan : one.reference);
      modes[`explain.${one.id}.t1`] = i < extra ? ask(UNKNOWN) : done(one.reference);
      modes[`explain.${one.id}.t2`] = done(one.reference);
    });
    const o = options({}, modes);
    await run(o);
    return (await report(o.store)).verdict.result;
  };
  assert.equal(await verdict(2, 5), "gain");
  assert.equal(await verdict(2, 6), "no-gain");
  // the baseline passes 9 of 10: two net wins cannot happen
  assert.equal(await verdict(1, 0), "no-room");
  assert.equal(await verdict(0, 0), "no-room");
});

test("a restart in the middle of a driven run pays no turn twice", async () => {
  const o = options({ maxCalls: 1 });
  assert.equal((await run(o)).ended, "max-calls");
  const early = await report(o.store);
  assert.equal(early.verdict.result, "incomplete");
  assert.equal(early.unfinished.length, 20);
  assert.equal((await run(o)).started, 1);
  assert.equal(count(o.store), 2);
  assert.deepEqual(await run({ ...o, maxCalls: 100 }), { ended: "finished", started: 38 });
  assert.equal(count(o.store), 40);
});

test("two drivers on one store: at most one start", async () => {
  const o = options({ maxCalls: 1 });
  const both = await Promise.all([run(o), run(o)]);
  assert.deepEqual(both.map((s) => s.started).sort(), [0, 1]);
  assert.equal(count(o.store), 1);
});

test("an invalid call ends its run, and the case leaves the comparison", async () => {
  const bad = `explain.${cases[0]!.id}.t2`;
  const o = options({}, { [bad]: "tool-call" });
  assert.equal((await run(o)).ended, "finished");
  assert.equal(count(o.store), 40);
  const r = await report(o.store);
  assert.deepEqual(
    r.invalid.map((i) => [i.case, i.arm, i.turn]),
    [[cases[0]!.id, "explain", 2]],
  );
  assert.equal(r.verdict.paired.length, 9);
  assert.equal(r.verdict.result, "gain");
  assert.equal(r.arms.explain.runs, 9);
  assert.deepEqual(r.arms.explain.cost.input, { value: 200 });
});

test("fewer than 8 valid pairs, or none, give no verdict", async () => {
  const result = async (broken: number) => {
    const modes = Object.fromEntries(
      cases.slice(0, broken).map((one) => [`explain.${one.id}.t1`, "tool-call"]),
    );
    const o = options({}, modes);
    await run(o);
    const r = await report(o.store);
    return [r.verdict.paired.length, r.verdict.result];
  };
  assert.deepEqual(await result(2), [8, "gain"]);
  assert.deepEqual(await result(3), [7, "incomplete"]);
  assert.deepEqual(await result(10), [0, "incomplete"]);
});

test("unknown usage makes the sum of the run unknown", async () => {
  const bad = `baseline.${cases[0]!.id}.t2`;
  const o = options({}, { [bad]: "no-usage" });
  const out = await run(o);
  assert.deepEqual([out.stop, out.started], ["unknown-cost", 2]);
  assert.equal((await run({ ...o, unknownRunTokens: 50 })).ended, "finished");
  const r = await report(o.store);
  assert.ok("unknown" in r.runs[0]!.tokens);
  assert.equal(r.runs[0]!.turns, 2);
  assert.ok("unknown" in r.arms.baseline.cost.input);
});

test("sum-calls adds the calls of one case and arm and refuses the rest", async () => {
  const o = options({ maxCalls: 3 });
  await run(o);
  const [a, b, other] = runsIn(o.store);
  const sum = sumCalls([a!, b!], true);
  assert.ok(sum.ok);
  assert.equal(sum.value.state.accounting.length, 2);
  assert.equal(sum.value.passed, true);
  assert.equal(sumCalls([], true).ok, false);
  assert.equal(sumCalls([a!, other!], true).ok, false);
  const scenario = { ...b!, manifest: { ...b!.manifest, scenario: "x" } };
  assert.equal(sumCalls([a!, scenario], true).ok, false);
});

test("the mean per call of the first two runs stops before the third", async () => {
  // four calls of 60 tokens in the first two runs
  const o = options({ perCallTokens: 59 });
  const out = await run(o);
  assert.deepEqual([out.stop, out.started], ["per-call", 4]);
  assert.equal((await run(o)).started, 0);
  assert.equal((await run({ ...o, allow: ["per-call"], maxCalls: 1 })).started, 1);
  const under = await run(options({ perCallTokens: 60, maxCalls: 6 }));
  assert.deepEqual([under.ended, under.started], ["max-calls", 6]);
});

test("the budget stops before a call", async () => {
  const out = await run(options({ estimateTokens: 40 }));
  assert.deepEqual([out.stop, out.started], ["budget", 1]);
});

// the last test: it counts what the tests above left behind
test("no process of this test run is left", () => {
  const left = execFileSync("ps", ["-axo", "pid=,command="], {
    encoding: "utf8",
    maxBuffer: 2 ** 25,
  })
    .split("\n")
    .filter((line) => line.includes(MARK));
  assert.deepEqual(left, []);
});
