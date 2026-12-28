import { test } from "node:test";
import assert from "node:assert/strict";
import { isDeepStrictEqual } from "node:util";
import { next } from "../core/brief.ts";
import { complete } from "../core/complete.ts";
import { decide } from "../core/gates.ts";
import { clearBlocker, raiseBlocker } from "../core/items/blockers.ts";
import { moveItem } from "../core/items/move.ts";
import { addItem, editItem } from "../core/items/record.ts";
import { init } from "../core/methodology.ts";
import type { Handoff, Methodology, NewItem, WorkflowState } from "../core/types.ts";
import { drive } from "../methodologies/drive/index.ts";
import { experimentation } from "../methodologies/experimentation/index.ts";
import { investigation } from "../methodologies/investigation/index.ts";
import { kanban } from "../methodologies/kanban/index.ts";
import { scrum } from "../methodologies/scrum/index.ts";
import { waterfall } from "../methodologies/waterfall/index.ts";
import { changesConfig, changesDrive, changesPlan } from "./config-events.ts";

const T0 = "2026-12-27T00:00:00.000Z";
const says = (type: string, payload: unknown) => changesConfig({ type, payload });

// ---- the rule, event by event ------------------------------------------

test("N20: a plan is recorded for one item; one that cannot be read may be for any", () => {
  const plan = (payload: unknown, type = "profile.resolved") => changesPlan({ type, payload }, "A");
  assert.equal(plan({ item: "A" }), true);
  assert.equal(plan({ item: "B" }), false);
  for (const payload of [null, undefined, [], "B", {}, { item: 1 }])
    assert.equal(plan(payload), true, JSON.stringify(payload));
  assert.equal(plan({ item: "A" }, "item.edited"), false);
});

test("config.changed always counts, also with a payload that cannot be read", () => {
  assert.equal(says("config.changed", { changed: [] }), true);
  assert.equal(says("config.changed", null), true);
});

test("an unrelated event never counts, whatever its payload", () => {
  for (const type of ["lesson.added", "daily", "item.edited", "cadence.risk-review", "toString"])
    for (const payload of [null, {}, { dodChanged: true }])
      assert.equal(says(type, payload), false, type);
});

test("a retrospective counts unless it says that the Definition of Done did not change", () => {
  assert.equal(says("retro", { dodChanged: false }), false);
  for (const payload of [{ dodChanged: true }, { dodChanged: "no" }, {}, null, "x", []])
    assert.equal(says("retro", payload), true, JSON.stringify(payload));
});

test("a service delivery review counts unless all three lists are there and empty", () => {
  const none = { wip: [], policies: [], sle: [] };
  const type = "cadence.service-delivery-review";
  assert.equal(says(type, none), false);
  for (const key of ["wip", "policies", "sle"]) {
    assert.equal(says(type, { ...none, [key]: [{}] }), true, key);
    assert.equal(says(type, { ...none, [key]: undefined }), true, `no ${key}`);
    assert.equal(says(type, { ...none, [key]: "" }), true, `${key} no list`);
  }
  for (const payload of [null, "x", {}]) assert.equal(says(type, payload), true);
});

test("a strategy review counts unless before and after are there and equal", () => {
  const type = "cadence.strategy-review";
  const same = { classesOfService: { expedite: { wipBypass: 1 } }, maxExpedite: 1 };
  assert.equal(says(type, { before: same, after: { ...same } }), false);
  for (const payload of [
    { before: same, after: { ...same, maxExpedite: 2 } },
    { before: same },
    { after: same },
    {},
    null,
    { before: null, after: null },
    { before: "a", after: "a" },
    { before: [], after: [] },
    { before: { a: 1n }, after: { a: 1n } },
    // no canonical text on either side: not equal
    { before: { a: 1n }, after: same },
    { before: same, after: { a: 1n } },
  ])
    assert.equal(says(type, payload), true);
});

