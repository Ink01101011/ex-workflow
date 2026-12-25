import { test } from "node:test";
import assert from "node:assert/strict";
import { WorkflowError } from "../../core/errors.ts";
import { call, finish, openJob, start, T0 } from "./fixtures.ts";
import type { DriveWorkflow } from "./hooks.ts";
import { drive } from "./index.ts";
import type { DriveState } from "./state.ts";
import { DRIVE_DEFINITIONS } from "../../schema/generated.ts";
import { validate } from "../../schema/validate.ts";

const refused = (code: string, message: RegExp) => (e: unknown) =>
  e instanceof WorkflowError && e.code === code && message.test(e.message) && e.fix !== "";
const unit = (id: string, checks?: string[], ...dependsOn: string[]) => ({
  item: { id, title: id, dependsOn },
  ...(checks && { unit: { checks } }),
});
const JOB = {
  id: "job1",
  goal: "Ship it",
  checks: { lint: { command: "run lint" }, gate: { command: "run gate", checker: true } },
};
type Input = Record<string, unknown>;
/** One ceremony through `drive({ tree })`. */
const at = (s: DriveWorkflow, tree: string | undefined, name: string, input: Input = {}) =>
  call(s, drive(tree === undefined ? {} : { tree }), name, input);
const record = (s: DriveWorkflow, check: string, tree: string, passed = true, mutants?: Input) =>
  at(s, undefined, "check", { check, tree, passed, ...(mutants && { mutants }) });
const extOf = (s: DriveWorkflow) => s.ext!["drive"] as DriveState;
interface Report {
  plan: Array<{ name: string; command: string; runs: number; recorded: number }>;
  tree: null | { hash: string; due: unknown[]; passed: string[]; failed: unknown[] };
  unstable: unknown[];
  done: {
    met: number;
    of: number;
    rows: Array<{ id: string; met: boolean; stuck: string | null }>;
  };
  unanswered: string[];
}
const report = (s: DriveWorkflow, tree?: string) =>
  drive(tree === undefined ? {} : { tree }).report!(s)["checks"] as Report;
const end = (s: DriveWorkflow, id: string, tree?: string, handoff = {}) =>
  finish(s, id, handoff, drive(tree === undefined ? {} : { tree })).state;

test("a result counts for its tree only, and is not asked for twice on it", () => {
  let s = start(openJob([unit("A", ["lint"])], { job: JOB })).state;
  assert.throws(() => end(s, "A"), refused("rule-violation", /lint.* does not say on which tree/));
  assert.throws(
    () => end(s, "A", "t1"),
    refused("rule-violation", /"lint" has not run on tree t1/),
  );
  assert.deepEqual(report(s, "t1").tree!.due, [
    { name: "lint", need: "run" },
    { name: "gate", need: "run" },
  ]);
  s = record(s, "lint", "t1");
  assert.deepEqual(report(s, "t1").tree, {
    hash: "t1",
    due: [{ name: "gate", need: "run" }],
    passed: ["lint"],
    failed: [],
  });
  assert.equal(report(s, "t2").tree!.due.length, 2);
  assert.equal(report(s).tree, null);
  assert.throws(() => end(s, "A", "t2"), refused("rule-violation", /not run on tree t2/));
  assert.throws(
    () => end(s, "A", "t2", { verdict: "needs-review" }),
    refused("rule-violation", /not run on tree t2/),
  );
  // going back to an earlier tree asks for nothing again
  assert.deepEqual(report(record(s, "lint", "t2", false), "t1").tree!.passed, ["lint"]);
  assert.equal(end(s, "A", "t1").items["A"]!.status, "done");
  // work that is not finished needs no passed check
  assert.equal(end(s, "A", undefined, { verdict: "partial" }).items["A"]!.status, "todo");
});

test("a failed check is known, not due; the last run on a tree counts and a change of mind is shown", () => {
  const m = drive();
  let s = start(openJob([unit("A", ["lint"])], { job: JOB })).state;
  s = record(s, "lint", "t1", false);
  assert.deepEqual(report(s, "t1").tree!.failed, [{ name: "lint", why: "failed" }]);
  assert.deepEqual(report(s, "t1").tree!.due, [{ name: "gate", need: "run" }]);
  assert.throws(() => end(s, "A", "t1"), refused("rule-violation", /"lint" failed on tree t1/));
  assert.deepEqual(report(s).unstable, []);
  const again = m.ceremonies["check"]!(s, {
    by: "human",
    now: T0,
    check: "lint",
    tree: "t1",
    passed: true,
  });
  assert.deepEqual(
    again.warnings.map((w) => w.rule),
    ["drive-check-unstable"],
  );
  s = again.state;
  assert.deepEqual(report(s).unstable, [{ check: "lint", tree: "t1", runs: 2, failures: 1 }]);
  assert.equal(extOf(s).check_results!.length, 1);
  assert.equal(end(s, "A", "t1").items["A"]!.status, "done");
  s = record(s, "lint", "t1", false);
  assert.throws(() => end(s, "A", "t1"), refused("rule-violation", /failed/));
});

