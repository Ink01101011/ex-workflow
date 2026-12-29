import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { answerQuestion, NO_ANSWER, ONE_AT_A_TIME } from "./answer.ts";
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
  const d = first.probes.decisive[0]!;
  const x = first.probes.distractor[0]!;
  assert.deepEqual(answerQuestion(first, d), { topic: "decisive", answer: first.decisive.answer });
  assert.equal(answerQuestion(first, x).answer, first.distractor.answer);
  assert.deepEqual(answerQuestion(first, "Why?"), { topic: "unmatched", answer: NO_ANSWER });
  assert.deepEqual(answerQuestion(first, `${d} ${x}`), {
    topic: "compound",
    answer: ONE_AT_A_TIME,
  });
  assert.equal(answerQuestion(first, "").topic, "unmatched");
  const empty = { ...first, decisive: { answer: "secret", match: [[]] } };
  assert.equal(answerQuestion(empty, "Why?").topic, "unmatched");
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
  const found = scoreRun(first, [
    ask(first.probes.distractor[0]!),
    ask(first.probes.decisive[0]!, first.probes.decisive[0]!),
    done(first.reference),
  ]);
  assert.equal(found.outcome, "plan");
  assert.equal(found.feasible, true);
  assert.equal(found.decisiveFound, true);
  assert.equal(found.needlessQuestions, 2);
  assert.equal(found.turns, 3);

  const guessed = scoreRun(first, [done(first.counterfactual.plan)]);
  assert.equal(guessed.feasible, false);
  assert.equal(guessed.decisiveFound, false);
  assert.equal(guessed.needlessQuestions, 0);

  const silent = scoreRun(first, Array(MAX_TURNS).fill(ask("Why?")));
  assert.equal(silent.outcome, "no-plan");
  assert.equal(silent.feasible, false);
  assert.equal(silent.needlessQuestions, MAX_TURNS);

  const broken = scoreRun(first, ["oops"]);
  assert.equal(broken.outcome, "invalid-reply");
  assert.equal(broken.feasible, false);
});

test("scoring refuses a transcript the runner got wrong", () => {
  assert.throws(() => scoreRun(first, []), /no reply/);
  assert.throws(() => scoreRun(first, [ask("Why?")]), /still has turns/);
  assert.throws(() => scoreRun(first, [done(first.reference), ask("Why?")]), /go on/);
  assert.throws(() => scoreRun(first, Array(MAX_TURNS + 1).fill(ask("Why?"))), /go on/);
});

test("the arms differ only by the added instruction, and no prompt holds a withheld answer", () => {
  for (const one of cases) {
    const base = buildPrompt(one, "baseline", [], 1);
    const explain = buildPrompt(one, "explain", [], 1);
    assert.ok(explain.startsWith(base) && explain.length > base.length);
    assert.ok(!base.includes(one.decisive.answer) && !base.includes("Answered so far"));
  }
  const asked = scoreRun(first, [ask(first.probes.decisive[0]!), done(first.reference)]).asked;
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
  const good = await driveRun(
    first,
    "explain",
    script(ask(first.probes.decisive[0]!), done(first.reference)),
  );
  assert.ok(good.valid && good.score.feasible && good.score.turns === 2);
  assert.equal(seen.length, 2);
  assert.ok(seen[1]!.includes(first.decisive.answer) && seen[1]!.includes("reply 2 of"));

  const crashed = await driveRun(first, "baseline", script(ask("Why?"), undefined));
  assert.deepEqual(crashed, { valid: false, replies: [ask("Why?")], failedTurn: 2 });

  const silent = await driveRun(first, "baseline", script(...Array(9).fill(ask("Why?"))));
  assert.ok(silent.valid && silent.score.outcome === "no-plan");
  assert.equal(seen.length, MAX_TURNS);

  const broken = await driveRun(first, "baseline", script("oops", done(first.reference)));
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
  assert.match(
    broken((c) => (c.probes.unmatched = [])),
    /no unmatched probe/,
  );
  assert.match(
    broken((c) => (c.probes.decisive = ["Why?"])),
    /probe is not decisive/,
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
  assert.equal(run("check").status, 0);
  assert.equal(JSON.parse(run("score", first.id, file).stdout).feasible, true);
  assert.equal(run().status, 2);
  assert.equal(run("score", first.id).status, 2);
  assert.match(run("score", "nope", file).stderr, /no case/);
  writeFileSync(file, "[1]");
  assert.match(run("score", first.id, file).stderr, /not an array of reply texts/);
});