test("a drive.changed counts when it names the job or the unit, or does not say what it changed", () => {
  const drives = (payload: unknown, type = "drive.changed") =>
    changesDrive({ type, payload }, "U1");
  const update = (data: unknown) => drives({ ceremony: "update", data });
  assert.equal(update({ job: ["goal"], units: [] }), true);
  assert.equal(update({ job: [], units: ["U1"] }), true);
  assert.equal(update({ job: [], units: ["U2"] }), false);
  assert.equal(drives({ ceremony: "measure", data: { row: "R1", n: 1 } }), true);
  assert.equal(drives({ ceremony: "assign", data: { item: "U1" } }), false);
  for (const data of [undefined, null, {}, { job: [] }, { units: [] }, { job: "goal", units: [] }])
    assert.equal(update(data), true, JSON.stringify(data));
  for (const payload of [null, {}, "x"]) assert.equal(drives(payload), true);
  assert.equal(drives(null, "drive.other"), false);
});

// ---- every writer of the config, found by running ----------------------
//
// Each methodology walks through all of its ceremonies. After every call, an event of the call says
// "changed" exactly when the config or a stage policy did. A new ceremony fails the coverage check
// until it is in a walk, and there the same check holds it.

const settings = (s: { config: unknown; stages: WorkflowState["stages"] }) => ({
  config: s.config,
  stages: s.stages.map(({ id, entryPolicy, exitPolicy, gate }) => ({
    id,
    entryPolicy,
    exitPolicy,
    gate,
  })),
});

function assertTold(before: any, after: any, what: string): void {
  const events = after.events.slice(before.events.length);
  assert.ok(events.length > 0, `${what} wrote no event`);
  const changed = !isDeepStrictEqual(settings(before), settings(after));
  assert.equal(
    events.some(changesConfig),
    changed,
    `${what}: ${events.map((e: { type: string }) => e.type).join(", ")}; changed=${changed}`,
  );
}

function walker(m: any) {
  const ran = new Set<string>();
  return {
    call(s: any, name: string, input: object): any {
      const after = m.ceremonies[name](s, { now: T0, ...input }).state;
      assertTold(s, after, name);
      ran.add(name);
      return after;
    },
    covered() {
      assert.deepEqual([...ran].sort(), Object.keys(m.ceremonies).sort(), m.name);
    },
  };
}

const handoff = (item: string, role: string, kinds: string[]): Handoff => ({
  item,
  role,
  produced: kinds.map((kind) => ({ kind, ref: `${item}/${kind}` })),
  notes: "done",
  do_not: [],
  open_questions: [],
});
function finish(s: any, m: any, item: string, kinds = ["test-output"]): any {
  const role = s.items[item].role ?? "developer";
  const line = { item, role, model: "m", tokensIn: 1, tokensOut: 1, durationMs: 1 };
  return complete(s, m, handoff(item, role, kinds), { ...line, startedAt: T0, endedAt: T0 }, T0)
    .state;
}
const dispatch = (s: any, m: any): any => next(s, m, { now: T0 }).state;
const card = (s: any, id: string, by: string, over: Partial<NewItem> = {}): any =>
  addItem(s, { id, title: id, weight: 1, acceptance: ["ok"], ...over }, by, T0);

test("a ceremony that changes the config with an event nobody knows is red", () => {
  const m = kanban();
  const quiet: Methodology = {
    ...m,
    ceremonies: {
      tune: (s) => ({
        state: {
          ...s,
          config: { ...(s.config as object), maxExpedite: 9 },
          events: [...s.events, { seq: s.events.length + 1, at: T0, by: "x", type: "tuned" }],
        } as WorkflowState,
        warnings: [],
      }),
    },
  };
  const s = init({ methodology: m, config: {}, now: T0 }).state;
  assert.throws(() => walker(quiet).call(s, "tune", {}), /tune: tuned; changed=true/);
  assert.throws(() => walker(quiet).covered(), /kanban/);
});

