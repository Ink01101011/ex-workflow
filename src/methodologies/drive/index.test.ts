import { test } from "node:test";
import assert from "node:assert/strict";
import { next } from "../../core/brief.ts";
import { WorkflowError } from "../../core/errors.ts";
import { decide, raisePending } from "../../core/gates.ts";
import { addItem } from "../../core/items/record.ts";
import { clearBlocker } from "../../core/items/blockers.ts";
import { preview } from "../../core/preview.ts";
import { changeConfig, init } from "../../core/methodology.ts";
import { call, finish, openJob, start, T0 } from "./fixtures.ts";
import type { DriveState } from "./index.ts";
import { drive, driveBrief, validateDriveConfig } from "./index.ts";

const refused = (code: string, message: RegExp) => (e: unknown) =>
  e instanceof WorkflowError && e.code === code && message.test(e.message) && e.fix !== "";
const ids = (briefs: { item: { id: string } }[]) => briefs.map((b) => b.item.id);
const unit = (id: string, ...dependsOn: string[]) => ({ item: { id, title: id, dependsOn } });

test("a job of 3 units runs from init to all done and closes", () => {
  const m = drive();
  // listed before the units they depend on
  let s = openJob([unit("C", "A", "B"), unit("B"), unit("A")], { budget: { tokens: 1_000_000 } });
  const first = start(s);
  assert.deepEqual(ids(first.briefs), ["B", "A"]);
  assert.deepEqual(
    first.briefs.map((b) => b.role.id),
    ["implementer", "implementer"],
  );
  assert.throws(
    () => call(first.state, m, "close"),
    refused("rule-violation", /B \(in_progress\).*C \(todo\)/),
  );
  s = finish(first.state, "A").state;
  assert.deepEqual(start(s).briefs, []);
  s = finish(s, "B").state;
  const last = start(s);
  assert.deepEqual(ids(last.briefs), ["C"]);
  assert.deepEqual(
    last.briefs[0]!.upstream.map((u) => u.notes),
    ["A finished", "B finished"],
  );
  s = finish(last.state, "C").state;
  assert.ok(Object.values(s.items).every((i) => i.status === "done" && i.stage === "done"));
  s = call(s, m, "close");
  assert.equal(s.iterations.length, 1);
  assert.deepEqual(s.iterations[0]!.spent, { tokens: 300, turns: 3, wallclockMs: 3000 });
  assert.equal(s.iterations[0]!.outcome, "completed");
  assert.equal(m.metrics(s)["done"], 3);
  assert.throws(
    () => call(s, m, "add", { units: [unit("D")] }),
    refused("invalid-input", /closed/),
  );
});

test("rework, a blocker, a question and a follow-up in one job", () => {
  const m = drive();
  let s = start(openJob([unit("A"), unit("B")])).state;
  s = finish(s, "A", { verdict: "rework", notes: "try again" }).state;
  s = finish(s, "B", { verdict: "blocked", notes: "no access" }).state;
  assert.equal(s.items["B"]!.status, "blocked");
  s = clearBlocker(s, "B", "B-b1", "planner", T0);
  let r = start(s);
  assert.deepEqual(ids(r.briefs), ["A", "B"]);
  assert.equal(r.briefs[0]!.priorHandoffs[0]!.notes, "try again");
  s = finish(r.state, "A", { verdict: "escalate", open_questions: ["which name?"] }).state;
  // only A waits for the answer; B goes on
  s = finish(s, "B", { follow_ups: [{ id: "B2", title: "more" }] }).state;
  assert.equal(s.items["B2"]!.iteration, "job1");
  r = start(s);
  assert.deepEqual(ids(r.briefs), ["A-q1", "B2"]);
  assert.equal(r.briefs[0]!.role.id, "planner");
  s = finish(r.state, "A-q1", { notes: "call it x" }).state;
  s = finish(s, "B2").state;
  r = start(s);
  assert.deepEqual(ids(r.briefs), ["A"]);
  s = finish(r.state, "A").state;
  s = call(s, m, "close");
  assert.equal(s.accounting.length, 7);
  assert.equal(s.iterations[0]!.spent.tokens, 700);
});

