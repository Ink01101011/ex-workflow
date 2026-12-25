// What a release or a drop costs and closes in each methodology (design spec section 33.11, EGF1)
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  addItem,
  clearBlocker,
  complete,
  dropItem,
  getItem,
  init,
  moveItem,
  next,
  raiseBlocker,
  raisePending,
  releaseItem,
} from "../src/index.ts";
import { drive } from "../src/methodologies/drive/index.ts";
import { investigation } from "../src/methodologies/investigation/index.ts";
import { waterfall } from "../src/methodologies/waterfall/index.ts";
import type { Methodology, Verdict, WorkflowError, WorkflowState } from "../src/index.ts";

const T0 = "2026-12-25T00:00:00.000Z";
const release = <N extends string>(
  s: WorkflowState<N>,
  m: Methodology<unknown, N>,
  item: string,
): WorkflowState<N> => releaseItem(s, m, { item, by: "human", reason: "died" }, T0).state;
const drop = <N extends string>(
  s: WorkflowState<N>,
  m: Methodology<unknown, N>,
  item: string,
): WorkflowState<N> => dropItem(s, m, { item, by: "human", reason: "cut" }, T0).state;
const pull = <N extends string>(
  s: WorkflowState<N>,
  m: Methodology<unknown, N>,
  ...ids: string[]
): WorkflowState<N> => {
  const r = next(s, m, { now: T0, items: ids });
  assert.deepEqual(r.briefs.map((b) => b.item.id).sort(), [...ids].sort(), r.reason);
  return r.state;
};
function finish<N extends string>(
  s: WorkflowState<N>,
  m: Methodology<unknown, N>,
  id: string,
  verdict: Verdict,
): WorkflowState<N> {
  const role = getItem(s, id).role!;
  return complete(
    s,
    m,
    { item: id, role, produced: [], notes: "n", do_not: [], open_questions: ["?"], verdict },
    {
      item: id,
      role,
      model: "m",
      tokensIn: 60,
      tokensOut: 40,
      durationMs: 1,
      startedAt: T0,
      endedAt: T0,
    },
    T0,
  ).state;
}
const spent = (s: WorkflowState<string>) => s.iterations.at(-1)!.spent;
const released = (s: WorkflowState<string>) =>
  s.events.filter((e) => e.type === "item.released").length;

/** A phase with A, and LATE added after its kickoff. */
function phase(turns: number) {
  const m = waterfall();
  const phases = [{ id: "requirements", budget: { turns } }, { id: "verification" }];
  let s = init({ methodology: m, config: { phases }, now: T0 }).state;
  const add = (id: string) =>
    (s = addItem(
      s,
      { id, title: id, weight: 1, acceptance: ["ok"], phase: "requirements" },
      "project-manager",
      T0,
    ));
  add("A");
  s = m.ceremonies["kickoff"]!(s, { by: "project-manager", now: T0, phase: "requirements" }).state;
  add("LATE");
  return { m, s };
}
/** A job with A, and LATE added past the ceremonies. */
function job(turns: number) {
  const m = drive();
  let s = init({ methodology: m, config: {}, now: T0 }).state;
  s = m.ceremonies["open"]!(s, {
    by: "planner",
    now: T0,
    job: { id: "j", goal: "g" },
    budget: { turns },
    units: [{ item: { id: "A", title: "A", acceptance: ["ok"] } }],
  }).state;
  return { m, s: addItem(s, { id: "LATE", title: "l", acceptance: ["ok"] }, "planner", T0) };
}

function stopsAfterTwo<N extends string>(m: Methodology<unknown, N>, s0: WorkflowState<N>) {
  for (const id of ["A", "LATE"]) {
    let s = s0;
    for (const turns of [1, 2]) {
      s = release(pull(s, m, id), m, id);
      assert.deepEqual(spent(s), { tokens: 0, turns, wallclockMs: 0 }, `${m.name} ${id}`);
    }
    const r = next(s, m, { now: T0, items: [id] });
    assert.deepEqual([r.briefs.length, r.reason], [0, "budget-exhausted"], `${m.name} ${id}`);
  }
}
test("a turns budget stops the restarts of an item that arrived after the iteration began", () => {
  const w = phase(2);
  stopsAfterTwo(w.m, w.s);
  const d = job(2);
  stopsAfterTwo(d.m, d.s);
});

