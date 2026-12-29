// FX-1: every value that a ceremony takes from its input is given with a wrong type. The answer is a
// WorkflowError with a fix, never a TypeError and never an accept: a list of one text is the same
// object key as the text, so `["A"]` would name item A and be stored as a list.
import { test } from "node:test";
import assert from "node:assert/strict";
import { next } from "../src/core/brief.ts";
import { complete } from "../src/core/complete.ts";
import { WorkflowError } from "../src/core/errors.ts";
import { moveItem } from "../src/core/items/move.ts";
import { addItem, getItem } from "../src/core/items/record.ts";
import { raiseBlocker } from "../src/core/items/blockers.ts";
import { init } from "../src/core/methodology.ts";
import type { CeremonyInput, Methodology, NewItem, WorkflowState } from "../src/core/types.ts";
import { drive } from "../src/methodologies/drive/index.ts";
import { experimentation } from "../src/methodologies/experimentation/index.ts";
import { investigation } from "../src/methodologies/investigation/index.ts";
import { kanban } from "../src/methodologies/kanban/index.ts";
import { scrum } from "../src/methodologies/scrum/index.ts";
import { waterfall } from "../src/methodologies/waterfall/index.ts";
import { assertValid, driveStateSchema, workflowStateSchema } from "../src/schema/index.ts";

const NOW = "2026-12-29T10:00:00.000Z";
type Input = Record<string, unknown>;
type M = Methodology<any, any>;
type S = WorkflowState<any>;
interface Case {
  m: M;
  state: S;
  name: string;
  by: string;
  input: Input;
}

const run = (m: M, state: S, name: string, by: string, input: Input): S =>
  m.ceremonies[name]!(state as any, { ...input, by, now: NOW } as CeremonyInput).state;

const item = (id: string, over: Partial<NewItem> = {}): NewItem => ({
  id,
  title: id,
  weight: 1,
  acceptance: ["ok"],
  ...over,
});

/** Every wrong value for what stands at a path. */
function wrong(good: unknown): unknown[] {
  if (typeof good === "string") return [7, true, {}, [good], [good, [good]]];
  if (typeof good === "number") return ["5", "x", true, {}, [good]];
  if (typeof good === "boolean") return ["true", 1, {}, [good]];
  if (Array.isArray(good)) return [7, "x", true, {}];
  return [7, "x", true, ["A"]];
}

/** Each path of the input with each wrong value there. */
function* broken(value: unknown, path: Array<string | number> = []): Generator<[string, unknown]> {
  if (typeof value !== "object" || value === null) return;
  for (const [key, child] of Object.entries(value)) {
    for (const bad of wrong(child)) {
      const copy: any = structuredClone(value);
      copy[key] = bad;
      yield [`${[...path, key].join(".")} = ${JSON.stringify(bad)}`, copy];
    }
    for (const [at, inner] of broken(child, [...path, key])) {
      const copy: any = structuredClone(value);
      copy[key] = inner;
      yield [at, copy];
    }
  }
}

function judge(found: string[], at: string, call: () => unknown): void {
  try {
    call();
    found.push(`accepted: ${at}`);
  } catch (e) {
    if (!(e instanceof WorkflowError)) found.push(`threw ${(e as Error).name}: ${at}`);
  }
}

function table(cases: Case[]): void {
  const found: string[] = [];
  for (const { m, state, name, by, input } of cases) {
    // the good input works and gives a state that can be saved: every wrong one differs at one path
    const good = run(m, state, name, by, input);
    assertValid(m.name === "drive" ? driveStateSchema : workflowStateSchema, good, name);
    for (const [at, bad] of broken(input))
      judge(found, `${name} ${at}`, () => run(m, state, name, by, bad as Input));
    for (const bad of [7, true, {}, [by], [by, [by]]])
      judge(found, `${name} by = ${JSON.stringify(bad)}`, () =>
        run(m, state, name, bad as string, input),
      );
  }
  assert.deepEqual(found, []);
}