test("scrum: every ceremony tells when it changes the config", () => {
  const m = scrum();
  const { call, covered } = walker(m);
  const master = { by: "scrum-master" };
  const po = { by: "product-owner" };
  let s: any = init({
    methodology: m,
    config: {
      productGoal: "p",
      sprintBudget: { tokens: 1000000 },
      definitionOfDone: [{ kind: "evidence", evidenceKind: "test-output" }],
    },
    now: T0,
  }).state;
  for (const id of ["A", "B", "C", "D"]) s = card(s, id, "product-owner");
  s = call(s, "refine", { by: "developer", items: [{ id: "A", patch: { acceptance: ["x"] } }] });
  const sprint = (from: any, item: string) =>
    call(from, "plan", { ...master, goal: "g", items: [item] });
  s = sprint(s, "A");
  s = call(s, "commit", { ...po, items: ["B"], reason: "r", goalImpact: "none" });
  s = call(s, "uncommit", { ...po, items: ["B"], reason: "r" });
  s = call(s, "daily", master);
  s = call(s, "review", { by: "human" });
  // nothing changes
  s = call(s, "retro", master);
  s = sprint(s, "C");
  s = call(s, "cancel", { ...po, reason: "r" });
  s = call(s, "retro", {
    ...master,
    lessons: [
      {
        text: "no blockers",
        scope: "policy",
        suggestedChange: { kind: "dod", policy: { kind: "no-open-blockers" } },
      },
    ],
  });
  s = sprint(s, "D");
  s = call(s, "cancel", { ...po, reason: "r" });
  s = call(s, "retro", {
    ...master,
    dodChanges: [
      { kind: "evidence", evidenceKind: "test-output" },
      { kind: "no-open-blockers" },
      { kind: "acceptance-written" },
    ],
  });
  covered();
});

test("scrum: a retrospective that sets the old Definition of Done again counts all the same", () => {
  const m = scrum();
  const dod = [{ kind: "acceptance-written" }];
  let s = init({
    methodology: m,
    config: { productGoal: "p", sprintBudget: { tokens: 1000000 }, definitionOfDone: dod },
    now: T0,
  }).state;
  s = card(s, "A", "product-owner");
  s = m.ceremonies.plan!(s, { by: "scrum-master", now: T0, goal: "g", items: ["A"] }).state;
  s = m.ceremonies.cancel!(s, { by: "product-owner", now: T0, reason: "r" }).state;
  const after = m.ceremonies.retro!(s, { by: "scrum-master", now: T0, dodChanges: dod }).state;
  assert.deepEqual(settings(after), settings(s));
  // the payload says `dodChanged: true`, so this is counted (fail closed)
  assert.equal(after.events.slice(s.events.length).some(changesConfig), true);
});

test("kanban: every ceremony tells when it changes the config", () => {
  const m = kanban();
  const { call, covered } = walker(m);
  const manager = { by: "service-delivery-manager" };
  let s: any = init({ methodology: m, config: {}, now: T0 }).state;
  s = card(s, "A", "service-request-manager");
  s = call(s, "replenishment", { by: "service-request-manager", items: ["A"] });
  s = dispatch(s, m);
  s = raiseBlocker(s, "A", "waits", "human", "human", T0);
  const blocker = s.items.A.blockers[0].id;
  s = call(s, "operations-review", {
    ...manager,
    assign: [{ item: "A", blocker, owner: "service-delivery-manager" }],
  });
  s = call(s, "risk-review", manager);
  s = clearBlocker(s, "A", blocker, "human", T0, undefined, m);
  const column = s.items.A.stage;
  const review = (from: any, input: object) =>
    call(from, "service-delivery-review", { ...manager, ...input });
  s = review(s, {});
  s = review(s, { wip: { [column]: 7 } });
  s = review(s, { wip: { [column]: 7 } });
  s = review(s, { policies: { [column]: [{ kind: "no-open-blockers" }] } });
  s = review(s, { policies: { [column]: [{ kind: "no-open-blockers" }] } });
  s = review(s, { sle: { standard: { percentile: 85, targetMs: 1000 } } });
  s = review(s, { sle: { standard: null } });
  s = call(s, "strategy-review", manager);
  s = call(s, "strategy-review", { ...manager, maxExpedite: 3 });
  s = call(s, "strategy-review", {
    ...manager,
    classesOfService: { expedite: { wipBypass: 2 } },
  });
  const stages: { id: string }[] = s.stages;
  const delivery = stages.findIndex((st: any) => st.deliveryPoint);
  s = moveItem(s, "A", { stage: stages[delivery - 1]!.id, status: "in_progress" }, "human", T0);
  s = call(s, "delivery-planning", { ...manager, items: ["A"] });
  covered();
});

