// The replay of #54 through drive questions (#14/#19) and context grounding (#36). No model.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { next } from "../../../src/core/brief.ts";
import { init } from "../../../src/core/methodology.ts";
import { drive } from "../../../src/methodologies/drive/index.ts";
import { recordRepoChange, withContextGrounding } from "../../../src/policies/index.ts";
import { DATA } from "./endpoints.ts";
import { casePath, ground, sourced } from "./replay-grounding.ts";
import { replayFaults } from "./replay-check.ts";
import { replay, scriptOf, type Recorded, type Turn } from "./replay.ts";

const data = JSON.parse(readFileSync(DATA, "utf8")) as Recorded;
const runOf = (arm: string, id: string) => data.runs.find((r) => r.arm === arm && r.case === id)!;
const asking = runOf("explain", "07-signing-key");
const silent = runOf("baseline", "03-object-storage");
const faults = (run: typeof asking, turns: Turn[]) =>
  replayFaults(data, run, replay(data, run, turns)).join("\n");
const questionsOf = (turn: Turn) => {
  assert.ok("questions" in turn);
  return turn;
};

test("the 20 recorded runs replay through the engine as recorded", () => {
  assert.equal(data.runs.length, 20);
  let asked = 0;
  for (const run of data.runs) {
    const out = replay(data, run);
    assert.deepEqual(replayFaults(data, run, out), [], `${run.arm}.${run.case}`);
    assert.equal(out.state.items[run.case]!.status, "done");
    if (out.held.length > 0) asked++;
  }
  assert.equal(asked, 10);
});

test("an asking unit waits, and the next brief has the answer but not the questions", () => {
  const out = replay(data, asking);
  assert.deepEqual(out.held, ["dependency"]);
  const [first, second] = out.briefs;
  assert.deepEqual(first!.upstream, []);
  assert.equal(second!.run, 2);
  assert.equal(second!.upstream[0]!.by, "human");
  assert.equal(second!.priorHandoffs[0]!.verdict, "escalate");
  assert.equal("open_questions" in second!.priorHandoffs[0]!, false);
});

test("before the answer the engine offers the question to the planner, not the unit", () => {
  const [turn] = scriptOf(data, asking);
  const { answer: _none, ...unanswered } = questionsOf(turn!);
  const { state } = replay(data, asking, [unanswered]);
  const m = drive();
  const offered = next(state, m).briefs;
  assert.deepEqual(
    offered.map((b) => [b.item.id, b.role.id]),
    [["07-signing-key-q1", "planner"]],
  );
  // several questions of one reply are one item with one answer
  assert.equal(offered[0]!.parent!.open_questions.length, 2);
  assert.equal(offered[0]!.item.title.split(" | ").length, 2);
});

test("a run without its answer is red", () => {
  const [turn, plan] = scriptOf(data, asking);
  const { answer: _gone, ...unanswered } = questionsOf(turn!);
  const found = faults(asking, [unanswered, plan!]);
  assert.match(found, /turns: the engine has 1, the report 2/);
  assert.match(found, /the unit is not done/);
});

test("a dropped question is red", () => {
  const [turn, plan] = scriptOf(data, asking);
  const full = questionsOf(turn!);
  const found = faults(asking, [{ ...full, questions: full.questions.slice(1) }, plan!]);
  assert.match(found, /the questions in the state are not the recorded ones/);
});

test("another answer is red at the turn that reads it", () => {
  const [turn, plan] = scriptOf(data, asking);
  const found = faults(asking, [{ ...questionsOf(turn!), answer: "yes" }, plan!]);
  assert.equal(found, "turn 2: the brief does not give what the model read");
});

test("a turn too many is red", () => {
  const [turn, plan] = scriptOf(data, asking);
  const found = faults(asking, [turn!, turn!, plan!]);
  assert.match(found, /turns: the engine has 3, the report 2/);
});

test("a run that asked and was not held is red", () => {
  const out = replay(data, asking);
  for (const held of [[], ["not held"]])
    assert.match(replayFaults(data, asking, { ...out, held }).join("\n"), /was not held/);
});

