// The judge, the calibration and the validation of #54 with the stand-in of the kit. No model
// runs.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import type { CallSpec } from "../handoff-errors/pilot-store.ts";
import { calibrate, calibrationStore } from "./calibrate.ts";
import { judgeCommand, judgeSpec } from "./judge.ts";
import { parseVerdict } from "./judge-prompt.ts";
import { loadCases } from "./load.ts";
import type { RunOptions } from "./paid.ts";
import { report } from "./report.ts";
import { run } from "./run.ts";
import { spentIn } from "./spent.ts";
import { count, loadSet, validate } from "./validate-judge.ts";

const STAND_IN = fileURLToPath(new URL("../kit/stand-in.mjs", import.meta.url));
const MARK = `clarification-judge-test-${process.pid}`;
const stores: string[] = [];
test.after(() => stores.forEach((s) => rmSync(s, { recursive: true, force: true })));
const newStore = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "clarification-judge-"));
  stores.push(dir);
  return dir;
};
const cases = loadCases();
const first = cases[0]!;
const QUESTION = "Who reads it?";
const WHY = "because the answer changes the plan";

const standIn = (output: string, mode = "env") => ({
  program: process.execPath,
  args: [STAND_IN, mode, MARK],
  env: { PILOT_MARK: output },
});
const verdict = (v: string) => JSON.stringify({ verdict: v });
const done = (plan: readonly string[]) => JSON.stringify({ verdict: "done", plan });

/** Every run asks the same question once and then gives the reference plan. */
const planner = (spec: CallSpec) => {
  const one = cases.find((c) => c.id === spec.scenario)!;
  return standIn(
    spec.key.endsWith(".t1")
      ? JSON.stringify({ verdict: "escalate", open_questions: [QUESTION], why: WHY })
      : done(one.reference),
  );
};

const options = (
  judge: (spec: CallSpec) => ReturnType<typeof standIn>,
  extra: Partial<RunOptions> = {},
): RunOptions => ({
  store: newStore(),
  model: "stand-in-1",
  maxCalls: 1000,
  command: planner,
  judge: { model: "stand-in-1", command: judge },
  ...extra,
});

const runsOf = (store: string): number =>
  existsSync(join(store, "runs")) ? readdirSync(join(store, "runs")).length : 0;
const kept = (store: string, file: string): string[] =>
  readdirSync(join(store, "runs")).map((id) => readFileSync(join(store, "runs", id, file), "utf8"));

test("a verdict is one known word in one JSON object", () => {
  assert.equal(parseVerdict(verdict("decisive")), "decisive");
  assert.equal(parseVerdict(verdict("distractor")), "distractor");
  assert.equal(parseVerdict(verdict("neither")), "unmatched");
  assert.equal(parseVerdict("```json\n" + verdict("both") + "\n```"), "compound");
  for (const bad of ["", "decisive", "null", "{}", verdict("yes"), verdict("toString"), "[1]"])
    assert.equal(parseVerdict(bad), undefined, bad);
});

test("the judge reads the task, the two facts and one question, and nothing of the run", async () => {
  const o = options(() => standIn(verdict("decisive")));
  assert.equal((await run(o)).ended, "finished");
  const judge = join(o.store, "judge");
  // the same question text in both arms of a case is judged once
  assert.equal(runsOf(judge), 10);
  assert.equal(runsOf(o.store), 40);
  const input = kept(judge, "input.txt")[0]!;
  for (const part of [first.brief, first.decisive.answer, first.distractor.answer, QUESTION])
    assert.ok(input.includes(part), part);
  const sent = [...kept(judge, "input.txt"), ...kept(judge, "prompt.txt")].join("\n");
  assert.doesNotMatch(sent, /baseline|explain|rename-in-place|because the answer/);
  // the planner reads the fixed text of the case
  assert.ok(kept(o.store, "prompt.txt")[1]!.includes(`A: ${first.decisive.answer}`));
  assert.equal((await run(o)).started, 0);
  assert.equal(runsOf(judge), 10);
});

