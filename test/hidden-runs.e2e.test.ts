// Runs that a blocker hid and a Waterfall run that was charged twice (design spec sections 33.12 and 33.13)
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  addItem,
  clearBlocker,
  complete,
  decide,
  getItem,
  init,
  next,
  raiseBlocker,
  raisePending,
} from "../src/index.ts";
import type { Methodology, WorkflowError, WorkflowState } from "../src/index.ts";
import { drive } from "../src/methodologies/drive/index.ts";
import { investigation } from "../src/methodologies/investigation/index.ts";
import { waterfall } from "../src/methodologies/waterfall/index.ts";

const T0 = "2026-12-25T00:00:00.000Z";

function phase(turns: number) {
  const m = waterfall();
  const phases = [{ id: "requirements", budget: { turns } }, { id: "verification" }];
  let s = init({ methodology: m, config: { phases }, now: T0 }).state;
  const add = (id: string, iteration?: string) =>
    (s = addItem(
      s,
      {
        id,
        title: id,
        weight: 1,
        acceptance: ["ok"],
        phase: "requirements",
        ...(iteration === undefined ? {} : { iteration }),
      },
      "project-manager",
      T0,
    ));
  add("A");
  s = m.ceremonies["kickoff"]!(s, { by: "project-manager", now: T0, phase: "requirements" }).state;
  add("LATE");
  add("OWN", s.iterations[0]!.id);
  return { m, s };
}