test("an item added without the ceremony joins the job, and is charged once", () => {
  let s = openJob([]);
  s = addItem(s, { id: "X", title: "x" }, "human", T0);
  s = addItem(s, { id: "Y", title: "y" }, "human", T0);
  s = finish(start(s).state, "X").state;
  assert.equal(s.items["Y"]!.iteration, "job1");
  s = finish(s, "Y").state;
  assert.deepEqual(s.iterations[0]!.spent, { tokens: 200, turns: 2, wallclockMs: 2000 });
});

test("named items, a preview, partial, release and drop work on a job", () => {
  const m = drive();
  let s = openJob([unit("A"), unit("B"), unit("C", "A"), unit("D")]);
  const before = structuredClone(s);
  const p = preview(s, m, { now: T0 });
  assert.deepEqual(s, before);
  assert.deepEqual([p.batches, p.ready, p.width], [[["A", "B", "D"], ["C"]], ["A", "B", "D"], 3]);
  const r = next(s, m, { now: T0, items: ["B", "C"] });
  assert.deepEqual(ids(r.briefs), ["B"]);
  assert.deepEqual(
    r.skipped.map((x) => [x.id, x.reason]),
    [["C", "dependency"]],
  );
  s = finish(r.state, "B", { verdict: "partial", notes: "half", open_questions: ["x?"] }).state;
  const again = next(s, m, { now: T0, items: ["B"] });
  assert.equal(again.briefs[0]!.priorHandoffs[0]!.verdict, "partial");
  s = call(again.state, m, "release", { item: "B", reason: "worker died" });
  assert.deepEqual([s.items["B"]!.stage, s.items["B"]!.status], ["ready", "todo"]);
  assert.throws(
    () => call(s, m, "drop", { item: "A", reason: "x" }),
    refused("invalid-transition", /C depend on it/),
  );
  s = call(s, m, "drop", { item: "D", reason: "not needed" });
  assert.throws(() => call(s, m, "release", { item: "B" }), refused("invalid-input", /reason/));
  for (const id of ["B", "A", "C"]) {
    s = finish(next(s, m, { now: T0, items: [id] }).state, id).state;
  }
  assert.equal(call(s, m, "close").iterations[0]!.outcome, "completed");
});

test("a drop passes on the warning about questions left open", () => {
  const m = drive();
  let s = start(openJob([unit("A")])).state;
  s = finish(s, "A", { verdict: "escalate", open_questions: ["which?"] }).state;
  const res = m.ceremonies["drop"]!(s, { by: "human", now: T0, item: "A", reason: "x" });
  assert.deepEqual(
    res.warnings.map((w) => w.rule),
    ["dropped-item-questions"],
  );
});

test("done with an open question is refused; needs-review ends the unit with a warning", () => {
  const s = start(openJob([unit("A")])).state;
  assert.throws(
    () => finish(s, "A", { open_questions: ["which?"] }),
    refused("rule-violation", /which\?/),
  );
  const r = finish(s, "A", { verdict: "needs-review" });
  assert.equal(r.state.items["A"]!.status, "done");
  assert.deepEqual(
    r.warnings.map((w) => w.rule),
    ["drive-needs-review"],
  );
});

test("a decision without an item stops the whole job until it is made", () => {
  let s = openJob([unit("A")]);
  s = raisePending(s, { kind: "decision", question: "go on?" }, T0);
  assert.deepEqual(start(s).briefs, []);
  assert.deepEqual(drive().report!(s)["stoppedBy"], ["p1"]);
  assert.throws(() => call(s, drive(), "close"), refused("rule-violation", /p1/));
  s = decide(s, "p1", "approve", "human", "", T0, drive());
  assert.deepEqual(ids(start(s).briefs), ["A"]);
});

test("concurrency counts running units, over one plan and over several", () => {
  const s = openJob([unit("A"), unit("B"), unit("C")], { config: { concurrency: 2 } });
  const r = start(s);
  assert.deepEqual(ids(r.briefs), ["A", "B"]);
  assert.equal(r.reason, "wip-full");
  const full = start(r.state);
  assert.deepEqual(ids(full.briefs), []);
  assert.deepEqual(
    full.skipped.map((x) => [x.id, x.reason]),
    [["C", "wip"]],
  );
  assert.deepEqual(ids(start(finish(r.state, "A").state).briefs), ["C"]);
});