function finishAll(m: M, s: S, kinds: string[]): S {
  for (let round = 0; round < 3; round++) {
    const r = next(s, m, { now: NOW });
    s = r.state;
    for (const b of r.briefs) {
      const role = b.role.id;
      const produced = kinds.map((kind) => ({ kind, ref: `${b.item.id}/${kind}` }));
      s = complete(
        s,
        m,
        { item: b.item.id, role, produced, notes: "done", do_not: [], open_questions: [] },
        {
          item: b.item.id,
          role,
          model: "m",
          tokensIn: 1,
          tokensOut: 1,
          durationMs: 1,
          startedAt: NOW,
          endedAt: NOW,
        },
        NOW,
      ).state;
    }
  }
  return s;
}

const lessons = (scope: string) => ({
  lessons: [
    {
      text: "t1",
      scope,
      from: "human",
      item: "A",
      suggestedChange: { kind: "agreement", text: "new", replaces: "old" },
    },
    { text: "t2", scope, suggestedChange: { kind: "skill", note: "n" } },
  ],
  adopt: [{ id: "L1", suggestedChange: { kind: "agreement", text: "adopted" } }],
  dismiss: ["L2"],
  retire: ["keep"],
});

/** Two raised lessons and two agreements, as a saved state can hold. */
const taught = (s: S): S => ({
  ...s,
  agreements: ["old", "keep"],
  lessons: ["L1", "L2"].map((id) => ({
    id,
    at: NOW,
    text: id,
    scope: "skill" as const,
    status: "raised" as const,
  })),
});

test("scrum: a wrong type at any path of a ceremony input is refused", () => {
  const m = scrum() as M;
  const po = "product-owner";
  const sm = "scrum-master";
  const config = {
    productGoal: "p",
    sprintBudget: { tokens: 90000, turns: 9, wallclockMs: 900000 },
    definitionOfDone: [],
  };
  let s: S = init({ methodology: m, config, now: NOW }).state;
  for (const id of ["A", "B", "C"]) s = addItem(s, item(id), po, NOW);
  const planned = run(m, s, "plan", sm, { goal: "g", items: ["A"] });
  const closed = run(m, planned, "cancel", po, { reason: "r" });
  const backlog = { ...item("N"), tags: ["t"], description: "d", priority: 1, dependsOn: ["A"] };
  table([
    {
      m,
      state: s,
      name: "refine",
      by: po,
      input: {
        items: [{ id: "A", patch: { title: "n", weight: 2, dependsOn: ["B"], priority: 1 } }],
        reestimate: ["B"],
        split: [{ from: "C", into: [{ ...backlog, id: "C1" }] }],
      },
    },
    {
      m,
      state: s,
      name: "plan",
      by: sm,
      input: { goal: "g", items: ["A"], budget: { tokens: 90000, turns: 9, wallclockMs: 900000 } },
    },
    {
      m,
      state: planned,
      name: "commit",
      by: po,
      input: { items: ["B"], goalImpact: "none" },
    },
    { m, state: planned, name: "uncommit", by: po, input: { items: ["A"], reason: "r" } },
    {
      m,
      state: planned,
      name: "review",
      by: "human",
      input: { goalMet: true, accepted: false, feedback: [backlog] },
    },
    {
      m,
      state: taught(closed),
      name: "retro",
      by: sm,
      input: {
        ...lessons("skill"),
        dodChanges: [{ kind: "evidence", evidenceKind: "test-output" }],
      },
    },
    {
      m,
      state: closed,
      name: "retro",
      by: sm,
      input: {
        lessons: [
          {
            text: "t",
            scope: "policy",
            suggestedChange: {
              kind: "dod",
              policy: { kind: "custom", id: "c", description: "d" },
            },
          },
          { text: "u", scope: "spec", suggestedChange: { kind: "backlog", item: backlog } },
        ],
      },
    },
    { m, state: planned, name: "cancel", by: po, input: { reason: "r" } },
    { m, state: planned, name: "daily", by: sm, input: {} },
  ]);
});

