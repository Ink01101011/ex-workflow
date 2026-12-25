// What a decision does to a job: it opens a due review and ends the run it stopped (spec 33.13).
import { test } from "node:test";
import assert from "node:assert/strict";
import { WorkflowError } from "../../core/errors.ts";
import { decide, raisePending } from "../../core/gates.ts";
import { clearBlocker } from "../../core/items/blockers.ts";
import { dropItem } from "../../core/items/drop.ts";
import { init } from "../../core/methodology.ts";
import { call, finish, openJob, start, T0 } from "./fixtures.ts";
import type { DriveState, DriveWorkflow } from "./index.ts";
import { drive } from "./index.ts";
import { driveStages, WORK } from "./stages.ts";

const m = drive();
const T1 = "2026-12-25T01:00:00.000Z";
const unit = (id: string, own = {}) => ({ item: { id, title: id }, unit: own });
const record = (s: DriveWorkflow) => s.ext!["drive"] as DriveState;
const refused = (code: string, message: RegExp) => (e: unknown) =>
  e instanceof WorkflowError && e.code === code && message.test(e.message) && e.fix !== "";
const settle = (s: DriveWorkflow, decision: "approve" | "reject" = "approve") =>
  decide(s, s.pending[0]!.id, decision, "human", "note", T1, m);
const stop = (s: DriveWorkflow, kind: "gate" | "decision", item = "A") =>
  raisePending(s, { kind, item, question: "go on?" }, T0);

/** A job whose stage `work` ends at a human gate. */
function gated(review: object, ...ids: string[]): DriveWorkflow {
  const gate = {
    id: "ship",
    requires: ["human" as const],
    evidence: [],
    onFail: { action: "block" as const },
  };
  const stages = driveStages().map((s) => (s.id === WORK ? { ...s, gate } : s));
  const s = init({ methodology: m, config: { review }, stages, now: T0 }).state;
  const units = ids.map((id) => unit(id));
  return start(call(s, m, "open", { job: { id: "job1", goal: "g" }, units })).state;
}

test("an approval that finishes a unit opens the review that is due", () => {
  let s = finish(gated({ everyMerges: 1 }, "A"), "A").state;
  assert.equal(s.items["A"]!.status, "awaiting_human");
  assert.equal(s.items["review-1"], undefined);
  assert.equal(settle(s, "reject").items["review-1"], undefined);
  s = settle(s);
  assert.deepEqual(record(s).units["review-1"], { reviews: ["A"] });
  assert.equal(s.iterations[0]!.spent.turns, 1);
  assert.equal(start(s).briefs[0]!.item.id, "review-1");
});

test("close names what waits for a review, never a review that was not stored", () => {
  const review = { everyMs: 1000 };
  const later = { now: T1 };
  // approved without the methodology: no hook ran, so the review is still to be opened
  let s = finish(gated(review, "A"), "A").state;
  s = decide(s, "p1", "approve", "human", "", T0);
  assert.throws(() => call(s, m, "close", later), refused("rule-violation", /not reviewed: A$/));
  assert.ok(call(s, m, "review", later).items["review-1"]);
  // an exit past the ceremonies that would make it due
  s = finish(start(openJob([unit("A"), unit("B")], { config: { review } }), m, 1).state, "A").state;
  s = dropItem(s, m, { item: "B", by: "human", reason: "r" }, T0).state;
  assert.throws(() => call(s, m, "close", later), refused("rule-violation", /not reviewed: A$/));
  const cancelled = call(s, m, "close", { ...later, cancel: true, reason: "r" });
  assert.equal(cancelled.items["review-1"], undefined);
  // the next ceremony opens it, and so does the ceremony that is there for it
  assert.ok(call(s, m, "agree", { ...later, text: "t" }).items["review-1"]);
  assert.ok(call(s, m, "review", later).items["review-1"]);
});

test("a run that a pending decision stopped is recorded once, charged and settled", () => {
  const running = () =>
    call(start(openJob([unit("A", { estimate: { tokens: 700 } })])).state, m, "assign", {
      item: "A",
      agent_id: "a",
    });
  const check = (s: DriveWorkflow, status: string) => {
    assert.equal(s.items["A"]!.status, status);
    assert.deepEqual([s.iterations[0]!.spent.turns, s.iterations[0]!.spent.tokens], [1, 700]);
    assert.deepEqual(
      record(s).runs!.map((r) => [r.id, r.agent_id, r.endedAt, r.reserved]),
      [["A#1", "a", T1, 700]],
    );
    const released = s.events.filter((e) => e.type === "item.released");
    assert.deepEqual(
      released.map((e) => [e.by, (e.payload as { reason: string }).reason]),
      [["human", "go on?"]],
    );
  };
  check(settle(stop(running(), "gate")), "done");
  let s = settle(stop(running(), "gate"), "reject");
  check(s, "blocked");
  s = clearBlocker(s, "A", "A-b1", "human", T1, undefined, m);
  check(s, "todo");
  assert.equal(start(s).briefs[0]!.item.id, "A");
  // a decision that is no gate sends the unit back to where its run came from
  for (const decision of ["approve", "reject"] as const) {
    s = settle(stop(running(), "decision"), decision);
    check(s, "todo");
    assert.equal(s.items["A"]!.stage, "ready");
    assert.equal(start(s).briefs[0]!.item.id, "A");
  }
});

test("a decision on a unit that did not run charges nothing; the last of two sends it back", () => {
  let s = stop(stop(openJob([unit("A"), unit("B")]), "decision"), "decision");
  s = settle(s);
  assert.equal(s.items["A"]!.status, "awaiting_human");
  s = settle(s);
  assert.equal(s.items["A"]!.status, "todo");
  assert.equal(s.iterations[0]!.spent.turns, 0);
  // a run that ended at the gate by its own completion is recorded already
  s = settle(finish(gated({}, "A"), "A").state);
  assert.equal(s.iterations[0]!.spent.turns, 1);
  assert.equal(record(s).runs!.length, 1);
});

test("a review is not approved over an open unit, nor for a role or an agent that did one", () => {
  const review = { item: { id: "R", title: "R", role: "reviewer" }, unit: { reviews: ["A"] } };
  const byReviewer = { item: { id: "D", title: "D", role: "reviewer" } };
  let s = start(openJob([unit("A"), unit("B"), byReviewer, review])).state;
  s = call(s, m, "assign", { item: "B", agent_id: "b" });
  s = start(finish(finish(finish(s, "A").state, "B").state, "D").state).state;
  s = stop(call(s, m, "assign", { item: "R", agent_id: "b" }), "gate", "R");
  assert.equal(settle(s).items["R"]!.status, "done");
  // while it waits, its list is changed
  const wider = (state: DriveWorkflow, id: string) =>
    call(state, m, "update", { units: { R: { reviews: ["A", id] } } });
  const early = wider(call(s, m, "add", { units: [unit("C")] }), "C");
  assert.throws(() => settle(early), refused("rule-violation", /"R" reviews C, not finished yet/));
  assert.equal(settle(early, "reject").items["R"]!.status, "blocked");
  assert.throws(() => settle(wider(s, "B")), refused("rule-violation", /agent "b" may not do "R"/));
  assert.throws(
    () => settle(wider(s, "D")),
    refused("rule-violation", /"reviewer" may not do "R": it worked on D/),
  );
});
