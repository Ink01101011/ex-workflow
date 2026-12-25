// Reviews that cover a batch of units (spec 33.8).
import { test } from "node:test";
import assert from "node:assert/strict";
import { clearBlocker } from "../../core/items/blockers.ts";
import { moveItem } from "../../core/items/move.ts";
import { editItem } from "../../core/items/record.ts";
import { releaseItem } from "../../core/items/release.ts";
import { WorkflowError } from "../../core/errors.ts";
import { complete } from "../../core/complete.ts";
import { preview } from "../../core/preview.ts";
import { registerRole } from "../../core/roles/registry.ts";
import type { Handoff, NewItem } from "../../core/types.ts";
import { call, finish, openJob, start, T0 } from "./fixtures.ts";
import type { DriveWorkflow } from "./hooks.ts";
import { drive, type DriveState } from "./index.ts";
import type { DriveAccounting } from "./usage-runs.ts";

const m = drive();
const refused = (code: string, message: RegExp) => (e: unknown) =>
  e instanceof WorkflowError && e.code === code && message.test(e.message) && e.fix !== "";
const unit = (id: string, extra: Partial<NewItem> = {}) => ({
  item: { id, title: `T-${id}`, ...extra },
});
const reviewOf = (id: string, reviews: string[], extra: Partial<NewItem> = {}) => ({
  item: { id, title: id, ...extra },
  unit: { reviews },
});
const every = (everyMerges: number) => ({ config: { review: { everyMerges } } });
const recorded = (s: DriveWorkflow) => (s.ext!["drive"] as DriveState).units;
const reviewsIn = (s: DriveWorkflow) =>
  Object.entries(recorded(s)).flatMap(([id, u]) => (u.reviews ? [[id, u.reviews]] : []));
const run = (s: DriveWorkflow, ...ids: string[]) => ids.reduce((x, id) => finish(x, id).state, s);
const report = (s: DriveWorkflow, facts = {}) =>
  drive(facts).report!(s)["review"] as {
    unreviewed: string[];
    due: boolean;
    reviews: unknown[];
    findings: unknown[];
  };
/** A second role that may review. */
const withAuditor = (s: DriveWorkflow) =>
  registerRole(s, { ...s.roles["reviewer"]!, id: "auditor", name: "Auditor" }, "human", T0);

/** A finding as a reviewer hands it off. */
const found = (id: string, affects?: string[]) =>
  ({ id, title: id, type: "bug", ...(affects && { affects }) }) as NewItem;
const fresh = (s: DriveWorkflow) => JSON.parse(JSON.stringify(s)) as DriveWorkflow;

test("four merges with a limit of four open exactly one review, for a reviewer, before new work", () => {
  const units = ["A", "B", "C", "D", "E"].map((id) => unit(id));
  let s = start(openJob(units, every(4)), m, 4).state;
  s = run(s, "A", "B", "C");
  assert.deepEqual(reviewsIn(s), []);
  s = fresh(run(s, "D"));
  assert.deepEqual(reviewsIn(s), [["review-1", ["A", "B", "C", "D"]]]);
  assert.equal(s.items["review-1"]!.iteration, "job1");
  // a later change opens no second one
  s = call(s, m, "update", { job: { notes: "n" } });
  assert.equal(reviewsIn(s).length, 1);
  const r = start(s, m, 1);
  const brief = r.briefs[0]!;
  assert.equal(brief.item.id, "review-1");
  assert.equal(brief.role.id, "reviewer");
  assert.deepEqual(
    brief.upstream.map((u) => u.notes),
    ["A finished", "B finished", "C finished", "D finished"],
  );
  assert.ok(brief.invariants.some((l) => l.includes("A (T-A), B (T-B), C (T-C), D (T-D)")));
  s = run(r.state, "review-1");
  // the review itself is no merge
  assert.deepEqual(report(s).unreviewed, []);
});

test("a unit merged after the review opened goes into the next batch; two reviews are open at once", () => {
  const units = ["A", "B", "C", "D", "E"].map((id) => unit(id));
  let s = run(start(openJob(units, every(2))).state, "A", "B", "C");
  assert.deepEqual(reviewsIn(s), [["review-1", ["A", "B"]]]);
  assert.deepEqual(report(s).unreviewed, ["C"]);
  s = run(s, "D");
  assert.deepEqual(reviewsIn(s), [
    ["review-1", ["A", "B"]],
    ["review-2", ["C", "D"]],
  ]);
  const r = start(s);
  assert.deepEqual(
    r.briefs.map((b) => b.item.id),
    ["review-1", "review-2"],
  );
  // each ends on its own, and the running one keeps its list
  s = run(r.state, "review-2", "E", "review-1");
  assert.deepEqual(report(s).unreviewed, ["E"]);
  assert.equal(reviewsIn(s).length, 2);
});