test("the job budget stops new units, and update raises it", () => {
  let s = openJob([unit("A"), unit("B")], { budget: { turns: 1 } });
  let r = start(s);
  assert.deepEqual(ids(r.briefs), ["A"]);
  assert.equal(r.reason, "budget-exhausted");
  s = finish(r.state, "A").state;
  assert.deepEqual(ids(start(s).briefs), []);
  s = call(s, drive(), "update", { budget: { turns: 5 } });
  r = start(s);
  assert.deepEqual(ids(r.briefs), ["B"]);
  assert.equal(r.state.iterations[0]!.spent.turns, 1);
});

test("the brief carries the job and the unit, as lines and as data", () => {
  const job = {
    id: "job1",
    goal: "Ship it",
    done: "all green",
    constraints: ["Keep the API"],
    notes: "start small",
    do_not: ["publish"],
  };
  const s = openJob(
    [
      { ...unit("A"), unit: { brief_path: "briefs/A.md", verify: "run A", irreversible: true } },
      unit("B"),
    ],
    { job, agreements: ["Cite the line"] },
  );
  const r = start(s);
  assert.deepEqual(r.briefs[0]!.invariants, [
    "Job job1: Ship it",
    "The job is done when: all green",
    "Keep the API",
    "Do not: publish",
    "Job notes: start small",
    "Read the full brief first: briefs/A.md",
    "Run this before you finish: run A",
    "This unit cannot be undone.",
    "Cite the line",
  ]);
  const [a, b] = r.briefs.map((x) => driveBrief(r.state, x));
  assert.deepEqual(a!.drive, {
    job,
    unit: { brief_path: "briefs/A.md", verify: "run A", irreversible: true },
  });
  assert.deepEqual(b!.drive.unit, {});
  assert.equal(b!.do_not.at(-1), "publish");
  // the brief is the caller's: changing it does not reach the state
  a!.drive.job.do_not!.push("x");
  assert.deepEqual((r.state.ext!["drive"] as DriveState).job.do_not, ["publish"]);
});

test("update changes the named fields only and never the state it was given", () => {
  const s = openJob([{ ...unit("A"), unit: { verify: "run A" } }, unit("B")]);
  const before = structuredClone(s);
  const units = { A: { touches: ["src/a.ts"] }, B: { verify: "run B" } };
  const s2 = call(s, drive(), "update", { job: { next: "B" }, units });
  units.A.touches.push("src/late.ts");
  assert.deepEqual(s, before);
  assert.deepEqual(s2.ext!["drive"], {
    job: { id: "job1", goal: "Ship it", next: "B" },
    settled: 0,
    units: { A: { verify: "run A", touches: ["src/a.ts"] }, B: { verify: "run B" } },
  });
  for (const [input, code, message] of [
    [{}, "no-op", /nothing/],
    [{ job: 5 }, "invalid-input", /job must be an object/],
    [{ job: { id: "other" } }, "invalid-input", /cannot change/],
    [{ job: { goal: "" } }, "invalid-input", /job\.goal/],
    [{ units: { Z: {} } }, "unknown-item", /"Z"/],
    [{ units: { toString: {} } }, "unknown-item", /"toString"/],
    [{ units: { A: { verfy: "x" } } }, "invalid-input", /units\["A"\] has the unknown key "verfy"/],
  ] as const)
    assert.throws(() => call(s, drive(), "update", input), refused(code, message));
});

test("units that wait for each other or for an unknown unit are refused by name", () => {
  assert.throws(
    () => openJob([unit("A"), unit("B", "C"), unit("C", "B")]),
    refused("unknown-item", /units B, C wait for each other/),
  );
  assert.throws(() => openJob([unit("A", "A")]), refused("unknown-item", /units A wait/));
  assert.throws(
    () => openJob([unit("B", "A"), unit("A", "Z")]),
    refused("unknown-item", /unknown item\(s\) Z$/),
  );
  assert.throws(() => openJob([unit("A"), unit("A")]), refused("duplicate-item", /"A"/));
});