test("an unreadable verdict is asked once more, then the run is invalid", async () => {
  const once = options((spec) =>
    standIn(spec.key.endsWith(".a1") ? "I think so." : verdict("decisive")),
  );
  await run(once);
  assert.equal(runsOf(join(once.store, "judge")), 20);
  assert.equal((await report(once.store)).runs.length, 20);

  const never = options(() => standIn("I think so."));
  await run(never);
  // two tries for a question, not one more for the second arm; no second planner turn
  assert.equal(runsOf(join(never.store, "judge")), 20);
  assert.equal(runsOf(never.store), 20);
  const r = await report(never.store);
  assert.equal(r.invalid.length, 20);
  assert.deepEqual(r.invalid[0]!.reasons, ["the judge gave no readable verdict"]);
  assert.equal(r.verdict.result, "incomplete");
});

test("a judge call that fails is not asked again", async () => {
  const o = options(() => standIn(verdict("decisive"), "crash"), { unknownRunTokens: 50 });
  await run(o);
  assert.equal(runsOf(join(o.store, "judge")), 10);
  assert.equal((await report(o.store)).invalid.length, 20);
});

test("the judge command has no tools and a system prompt of its own", () => {
  const { args, env } = judgeCommand("m");
  assert.equal(args[args.indexOf("--tools") + 1], "");
  assert.ok(args.includes("--system-prompt"));
  assert.equal(env!["CLAUDE_CODE_DISABLE_AUTO_MEMORY"], "1");
  assert.notEqual(judgeSpec(first, "a", 1).key, judgeSpec(first, "b", 1).key);
  assert.notEqual(judgeSpec(first, "a", 1).key, judgeSpec(cases[1]!, "a", 1).key);
});

test("calibrate runs each case once with the baseline, and report never reads it", async () => {
  const o = options(() => standIn(verdict("decisive")));
  const out = await calibrate(o);
  assert.deepEqual([out.ended, out.feasible, out.of, out.noRoom], ["finished", 10, 10, true]);
  const store = calibrationStore(o.store);
  assert.equal(runsOf(store), 20);
  assert.equal(runsOf(o.store), 0);
  assert.ok(kept(store, "prompt.txt").every((p) => !p.includes("work out how the answer")));
  const r = await report(o.store);
  assert.equal(r.unfinished.length, 20);
  assert.deepEqual([r.judge.calls, r.arms.baseline.runs], [0, 0]);
  assert.throws(() => readFileSync(join(o.store, "pilot.json")));
  await assert.rejects(report(store), /not of the pilot/);

  const cut = options(() => standIn(verdict("decisive")), { maxCalls: 1 });
  assert.equal((await calibrate(cut)).noRoom, null);
  const hard = options(() => standIn(verdict("decisive")), {
    command: (spec) =>
      standIn(done(cases.find((c) => c.id === spec.scenario)!.counterfactual.plan)),
  });
  const bad = await calibrate(hard);
  assert.deepEqual([bad.feasible, bad.noRoom], [0, false]);
});

test("calibration tokens count against the one budget of the pilot", async () => {
  // 20 calls of 60 tokens: 1200 spent; the stop of an estimate of 800 is at 1200
  const o = options(() => standIn(verdict("decisive")));
  await calibrate(o);
  const spent = await run({ ...o, estimateTokens: 800 });
  assert.deepEqual([spent.stop, spent.started], ["budget", 0]);
  const one = await run({ ...o, estimateTokens: 840 });
  assert.deepEqual([one.stop, one.started], ["budget", 1]);
  // and the pilot counts against a later calibration
  const again = await calibrate({ ...o, estimateTokens: 40 });
  assert.equal(again.started, 0);
});

test("a run of unknown cost in a calibration stops the pilot", async () => {
  const o = options(() => standIn(verdict("decisive")), {
    command: () => standIn(done([]), "no-usage"),
  });
  await calibrate(o);
  const out = await run({ ...o, command: planner });
  assert.deepEqual([out.stop, out.started], ["unknown-cost", 0]);
  assert.equal((await run({ ...o, command: planner, unknownRunTokens: 5 })).ended, "finished");
});