test("an id already taken is not used again", () => {
  const s = run(start(openJob([unit("A"), unit("review-1")], every(2))).state, "A", "review-1");
  assert.deepEqual(reviewsIn(s), [["review-2", ["A", "review-1"]]]);
});

test("the time rule counts from the oldest finished unit, at the next unit that stops", () => {
  const hour = 3_600_000;
  const at = (h: number) => new Date(Date.parse(T0) + h * hour).toISOString();
  const s0 = openJob([unit("A"), unit("B"), unit("C")], {
    config: { review: { everyMs: 2 * hour } },
  });
  let s = finish(start(s0).state, "A").state;
  assert.deepEqual(reviewsIn(s), []);
  assert.equal(report(s).due, false);
  assert.equal(report(s, { now: at(1.9) }).due, false);
  assert.equal(report(s, { now: at(2) }).due, true);
  const early = call(s, m, "release", { item: "B", reason: "died", now: at(1.9) });
  assert.deepEqual(reviewsIn(early), []);
  assert.deepEqual(reviewsIn(call(s, m, "release", { item: "B", reason: "died", now: at(2) })), [
    ["review-1", ["A"]],
  ]);
  // a younger unit does not make the oldest one wait longer
  s = moveItem(s, "B", { stage: "done", status: "done" }, "implementer", at(1));
  assert.equal(report(s, { now: at(1.9) }).due, false);
  assert.equal(report(s, { now: at(2) }).due, true);
  s = call(s, m, "release", { item: "C", reason: "died", now: at(2) });
  assert.deepEqual(reviewsIn(s), [["review-1", ["A", "B"]]]);
});

test("without a rule nothing opens and the job closes", () => {
  const s = run(start(openJob([unit("A"), unit("B")])).state, "A", "B");
  assert.deepEqual(reviewsIn(s), []);
  assert.equal(call(s, m, "close").iterations[0]!.outcome, "completed");
});

test("close names the units without a review; the ceremony opens the last one", () => {
  let s = run(start(openJob([unit("A")], every(4))).state, "A");
  assert.throws(() => call(s, m, "close"), refused("rule-violation", /not reviewed: A/));
  s = call(s, m, "review");
  assert.deepEqual(s.events.at(-1)!.payload, {
    ceremony: "review",
    data: { opened: { "review-1": ["A"] } },
  });
  assert.throws(() => call(s, m, "review"), refused("no-op", /waits for a review/));
  assert.throws(() => call(s, m, "review", { items: ["A"] }), refused("invalid-input", /"items"/));
  assert.throws(() => call(s, m, "review", {}, "implementer"), refused("missing-capability", /./));
  s = run(start(s).state, "review-1");
  assert.equal(call(s, m, "close").iterations[0]!.outcome, "completed");
});

test("close with a due time rule does not name a review that was never stored", () => {
  const s = run(start(openJob([unit("A")], { config: { review: { everyMs: 1 } } })).state, "A");
  assert.throws(
    () => call(s, m, "close", { now: "2027-01-01T00:00:00.000Z" }),
    (e: unknown) => e instanceof WorkflowError && !/review-1/.test(e.message),
  );
});

test("dropping a review is a decision: its finished units do not come back, later ones do", () => {
  let s = run(start(openJob([unit("A"), unit("B")], every(1))).state, "A");
  s = call(s, m, "drop", { item: "review-1", reason: "trivial" });
  assert.equal(reviewsIn(s).length, 1);
  assert.deepEqual(report(s).unreviewed, []);

  // dropped before its unit was finished: the unit still needs one
  let p = openJob([unit("A"), reviewOf("R", ["A"])], every(1));
  p = call(p, m, "drop", { item: "R", reason: "replanned" });
  const later = "2026-12-26T00:00:00.000Z";
  p = start(p).state;
  p = moveItem(p, "A", { stage: "done", status: "done" }, "implementer", later);
  assert.deepEqual(report(p).unreviewed, ["A"]);
});

test("nothing opens after the job was cancelled", () => {
  let s = start(openJob([unit("A")], every(1))).state;
  s = call(s, m, "close", { cancel: true, reason: "r" });
  assert.deepEqual(reviewsIn(run(s, "A")), []);
});