test("waterfall: every ceremony tells when it changes the config", () => {
  const m = waterfall();
  const { call, covered } = walker(m);
  const pm = { by: "project-manager" };
  const config = { phases: [{ id: "requirements" }, { id: "design" }] };
  let s: any = init({ methodology: m, config, now: T0 }).state;
  s = card(s, "R1", "business-analyst", { phase: "requirements" });
  s = call(s, "kickoff", { ...pm, phase: "requirements" });
  for (let round = 0; round < 2; round++) {
    s = dispatch(s, m);
    s = finish(s, m, "R1", round === 0 ? ["srs"] : []);
  }
  s = call(s, "gateReview", { ...pm, phase: "requirements" });
  s = decide(s, s.pending.at(-1).id, "approve", "human", "ok", T0, m);
  s = call(s, "phaseRetrospective", pm);
  s = card(s, "CR-1", "qa", { type: "change-request", affects: ["R1"] });
  s = editItem(
    s,
    "CR-1",
    { impactAnalysis: { summary: "s", reopen: ["requirements"], weight: 1 } },
    "qa",
    T0,
  );
  s = call(s, "changeControlBoard", { ...pm, change: "CR-1", decision: "approve" });
  covered();
});

test("investigation: every ceremony tells when it changes the config", () => {
  const m = investigation();
  const { call, covered } = walker(m);
  const by = "investigator";
  let s: any = init({
    methodology: m,
    config: { question: "why", maxRounds: 3, budget: { turns: 10 } },
    now: T0,
  }).state;
  const does = (name: string, input: object, who = by) =>
    (s = call(s, name, { by: who, ...input }));
  does("intake", { item: "q" });
  const claims = ["a", "b"].map((id) => ({ id, claim: id, falsifiedBy: `not ${id}` }));
  does("hypotheses", { hypotheses: claims });
  const predictions = [
    { hypothesis: "a", prediction: "yes" },
    { hypothesis: "b", prediction: "no" },
  ];
  does("preregister", { experiment: { id: "e1", procedureRef: "proc", predictions } });
  s = dispatch(s, m);
  const item = s.investigation.rounds.at(-1).item;
  s = finish(s, m, item, ["experiment-output"]);
  const result = { id: "r1", valid: true, summary: "seen" };
  does("observe", {
    experiment: "e1",
    result: { ...result, provenanceRefs: [`${item}/experiment-output`] },
  });
  does("update-belief", {
    result: "r1",
    assessments: [
      { hypothesis: "a", assessment: "supported", reason: "yes" },
      { hypothesis: "b", assessment: "refuted", reason: "no" },
    ],
    next: "conclusion",
  });
  does("conclude", {
    outcome: "inconclusive",
    summary: "no replay",
    evidenceRefs: [`${item}/experiment-output`],
  });
  does("review-conclusion", { approve: false, reason: "again" }, "conclusion-reviewer");
  does("stop", { reason: "enough" });
  covered();
});