test("a run that did not ask never waits, and one that does is red", () => {
  const out = replay(data, silent);
  assert.deepEqual(out.held, []);
  assert.equal(
    out.state.events.some((e) => e.type === "item.escalated"),
    false,
  );
  const extra: Turn = { questions: ["Who reads it?"], answer: "No one.", claims: [] };
  const found = faults(silent, [extra, ...scriptOf(data, silent)]);
  assert.match(found, /question items: 1, turns that asked: 0/);
});

// context grounding (#36)

test("a brief without its grounding context, or with a claim short, is red", () => {
  const out = replay(data, asking);
  const [first, second] = out.briefs;
  const { context, ...bare } = second!;
  const short = { ...context!, assumptions: context!.assumptions.slice(0, -1) };
  for (const brief of [bare, { ...second!, context: short }]) {
    const found = replayFaults(data, asking, { ...out, briefs: [first!, brief] });
    assert.deepEqual(found, ["turn 2: the brief does not carry its grounding context"]);
  }
});

test("a state whose work stage has no grounding gate is red", () => {
  const out = replay(data, silent);
  const stages = out.state.stages.map((s) => ({ ...s, entryPolicy: [] }));
  const found = replayFaults(data, silent, { ...out, state: { ...out.state, stages } });
  assert.deepEqual(found, ["the stage work has no grounding gate"]);
});

const T = "2026-12-29T00:00:00.000Z";
const open = (entry: string) => {
  const m = withContextGrounding(drive(), { entry: [entry] });
  const state = m.ceremonies["open"]!(init({ methodology: m, config: {}, now: T }).state, {
    by: "planner",
    now: T,
    job: { id: "j", goal: "g" },
    units: [{ item: { id: "u", title: "t" } }],
  }).state;
  return { m, state };
};
const started = ({ m, state }: ReturnType<typeof open>) => next(state, m, { now: T, items: ["u"] });

test("without a snapshot the unit does not start, and a changed source stops it again", () => {
  const { m, state } = open("work");
  assert.equal(started({ m, state }).skipped[0]!.reason, "entry-policy");
  const path = casePath("03-object-storage");
  const grounded = ground(state, m, "u", [sourced("the brief", path)], T);
  assert.equal(started({ m, state: grounded }).briefs.length, 1);
  const moved = recordRepoChange(grounded, m, { revision: "r2", paths: [path], by: "ci" }).state;
  assert.match(started({ m, state: moved }).skipped[0]!.detail!, /is stale/);
});

test("it takes the host's word: no file is read and no claim is judged", () => {
  const { m, state } = open("work");
  const source = { path: "no/such/file", hash: "made-up" };
  const claims = [{ claim: "Nothing else reads the column.", required: true, source }];
  assert.equal(started({ m, state: ground(state, m, "u", claims, T) }).briefs.length, 1);
});

test("a person's answer with no file is unverified, and blocks when it is required", () => {
  const { m, state } = open("work");
  const brief = sourced("the brief", casePath("03-object-storage"));
  const answer = { claim: "Uploads may not be paused." };
  const loose = started({ m, state: ground(state, m, "u", [brief, answer], T) }).briefs[0]!;
  assert.deepEqual(loose.context!.unverified, [answer.claim]);
  const must = ground(state, m, "u", [brief, { ...answer, required: true }], T);
  assert.match(started({ m, state: must }).skipped[0]!.detail!, /unverified required/);
});

test("on drive an entry stage that is not dispatched into checks nothing", () => {
  assert.equal(started(open("ready")).briefs.length, 1);
});

test("the gate cannot see a missing fact: refused plans that never asked pass it too", () => {
  // both plans are refused by the case's rules (the report, "The refused plans")
  for (const run of [runOf("baseline", "05-message-format"), runOf("baseline", "10-large-index")]) {
    const out = replay(data, run);
    assert.equal(out.briefs[0]!.context!.assumptions.length, 1);
    assert.equal(out.state.items[run.case]!.status, "done");
  }
});