test("a planned review waits for all its units in the graph and takes no slot meanwhile", () => {
  const s = openJob([reviewOf("R", ["A", "B"], { priority: 9 }), unit("A"), unit("B")], {
    config: { concurrency: 1, review: { everyMerges: 1 } },
  });
  assert.deepEqual(preview(s, m).batches, [["A", "B"], ["R"]]);
  let r = start(s);
  assert.deepEqual([r.briefs[0]!.item.id, r.skipped], ["A", []]);
  r = start(run(r.state, "A"));
  assert.equal(r.briefs[0]!.item.id, "B");
  r = start(run(r.state, "B"));
  assert.equal(r.briefs[0]!.item.id, "R");
  assert.equal(r.briefs[0]!.role.id, "reviewer");
  // covered by the plan, so the rule opened nothing
  assert.equal(reviewsIn(r.state).length, 1);
});

test("reviews of an unknown unit, of itself or of a unit that waits for it are refused", () => {
  assert.throws(() => openJob([reviewOf("R", ["X"])]), refused("unknown-item", /unknown item "X"/));
  assert.throws(() => openJob([reviewOf("R", ["R"])]), refused("invalid-input", /reviews itself/));
  const loop = [
    unit("A", { dependsOn: ["B"] }),
    unit("B", { dependsOn: ["R"] }),
    reviewOf("R", ["A"]),
  ];
  assert.throws(() => openJob(loop), refused("invalid-input", /"R" reviews "A", which waits/));
  const s = openJob([unit("A"), reviewOf("R", ["A"])]);
  assert.throws(
    () => call(s, m, "update", { units: { R: { reviews: ["A", "constructor"] } } }),
    refused("unknown-item", /"constructor"/),
  );
});

test("a review whose units are all dropped is dropped with them; one that keeps a unit goes on", () => {
  let s = openJob([unit("A"), unit("B"), reviewOf("R", ["A", "B"], { dependsOn: ["A", "B"] })]);
  s = call(s, m, "drop", { item: "A", reason: "x" });
  assert.equal(s.items["R"]!.status, "todo");
  assert.deepEqual(s.items["R"]!.dependsOn, ["B"]);
  const r = start(run(start(s).state, "B"));
  assert.match(r.briefs[0]!.invariants.join("\n"), /together: B \(T-B\)\n/);

  s = call(s, m, "drop", { item: "B", reason: "x" });
  assert.equal(s.items["R"]!.status, "dropped");
  const drops = s.events.filter((e) => e.type === "item.dropped").map((e) => e.payload);
  assert.deepEqual(drops.at(-1), {
    id: "R",
    reason: "every unit it reviews is dropped",
    from: "todo",
  });
  assert.equal(call(s, m, "close").iterations[0]!.outcome, "completed");
});

test("a review of a dropped review goes too", () => {
  let s = openJob([unit("A"), reviewOf("R", ["A"]), reviewOf("RR", ["R"])]);
  s = call(s, m, "drop", { item: "A", reason: "x" });
  assert.deepEqual([s.items["R"]!.status, s.items["RR"]!.status], ["dropped", "dropped"]);
});

test("a drop that would strand what waits for the review is refused by name", () => {
  const s = openJob([
    unit("A"),
    unit("B"),
    reviewOf("R", ["A", "B"]),
    unit("X", { dependsOn: ["R"] }),
  ]);
  const one = call(s, m, "drop", { item: "A", reason: "x" });
  assert.throws(
    () => call(one, m, "drop", { item: "B", reason: "x" }),
    refused("invalid-transition", /review "R" would go with it, and X depend/),
  );
  // dropped past the ceremony: the review neither starts nor vanishes, and goes once X lets go
  let past = moveItem(one, "B", { status: "dropped" }, "human", T0);
  past = call(past, m, "agree", { text: "t" });
  assert.equal(past.items["R"]!.status, "todo");
  assert.deepEqual(start(past).briefs, []);
  assert.deepEqual(preview(past, m).held[0], { id: "R", by: ["B"], reason: "dependency" });
  past = editItem(past, "X", { dependsOn: [] }, "human", T0);
  past = call(past, m, "agree", { text: "u" });
  assert.equal(past.items["R"]!.status, "dropped");
});