test("a checker counts only with a mutation run that caught something", () => {
  let s = start(openJob([unit("A", ["gate"])], { job: JOB })).state;
  const says = (state: DriveWorkflow, message: RegExp) =>
    assert.throws(() => end(state, "A", "t1"), refused("rule-violation", message));
  says(record(s, "gate", "t1"), /no mutation run/);
  const none = record(s, "gate", "t1", true, { made: 0, caught: 0 });
  says(none, /no mutation run/);
  assert.deepEqual(report(none, "t1").tree!.due.at(-1), { name: "gate", need: "mutation run" });
  const blind = record(s, "gate", "t1", true, { made: 5, caught: 0 });
  says(blind, /caught none of 5 mutants/);
  assert.deepEqual(report(blind, "t1").tree!.due, [{ name: "lint", need: "run" }]);
  says(record(s, "gate", "t1", false, { made: 5, caught: 5 }), /failed/);
  assert.throws(
    () => record(s, "gate", "t1", true, { made: 1, caught: 2 }),
    refused("invalid-input", /2 caught of 1 made/),
  );
  // the mutation run may come later, for a result that is there; it is not another run
  const only = { check: "gate", mutants: { made: 5, caught: 4 } };
  assert.throws(
    () => at(s, undefined, "check", { ...only, tree: "t1" }),
    refused("invalid-input", /does not say whether "gate" passed/),
  );
  s = record(s, "gate", "t1");
  assert.throws(
    () => at(s, undefined, "check", { ...only, tree: "t2" }),
    refused("invalid-input", /tree t2/),
  );
  assert.throws(
    () => at(s, undefined, "check", { check: "gate", tree: "t1" }),
    refused("invalid-input", /passed/),
  );
  s = at(s, undefined, "check", { ...only, tree: "t1" });
  assert.equal(extOf(s).check_results![0]!.runs, 1);
  // and stays when the check runs again on the tree
  s = record(s, "gate", "t1");
  assert.deepEqual(extOf(s).check_results![0]!.mutants, { made: 5, caught: 4 });
  assert.equal(end(s, "A", "t1").items["A"]!.status, "done");
});

test("a result of another command does not count", () => {
  let s = record(openJob([unit("A", ["lint"])], { job: JOB }), "lint", "t1");
  s = at(s, undefined, "update", { job: { checks: { lint: { command: "run lint --all" } } } });
  s = start(s).state;
  assert.throws(() => end(s, "A", "t1"), refused("rule-violation", /has not run/));
  s = record(s, "lint", "t1");
  assert.deepEqual(
    extOf(s).check_results!.map((r) => [r.command, r.runs]),
    [["run lint --all", 1]],
  );
});

test("a check nobody declared is refused wherever it is named", () => {
  const unknown = refused("invalid-input", /no check "toString"; the job has: lint, gate/);
  assert.throws(() => openJob([unit("A", ["toString"])], { job: JOB }), unknown);
  assert.throws(() => openJob([], { job: { ...JOB, close_checks: ["toString"] } }), unknown);
  const s = openJob([unit("A", ["lint"])], { job: JOB });
  assert.throws(() => record(s, "toString", "t1"), unknown);
  assert.throws(() => at(s, undefined, "add", { units: [unit("B", ["toString"])] }), unknown);
  assert.throws(
    () => at(s, undefined, "update", { job: { checks: {} } }),
    refused("invalid-input", /no check "lint"/),
  );
});