test("the validation reads both forms of a set and counts misses and tellings", async () => {
  const dir = newStore();
  const file = (name: string, value: unknown) => {
    writeFileSync(join(dir, name), JSON.stringify(value));
    return join(dir, name);
  };
  const forms = loadSet(file("a.json", { [first.id]: { decisive: [QUESTION], needless: ["x"] } }));
  const listed = file("b.json", [{ id: first.id, questions: [QUESTION, "y"] }]);
  const labels = file("l.json", [{ id: first.id, labels: ["decisive", "distractor"] }]);
  assert.deepEqual(
    loadSet(listed, labels).map((q) => q.label),
    ["decisive", "distractor"],
  );
  assert.throws(() => loadSet(listed, file("short.json", [{ id: first.id, labels: [] }])), /label/);

  const root = join(dir, "root");
  const out = await validate({
    root,
    model: "stand-in-1",
    maxCalls: 100,
    command: standIn(verdict("decisive")),
    sets: [{ name: "a", questions: forms }],
  });
  const [set] = out.sets;
  assert.deepEqual(
    [set!.decisive, set!.missed, set!.others, set!.told, set!.unjudged],
    [1, 0, 1, 1, 0],
  );
  assert.equal(set!.disagreements[0]!.question, "x");
  assert.deepEqual(out.tokens, { thisModel: 120, allModels: 120 });
  const judged = [
    { case: first.id, question: "q", label: "decisive", topic: null },
    { case: first.id, question: "never asked", label: "decisive", topic: undefined },
  ];
  assert.deepEqual(count(judged), { decisive: 1, missed: 1, others: 0, told: 0 });
});

test("the validation stops at the cap over all models", async () => {
  const root = newStore();
  const sets = [
    {
      name: "a",
      questions: ["q1", "q2", "q3"].map((question) => ({
        case: first.id,
        question,
        label: "neither",
      })),
    },
  ];
  const go = (model: string, capTokens: number) =>
    validate({ root, model, maxCalls: 100, command: standIn(verdict("neither")), sets, capTokens });
  // 5000 are kept free; each call is 60
  const some = await go("stand-in-1", 5100);
  assert.deepEqual([some.summary.stop, some.summary.started], ["budget", 2]);
  const other = await go("stand-in-2", 5100);
  assert.deepEqual([other.summary.stop, other.summary.started], ["budget", 0]);
});

test("a run whose judge calls are not there is unfinished, not invalid", async () => {
  const o = options(() => standIn(verdict("decisive")));
  await run(o);
  rmSync(join(o.store, "judge"), { recursive: true });
  const r = await report(o.store);
  assert.deepEqual([r.unfinished.length, r.invalid.length], [20, 0]);
});

test("the pilot's own runs count once against its budget, also after a restart", async () => {
  // stop at 300 tokens, 60 a call: five calls
  const o = options(() => standIn(verdict("decisive")), { estimateTokens: 200 });
  assert.equal((await run({ ...o, maxCalls: 2 })).started, 2);
  const rest = await run(o);
  assert.deepEqual([rest.stop, rest.started], ["budget", 3]);
});

test("a store that cannot be read has no known sum", () => {
  const store = newStore();
  writeFileSync(join(store, "runs"), "not a folder");
  assert.equal(spentIn([store], 5), undefined);
});

test("the validation refuses an unknown case and a command line without a set", async () => {
  const questions = [{ case: "nope", question: "q", label: "neither" }];
  const out = await validate({
    root: newStore(),
    model: "stand-in-1",
    maxCalls: 1,
    command: standIn(verdict("neither")),
    sets: [{ name: "a", questions }],
  });
  assert.deepEqual([out.summary.ended, out.summary.reason], ["refused", 'no case "nope"']);
  const script = fileURLToPath(new URL("validate-judge.ts", import.meta.url));
  const cli = spawnSync(process.execPath, ["--import", "tsx", script, "--model", "m"], {
    encoding: "utf8",
  });
  assert.notEqual(cli.status, 0);
  assert.match(cli.stderr, /usage: validate-judge/);
});