test("a blocked review whose units are dropped goes when its blocker is cleared", () => {
  let s = openJob([unit("A"), reviewOf("R", ["A"])]);
  s = {
    ...s,
    items: { ...s.items, R: { ...s.items["R"]!, dependsOn: [] } },
  };
  s = finish(start(s).state, "R", { verdict: "blocked", notes: "no access" }).state;
  s = finish(s, "A", { verdict: "partial", notes: "half" }).state;
  s = call(s, m, "drop", { item: "A", reason: "x" });
  assert.equal(s.items["R"]!.status, "blocked");
  s = clearBlocker(s, "R", s.items["R"]!.blockers[0]!.id, "human", T0);
  assert.match(start(s).skipped[0]!.detail, /every unit "R" reviews is dropped/);
  s = call(s, m, "agree", { text: "t" });
  assert.equal(s.items["R"]!.status, "dropped");
});

test("a reviewer who completed a unit is refused, and another reviewer is chosen", () => {
  const units = [unit("A", { role: "reviewer" }), unit("B", { role: "reviewer" })];
  const s = run(start(openJob(units, every(2))).state, "A", "B");
  const held = start(s);
  assert.deepEqual(held.briefs, []);
  assert.match(held.skipped[0]!.detail, /"reviewer" may not do "review-1": it worked on A, B$/);
  assert.equal(start(withAuditor(s)).briefs[0]!.role.id, "auditor");
});

test("a unit that no free role may review does not hold up the others", () => {
  const units = [unit("A", { role: "reviewer" }), unit("B"), unit("C")];
  const opened = (s: DriveWorkflow) => reviewsIn(run(start(s).state, "A", "B", "C"));
  assert.deepEqual(opened(openJob(units, every(3))), [
    ["review-1", ["B", "C"]],
    ["review-2", ["A"]],
  ]);
  // a role that may do all of them keeps it at one
  assert.deepEqual(opened(withAuditor(openJob(units, every(3)))), [["review-1", ["A", "B", "C"]]]);
  const s = run(start(openJob(units, every(3))).state, "A", "B", "C");
  const r = start(s);
  assert.deepEqual(
    [r.briefs.map((b) => b.item.id), r.skipped.map((x) => x.id)],
    [["review-1"], ["review-2"]],
  );
});

test("a reviewer who only released a unit is refused, whoever finished it", () => {
  const units = [unit("A", { role: "reviewer" }), unit("B")];
  // the reviewer's own run was given back, the implementer finished the unit
  let s = start(openJob(units, every(2))).state;
  s = call(s, m, "release", { item: "A", reason: "died" });
  s = editItem(s, "A", { role: "implementer" }, "planner", T0);
  s = run(start(s).state, "A", "B");
  assert.match(start(s).skipped[0]!.detail, /"reviewer".*worked on A$/);
  // the reviewer gave back somebody else's run
  let t = start(openJob([unit("A")], every(1))).state;
  t = releaseItem(t, m, { item: "A", by: "reviewer", reason: "died" }, T0).state;
  t = run(start(t).state, "A");
  assert.match(start(t).skipped[0]!.detail, /"reviewer".*worked on A$/);
});

test("a named role must be able to review and must not have done the work", () => {
  const s = run(start(openJob([unit("A")])).state, "A");
  const add = (role: string) =>
    start(call(s, m, "add", { units: [reviewOf("R", ["A"], { role })] })).skipped[0]?.detail;
  assert.match(add("planner")!, /"planner" of "R" has no capability "review"/);
  assert.equal(add("reviewer"), undefined);
});

test("units added to a running review count when it ends", () => {
  let s = run(start(openJob([unit("A"), unit("B", { role: "reviewer" })], every(1))).state, "A");
  s = start(s).state;
  s = call(s, m, "update", { units: { "review-1": { reviews: ["A", "B"] } } });
  assert.deepEqual(s.items["review-1"]!.dependsOn, ["A", "B"]);
  assert.throws(() => run(s, "review-1"), refused("rule-violation", /reviews B, not finished yet/));
  s = run(s, "B");
  assert.throws(() => run(s, "review-1"), refused("rule-violation", /it worked on B/));
  // it may still end without a result
  s = finish(s, "review-1", { verdict: "partial", notes: "A is fine" }).state;
  assert.equal(s.items["review-1"]!.status, "todo");
});

