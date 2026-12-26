// The ceremony `resolve`: a person answers a question (spec 33.13).
import { test } from "node:test";
import assert from "node:assert/strict";
import { WorkflowError } from "../../core/errors.ts";
import { raisePending } from "../../core/gates.ts";
import { raiseBlocker } from "../../core/items/blockers.ts";
import { addItem } from "../../core/items/record.ts";
import type { NewItem } from "../../core/types.ts";
import { call, finish, openJob, start, T0 } from "./fixtures.ts";
import type { DriveState, DriveWorkflow } from "./index.ts";
import { drive } from "./index.ts";

const m = drive();
const unit = (id: string, over: Partial<NewItem> = {}) => ({
  item: { id, title: id, ...over } as NewItem,
});
const question = (id: string) => unit(id, { type: "question", role: "planner" });
const resolve = (s: DriveWorkflow, item: string, over: Record<string, unknown> = {}) =>
  call(s, m, "resolve", { item, text: "Use B", ...over }, "Ada");
const refused = (code: string, message: RegExp) => (e: unknown) =>
  e instanceof WorkflowError && e.code === code && message.test(e.message) && e.fix !== "";
const asked = () =>
  finish(start(openJob([unit("A")])).state, "A", {
    verdict: "escalate",
    open_questions: ["A or B?"],
  }).state;
const record = (s: DriveWorkflow) => s.ext!["drive"] as DriveState;
const kinds = (s: DriveWorkflow, from: DriveWorkflow) =>
  s.events.slice(from.events.length).map((e) => [e.type, e.by]);

test("the answer closes the question and is in the next brief; nothing ran and nothing is charged", () => {
  const before = asked();
  const s = resolve(before, "A-q1");
  const { status, stage } = s.items["A-q1"]!;
  assert.deepEqual([status, stage], ["done", "done"]);
  assert.deepEqual(s.accounting, before.accounting);
  assert.deepEqual(s.iterations, before.iterations);
  assert.deepEqual(record(s).runs, record(before).runs);
  assert.deepEqual(kinds(s, before), [
    ["item.transition", "Ada"],
    ["item.answered", "Ada"],
    ["drive.changed", "Ada"],
  ]);
  assert.deepEqual(s.events.at(-2)!.payload, { id: "A-q1", text: "Use B" });
  assert.deepEqual(s.events.at(-1)!.payload, { ceremony: "resolve", data: { item: "A-q1" } });
  assert.equal(record(s).settled, s.events.at(-2)!.seq);
  const r = start(JSON.parse(JSON.stringify(s)) as DriveWorkflow);
  assert.deepEqual(
    r.briefs.map((b) => [b.item.id, b.upstream]),
    [["A", [{ item: "A-q1", by: "Ada", produced: [], notes: "Use B" }]]],
  );
  assert.equal(call(finish(r.state, "A").state, m, "close").iterations[0]!.outcome, "completed");
});

test("a unit starts when the last of its questions is answered", () => {
  let s = openJob([question("Q1"), question("Q2"), unit("A", { dependsOn: ["Q1", "Q2"] })]);
  s = resolve(s, "Q1");
  assert.deepEqual(
    start(s).briefs.map((b) => b.item.id),
    ["Q2"],
  );
  s = resolve(s, "Q2", { text: "no" });
  assert.deepEqual(
    start(s).briefs.map((b) => b.upstream.map((u) => u.notes)),
    [["Use B", "no"]],
  );
});

test("resolve refuses by name and changes nothing", () => {
  const s = asked();
  const kept = JSON.stringify(s);
  const no = (item: string, code: string, message: RegExp, over = {}, state = s) =>
    assert.throws(() => resolve(state, item, over), refused(code, message));
  no("A", "invalid-input", /"A" is a task, not a question/);
  no("Z", "unknown-item", /"Z"/);
  for (const text of ["", " ", undefined]) no("A-q1", "invalid-input", /\.text /, { text });
  for (const by of ["", " ", undefined]) no("A-q1", "invalid-input", /\.by /, { by });
  no("A-q1", "invalid-input", /unknown key "why"/, { why: "x" });
  assert.equal(JSON.stringify(s), kept);
  no("A-q1", "invalid-transition", /already done/, {}, resolve(s, "A-q1"));
  no(
    "A-q1",
    "invalid-transition",
    /already dropped/,
    {},
    call(s, m, "drop", { item: "A-q1", reason: "r", dependents: "release" }),
  );
  no("A-q1", "invalid-input", /closed/, {}, call(s, m, "close", { cancel: true, reason: "r" }));
});

test("a question that an agent works on is refused until its run is released", () => {
  const s = start(asked()).state;
  assert.throws(
    () => resolve(s, "A-q1"),
    refused("invalid-transition", /"A-q1" is being worked on by "planner"/),
  );
  const free = call(s, m, "release", { item: "A-q1", reason: "a person answers" });
  const done = resolve(free, "A-q1");
  assert.deepEqual(done.iterations[0]!.spent, free.iterations[0]!.spent);
  assert.equal(record(done).runs!.filter((r) => r.item === "A-q1").length, 1);
});

test("a waiting question is answered with its blockers and decisions, and a hidden run is recorded", () => {
  const running = start(call(asked(), m, "agree", { text: "t" })).state;
  const named = call(running, m, "assign", { item: "A-q1", agent_id: "a" });
  for (const stop of [
    (s: DriveWorkflow) => raiseBlocker(s, "A-q1", "x", "human", "human", T0),
    (s: DriveWorkflow) => raisePending(s, { kind: "decision", item: "A-q1", question: "?" }, T0),
  ]) {
    const s = resolve(stop(named), "A-q1");
    assert.deepEqual(s.pending, []);
    assert.ok(s.items["A-q1"]!.blockers.every((b) => b.clearedAt));
    assert.equal(s.iterations[0]!.spent.turns, 2);
    const runs = record(s).runs!.filter((r) => r.item === "A-q1");
    assert.deepEqual(
      runs.map((r) => [r.agent_id, r.endedAt, r.line]),
      [["a", T0, undefined]],
    );
    // the same stop before any run hides none
    assert.equal(resolve(stop(asked()), "A-q1").iterations[0]!.spent.turns, 1);
  }
});

test("a question added past the ceremonies joins the job when it is answered", () => {
  const late = addItem(asked(), { id: "Q", title: "q", type: "question" }, "planner", T0);
  assert.equal(resolve(late, "Q").items["Q"]!.iteration, "job1");
});