test("each run of a late item is charged once, whatever ends it first", () => {
  for (const first of ["partial", "release"] as const) {
    const w = phase(50);
    const d = job(50);
    const end = <N extends string>(m: Methodology<unknown, N>, s0: WorkflowState<N>) => {
      let s = pull(s0, m, "LATE");
      s = first === "partial" ? finish(s, m, "LATE", "partial") : release(s, m, "LATE");
      s = release(pull(s, m, "LATE"), m, "LATE");
      return finish(pull(s, m, "LATE"), m, "LATE", "partial");
    };
    const want = first === "partial" ? 200 : 100;
    const ws = end(w.m, w.s);
    assert.deepEqual([spent(ws).tokens, spent(ws).turns], [want, 3]);
    assert.deepEqual(spent(ws).turns, ws.iterations[0]!.committed.includes("LATE") ? 3 : -1);
    assert.equal(spent(end(d.m, d.s)).turns, 3);
  }
});

test("waterfall: a late item that names the open iteration itself is charged once for a release", () => {
  const { m, s: s0 } = phase(50);
  const iteration = s0.iterations[0]!.id;
  const s = { ...s0, items: { ...s0.items, LATE: { ...getItem(s0, "LATE"), iteration } } };
  assert.equal(spent(release(pull(s, m, "LATE"), m, "LATE")).turns, 1);
});

test("waterfall: the released question of a late item is charged", () => {
  const { m, s: s0 } = phase(50);
  const s = finish(pull(s0, m, "LATE"), m, "LATE", "escalate");
  assert.equal(spent(release(pull(s, m, "LATE-q1"), m, "LATE-q1")).turns, 2);
});

test("drive: its own release ceremony charges one turn, for a late unit too", () => {
  const { m, s: s0 } = job(50);
  for (const id of ["A", "LATE"]) {
    const s = pull(s0, m, id);
    const by = { by: "planner", now: T0, item: id, reason: "died" };
    assert.equal(spent(m.ceremonies["release"]!(s, by).state).turns, 1);
  }
});

test("dropping an item stopped past complete() records its run; dropping a waiting one costs nothing", () => {
  const w = phase(50);
  const d = job(50);
  const check = <N extends string>(m: Methodology<unknown, N>, s0: WorkflowState<N>) => {
    for (const id of ["A", "LATE"]) {
      const waiting = drop(s0, m, id);
      assert.deepEqual([spent(waiting).turns, released(waiting)], [0, 0]);
      const blocked = raiseBlocker(pull(s0, m, id), id, "why", "human", "human", T0);
      const s = drop(blocked, m, id);
      assert.deepEqual([spent(s).turns, released(s)], [1, 1], `${m.name} ${id}`);
      assert.equal(getItem(s, id).status, "dropped");
    }
  };
  check(w.m, w.s);
  check(d.m, d.s);
  // the drive ceremony settles afterwards and finds nothing left to charge
  const blocked = raiseBlocker(pull(d.s, d.m, "LATE"), "LATE", "why", "human", "human", T0);
  const s = d.m.ceremonies["drop"]!(blocked, {
    by: "planner",
    now: T0,
    item: "LATE",
    reason: "cut",
  }).state;
  assert.deepEqual([spent(s).turns, released(s)], [1, 1]);
});

function experiment(turns: number) {
  const m = investigation();
  const config = { question: "why", maxRounds: 3, budget: { turns } };
  let s = init({ methodology: m, config, now: T0 }).state;
  const call = (name: string, input: object) =>
    (s = m.ceremonies[name]!(s, { by: "investigator", now: T0, ...input }).state);
  call("intake", { item: "q" });
  call("hypotheses", {
    hypotheses: ["a", "b"].map((id) => ({ id, claim: id, falsifiedBy: `not ${id}` })),
  });
  const predictions = ["a", "b"].map((id) => ({ hypothesis: id, prediction: id }));
  call("preregister", { experiment: { id: "e1", procedureRef: "p", predictions } });
  return { m, s };
}
const record = (s: WorkflowState) => s.investigation!;

test("investigation: a release on the last turn closes it exactly as partial does", () => {
  const { m, s } = experiment(1);
  const run = pull(s, m, "q-run-1");
  const a = release(run, m, "q-run-1");
  const b = finish(run, m, "q-run-1", "partial");
  assert.deepEqual(record(a), record(b));
  assert.match(record(a).stopReason!, /budget exhausted/);
  for (const x of [a, b]) {
    assert.deepEqual([record(x).phase, record(x).outcome], ["closed", "stopped"]);
    assert.equal(x.iterations[0]!.outcome, "cancelled");
    for (const id of ["q", "q-run-1"]) assert.equal(getItem(x, id).status, "dropped");
  }
  // with a turn left it goes on
  const c = experiment(2);
  const open = release(pull(c.s, c.m, "q-run-1"), c.m, "q-run-1");
  assert.equal(record(open).phase, "observe");
  pull(open, c.m, "q-run-1");
});