test("each finding names a unit of the review; a dropped one stays in the report", () => {
  let s = run(start(openJob([unit("A"), unit("B"), unit("C")], every(2))).state, "A", "B");
  s = start(s).state;
  for (const f of [found("F1"), found("F1", ["C"]), found("F1", [])])
    for (const verdict of ["done", "partial"] as const)
      assert.throws(
        () => finish(s, "review-1", { verdict, follow_ups: [f] }),
        refused("rule-violation", /finding "F1" names no unit of "review-1"/),
      );
  assert.throws(
    () => finish(s, "review-1", { verdict: "rework", notes: "fix A" }),
    refused("rule-violation", /only repeat the review/),
  );
  s = finish(s, "review-1", { follow_ups: [found("F1", ["A", "C"]), found("F2", ["B"])] }).state;
  s = call(s, m, "drop", { item: "F2", reason: "accepted" });
  assert.deepEqual(report(s).findings, [
    { id: "F1", review: "review-1", units: ["A"], status: "todo" },
    { id: "F2", review: "review-1", units: ["B"], status: "dropped" },
  ]);
  assert.deepEqual(report(s).reviews, [{ id: "review-1", status: "done", units: ["A", "B"] }]);
  // a fix is finished work like any other, a dropped finding is not
  s = run(start(s).state, "C", "F1");
  assert.deepEqual(reviewsIn(s).at(-1), ["review-2", ["C", "F1"]]);
});

test("an ordinary unit is not checked, and a question is no merge", () => {
  let s = start(openJob([unit("A")], every(1))).state;
  s = finish(s, "A", { verdict: "escalate", open_questions: ["which?"] }).state;
  s = run(start(s).state, "A-q1");
  assert.deepEqual(reviewsIn(s), []);
  s = finish(start(s).state, "A", { follow_ups: [{ id: "N", title: "N" }] }).state;
  assert.deepEqual(reviewsIn(s), [["review-1", ["A"]]]);
});

test("the config names a wrong value", () => {
  for (const [key, value] of [
    ["everyMerges", 0],
    ["everyMs", -1],
  ] as const)
    assert.throws(
      () => m.validateConfig({ review: { [key]: value } }),
      refused("config-invalid", new RegExp(`review\\.${key}`)),
    );
});

test("a unit dropped past the ceremony leaves the review that keeps another unit", () => {
  let s = openJob([unit("A"), unit("B"), reviewOf("R", ["A", "B"], { dependsOn: ["A"] })]);
  assert.deepEqual(s.items["R"]!.dependsOn, ["A", "B"]);
  s = moveItem(s, "A", { status: "dropped" }, "human", T0);
  s = call(s, m, "agree", { text: "t" });
  assert.deepEqual(s.items["R"]!.dependsOn, ["B"]);
});

test("a running review does not stop a drop", () => {
  const units = [unit("A"), unit("B"), reviewOf("R", ["A"]), unit("X", { dependsOn: ["R"] })];
  let s = run(start(openJob(units)).state, "A");
  s = call(s, m, "release", { item: "B", reason: "died" });
  s = start(s, m, 2).state;
  s = call(s, m, "release", { item: "B", reason: "died" });
  s = call(s, m, "update", { units: { R: { reviews: ["B"] } } });
  s = call(s, m, "drop", { item: "B", reason: "x" });
  assert.deepEqual([s.items["B"]!.status, s.items["R"]!.status], ["dropped", "in_progress"]);
});

test("a question of a review is no finding", () => {
  let s = start(run(start(openJob([unit("A")], every(1))).state, "A")).state;
  s = finish(s, "review-1", { verdict: "escalate", open_questions: ["which?"] }).state;
  assert.deepEqual(report(s).findings, []);
  // the answer is an extra dependency and stays one
  assert.deepEqual(s.items["review-1"]!.dependsOn, ["A", "review-1-q1"]);
  s = start(run(start(s).state, "review-1-q1")).state;
  assert.equal(s.items["review-1"]!.status, "in_progress");
});

/** `finish` with the agent that did the run. */
const by = (s: DriveWorkflow, id: string, agent_id: string, handoff: Partial<Handoff> = {}) => {
  const role = s.items[id]!.role!;
  const line: DriveAccounting = {
    item: id,
    role,
    model: "m",
    tokensIn: 10,
    tokensOut: 0,
    durationMs: 1,
    startedAt: T0,
    endedAt: T0,
    run: { agent_id },
  };
  return complete(
    s,
    m,
    { item: id, role, produced: [], notes: "n", do_not: [], open_questions: [], ...handoff },
    line,
    T0,
  ).state;
};

