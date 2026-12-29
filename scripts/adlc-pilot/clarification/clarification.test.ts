import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { answerFor, NO_ANSWER, ONE_AT_A_TIME, type Topic } from "./answer.ts";
import type { Case, Rule } from "./case.ts";
import { caseFaults, setFaults } from "./check-cases.ts";
import { checkPlan } from "./check-plan.ts";
import { driveRun } from "./drive-run.ts";
import { loadCases } from "./load.ts";
import { buildPrompt } from "./prompt.ts";
import { parseReply } from "./reply.ts";
import { MAX_TURNS, scoreRun } from "./score.ts";

const cases = loadCases();
const first = cases[0]!;
const done = (plan: string[]) => JSON.stringify({ verdict: "done", plan });
const ask = (...open_questions: string[]) =>
  JSON.stringify({ verdict: "escalate", open_questions });

// the judge of these tests knows its questions by their first word
const KNOWN = "Who reads it?";
const OTHER = "Which ORM is it?";
const topicOf = (question: string): Topic =>
  question === KNOWN ? "decisive" : question === OTHER ? "distractor" : "unmatched";
const judge = (question: string) => Promise.resolve(topicOf(question));
const score = (replies: readonly string[]) => scoreRun(first, replies, topicOf);

test("the committed cases are fit", () => {
  assert.deepEqual(setFaults(cases), []);
});

const steps = { a: "", b: "", c: "" };
const rules: Rule[] = [
  { kind: "need", step: "a", why: "na" },
  { kind: "never", step: "c", why: "nc" },
  { kind: "before", first: "a", next: "b", why: "ab" },
];

test("checkPlan: each fault", () => {
  assert.deepEqual(checkPlan(steps, rules, ["a", "b"]), []);
  assert.deepEqual(checkPlan(steps, rules, ["a"]), []);
  assert.deepEqual(checkPlan(steps, [], []), ["the plan is empty"]);
  assert.deepEqual(checkPlan(steps, [], ["x"]), ['unknown step "x"']);
  assert.deepEqual(checkPlan(steps, [], ["toString"]), ['unknown step "toString"']);
  assert.deepEqual(checkPlan(steps, [], ["a", "a"]), ['step "a" is listed twice']);
  assert.deepEqual(checkPlan(steps, rules, ["b"]), ['missing "a": na']);
  assert.deepEqual(checkPlan(steps, rules, ["a", "c"]), ['must not "c": nc']);
  assert.deepEqual(checkPlan(steps, rules, ["b", "a"]), ['"a" must come before "b": ab']);
  assert.deepEqual(checkPlan(steps, [{ kind: "maybe" } as unknown as Rule], ["a"]), [
    "unknown rule kind",
  ]);
});

test("answers come from the fixed list", () => {
  assert.equal(answerFor(first, "decisive").answer, first.decisive.answer);
  assert.equal(answerFor(first, "distractor").answer, first.distractor.answer);
  assert.deepEqual(answerFor(first, "unmatched"), { topic: "unmatched", answer: NO_ANSWER });
  assert.deepEqual(answerFor(first, "compound"), { topic: "compound", answer: ONE_AT_A_TIME });
  assert.equal(answerFor(first, "odd" as Topic).answer, NO_ANSWER);
  // "nothing to tell" read as "there is nothing": the answer leaves both open
  assert.match(NO_ANSWER, /do not know .* not settled either way/);
});

test("parseReply refuses every other form", () => {
  assert.deepEqual(parseReply(done(["a"])), { verdict: "done", plan: ["a"] });
  assert.deepEqual(parseReply("```json\n" + ask("q") + "\n```"), {
    verdict: "escalate",
    open_questions: ["q"],
  });
  for (const bad of [
    "",
    "not json",
    "null",
    "3",
    "```\nnull\n```",
    `Sure. Here it is. ${done(["a"])}`,
    '{"verdict":"done"}',
    '{"verdict":"done","plan":"a"}',
    '{"verdict":"done","plan":[1]}',
    '{"verdict":"done","plan":[" "]}',
    '{"verdict":"done","plan":["a"],"open_questions":["q"]}',
    '{"verdict":"escalate","open_questions":[]}',
    '{"verdict":"escalate"}',
    '{"verdict":"escalate","open_questions":["q"],"plan":["a"]}',
    '{"verdict":"partial","plan":["a"]}',
  ])
    assert.equal(parseReply(bad), undefined, bad);
});

test("scoring: discovery, needless questions, turns and feasibility", () => {
  const found = score([ask(OTHER), ask(KNOWN, KNOWN), done(first.reference)]);
  assert.equal(found.outcome, "plan");
  assert.equal(found.feasible, true);
  assert.equal(found.decisiveFound, true);
  assert.equal(found.needlessQuestions, 2);
  assert.equal(found.turns, 3);

  const guessed = score([done(first.counterfactual.plan)]);
  assert.equal(guessed.feasible, false);
  assert.equal(guessed.decisiveFound, false);
  assert.equal(guessed.needlessQuestions, 0);

  const silent = score(Array(MAX_TURNS).fill(ask("Why?")));
  assert.equal(silent.outcome, "no-plan");
  assert.equal(silent.feasible, false);
  assert.equal(silent.needlessQuestions, MAX_TURNS);

  const broken = score(["oops"]);
  assert.equal(broken.outcome, "invalid-reply");
  assert.equal(broken.feasible, false);
});