test("investigation: its question and its active experiment cannot be dropped; the refusal names stop", () => {
  const { m, s: s0 } = experiment(5);
  const blocked = raiseBlocker(pull(s0, m, "q-run-1"), "q-run-1", "x", "human", "human", T0);
  for (const s of [s0, blocked])
    for (const id of ["q", "q-run-1"])
      assert.throws(
        () => drop(s, m, id),
        (e) => {
          const { code, message, fix, items } = e as WorkflowError;
          assert.deepEqual([code, items], ["rule-violation", [id]]);
          assert.match(message, id === "q" ? /question/ : /active experiment/);
          assert.match(fix, /ceremony stop/);
          return true;
        },
      );
  const other = addItem(s0, { id: "note", title: "n" }, "investigator", T0);
  assert.equal(getItem(drop(other, m, "note"), "note").status, "dropped");
  const stop = { by: "investigator", now: T0, reason: "enough" };
  const end = m.ceremonies["stop"]!(blocked, stop).state;
  assert.equal(getItem(end, "q").status, "dropped");
  // before intake and without a record nothing is guarded
  const fresh = init({ methodology: m, config: s0.config, now: T0 }).state;
  drop(addItem(fresh, { id: "q", title: "n" }, "investigator", T0), m, "q");
});

test("investigation: with its question dropped past the rules it still ends, and the item stays dropped", () => {
  const { m, s: s0 } = experiment(9);
  let s = moveItem(s0, "q", { status: "dropped" }, "human", T0);
  const as = (by: string, name: string, input: object) =>
    (s = m.ceremonies[name]!(s, { by, now: T0, ...input }).state);
  const predictions = ["a", "b"].map((id) => ({ hypothesis: id, prediction: id }));
  for (const n of [1, 2]) {
    if (n === 2)
      as("investigator", "preregister", {
        experiment: { id: "e2", procedureRef: "p", predictions, replayOf: "e1" },
      });
    const id = `q-run-${n}`;
    s = pull(s, m, id);
    const role = getItem(s, id).role!;
    s = complete(
      s,
      m,
      {
        item: id,
        role,
        produced: [{ kind: "experiment-output", ref: `out${n}` }],
        notes: "",
        do_not: [],
        open_questions: [],
      },
      {
        item: id,
        role,
        model: "m",
        tokensIn: 1,
        tokensOut: 1,
        durationMs: 1,
        startedAt: T0,
        endedAt: T0,
      },
      T0,
    ).state;
    const result = { id: `r${n}`, valid: true, summary: "s", provenanceRefs: [`out${n}`] };
    as("investigator", "observe", { experiment: `e${n}`, result });
    as("investigator", "update-belief", {
      result: `r${n}`,
      assessments: [
        { hypothesis: "a", assessment: "supported", reason: "x" },
        { hypothesis: "b", assessment: "refuted", reason: "x" },
      ],
      next: n === 1 ? "round" : "conclusion",
    });
  }
  as("investigator", "conclude", {
    outcome: "resolved",
    summary: "a",
    evidenceRefs: ["out2"],
    supportedHypothesis: "a",
  });
  as("conclusion-reviewer", "review-conclusion", {
    approve: true,
    reason: "ok",
    replayRefs: ["r2"],
  });
  assert.deepEqual([record(s).phase, record(s).outcome], ["closed", "resolved"]);
  assert.equal(s.iterations[0]!.outcome, "completed");
  assert.equal(getItem(s, "q").status, "dropped");
});

test("only a run that nothing recorded is recorded by the drop", () => {
  const { m, s: s0 } = phase(50);
  const run = pull(s0, m, "A");
  const block = (s: WorkflowState) => raiseBlocker(s, "A", "x", "human", "human", T0);
  const ask = (s: WorkflowState) =>
    raisePending(s, { kind: "gate", item: "A", gate: "g", question: "?" }, T0);
  const cases: Array<[string, WorkflowState, number]> = [
    ["blocked by its own completion", finish(run, m, "A", "blocked"), 0],
    ["the same, blocked once more", block(finish(run, m, "A", "blocked")), 0],
    ["blocked twice", block(block(run)), 1],
    ["waits for a decision", ask(run), 1],
    ["blocked while it waits for a decision", block(ask(run)), 1],
    ["blocked before it ever ran", block(s0), 0],
    [
      "returned to the queue, then blocked",
      block(clearBlocker(block(run), "A", "A-b1", "human", T0)),
      0,
    ],
    [
      "second run blocked, the first one recorded",
      block(pull(finish(run, m, "A", "partial"), m, "A")),
      1,
    ],
    [
      "blocked, and another item completed since",
      finish(block(pull(s0, m, "LATE", "A")), m, "LATE", "partial"),
      1,
    ],
    ["released, then blocked", block(release(run, m, "A")), 0],
  ];
  for (const [what, s, runs] of cases)
    assert.equal(released(drop(s, m, "A")) - released(s), runs, what);
});