test("waterfall: a late item that names the open iteration is charged once by its completion", () => {
  const { m, s: s0 } = phase(50);
  for (const id of ["OWN", "LATE"]) {
    let s = next(s0, m, { now: T0, items: [id] }).state;
    const role = getItem(s, id).role!;
    s = complete(
      s,
      m,
      {
        item: id,
        role,
        produced: [],
        notes: "n",
        do_not: [],
        open_questions: ["?"],
        verdict: "partial",
      },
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
    assert.deepEqual(s.iterations[0]!.spent, { tokens: 100, turns: 1, wallclockMs: 1 }, id);
    assert.ok(s.iterations[0]!.committed.includes(id));
  }
});

test("a run stopped by raiseBlocker is recorded and charged when the last blocker is cleared", () => {
  const { m, s: s0 } = phase(2);
  const released = (s: WorkflowState) => s.events.filter((e) => e.type === "item.released").length;
  for (const id of ["A", "LATE", "OWN"]) {
    let s = s0;
    for (const n of [1, 2]) {
      s = next(s, m, { now: T0, items: [id] }).state;
      for (const why of ["one", "two"]) s = raiseBlocker(s, id, why, "human", "human", T0);
      const [first, second] = getItem(s, id)
        .blockers.filter((b) => !b.clearedAt)
        .map((b) => b.id);
      s = clearBlocker(s, id, first!, "human", T0, undefined, m);
      assert.equal(released(s), n - 1, id);
      s = clearBlocker(s, id, second!, "human", T0, undefined, m);
      assert.deepEqual([released(s), s.iterations[0]!.spent.turns], [n, n], id);
      assert.ok(s.iterations[0]!.committed.includes(id), id);
    }
    // the turns budget now stops the restarts
    assert.equal(next(s, m, { now: T0, items: [id] }).reason, "budget-exhausted", id);
  }
  // a blocker on an item that never ran hides no run, and without the methodology core still records
  const idle = raiseBlocker(s0, "A", "x", "human", "human", T0);
  assert.equal(released(clearBlocker(idle, "A", "A-b1", "human", T0, undefined, m)), 0);
  const run = raiseBlocker(
    next(s0, m, { now: T0, items: ["A"] }).state,
    "A",
    "x",
    "human",
    "human",
    T0,
  );
  const bare = clearBlocker(run, "A", "A-b1", "human", T0);
  assert.deepEqual([released(bare), bare.iterations[0]!.spent.turns], [1, 1]);
});

/** Runs the item, stops it with a blocker and clears that. */
function hidden<N extends string>(s0: WorkflowState<N>, id: string, m?: Methodology<unknown, N>) {
  const s = raiseBlocker(s0, id, "x", "human", "human", T0);
  return clearBlocker(s, id, getItem(s, id).blockers.at(-1)!.id, "human", T0, undefined, m);
}

test("drive: a run hidden by a blocker is charged once, for a unit added past the ceremonies too", () => {
  const m = drive();
  let s = init({ methodology: m, config: {}, now: T0 }).state;
  s = m.ceremonies["open"]!(s, { by: "planner", now: T0, job: { id: "j", goal: "g" } }).state;
  s = addItem(s, { id: "LATE", title: "l" }, "planner", T0);
  s = hidden(next(s, m, { now: T0 }).state, "LATE", m);
  assert.equal(s.iterations[0]!.spent.turns, 1);
  s = m.ceremonies["agree"]!(s, { by: "planner", now: T0, text: "t" }).state;
  assert.equal(s.iterations[0]!.spent.turns, 1);
});

test("investigation: a hidden run on the last turn closes it; without the methodology, stop is named", () => {
  const m = investigation();
  const config = { question: "why", maxRounds: 3, budget: { turns: 1 } };
  let s = init({ methodology: m, config, now: T0 }).state;
  const call = (name: string, input: object) =>
    (s = m.ceremonies[name]!(s, { by: "investigator", now: T0, ...input }).state);
  call("intake", { item: "q" });
  call("hypotheses", {
    hypotheses: ["a", "b"].map((id) => ({ id, claim: id, falsifiedBy: `not ${id}` })),
  });
  const predictions = ["a", "b"].map((id) => ({ hypothesis: id, prediction: id }));
  call("preregister", { experiment: { id: "e1", procedureRef: "p", predictions } });
  const run = next(s, m, { now: T0 }).state;
  const closed = hidden(run, "q-run-1", m).investigation!;
  assert.deepEqual([closed.phase, closed.outcome], ["closed", "stopped"]);
  s = hidden(run, "q-run-1");
  const result = { id: "r1", valid: true, summary: "s", provenanceRefs: ["o"] };
  assert.throws(
    () => call("observe", { experiment: "e1", result }),
    (e) => /the budget is spent.*call stop/.test((e as WorkflowError).fix),
  );
  call("stop", { reason: "spent" });
  assert.equal(s.investigation!.phase, "closed");
});

test("a run stopped by raisePending is recorded and charged by the decision", () => {
  const { m, s: s0 } = phase(1);
  const spent = (s: WorkflowState) => [
    s.events.filter((e) => e.type === "item.released").length,
    s.iterations[0]!.spent.turns,
  ];
  for (const id of ["A", "LATE", "OWN"])
    for (const kind of ["gate", "decision"] as const)
      for (const decision of ["approve", "reject"] as const) {
        const why = `${id} ${kind} ${decision}`;
        const run = raisePending(
          next(s0, m, { now: T0, items: [id] }).state,
          { kind, item: id, question: "go on?" },
          T0,
        );
        assert.deepEqual(spent(run), [0, 0], why);
        let s = decide(run, "p1", decision, "human", "", T0, m);
        assert.deepEqual(spent(s), [1, 1], why);
        assert.ok(s.iterations[0]!.committed.includes(id), why);
        // outside drive a decision that is no gate moves nothing, as before
        if (kind === "decision") assert.equal(getItem(s, id).status, "awaiting_human", why);
        else if (decision === "reject") {
          s = clearBlocker(s, id, getItem(s, id).blockers[0]!.id, "human", T0, undefined, m);
          assert.deepEqual(spent(s), [1, 1], why);
        }
      }
  // nothing ran: nothing is recorded
  const idle = raisePending(s0, { kind: "decision", item: "A", question: "?" }, T0);
  assert.deepEqual(spent(decide(idle, "p1", "approve", "human", "", T0, m)), [0, 0]);
  // without the methodology the core still records and charges what it sees
  const run = raisePending(
    next(s0, m, { now: T0, items: ["A"] }).state,
    { kind: "decision", item: "A", question: "?" },
    T0,
  );
  assert.deepEqual(spent(decide(run, "p1", "approve", "human", "", T0)), [1, 1]);
});
