// partial, releaseItem and dropItem inside the built-in methodologies (design spec section 33, EG2)
import { test } from "node:test";
import assert from "node:assert/strict";
import { assertValid, workflowStateSchema } from "../src/schema/index.ts";
import { addItem, complete, dropItem, getItem, init, next, releaseItem } from "../src/index.ts";
import { experimentation } from "../src/methodologies/experimentation/index.ts";
import { investigation } from "../src/methodologies/investigation/index.ts";
import { kanban } from "../src/methodologies/kanban/index.ts";
import { scrum } from "../src/methodologies/scrum/index.ts";
import { waterfall } from "../src/methodologies/waterfall/index.ts";
import type { Brief, Handoff, Methodology, WorkflowError, WorkflowState } from "../src/index.ts";

let clock = Date.parse("2026-12-25T00:00:00.000Z");
const tick = () => new Date((clock += 60_000)).toISOString();
const done = (s: WorkflowState, m: Methodology, b: Brief, over: Partial<Handoff> = {}) =>
  complete(
    s,
    m,
    {
      item: b.item.id,
      role: b.role.id,
      produced: [{ kind: "test-output", ref: "ci" }],
      notes: "half",
      do_not: [],
      open_questions: [],
      ...over,
    },
    {
      item: b.item.id,
      role: b.role.id,
      model: "m1",
      tokensIn: 60,
      tokensOut: 40,
      durationMs: 1,
      startedAt: tick(),
      endedAt: tick(),
    },
    tick(),
  ).state;
const begin = (m: Methodology, config: unknown) => init({ methodology: m, config, now: tick() });
const add = (s: WorkflowState, id: string, by: string, over = {}) =>
  addItem(s, { id, title: id, weight: 1, acceptance: ["ok"], ...over }, by, tick());
const release = (s: WorkflowState, m: Methodology, item: string) =>
  releaseItem(s, m, { item, by: "host", reason: "agent died" }, tick()).state;

/** partial, then release: each time the same role is briefed in the same stage again. */
function leaveAndReturn(s: WorkflowState, m: Methodology, id: string) {
  const pull = (x: WorkflowState) => {
    const r = next(x, m, { now: tick() });
    const b = r.briefs.find((y) => y.item.id === id);
    assert.ok(b, `${m.name}: ${id} not dispatched (${r.reason}, ${JSON.stringify(r.skipped)})`);
    return { s: r.state, b };
  };
  const first = pull(s);
  const at = [first.b.item.stage, first.b.role.id];
  const second = pull(done(first.s, m, first.b, { verdict: "partial" }));
  assert.deepEqual([second.b.item.stage, second.b.role.id], at);
  assert.equal(second.b.priorHandoffs.at(-1)!.verdict, "partial");
  const third = pull(release(second.s, m, id));
  assert.deepEqual([third.b.item.stage, third.b.role.id], at);
  assertValid(workflowStateSchema, third.s, m.name);
  return third;
}

function scrumSprint(sprintBudget: object) {
  const m = scrum();
  let s = begin(m, { sprintBudget, productGoal: "p", definitionOfDone: [] }).state;
  for (const id of ["A", "B"]) s = add(s, id, "product-owner");
  s = m.ceremonies["plan"]!(s, {
    by: "scrum-master",
    now: tick(),
    goal: "g",
    items: ["A", "B"],
  }).state;
  return { m, s };
}

test("scrum: work and review are left and resumed where they were; a dropped item leaves the sprint", () => {
  const { m, s: s0 } = scrumSprint({ tokens: 300_000 });
  const work = leaveAndReturn(s0, m, "A");
  let s = done(work.s, m, work.b);
  assert.equal(getItem(s, "A").status, "review");
  const review = leaveAndReturn(s, m, "A");
  assert.equal(review.b.item.stage, "review");
  s = release(review.s, m, "B");
  s = dropItem(s, m, { item: "B", by: "product-owner", reason: "cut" }, tick()).state;
  s = done(s, m, review.b, { produced: [] });
  s = m.ceremonies["review"]!(s, { by: "human", now: tick(), accepted: true }).state;
  const closed = s.events.filter((e) => e.type === "sprint.closed").at(-1)!.payload;
  assert.deepEqual((closed as { dropped: string[] }).dropped, ["B"]);
  assertValid(workflowStateSchema, s, "scrum");
});

test("scrum: releasing the last item of an exhausted sprint leaves it closing; review closes it", () => {
  const { m, s: s0 } = scrumSprint({ tokens: 100 });
  const r = next(s0, m, { now: tick(), fallbackTokensPerWeight: 10 });
  assert.equal(r.briefs.length, 2);
  let s = done(r.state, m, r.briefs[0]!);
  assert.equal(s.iterations[0]!.closing, true);
  s = release(s, m, r.briefs[1]!.item.id);
  assert.equal(next(s, m, { now: tick() }).reason, "budget-exhausted");
  s = m.ceremonies["review"]!(s, { by: "human", now: tick(), accepted: true }).state;
  assert.equal(s.iterations[0]!.outcome, "completed");
});