test("agreements stop at the limit; replacing one is not adding one", () => {
  const m = drive();
  let s = openJob([], { config: { maxAgreements: 2 }, agreements: ["a", "b"] });
  assert.throws(() => call(s, m, "agree", { text: "c" }), refused("invalid-input", /limit is 2/));
  s = call(s, m, "agree", { text: "c", replaces: "a" });
  assert.deepEqual(s.agreements, ["b", "c"]);
  s = call(s, m, "agree", { retire: "b" });
  assert.deepEqual(s.agreements, ["c"]);
  assert.throws(() => call(s, m, "agree", {}), refused("invalid-input", /needs a text/));
  const many = Array.from({ length: 21 }, (_, i) => `rule ${i}`);
  assert.throws(() => openJob([], { agreements: many }), refused("invalid-input", /limit is 20/));
  assert.equal(openJob([], { agreements: many.slice(1) }).agreements.length, 20);
});

test("only the planner or a human runs a ceremony; one job per state; cancel needs a reason", () => {
  const m = drive();
  const s = openJob([unit("A")]);
  assert.throws(
    () => call(s, m, "add", { units: [] }, "implementer"),
    refused("missing-capability", /implementer/),
  );
  assert.throws(
    () => call(s, m, "open", { job: { id: "job2", goal: "x" } }, "human"),
    refused("invalid-input", /already has a job/),
  );
  assert.throws(() => call(s, m, "close", { cancel: true }), refused("invalid-input", /reason/));
  const closed = call(s, m, "close", { cancel: true, reason: "not wanted" });
  assert.equal(closed.iterations[0]!.outcome, "cancelled");
  assert.deepEqual(start(closed).briefs, []);
  const fresh = init({ methodology: m, config: {}, now: T0 }).state;
  assert.deepEqual(start(fresh).briefs, []);
  assert.throws(() => call(fresh, m, "close"), refused("invalid-input", /no job is open/));
});

test("every ceremony leaves one drive.changed event", () => {
  const m = drive();
  let s = openJob([unit("A")]);
  s = call(s, m, "update", { job: { next: "A" } });
  s = call(s, m, "close", { cancel: true, reason: "r" });
  assert.deepEqual(
    s.events
      .filter((e) => e.type === "drive.changed")
      .map((e) => (e.payload as { ceremony: string }).ceremony),
    ["open", "update", "close"],
  );
});

test("the config names what is wrong, fills in defaults and can change before the job opens", () => {
  assert.deepEqual(validateDriveConfig({}), {
    maxAgreements: 20,
    claims: {},
    usage: {},
    workspace: {},
    checks: {},
    review: {},
  });
  for (const [raw, message] of [
    [null, /must be an object/],
    [{ concurrency: 0 }, /concurrency/],
    [{ maxAgreements: 1.5 }, /maxAgreements/],
    [{ budgets: {} }, /"budgets"/],
    [{ claims: { heavy: 1 } }, /claims has the unknown key "heavy"/],
  ] as const)
    assert.throws(() => validateDriveConfig(raw), refused("config-invalid", message));
  const m = drive();
  const s = init({ methodology: m, config: {}, now: T0 }).state;
  const s2 = changeConfig(s, m, { concurrency: 1 }, "human", T0).state;
  assert.equal((s2.config as { concurrency: number }).concurrency, 1);
});

test("a damaged record is refused with its path, not read as empty", () => {
  const s = openJob([unit("A")]);
  const damaged = (record: unknown) => ({ ...s, ext: { drive: record } }) as typeof s;
  const good = s.ext!["drive"] as DriveState;
  for (const [record, message] of [
    [null, /ext\.drive must be an object/],
    [{ job: good.job, settled: 0 }, /ext\.drive\.units is required/],
    [{ ...good, settled: -1 }, /ext\.drive\.settled/],
    [{ ...good, extra: 1 }, /unknown key "extra"/],
    [{ ...good, units: { A: { touches: ["a", ""] } } }, /units\["A"\]\.touches\[1\]/],
    [{ ...good, units: { B: {} } }, /units\["B"\] has no item/],
  ] as const)
    assert.throws(() => start(damaged(record)), refused("invalid-input", message));
});