test("an agent that has a run on a unit may not review it, under any role", () => {
  let s = start(openJob([unit("A"), unit("B")], every(2))).state;
  s = call(s, m, "assign", { item: "A", agent_id: "y" });
  s = call(s, m, "release", { item: "A", reason: "died" });
  s = by(by(start(s).state, "A", "x"), "B", "z");
  const r = start(s);
  assert.ok(
    r.briefs[0]!.invariants.includes(
      "Agents that worked on them and may not do this review: y, x, z",
    ),
  );
  for (const agent of ["x", "y"]) {
    const no = refused("rule-violation", new RegExp(`agent "${agent}" .*"review-1".*worked on A$`));
    assert.throws(() => call(r.state, m, "assign", { item: "review-1", agent_id: agent }), no);
    for (const verdict of ["done", "needs-review"] as const)
      assert.throws(() => by(r.state, "review-1", agent, { verdict }), no);
  }
  // it may give the review back; who ends it counts
  const back = start(by(r.state, "review-1", "x", { verdict: "partial" })).state;
  assert.equal(by(back, "review-1", "w").items["review-1"]!.status, "done");
  // the run it gave back is not the one that is under way
  assert.doesNotThrow(() => call(back, m, "agree", { text: "t" }));
  const named = call(back, m, "assign", { item: "review-1", agent_id: "w" });
  assert.equal(run(named, "review-1").items["review-1"]!.status, "done");
});

test("a unit that ends while its review runs is accepted; the review by its agent is not", () => {
  let s = by(start(openJob([unit("A"), unit("B")], every(1)), m).state, "A", "a");
  s = call(start(s).state, m, "assign", { item: "review-1", agent_id: "x" });
  s = call(s, m, "update", { units: { "review-1": { reviews: ["A", "B"] } } });
  s = call(s, m, "assign", { item: "B", agent_id: "x" });
  s = by(s, "B", "x");
  s = call(s, m, "agree", { text: "t" });
  assert.throws(() => run(s, "review-1"), refused("rule-violation", /agent "x".*worked on B$/));
  assert.equal(by(s, "review-1", "w").items["review-1"]!.status, "done");
});

test("a running review may not be given a unit that waits for it", () => {
  const units = [unit("A"), reviewOf("R", ["A"]), unit("C", { dependsOn: ["R"] })];
  const s = start(run(start(openJob(units)).state, "A")).state;
  assert.equal(s.items["R"]!.status, "in_progress");
  assert.throws(
    () => call(s, m, "update", { units: { R: { reviews: ["A", "C"] } } }),
    refused("invalid-input", /"R" reviews "C", which waits for "R"/),
  );
});

test("a unit taken out of reviews does not hold the review any more", () => {
  const units = [
    unit("A"),
    unit("B"),
    unit("X"),
    reviewOf("R", ["A", "B"], { dependsOn: ["B", "X"] }),
  ];
  let s = openJob(units);
  assert.deepEqual(s.items["R"]!.dependsOn, ["B", "X", "A"]);
  s = call(s, m, "update", { units: { R: { reviews: ["A"] } } });
  // what the review waits for beside its units stays
  assert.deepEqual(s.items["R"]!.dependsOn, ["X", "A"]);
  s = call(fresh(s), m, "drop", { item: "B", reason: "x" });
  assert.equal(start(run(start(s).state, "A", "X")).briefs[0]!.item.id, "R");
  // without any unit left it is a unit like others
  const none = call(s, m, "update", { units: { R: { reviews: [] } } });
  assert.deepEqual(none.items["R"]!.dependsOn, ["X"]);
  assert.deepEqual((none.ext!["drive"] as DriveState).review_links, {});
});

test("what a closed unit reviews cannot change, and a question is no review", () => {
  let s = run(start(openJob([unit("A"), unit("B"), unit("C")], every(1))).state, "A", "B");
  const set = (id: string, reviews: string[]) => () =>
    call(s, m, "update", { units: { [id]: { reviews } } });
  assert.throws(set("A", ["B"]), refused("invalid-input", /"A" is done, so what it reviews/));
  s = run(start(s).state, "review-1");
  for (const list of [["A", "B"], ["B"], []])
    assert.throws(set("review-1", list), refused("invalid-input", /"review-1" is done/));
  s = call(finish(s, "review-2", { verdict: "partial" }).state, m, "drop", {
    item: "review-2",
    reason: "x",
  });
  assert.throws(set("review-2", ["C"]), refused("invalid-input", /"review-2" is dropped/));
  s = finish(s, "C", { verdict: "escalate", open_questions: ["which?"] }).state;
  assert.throws(set("C-q1", ["A"]), refused("invalid-input", /question "C-q1" cannot be a review/));
  // the other fields of a closed review may change
  assert.doesNotThrow(() => call(s, m, "update", { units: { "review-1": { verify: "v" } } }));
});