test("kanban: a card is left and resumed in its columns, and a dropped card leaves the board", () => {
  const m = kanban();
  let s = begin(m, {}).state;
  for (const id of ["A", "B"]) s = add(s, id, "service-request-manager");
  s = m.ceremonies["replenishment"]!(s, {
    by: "service-request-manager",
    now: tick(),
    items: ["A", "B"],
  }).state;
  let r = leaveAndReturn(s, m, "A");
  s = done(r.s, m, r.b);
  while (getItem(s, "A").status !== "done") {
    r = leaveAndReturn(s, m, "A");
    s = done(r.s, m, r.b);
  }
  s = getItem(s, "B").status === "in_progress" ? release(s, m, "B") : s;
  s = dropItem(s, m, { item: "B", by: "service-request-manager", reason: "cut" }, tick()).state;
  assert.ok(m.metrics(s));
  assertValid(workflowStateSchema, s, "kanban");
});

test("waterfall: work and review are left and resumed, also for an item added after kickoff", () => {
  const m = waterfall();
  let s = begin(m, { phases: [{ id: "requirements" }, { id: "verification" }] }).state;
  s = add(s, "A", "project-manager", { phase: "requirements" });
  s = m.ceremonies["kickoff"]!(s, {
    by: "project-manager",
    now: tick(),
    phase: "requirements",
  }).state;
  s = add(s, "LATE", "project-manager", { phase: "requirements" });
  for (const id of ["A", "LATE"]) {
    const work = leaveAndReturn(s, m, id);
    const review = leaveAndReturn(done(work.s, m, work.b), m, id);
    s = done(review.s, m, review.b);
    assert.equal(getItem(s, id).status, "done");
    for (const i of Object.values(s.items)) if (i.status === "in_progress") s = release(s, m, i.id);
  }
  assertValid(workflowStateSchema, s, "waterfall");
});

test("investigation: the active experiment is left and resumed", () => {
  const m = investigation();
  let s = begin(m, { question: "why", maxRounds: 3, budget: { turns: 10 } }).state;
  const call = (name: string, input: object) =>
    (s = m.ceremonies[name]!(s, { by: "investigator", now: tick(), ...input }).state);
  call("intake", { item: "q" });
  call("hypotheses", {
    hypotheses: [
      { id: "a", claim: "A", falsifiedBy: "not A" },
      { id: "b", claim: "B", falsifiedBy: "not B" },
    ],
  });
  call("preregister", {
    experiment: {
      id: "e1",
      procedureRef: "proc",
      predictions: [
        { hypothesis: "a", prediction: "yes" },
        { hypothesis: "b", prediction: "no" },
      ],
    },
  });
  const r = leaveAndReturn(s, m, s.investigation!.rounds[0]!.item);
  assert.equal(r.s.iterations[0]!.spent.turns, 2);
});

test("experimentation: a candidate's item is neither released nor dropped; its ceremonies end it", () => {
  const m = experimentation();
  let s = begin(m, {
    objective: "latency",
    direction: "minimize",
    tieBreak: "candidate-id",
    concurrencyCap: 1,
    maxCandidates: 1,
    candidateBudget: { turns: 5 },
    totalBudget: { turns: 12 },
  }).state;
  for (const id of ["a", "other"]) s = add(s, id, "coordinator");
  const call = (name: string, input: object, by = "coordinator") =>
    (s = m.ceremonies[name]!(s, { by, now: tick(), ...input }).state);
  const baseSha = "1".repeat(40);
  call("freeze", {
    baseSha,
    harness: "h",
    candidates: [{ id: "a", item: "a", author: "builder" }],
  });
  const refused = (fn: () => unknown) =>
    assert.throws(fn, (e) => (e as WorkflowError).code === "rule-violation");
  refused(() => dropItem(s, m, { item: "a", by: "coordinator", reason: "cut" }, tick()));
  call("provision", { candidate: "a", workspace: "w", baseSha, isolated: true });
  call("start", { candidate: "a" }, "builder");
  refused(() => release(s, m, "a"));
  s = dropItem(s, m, { item: "other", by: "coordinator", reason: "cut" }, tick()).state;
  const spent = { tokens: 0, turns: 1, wallclockMs: 0 };
  call("terminate", { candidate: "a", status: "failed", reason: "died", spent, log: "l" });
  call("stop", { reason: "end", spent, log: "l" });
  assert.equal(getItem(s, "a").status, "dropped");
});