test("experimentation: every ceremony tells when it changes the config", () => {
  const m = experimentation();
  const { call, covered } = walker(m);
  const sha = (n: number) => String(n).repeat(40);
  const free = { spent: { tokens: 0, turns: 0, wallclockMs: 0 }, log: "log" };
  let s: any = init({
    methodology: m,
    config: {
      objective: "latency",
      direction: "minimize",
      tieBreak: "candidate-id",
      concurrencyCap: 2,
      maxCandidates: 3,
      candidateBudget: { turns: 5 },
      totalBudget: { turns: 12 },
    },
    now: T0,
  }).state;
  const does = (name: string, input: object, by = "coordinator") =>
    (s = call(s, name, { by, ...input }));
  for (const id of ["a", "b"]) s = card(s, id, "coordinator");
  does("freeze", {
    baseSha: sha(1),
    harness: "h1",
    candidates: ["a", "b"].map((id) => ({ id, item: id, author: "builder" })),
  });
  for (const id of ["a", "b"]) {
    does("provision", { candidate: id, workspace: `w-${id}`, baseSha: sha(1), isolated: true });
    does("start", { candidate: id }, "builder");
  }
  does("terminate", { ...free, candidate: "b", status: "failed", reason: "crash" });
  const submitted = { candidate: "a", sha: sha(2), score: 1, command: "bench" };
  does(
    "submit",
    { ...free, ...submitted, baseSha: sha(1), harness: "h1", workspace: "w-a" },
    "builder",
  );
  const passed = { harness: "h1", passed: true, evidence: "test-log" };
  does(
    "validate",
    { ...free, ...passed, candidate: "a", sha: sha(2), reproducible: true },
    "validator",
  );
  does("compare", {});
  // `stop` closes the experiment, so it runs on a copy of this point
  call(s, "stop", { by: "coordinator", ...free, reason: "enough" });
  const target = { targetSha: sha(4), integrationSha: sha(5) };
  does("integrate", { ...free, ...target, selectedSha: sha(2) }, "integrator");
  does("validate-integration", { ...free, ...passed, sha: sha(5), targetSha: sha(4) }, "validator");
  does("cleanup", { workspaces: ["w-a"] });
  covered();
});

test("drive: every ceremony tells when it changes the config", () => {
  const m = drive({
    now: T0,
    tree: "t1",
    freeDiskBytes: 9,
    freeMemoryBytes: 9,
    idleCpuPercent: 90,
  });
  const { call, covered } = walker(m);
  let s: any = init({
    methodology: m,
    config: { concurrency: 4, checks: { feedback: true }, review: { everyMerges: 9 } },
    now: T0,
  }).state;
  const factsOf = (x: any, id: string) => [x.ext?.drive?.job, x.ext?.drive?.units[id]];
  const does = (name: string, input: object = {}) => {
    const before = s;
    s = call(s, name, { by: "planner", ...input });
    const events = s.events.slice(before.events.length);
    for (const id of Object.keys(before.items)) {
      const changed = !isDeepStrictEqual(factsOf(before, id), factsOf(s, id));
      const told = events.some((e: any) => changesDrive(e, id));
      assert.equal(told, changed, `${name} for ${id}: changed=${changed}`);
    }
    return s;
  };
  const unit = (id: string, over: object = {}, record: object = {}) => ({
    item: { id, title: id, ...over },
    unit: record,
  });
  does("open", {
    job: {
      id: "job1",
      goal: "g",
      workspace_root: "/w/job",
      checks: { unit: { command: "u" } },
      done_rows: { R1: { text: "no bug", n: 0, of: 1 } },
    },
    units: [
      unit("A", {}, { workspace: [{ path: "/w/job/A", kind: "temp" }] }),
      unit("B"),
      unit("Q", { type: "question", role: "planner" }),
      unit("D"),
    ],
  });
  s = dispatch(s, m);
  does("assign", { item: "A", agent_id: "one" });
  s = finish(s, m, "A", []);
  does("usage", { run: s.ext.drive.runs[0].id, note: "read again" });
  does("check", { check: "unit", tree: "t1", passed: true });
  does("measure", { row: "R1", n: 1 });
  does("feedback", { item: "A", lessons: [{ text: "small steps", scope: "skill" }] });
  does("answer", { adopt: ["L1"] });
  does("cleanup", {
    results: [{ item: "A", path: "/w/job/A", outcome: "removed", bytes: 1 }],
  });
  does("agree", { text: "test first" });
  does("add", { units: [unit("E"), unit("Q2", { type: "question", role: "planner" })] });
  does("update", { job: { next: "D" } });
  does("update", { units: { D: { verify: "pnpm test" } } });
  does("update", { budget: { tokens: 9 } });
  does("release", { item: "B", reason: "died" });
  does("drop", { item: "E", reason: "r" });
  does("resolve", { item: "Q2", text: "yes", by: "Ada" });
  does("review");
  for (const item of ["Q", "D"]) does("release", { item, reason: "ending" });
  does("close", { cancel: true, reason: "r" });
  covered();
});
