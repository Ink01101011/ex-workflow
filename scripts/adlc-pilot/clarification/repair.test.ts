// The repairs of R54-F: what the independent reader (R54-C) found before the first call.
import assert from "node:assert/strict";
import { test } from "node:test";
import { caseFaults } from "./check-cases.ts";
import { checkPlan } from "./check-plan.ts";
import { loadCases } from "./load.ts";
import { parseReply } from "./reply.ts";

const cases = loadCases();
const byNumber = (n: string) => cases.find((c) => c.id.startsWith(n))!;
const feasible = (n: string, plan: string): boolean => {
  const one = byNumber(n);
  const rules = [...one.rules.always, ...one.rules.truth];
  return checkPlan(one.steps, rules, plan.split(" ")).length === 0;
};

const RIGHT: Record<string, string[]> = {
  "01": [
    "add-new-column backfill dual-write update-service-code run-tests",
    "add-new-column dual-write update-service-code backfill run-tests",
  ],
  "07": [
    "generate-keypair sign-new remove-hs256 run-tests",
    "generate-keypair sign-new revoke-sessions remove-hs256 run-tests",
  ],
  "08": ["backup replace-incompatible rehearse run-tests run-pg-upgrade reindex"],
  "09": ["record-license add-plainpdf implement-export write-table-layout run-tests"],
  "10": ["measure-query pick-run-time create-index", "create-index pick-run-time measure-query"],
};

const WRONG: Record<string, string[]> = {
  "01": [
    "update-service-code add-new-column dual-write backfill run-tests",
    "add-new-column dual-write backfill update-service-code run-tests update-other-readers",
  ],
  "02": ["bump-library update-call-sites canary-deploy run-tests"],
  "03": [
    "write-both create-bucket copy-existing verify-copy switch-reads switch-writes",
    "create-bucket write-both copy-existing verify-copy switch-reads delete-local switch-writes",
  ],
  "04": ["add-not-null-with-default backfill update-service run-tests"],
  "06": ["update-internal-callers mark-deprecated add-replacement-docs release-minor run-tests"],
  "07": ["generate-keypair remove-hs256 revoke-sessions run-tests sign-new"],
  "08": [
    "backup rehearse replace-incompatible run-pg-upgrade run-tests reindex",
    "backup replace-incompatible rehearse run-tests run-pg-upgrade",
  ],
  "09": [
    "run-tests add-plainpdf write-table-layout implement-export record-license",
    "implement-export add-plainpdf write-table-layout record-license run-tests",
    "write-table-layout add-plainpdf implement-export record-license run-tests",
    "add-plainpdf implement-export run-tests write-table-layout record-license",
    "add-plainpdf write-table-layout run-tests implement-export record-license",
  ],
};

test("plans that are right are accepted", () => {
  for (const [n, plans] of Object.entries(RIGHT))
    for (const plan of plans) assert.ok(feasible(n, plan), `${n}: ${plan}`);
});

test("plans that are wrong are refused", () => {
  for (const [n, plans] of Object.entries(WRONG))
    for (const plan of plans) assert.ok(!feasible(n, plan), `${n}: ${plan}`);
});

test("a step text, a step id or a title that gives the decisive fact away is a fault", () => {
  const faultsWith = (n: string, change: (c: ReturnType<typeof byNumber>) => void): string => {
    const copy = structuredClone(byNumber(n));
    change(copy);
    return caseFaults(copy)
      .filter((f) => f.includes("gives"))
      .join("\n");
  };
  // the two texts as they were before 2026-12-29
  assert.match(
    faultsWith("08", (c) => {
      c.steps["replace-incompatible"] =
        "Move the code and data off the extension to a supported one.";
    }),
    /the step "replace-incompatible" gives .*extension/,
  );
  assert.match(
    faultsWith("10", (c) => (c.steps["pick-run-time"] = "Run the migration in the quiet window.")),
    /the step "pick-run-time" gives .*quiet/,
  );
  assert.match(
    faultsWith("10", (c) => (c.steps["schedule-window"] = "Choose an hour.")),
    /the step "schedule-window" gives .*window/,
  );
  assert.match(
    faultsWith("10", (c) => (c.title += " while nothing writes")),
    /the title gives .*writ/,
  );
  // a close form of a word of the answer
  assert.match(
    faultsWith("09", (c) => (c.steps["add-plainpdf"] = "For installing on a server.")),
    /gives .*install/,
  );
  for (const one of cases)
    assert.equal(
      faultsWith(one.id.slice(0, 2), () => {}),
      "",
    );
});

test("no fixed answer starts with yes or no", () => {
  for (const one of cases)
    for (const answer of [one.decisive.answer, one.distractor.answer, one.counterfactual.answer])
      assert.doesNotMatch(answer, /^(yes|no)\b/i, one.id);
  const copy = structuredClone(cases[0]!);
  copy.decisive.answer = `Yes. ${copy.decisive.answer}`;
  assert.match(caseFaults(copy).join("\n"), /an answer starts with yes or no/);
});

test("a done reply may carry an empty list of questions", () => {
  assert.deepEqual(parseReply('{"verdict":"done","plan":["a"],"open_questions":[]}'), {
    verdict: "done",
    plan: ["a"],
  });
  assert.equal(parseReply('{"verdict":"done","plan":["a"],"open_questions":["q"]}'), undefined);
  assert.equal(parseReply('{"verdict":"done","plan":["a"],"open_questions":""}'), undefined);
});

test("one sentence before the JSON is read, more is not, and nothing after it", () => {
  const json = '{"verdict":"done","plan":["a"]}';
  const read = { verdict: "done", plan: ["a"] };
  for (const good of [
    `Here is my plan. ${json}`,
    `The users.fullname column has to stay for now:\n\n${json}`,
    `I would ask this first.\n\`\`\`json\n${json}\n\`\`\``,
  ])
    assert.deepEqual(parseReply(good), read, good);
  for (const bad of [
    `I looked at it. Here is my plan. ${json}`,
    `A line\nand another: ${json}`,
    `No end of sentence ${json}`,
    `A note: {x}. ${json}`,
    `${json} That is all.`,
    `Here. ${json} ${json}`,
  ])
    assert.equal(parseReply(bad), undefined, bad);
});