test("the plan shows how often each check will still run", () => {
  const runs = (s: DriveWorkflow, tree?: string) =>
    report(s, tree).plan.map((p) => [p.name, p.runs, p.recorded]);
  let s = openJob([unit("A", ["lint"]), unit("B", ["lint", "gate"]), unit("C")], {
    job: { ...JOB, close_checks: ["lint"] },
  });
  assert.deepEqual(runs(s), [
    ["lint", 3, 0],
    ["gate", 1, 0],
  ]);
  s = record(s, "lint", "t1");
  s = end(start(s).state, "A", "t1");
  // B and C may still change the tree, so the last run is not saved yet
  assert.deepEqual(runs(s, "t1")[0], ["lint", 2, 1]);
  s = at(end(s, "C"), undefined, "release", { item: "B", reason: "x" });
  s = at(s, undefined, "drop", { item: "B", reason: "x" });
  assert.deepEqual(runs(s), [
    ["lint", 1, 1],
    ["gate", 0, 0],
  ]);
  assert.deepEqual(runs(s, "t1")[0], ["lint", 0, 1]);
  assert.throws(() => at(s, undefined, "close"), refused("rule-violation", /on which tree/));
  assert.throws(
    () => at(s, "t2", "close"),
    refused("rule-violation", /"lint" has not run on tree t2/),
  );
  assert.equal(at(s, "t1", "close").iterations[0]!.outcome, "completed");
});

test("the brief names the checks, and one that has passed on the tree is not asked for again", () => {
  const s = record(openJob([unit("A", ["lint", "gate", "lint"])], { job: JOB }), "lint", "t1");
  const lines = (tree?: string) =>
    start(s, drive(tree === undefined ? {} : { tree })).briefs[0]!.invariants.filter((l) =>
      l.startsWith("Check "),
    );
  const gate =
    'Check "gate" must pass on the tree you hand over, with a mutation run (mutants made, mutants caught): run gate';
  assert.deepEqual(lines(), ['Check "lint" must pass on the tree you hand over: run lint', gate]);
  assert.deepEqual(lines("t1"), [
    'Check "lint" has passed on tree t1: run it again only if you change the tree',
    gate,
  ]);
  assert.deepEqual(lines("t2"), lines());
});

test("rows of the definition of done show n of m and what closes them, and hold the close", () => {
  const row = (n: number, of: number, closes?: string) => ({
    text: "no open bug",
    n,
    of,
    ...(closes && { closes }),
  });
  const rows = { R1: row(1, 3, "A"), R2: row(1, 1), R3: { ...row(0, 1, "B"), value: "red" } };
  let s = openJob([unit("A"), unit("B")], { job: { ...JOB, done_rows: rows } });
  assert.equal(report(s).done.met, 1);
  assert.equal(report(s).done.of, 3);
  assert.deepEqual(
    report(s).done.rows.map((r) => [r.id, r.met, r.stuck]),
    [
      ["R1", false, null],
      ["R2", true, null],
      ["R3", false, null],
    ],
  );
  const r = start(s);
  assert.equal(r.briefs[0]!.invariants.at(-1), 'This unit closes "no open bug": now 1 of 3');
  s = end(r.state, "A");
  s = at(s, undefined, "release", { item: "B", reason: "x" });
  // the closing item goes away while its row is open
  s = at(s, undefined, "drop", { item: "B", reason: "x" });
  assert.deepEqual(
    report(s).done.rows.map((x) => x.stuck),
    ['"A" is done', null, '"B" is dropped'],
  );
  assert.throws(
    () => at(s, undefined, "close"),
    refused(
      "rule-violation",
      /row "R1" is at 1 of 3 and "A" is done; row "R3" is at 0 of 1 and "B" is dropped/,
    ),
  );
  s = at(s, undefined, "add", { units: [unit("C")] });
  s = at(s, undefined, "measure", { row: "R3", n: 0, closes: "C" });
  assert.deepEqual(extOf(s).job.done_rows!["R3"], row(0, 1, "C"));
  assert.throws(
    () => at(s, undefined, "close"),
    refused("rule-violation", /"R3" is at 0 of 1$|"R3" is at 0 of 1;/),
  );
  s = end(start(s).state, "C");
  s = at(s, undefined, "measure", { row: "R3", n: 1, value: "green" });
  s = at(s, undefined, "measure", { row: "R1", n: 3 });
  assert.equal(extOf(s).job.done_rows!["R3"]!.value, "green");
  assert.equal(at(s, undefined, "close").iterations[0]!.outcome, "completed");
});

