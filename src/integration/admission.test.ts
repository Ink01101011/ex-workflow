// What the planner is told and what an attempt reserves (C3-spec section 5; case X26), on the real
// planners.
import { test } from "node:test";
import assert from "node:assert/strict";
import { next } from "../core/brief.ts";
import { addItem } from "../core/items/record.ts";
import { init } from "../core/methodology.ts";
import type { Methodology, PlannerOptions, WorkflowState } from "../core/types.ts";
import { openJob } from "../methodologies/drive/fixtures.ts";
import { drive } from "../methodologies/drive/index.ts";
import { scrum } from "../methodologies/scrum/index.ts";
import { heldTokens, reservationFor, withHeldTokens } from "./admission.ts";
import { at, attemptFixture, recordFixture } from "./fixtures.ts";

type Method = Methodology<unknown, string>;
const m = scrum() as unknown as Method;
function board(tokens: number, weight = 1): WorkflowState<string> {
  const config = {
    sprintBudget: { tokens },
    productGoal: "ship v1",
    definitionOfDone: [{ kind: "evidence", evidenceKind: "test-output" }],
    fallbackTokensPerWeight: 700,
  };
  let s = init({ methodology: m, config, now: at(0) }).state;
  s = addItem(s, { id: "T-1", title: "one", weight, acceptance: ["A"] }, "product-owner", at(0));
  return m.ceremonies["plan"]!(s, { by: "scrum-master", now: at(0), goal: "g", items: ["T-1"] })
    .state;
}
const launched = { startedAt: at(1), tableId: "t", deadlineAt: at(9) };

test("heldTokens counts queued, running and verify attempts, and no ended one", () => {
  const lease = { holder: "h-1", token: 1, until: at(9) };
  const record = recordFixture([
    attemptFixture("queued"),
    attemptFixture("running", { ...launched, state: "running", lease }, "T-2"),
    attemptFixture("verify", { purpose: "verify" }, "T-3"),
    attemptFixture("lost", { ...launched, state: "crashed", outcome: "unknown" }),
    attemptFixture("denied", { state: "cancelled", outcome: "denied" }),
  ]);
  assert.equal(heldTokens(record), 2100);
  assert.equal(heldTokens(undefined), 0);
});

test("X26: what is held is not given out again; the exact rest still is", () => {
  const start = (budget: number, held: number) =>
    next(board(budget), withHeldTokens(m, held), { now: at(1) }).briefs.length;
  assert.deepEqual(
    [start(1200, 700), start(1400, 700), start(1399, 700), start(700, 0)],
    [0, 1, 0, 1],
  );
});

test("the larger of the two numbers counts, not their sum, and nothing else changes", () => {
  const own = (reservedTokens?: number): Method => ({
    ...m,
    plannerOptions: () => ({
      schedulerMode: "level",
      ...(reservedTokens === undefined ? {} : { reservedTokens }),
    }),
  });
  const told = (reserved: number | undefined, held: number): PlannerOptions =>
    withHeldTokens(own(reserved), held).plannerOptions(board(1));
  assert.deepEqual(told(500, 700), { schedulerMode: "level", reservedTokens: 700 });
  assert.equal(told(900, 700).reservedTokens, 900);
  assert.equal(told(undefined, 700).reservedTokens, 700);
  assert.equal(withHeldTokens(m, 1).candidates, m.candidates);
});

test("reservationFor gives the number of the planner, whole, under the key of the attempt", () => {
  const { ref } = attemptFixture("a");
  const of = (state: WorkflowState<string>, method = m) =>
    reservationFor(state, method, "T-1", ref, 5000);
  assert.deepEqual(of(board(9999)), { key: "run-1/d-a/a", tokens: 700, wallclockMs: 5000 });
  assert.equal(of(board(9999, 0.501)).tokens, 351);
  const estimate = (tokens: number): Method => ({
    ...m,
    plannerOptions: () => ({ schedulerMode: "level", tokensOf: () => tokens }),
  });
  assert.equal(of(board(1), estimate(12.2)).tokens, 13);
  assert.equal(of(board(1), estimate(-5)).tokens, 0);
  // drive: the estimate of the unit
  const job = openJob([
    {
      item: { id: "T-1", title: "one", acceptance: ["ok"] },
      unit: { touches: ["a"], estimate: { tokens: 4321 } },
    },
  ]) as unknown as WorkflowState<string>;
  assert.equal(of(job, drive() as unknown as Method).tokens, 4321);
});