test("scrum: an item without a title and a split source of the wrong type are refused", () => {
  const m = scrum() as M;
  const config = { productGoal: "p", sprintBudget: { tokens: 90000 }, definitionOfDone: [] };
  let s: S = init({ methodology: m, config, now: NOW }).state;
  assert.throws(() => addItem(s, { id: "A" } as NewItem, "product-owner", NOW), WorkflowError);
  s = addItem(s, item("A"), "product-owner", NOW);
  // nothing is added for this split, so no new item holds the source as its parent
  const split = (from: unknown) => () =>
    run(m, s, "refine", "product-owner", { split: [{ from, into: [] }] });
  assert.throws(split(["A"]), WorkflowError);
});

test("kanban: a wrong type at any path of a ceremony input is refused", () => {
  const m = kanban() as M;
  const srm = "service-request-manager";
  const sdm = "service-delivery-manager";
  let s: S = init({ methodology: m, config: {}, now: NOW }).state;
  for (const id of ["A", "B"]) s = addItem(s, item(id), srm, NOW);
  const ready = run(m, s, "replenishment", srm, { items: ["A"] });
  const blocked = raiseBlocker(ready, "A", "r", sdm, sdm, NOW);
  table([
    { m, state: s, name: "replenishment", by: srm, input: { items: ["A"] } },
    {
      m,
      state: moveItem(ready, "A", { stage: "review", status: "review" }, sdm, NOW),
      name: "delivery-planning",
      by: sdm,
      input: { items: ["A"], window: "w" },
    },
    {
      m,
      state: taught(ready),
      name: "service-delivery-review",
      by: sdm,
      input: {
        wip: { dev: 2 },
        policies: { dev: [{ kind: "no-open-blockers" }] },
        sle: { standard: { percentile: 85, targetMs: 1000 } },
        ...lessons("skill"),
      },
    },
    {
      m,
      state: blocked,
      name: "operations-review",
      by: sdm,
      input: {
        assign: [{ item: "A", blocker: getItem(blocked, "A").blockers[0]!.id, owner: sdm }],
      },
    },
    { m, state: ready, name: "risk-review", by: sdm, input: { staleAfterMs: 1000 } },
    {
      m,
      state: ready,
      name: "strategy-review",
      by: sdm,
      input: {
        classesOfService: { expedite: { wipBypass: 2, sle: { percentile: 50, targetMs: 5 } } },
        maxExpedite: 2,
      },
    },
  ]);
});

test("waterfall: a wrong type at any path of a ceremony input is refused", () => {
  const m = waterfall() as M;
  const pm = "project-manager";
  let s: S = init({ methodology: m, config: {}, now: NOW }).state;
  s = addItem(s, item("A", { phase: "requirements" }), "business-analyst", NOW);
  const opened = run(m, s, "kickoff", pm, { phase: "requirements" });
  const worked = finishAll(m, opened, ["srs"]);
  const changed = addItem(
    worked,
    item("CR-1", {
      type: "change-request",
      affects: ["A"],
      impactAnalysis: { summary: "s", reopen: ["requirements"], weight: 1 },
    }),
    "qa",
    NOW,
  );
  table([
    { m, state: s, name: "kickoff", by: pm, input: { phase: "requirements" } },
    {
      m,
      state: worked,
      name: "gateReview",
      by: pm,
      input: { phase: "requirements", deliverables: [{ kind: "srs", ref: "r" }] },
    },
    {
      m,
      state: changed,
      name: "changeControlBoard",
      by: pm,
      input: { change: "CR-1", decision: "approve", note: "n" },
    },
    {
      m,
      state: taught(opened),
      name: "phaseRetrospective",
      by: pm,
      input: { phase: "requirements", ...lessons("spec") },
    },
  ]);
});