test("a row that cannot be right is refused", () => {
  const rows = (r: Input) => ({
    job: { ...JOB, done_rows: { R: { text: "x", n: 0, of: 1, ...r } } },
  });
  assert.throws(() => openJob([], rows({ n: 2 })), refused("invalid-input", /2 of 1/));
  assert.throws(() => openJob([], rows({ closes: "Z" })), refused("unknown-item", /"Z"/));
  assert.throws(
    () => openJob([], rows({ of: 0 })),
    refused("invalid-input", /done_rows\["R"\]\.of/),
  );
  const s = openJob([], rows({}));
  assert.throws(
    () => at(s, undefined, "measure", { row: "R", n: 2 }),
    refused("invalid-input", /2 of 1/),
  );
  assert.throws(
    () => at(s, undefined, "measure", { row: "toString", n: 1 }),
    refused("invalid-input", /no row "toString"; rows: R/),
  );
  assert.throws(
    () => at(s, undefined, "measure", { row: "R", n: 1, of: 1 }),
    refused("invalid-input", /unknown key "of"/),
  );
});

test("the job does not close while a lesson or a brought_nothing entry waits for an answer", () => {
  let s = start(openJob([unit("A"), unit("B")], { job: JOB })).state;
  s = end(s, "A", undefined, { lessons: [{ text: "spec was vague", scope: "spec" }] });
  s = end(s, "B");
  s = at(s, undefined, "feedback", {
    item: "B",
    lessons: [{ text: "small units", scope: "policy" }],
    brought_nothing: ["second gate", "long report"],
  });
  assert.deepEqual(
    s.events.filter((e) => e.type === "lesson.raised").map((e) => (e.payload as { id: string }).id),
    ["L1", "L2"],
  );
  assert.equal(s.lessons[1]!.from, "implementer");
  const waiting = [
    'lesson L1 of "A" (spec was vague) is not answered',
    'lesson L2 of "B" (small units) is not answered',
    'brought_nothing N1 of "B" (second gate) is not answered',
    'brought_nothing N2 of "B" (long report) is not answered',
  ];
  assert.deepEqual(report(s).unanswered, waiting);
  assert.throws(
    () => at(s, undefined, "close"),
    (e) => e instanceof WorkflowError && waiting.every((w) => e.message.includes(w)),
  );
  const no = { answer: "no", because: "the owner wants it" };
  s = at(s, undefined, "answer", {
    adopt: ["L1"],
    dismiss: ["L2"],
    brought_nothing: [{ id: "N1", ...no }],
  });
  assert.deepEqual(
    s.lessons.map((l) => l.status),
    ["adopted", "dismissed"],
  );
  assert.throws(
    () => at(s, undefined, "close"),
    refused("rule-violation", /cannot close: brought_nothing N2/),
  );
  for (const [input, code, message] of [
    [{}, "no-op", /nothing/],
    [{ adopt: ["L1"] }, "invalid-input", /already adopted/],
    [{ dismiss: ["L9"] }, "invalid-input", /no lesson "L9"/],
    [{ brought_nothing: [{ id: "N1", ...no }] }, "invalid-input", /"N1" is already answered/],
    [{ brought_nothing: [{ id: "N9", ...no }] }, "invalid-input", /no brought_nothing entry "N9"/],
    [{ brought_nothing: [{ id: "N2", answer: "no" }] }, "invalid-input", /because is required/],
    [{ brought_nothing: [{ id: "N2", ...no, answer: "unit" }] }, "invalid-input", /names no unit/],
    [{ brought_nothing: [{ id: "N2", ...no, unit: "A" }] }, "invalid-input", /names the unit "A"/],
    [{ brought_nothing: [{ id: "N2", ...no, answer: "unit", unit: "Z" }] }, "unknown-item", /"Z"/],
  ] as const)
    assert.throws(() => at(s, undefined, "answer", input), refused(code, message));
  s = at(s, undefined, "answer", {
    brought_nothing: [{ id: "N2", answer: "unit", unit: "A", because: "A cuts it" }],
  });
  assert.deepEqual(extOf(s).brought_nothing![1], {
    id: "N2",
    item: "B",
    text: "long report",
    answer: "unit",
    unit: "A",
    because: "A cuts it",
  });
  assert.equal(at(s, undefined, "close").iterations[0]!.outcome, "completed");
});