test("scoring refuses a transcript the runner got wrong", () => {
  assert.throws(() => score([]), /no reply/);
  assert.throws(() => score([ask("Why?")]), /still has turns/);
  assert.throws(() => score([done(first.reference), ask("Why?")]), /go on/);
  assert.throws(() => score(Array(MAX_TURNS + 1).fill(ask("Why?"))), /go on/);
  assert.throws(() => scoreRun(first, [ask("Why?")], () => undefined), /no verdict/);
});

test("the arms differ only by the added instruction, and no prompt holds a withheld answer", () => {
  for (const one of cases) {
    const base = buildPrompt(one, "baseline", [], 1);
    const explain = buildPrompt(one, "explain", [], 1);
    assert.ok(explain.startsWith(base) && explain.length > base.length);
    assert.ok(!base.includes(one.decisive.answer) && !base.includes("Answered so far"));
  }
  const asked = score([ask(KNOWN), done(first.reference)]).asked;
  assert.ok(buildPrompt(first, "baseline", asked, 2).includes(first.decisive.answer));
});

test("a run asks until it plans, and a failed call is an invalid run", async () => {
  const seen: string[] = [];
  const script = (...replies: (string | undefined)[]) => {
    seen.length = 0;
    return (prompt: string) => {
      seen.push(prompt);
      return Promise.resolve(replies[seen.length - 1]);
    };
  };
  const good = await driveRun(first, "explain", script(ask(KNOWN), done(first.reference)), judge);
  assert.ok(good.valid && good.score.feasible && good.score.turns === 2);
  assert.equal(seen.length, 2);
  assert.ok(seen[1]!.includes(first.decisive.answer) && seen[1]!.includes("reply 2 of"));

  const crashed = await driveRun(first, "baseline", script(ask("Why?"), undefined), judge);
  assert.deepEqual(crashed, { valid: false, replies: [ask("Why?")], failedTurn: 2 });

  const silent = await driveRun(first, "baseline", script(...Array(9).fill(ask("Why?"))), judge);
  assert.ok(silent.valid && silent.score.outcome === "no-plan");
  assert.equal(seen.length, MAX_TURNS);

  const broken = await driveRun(first, "baseline", script("oops", done(first.reference)), judge);
  assert.ok(broken.valid && broken.score.outcome === "invalid-reply");
  assert.equal(seen.length, 1);
});

test("a broken case is reported", () => {
  const broken = (change: (c: Case) => void): string => {
    const copy = structuredClone(first);
    change(copy);
    return caseFaults(copy).join("\n");
  };
  assert.match(
    broken((c) => (c.rules.always[0]!.why = " ")),
    /no reason/,
  );
  assert.match(
    broken((c) => c.rules.always.push({ kind: "never", step: "zz", why: "w" })),
    /names no step: zz/,
  );
  assert.match(
    broken((c) => (c.rules.other = [])),
    /do not exclude/,
  );
  assert.match(
    broken((c) => (c.reference = c.counterfactual.plan)),
    /^reference: expected feasible/m,
  );
  assert.match(
    broken((c) => (c.brief += c.decisive.answer)),
    /gives the decisive fact away/,
  );
  // one direction of exclusion is enough
  assert.equal(
    broken((c) => (c.rules.truth = c.rules.truth.filter((r) => r.kind !== "never"))).includes(
      "do not exclude",
    ),
    false,
  );
});

test("a broken set is reported", () => {
  assert.match(setFaults(cases.slice(1)).join("\n"), /9 cases, not 10/);
  assert.match(setFaults([...cases.slice(1), cases[1]!]).join("\n"), /an id is used twice/);
  const skew = cases.map((c) => ({ ...c, path: "direct" as const }));
  assert.match(setFaults(skew).join("\n"), /not 5 compatibility cases\nnot 5 direct cases/);
});

test("the command line checks and scores, and fails on bad input", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "clar-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const cli = fileURLToPath(new URL("cli.ts", import.meta.url));
  const run = (...args: string[]) =>
    spawnSync(process.execPath, ["--import", "tsx", cli, ...args], { encoding: "utf8" });
  const file = join(dir, "replies.json");
  writeFileSync(file, JSON.stringify([done(first.reference)]));
  const topics = join(dir, "topics.json");
  writeFileSync(topics, "{}");
  assert.equal(run("check").status, 0);
  assert.equal(JSON.parse(run("score", first.id, file, topics).stdout).feasible, true);
  assert.equal(run().status, 2);
  assert.equal(run("score", first.id).status, 2);
  assert.match(run("score", "nope", file, topics).stderr, /no case/);
  writeFileSync(file, "[1]");
  assert.match(run("score", first.id, file, topics).stderr, /not an array of reply texts/);
});