test("investigation: a wrong type at any path of a ceremony input is refused", () => {
  const m = investigation() as M;
  const who = "investigator";
  const reviewer = "conclusion-reviewer";
  const config = { question: "q", maxRounds: 3, budget: { tokens: 100000, turns: 20 } };
  const start: S = init({ methodology: m, config, now: NOW }).state;
  const opened = run(m, start, "intake", who, { item: "INV" });
  // with two hypotheses the rationale is not asked for, and a wrong one is still refused
  const two = ["h1", "h2"].map((id) => ({ id, claim: "c", falsifiedBy: "f" }));
  for (const singleHypothesisRationale of [7, ["r"]])
    assert.throws(
      () => run(m, opened, "hypotheses", who, { hypotheses: two, singleHypothesisRationale }),
      WorkflowError,
    );
  const hypotheses = {
    hypotheses: [{ id: "h1", claim: "c", falsifiedBy: "f" }],
    singleHypothesisRationale: "one",
  };
  const stated = run(m, opened, "hypotheses", who, hypotheses);
  const experiment = {
    experiment: {
      id: "e1",
      procedureRef: "p",
      predictions: [{ hypothesis: "h1", prediction: "x" }],
    },
  };
  const registered = run(m, stated, "preregister", who, experiment);
  const executed = finishAll(m, registered, ["experiment-output"]);
  const ref = `INV-run-1/experiment-output`;
  const result = {
    experiment: "e1",
    result: { id: "o1", valid: true, summary: "s", provenanceRefs: [ref] },
  };
  const observed = run(m, executed, "observe", who, result);
  const belief = {
    result: "o1",
    assessments: [{ hypothesis: "h1", assessment: "supported", reason: "r" }],
    next: "conclusion",
  };
  const updated = run(m, observed, "update-belief", who, belief);
  const conclusion = {
    outcome: "inconclusive",
    summary: "s",
    evidenceRefs: [ref],
    supportedHypothesis: "h1",
  };
  const concluded = run(m, updated, "conclude", who, conclusion);
  table([
    { m, state: start, name: "intake", by: who, input: { item: "INV" } },
    { m, state: opened, name: "hypotheses", by: who, input: hypotheses },
    { m, state: stated, name: "preregister", by: who, input: experiment },
    { m, state: executed, name: "observe", by: who, input: result },
    { m, state: observed, name: "update-belief", by: who, input: belief },
    { m, state: updated, name: "conclude", by: who, input: conclusion },
    {
      m,
      state: concluded,
      name: "review-conclusion",
      by: reviewer,
      input: { approve: true, reason: "r", replayRefs: ["o1"] },
    },
    {
      m,
      state: concluded,
      name: "review-conclusion",
      by: reviewer,
      input: { approve: false, reason: "r", next: "round" },
    },
    { m, state: opened, name: "stop", by: who, input: { reason: "r" } },
  ]);
});