test("with feedback on, every finished unit answers both fields; an empty list is an answer", () => {
  let s = openJob([unit("A"), unit("B"), unit("C")], { config: { checks: { feedback: true } } });
  const r = start(s);
  assert.match(
    r.briefs[0]!.invariants.at(-1)!,
    /lessons and brought_nothing.*empty list is an answer/,
  );
  s = end(r.state, "A", undefined, { lessons: [] });
  s = end(s, "B", undefined, { lessons: [{ text: "x", scope: "skill" }] });
  // a unit that never finished owes no report
  s = at(s, undefined, "release", { item: "C", reason: "x" });
  s = at(s, undefined, "drop", { item: "C", reason: "x" });
  assert.deepEqual(report(s).unanswered, [
    '"A" has not answered lessons',
    '"A" has not answered brought_nothing',
    '"B" has not answered brought_nothing',
    'lesson L1 of "B" (x) is not answered',
  ]);
  s = at(s, undefined, "feedback", { item: "A", lessons: [] });
  assert.equal(report(s).unanswered[0], '"A" has not answered brought_nothing');
  s = at(s, undefined, "feedback", { item: "A", brought_nothing: [] });
  s = at(s, undefined, "feedback", { item: "B", brought_nothing: [] });
  assert.throws(
    () => at(s, undefined, "close"),
    refused("rule-violation", /cannot close: lesson L1/),
  );
  s = at(s, undefined, "answer", { adopt: ["L1"] });
  assert.equal(at(s, undefined, "close").iterations[0]!.outcome, "completed");
  assert.throws(() => at(s, undefined, "feedback", { item: "A" }), refused("no-op", /nothing/));
  assert.throws(
    () => at(s, undefined, "feedback", { item: "Z", lessons: [] }),
    refused("unknown-item", /"Z"/),
  );
  // without the setting a unit that says nothing does not hold the close
  s = end(start(openJob([unit("A")])).state, "A");
  assert.deepEqual(report(s).unanswered, []);
});

test("a question owes neither checks nor a report", () => {
  let s = start(openJob([unit("A")], { config: { checks: { feedback: true } } })).state;
  s = end(s, "A", undefined, { verdict: "escalate", open_questions: ["which?"] });
  const r = start(s);
  assert.ok(!r.briefs[0]!.invariants.some((l) => l.includes("brought_nothing")));
  assert.deepEqual(report(end(r.state, "A-q1")).unanswered, []);
});

test("only the planner or a human records; the record survives JSON and fits the schema", () => {
  let s = openJob([unit("A", ["lint"])], {
    job: {
      ...JOB,
      close_checks: ["gate"],
      done_rows: { R: { text: "x", n: 0, of: 1, closes: "A" } },
    },
    config: { checks: { feedback: true } },
  });
  for (const [name, input] of [
    ["check", { check: "lint", tree: "t", passed: true }],
    ["measure", { row: "R", n: 1 }],
    ["feedback", { item: "A", lessons: [] }],
    ["answer", { adopt: [] }],
  ] as const)
    assert.throws(
      () => call(s, drive(), name, input, "implementer"),
      refused("missing-capability", /implementer/),
    );
  const before = structuredClone(s);
  record(s, "lint", "t1");
  assert.deepEqual(s, before);
  s = record(s, "gate", "t1", true, { made: 2, caught: 1 });
  s = at(s, undefined, "feedback", { item: "A", lessons: [], brought_nothing: ["x"] });
  s = at(s, undefined, "answer", { brought_nothing: [{ id: "N1", answer: "done", because: "y" }] });
  const schema = { $ref: "#/definitions/DriveState", definitions: DRIVE_DEFINITIONS };
  assert.deepEqual(validate(schema, extOf(s)), []);
  assert.deepEqual(report(JSON.parse(JSON.stringify(s)), "t1"), report(s, "t1"));
  // each value in turn: of the wrong kind, and gone
  const owned = ["check_results", "feedback", "brought_nothing"] as const;
  const accepts = (value: unknown) => {
    try {
      start({ ...s, ext: { drive: value } } as DriveWorkflow);
      return true;
    } catch {
      return false;
    }
  };
  let tried = 0;
  const walk = (path: string[], value: unknown) => {
    if (path.length > 0)
      for (const drop of [false, true]) {
        const copy = structuredClone(extOf(s)) as unknown as Input;
        const parent = path.slice(0, -1).reduce((o, k) => o[k] as Input, copy);
        const key = path.at(-1)!;
        if (!drop) parent[key] = null;
        else if (Array.isArray(parent)) parent.splice(Number(key), 1);
        else delete parent[key];
        assert.equal(accepts(copy), validate(schema, copy).length === 0, path.join("."));
        tried++;
      }
    if (typeof value === "object" && value !== null)
      for (const [k, v] of Object.entries(value)) walk([...path, k], v);
  };
  for (const key of owned) walk([key], extOf(s)[key]);
  assert.ok(tried > 40);
});