test("experimentation: a wrong type at any path of a ceremony input is refused", () => {
  const m = experimentation() as M;
  const co = "coordinator";
  const config = {
    objective: "o",
    candidateBudget: { tokens: 40000 },
    totalBudget: { tokens: 100000 },
  };
  let start: S = init({ methodology: m, config, now: NOW }).state;
  start = addItem(start, item("A"), co, NOW);
  const base = "a".repeat(40);
  const sha = "b".repeat(40);
  const spent = { tokens: 10, turns: 1, wallclockMs: 10 };
  const freeze = {
    baseSha: base,
    harness: "h",
    candidates: [{ id: "a", item: "A", author: "builder" }],
  };
  const frozen = run(m, start, "freeze", co, freeze);
  const provision = { candidate: "a", workspace: "/w", baseSha: base, isolated: true };
  const ready = run(m, frozen, "provision", co, provision);
  const running = run(m, ready, "start", "builder", { candidate: "a" });
  const submit = {
    candidate: "a",
    sha,
    score: 1,
    baseSha: base,
    workspace: "/w",
    harness: "h",
    command: "c",
    log: "l",
    spent,
  };
  const submitted = run(m, running, "submit", "builder", submit);
  const validate = {
    candidate: "a",
    sha,
    harness: "h",
    passed: true,
    reproducible: true,
    evidence: "e",
    spent,
  };
  const validated = run(m, submitted, "validate", "validator", validate);
  const selected = run(m, validated, "compare", co, {});
  const integrate = { selectedSha: sha, targetSha: base, integrationSha: "c".repeat(40), spent };
  const integrating = run(m, selected, "integrate", "integrator", integrate);
  const fresh = {
    sha: "c".repeat(40),
    targetSha: base,
    harness: "h",
    passed: true,
    evidence: "e",
    spent,
  };
  const integrated = run(m, integrating, "validate-integration", "validator", fresh);
  table([
    { m, state: start, name: "freeze", by: co, input: freeze },
    { m, state: frozen, name: "provision", by: co, input: provision },
    { m, state: ready, name: "start", by: "builder", input: { candidate: "a" } },
    { m, state: running, name: "submit", by: "builder", input: submit },
    {
      m,
      state: running,
      name: "terminate",
      by: co,
      input: { candidate: "a", status: "failed", reason: "r", log: "l", spent },
    },
    { m, state: submitted, name: "validate", by: "validator", input: validate },
    { m, state: selected, name: "integrate", by: "integrator", input: integrate },
    { m, state: integrating, name: "validate-integration", by: "validator", input: fresh },
    { m, state: frozen, name: "stop", by: co, input: { reason: "r", spent } },
    { m, state: integrated, name: "cleanup", by: co, input: { workspaces: ["/w"] } },
  ]);
});

test("drive: a wrong type at any path of a ceremony input is refused", () => {
  const m = drive() as M;
  const who = "planner";
  const start: S = init({ methodology: m, config: {}, now: NOW }).state;
  const unit = (id: string) => ({ item: { id, title: id, acceptance: ["ok"] } });
  const open = {
    job: { id: "job1", goal: "g" },
    units: [unit("A")],
    budget: { tokens: 100000 },
    agreements: ["a"],
  };
  const opened = run(m, start, "open", who, open);
  const running = next(opened, m, { now: NOW }).state;
  table([
    { m, state: start, name: "open", by: who, input: open },
    { m, state: opened, name: "add", by: who, input: { units: [unit("B")] } },
    {
      m,
      state: opened,
      name: "update",
      by: who,
      input: { job: { goal: "h" }, budget: { turns: 2 }, units: { A: { depends_on: [] } } },
    },
    { m, state: opened, name: "agree", by: who, input: { text: "b", replaces: "a" } },
    { m, state: running, name: "release", by: who, input: { item: "A", reason: "r" } },
    { m, state: opened, name: "drop", by: who, input: { item: "A", reason: "r" } },
    { m, state: opened, name: "close", by: who, input: { cancel: true, reason: "r" } },
  ]);
});

test("scrum: a review flag that is null is left out, as a null reason is", () => {
  const m = scrum();
  const config = { productGoal: "p", sprintBudget: { tokens: 9 }, definitionOfDone: [] };
  let s = init({ methodology: m, config, now: NOW }).state;
  s = addItem(s, { id: "A", title: "a", weight: 1, acceptance: ["ok"] }, "product-owner", NOW);
  const plan = { by: "scrum-master", now: NOW, goal: "g", items: ["A"] };
  s = m.ceremonies["plan"]!(s, plan).state;
  const input = { by: "human", now: NOW, goalMet: null, accepted: true };
  const told = m.ceremonies["review"]!(s, input).state.events.find((e) => e.type === "increment")!;
  const { goalMet, accepted } = told.payload as { goalMet: boolean; accepted: boolean };
  assert.deepEqual([goalMet, accepted], [false, true]);
});
