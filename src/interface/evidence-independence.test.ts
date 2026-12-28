import { test } from "node:test";
import assert from "node:assert/strict";
import { ARTIFACT, COMMIT } from "../common/adlc/fixtures.ts";
import type { Checked } from "../common/adlc/types.ts";
import type { EvidenceBook, WorkerActor } from "../common/adlc/evidence-book.ts";
import { deepFreeze } from "../common/deep-freeze.ts";
import { complete } from "../core/complete.ts";
import { clearBlocker, raiseBlocker } from "../core/items/blockers.ts";
import { moveItem } from "../core/items/move.ts";
import { addItem, editItem, getItem } from "../core/items/record.ts";
import { appendEvent, createState } from "../core/state.ts";
import type { Role, Stage, WorkflowState } from "../core/types.ts";
import { kanban } from "../methodologies/kanban/index.ts";
import { assessorIn, independentIn } from "./evidence-independence.ts";
import { EVIDENCE_KEY, recordDispatch, recordSubject } from "./evidence-state.ts";
import { readExt } from "./ext.ts";

const NOW = "2026-12-18T00:20:00.000Z";
const m = { ...kanban(), rules: [] };
const role = (id: string): Role => ({
  id,
  name: id,
  modelTier: "small",
  capabilities: ["deliver", "review"],
  canApprove: [],
  inputs: [],
  outputs: [],
  do_not: [],
});
const stage = (id: string): Stage => ({ id, name: id, entryPolicy: [], exitPolicy: [] });
const value = <T>(c: Checked<T>): T => {
  assert.ok(c.ok, c.ok ? "" : JSON.stringify(c.rejections));
  return c.value;
};
const who = (actor: string, id: string): WorkerActor => ({ actor, role: id });
const DEV = who("agent-7", "dev");
const QA = who("agent-8", "qa");

const start = (): WorkflowState => {
  const s = createState({
    methodology: "kanban",
    config: m.validateConfig({}),
    stages: ["plan", "build", "verify", "done"].map(stage),
    roles: ["dev", "qa", "lead", "ops"].map(role),
    now: NOW,
  });
  return addItem(s, { id: "T-1", title: "T-1", stage: "build", role: "dev" }, "human", NOW);
};
const move = (
  s: WorkflowState,
  to: { stage?: string; status: "todo" | "in_progress" },
  by: string,
) => moveItem(s, "T-1", to, by, NOW);
let attempts = 0;
const send = (s: WorkflowState, worker: WorkerActor, kinds?: string[]) => {
  const attempt = { runId: "r", dispatchId: "d", itemId: "T-1", attemptId: `a-${++attempts}` };
  return value(recordDispatch(s, { attempt, worker, ...(kinds ? { kinds } : {}) }, NOW));
};
/** One run of the item in its stage, with a dispatch record for each of `workers`. */
const work = (s: WorkflowState, by: string, ...workers: WorkerActor[]) =>
  workers.reduce((x, w) => send(x, w), move(s, { status: "in_progress" }, by));
/** The run of the reviewer, who may end it. */
const verified = (s: WorkflowState) =>
  work(
    getItem(s, "T-1").role === "qa" ? s : editItem(s, "T-1", { role: "qa" }, "human", NOW),
    "qa",
    QA,
  );
const toVerify = (s: WorkflowState) => move(s, { stage: "verify", status: "todo" }, "dev");
const OTHER = "f".repeat(40);
const OTHER_ARTIFACT = `sha256:${OTHER}${"f".repeat(24)}`;
const deliver = (
  s: WorkflowState,
  by: WorkerActor,
  commit = COMMIT,
  artifactDigest = ARTIFACT,
  stage: "delivered" | "integrated" = "delivered",
) => {
  const fact = { item: "T-1", commit, artifactDigest, stage };
  return value(recordSubject(s, { ...fact, hostId: "host-1", by }, ["host-1"], NOW));
};
const rework = (s: WorkflowState, by: string) => {
  const report = {
    item: "T-1",
    role: by,
    produced: [],
    notes: "n",
    do_not: [],
    open_questions: [],
  };
  const spent = { item: "T-1", role: by, model: "x", tokensIn: 1, tokensOut: 1, durationMs: 1 };
  const times = { startedAt: NOW, endedAt: NOW };
  return complete(s, m, { ...report, verdict: "rework" }, { ...spent, ...times }, NOW).state;
};
const may = (
  s: WorkflowState,
  reviewer: WorkerActor,
  item = getItem(s, "T-1"),
  kind: string | string[] | undefined = "review",
) => {
  const entry = readExt<EvidenceBook>(s, EVIDENCE_KEY)?.items["T-1"];
  return independentIn(
    deepFreeze(s),
    item,
    entry ?? { subjects: [], dispatches: [], reports: [] },
    kind,
  )(reviewer);
};

/** May this role lower the risk of the item? */
const lowers = (s: WorkflowState, id: string, kind: string | string[] = "review") =>
  assessorIn(
    deepFreeze(s),
    getItem(s, "T-1"),
    readExt<EvidenceBook>(s, EVIDENCE_KEY)!.items["T-1"]!,
    kind,
  )(id);

test("a run that was sent only for kinds of the list makes nobody an author", () => {
  const run = work(start(), "dev", DEV);
  const both = send(run, QA, ["review", "security-review"]);
  const list = ["review", "security-review"];
  assert.equal(may(both, QA, undefined, list), true);
  assert.equal(may(both, QA, undefined, "review"), false, "one kind of the two is not all");
  assert.equal(may(both, QA, undefined, ["review"]), false);
  assert.equal(may(both, QA, undefined, []), false);
  assert.equal(may(send(run, QA, ["review"]), QA, undefined, list), true);
  assert.equal(may(send(run, QA, ["review", "test-run"]), QA, undefined, list), false);
  assert.equal(may(send(run, QA, []), QA, undefined, list), false);
});

test("a registered role and an actor that made nothing are independent", () => {
  const s = work(deliver(toVerify(work(start(), "dev", DEV)), DEV), "qa", QA);
  assert.equal(may(s, QA), true);
  assert.equal(may(s, DEV), false);
  assert.equal(may(s, who("agent-7", "qa")), false, "the author's actor");
  assert.equal(may(s, who("agent-9", "dev")), false, "the author's role");
});

test("N91: every worker of a run of an author counts, whatever became of the attempt", () => {
  // two attempts in one run: neither has a report
  const s = toVerify(work(start(), "dev", DEV, who("agent-12", "dev")));
  assert.equal(may(s, who("agent-7", "qa")), false);
  assert.equal(may(s, who("agent-12", "qa")), false);
  assert.equal(may(s, QA), true);
  // a helper under another role worked on it too
  const helped = toVerify(work(start(), "dev", DEV, who("agent-9", "ops")));
  assert.equal(may(helped, who("agent-9", "qa")), false, "actor of the helper");
  assert.equal(may(helped, who("agent-10", "ops")), false, "role of the helper");
  assert.equal(may(helped, QA), true);
});

test("N92: a run of an author without a recorded worker makes nobody independent", () => {
  assert.equal(may(toVerify(work(start(), "dev")), QA), false);
  // a record of another role does not say who the author was
  assert.equal(may(toVerify(work(start(), "dev", who("agent-9", "ops"))), QA), false);
  // nor does one from before the run or from after it
  const early = send(start(), DEV);
  assert.equal(may(toVerify(work(early, "dev")), QA), false);
  assert.equal(may(send(toVerify(work(start(), "dev")), DEV), QA), false);
  // two runs, one of them without a record: the first, then the second
  const again = (s: WorkflowState) => move(s, { status: "todo" }, "dev");
  assert.equal(may(toVerify(work(again(work(start(), "dev")), "dev", DEV)), QA), false);
  assert.equal(may(toVerify(work(again(work(start(), "dev", DEV)), "dev")), QA), false);
  assert.equal(may(toVerify(work(again(work(start(), "dev", DEV)), "dev", DEV)), QA), true);
});

test("N92: runs that cannot be placed in the log make nobody independent", () => {
  const s = toVerify(work(start(), "dev", DEV));
  const item = getItem(s, "T-1");
  assert.equal(may(s, QA, item), true);
  assert.equal(may(s, QA, { ...item, transitions: item.transitions.slice(1) }), false);
});

test("a run in the gated stage is no run of an author and needs no record", () => {
  assert.equal(may(work(toVerify(work(start(), "dev", DEV)), "qa"), QA), true);
});

test("the gate of the first stage: the last run is the author's", () => {
  const s = work(start(), "dev", DEV);
  const item = { ...getItem(s, "T-1"), stage: "plan" };
  assert.equal(may(s, QA, item), true);
  assert.equal(may(s, who("agent-7", "qa"), item), false);
});

test("N93: who delivered or integrated the artifact is not independent, by actor or by role", () => {
  const built = toVerify(work(start(), "dev", DEV));
  const s = deliver(work(built, "lead", who("agent-9", "lead")), who("agent-9", "lead"));
  assert.equal(may(s, who("agent-9", "lead")), false);
  assert.equal(may(s, who("agent-9", "qa")), false, "actor");
  assert.equal(may(s, who("agent-10", "lead")), false, "role");
  assert.equal(may(s, QA), true);
  // an earlier delivery since the rework is part of what is reviewed
  const next = deliver(s, DEV, "f".repeat(40));
  assert.equal(may(next, who("agent-9", "qa")), false);
  // another actor who worked under the deliverer's role
  const both = send(s, who("agent-13", "lead"));
  assert.equal(may(both, who("agent-13", "qa")), false);
});

test("P17: an author or a deliverer from before a rework may review after it", () => {
  let s = toVerify(work(start(), "dev", DEV));
  s = editItem(deliver(s, DEV), "T-1", { role: "qa" }, "human", NOW);
  s = rework(work(s, "qa", QA), "qa");
  // the rework sent it back to the build stage; another author does it again
  s = toVerify(work(s, "lead", who("agent-9", "lead")));
  assert.equal(may(s, DEV), false, "the item still stands for what they delivered");
  s = deliver(s, who("agent-9", "lead"), OTHER, OTHER_ARTIFACT);
  assert.equal(may(s, DEV), true);
  assert.equal(may(s, who("agent-9", "qa")), false);
});

test("N98: a role that is not registered in the state is not independent", () => {
  const s = toVerify(work(start(), "dev", DEV));
  assert.equal(may(s, who("agent-66", "qa")), true);
  for (const id of ["ghost", "", "toString", "__proto__"])
    assert.equal(may(s, who("agent-66", id)), false, id);
  const { qa: _qa, ...roles } = s.roles;
  assert.equal(may({ ...s, roles } as WorkflowState, who("agent-66", "qa")), false);
});

test("events of other things between a transition and its record do not matter", () => {
  let s = move(start(), { status: "in_progress" }, "dev");
  s = send(appendEvent(s, "daily", "human", {}, NOW), DEV);
  assert.equal(may(toVerify(s), QA), true);
});

test("P26: who was sent into the author's run for the review alone is no author", () => {
  const s = send(deliver(work(start(), "dev", DEV), DEV), QA, ["review"]);
  // the gate is on the stage of the work itself, or on the next one
  for (const x of [s, toVerify(s)]) {
    assert.equal(may(x, QA), true);
    assert.equal(may(x, DEV), false);
    assert.equal(may(x, who("agent-7", "qa")), false, "the author's actor");
  }
});

test("N113: any other purpose, or none given, makes a worker of the run", () => {
  const run = deliver(work(start(), "dev", DEV), DEV);
  for (const kinds of [undefined, [], ["test-run"], ["review", "test-run"]]) {
    const s = send(run, QA, kinds);
    assert.equal(may(s, QA), false, String(kinds));
    assert.equal(may(toVerify(s), QA), false, String(kinds));
  }
  const sent = send(run, QA, ["review"]);
  // nobody said which kind a review brings
  const entry = readExt<EvidenceBook>(sent, EVIDENCE_KEY)!.items["T-1"]!;
  assert.equal(independentIn(sent, getItem(sent, "T-1"), entry)(QA), false);
  assert.equal(may(sent, QA, getItem(sent, "T-1"), "audit"), false);
  // the role of the run stays an author, whatever it was sent for
  const pair = send(run, who("agent-12", "dev"), ["review"]);
  assert.equal(may(pair, who("agent-12", "qa")), false);
  // sent for the review, and then the one who delivered
  const own = deliver(sent, QA, OTHER, OTHER_ARTIFACT);
  assert.equal(may(own, QA), false);
  assert.equal(may(own, who("agent-9", "qa")), false, "the deliverer's role");
});

test("N116: who delivered the present commit or artifact is known also from before a rework", () => {
  const LEAD = who("agent-9", "lead");
  let s = toVerify(work(start(), "dev", DEV));
  s = deliver(verified(s), LEAD);
  s = toVerify(work(rework(s, "qa"), "dev", DEV));
  // another one integrates what the lead delivered; then the bytes or the commit alone are the same
  for (const [commit, digest] of [
    [COMMIT, ARTIFACT],
    [OTHER, ARTIFACT],
    [COMMIT, OTHER_ARTIFACT],
  ]) {
    const merged = deliver(s, who("merge-bot", "ops"), commit, digest, "integrated");
    assert.equal(may(merged, LEAD), false);
    assert.equal(may(merged, who("agent-9", "qa")), false, "actor");
    assert.equal(may(merged, QA), true);
  }
  const other = deliver(s, who("merge-bot", "ops"), OTHER, OTHER_ARTIFACT, "integrated");
  assert.equal(may(other, LEAD), true);
});

/** The state as an older release wrote it: the event of the n-th transition does not say so. */
const lacking = (s: WorkflowState, n: number): WorkflowState => {
  let seen = 0;
  const events = s.events.map((e) =>
    e.type === "item.transition" && seen++ === n ? { ...e, type: "old.note" } : e,
  );
  return { ...s, events };
};
/** Reworked in the verify stage: the first round, then a second one with other workers. */
const twoRounds = () => {
  let s = rework(verified(toVerify(work(start(), "dev", DEV))), "qa");
  s = toVerify(work(s, "lead", who("agent-9", "lead")));
  return s;
};

test("P29: a rework leads out of an older state whose log lacks a transition", () => {
  const s = twoRounds();
  for (const n of [0, 1]) {
    const old = lacking(s, n);
    assert.equal(may(old, QA), true, `transition ${n}`);
    assert.equal(may(old, who("agent-9", "qa")), false);
    assert.equal(may(old, who("agent-10", "lead")), false);
    assert.equal(may(old, DEV), true);
  }
  // before the rework there is no way out
  assert.equal(may(lacking(toVerify(work(start(), "dev", DEV)), 0), QA), false);
});

test("N122: a run since the rework, or one that was not sent back, must be in the log", () => {
  const s = twoRounds();
  const all = getItem(s, "T-1").transitions.length;
  const before = s.events
    .slice(
      0,
      s.events.findIndex((e) => e.type === "item.rework"),
    )
    .filter((e) => e.type === "item.transition").length;
  assert.ok(before > 2 && all > before + 1);
  // the last one before the rework marks the place, so it must be there too
  for (let n = before - 1; n < all; n++) assert.equal(may(lacking(s, n), QA), false, `${n}`);
  // the rework sent the item to verify only: the work in build still counts and has no place
  const kept = work(toVerify(work(start(), "dev", DEV)), "qa", QA);
  const again = appendEvent(kept, "item.rework", "qa", { id: "T-1" }, NOW);
  const back = work(move(again, { status: "todo" }, "qa"), "qa", QA);
  assert.equal(may(back, who("agent-8", "lead")), true);
  assert.equal(may(lacking(back, 0), who("agent-8", "lead")), false);
});

test("N122: an event that is not that of its transition has no place for it", () => {
  const old = lacking(twoRounds(), 0);
  assert.equal(may(old, QA), true);
  const last = old.events.reduce((k, e, i) => (e.type === "item.transition" ? i : k), -1);
  const e = old.events[last]!;
  const { from, to } = e.payload as { from: object; to: object };
  for (const other of [
    { by: "ops" },
    { at: "2026-12-18T00:21:00.000Z" },
    { payload: { id: "T-1", from, to: { ...to, status: "blocked" } } },
    { payload: { id: "T-1", from: { ...from, stage: "plan" }, to } },
  ]) {
    const events = old.events.map((x, i) => (i === last ? { ...e, ...other } : x));
    assert.equal(may({ ...old, events }, QA), false, JSON.stringify(other));
  }
});

test("P29: a blocker event that holds its transition has a place", () => {
  let s = lacking(twoRounds(), 0);
  s = work(s, "qa", QA);
  s = clearBlocker(raiseBlocker(s, "T-1", "r", "human", "x", NOW), "T-1", "T-1-b1", "human", NOW);
  assert.ok(s.events.some((e) => e.type === "blocker.raised"));
  assert.equal(may(s, who("agent-9", "qa")), false);
  assert.equal(may(s, QA), true);
});

test("N113: a run of the author's role is a worker even when it was sent for the review alone", () => {
  // otherwise the run has nobody on record, and nobody could review
  const s = toVerify(send(move(start(), { status: "in_progress" }, "dev"), DEV, ["review"]));
  assert.equal(may(s, QA), true);
  assert.equal(may(s, who("agent-7", "qa")), false);
});

test("N116: a deliverer since the last rework counts also after another subject", () => {
  let s = deliver(
    toVerify(work(start(), "dev", DEV)),
    who("agent-9", "lead"),
    OTHER,
    OTHER_ARTIFACT,
  );
  s = deliver(s, DEV);
  assert.equal(may(s, who("agent-9", "lead")), false);
  assert.equal(may(s, QA), true);
});

test("N122: a log with too few or too many events has no place for the runs", () => {
  const s = twoRounds();
  const cut = s.events.findIndex((e) => e.type === "item.rework");
  const none = s.events.map((e, i) =>
    i < cut && e.type === "item.transition" ? { ...e, type: "old.note" } : e,
  );
  assert.equal(may({ ...s, events: none }, QA), false);
  // the item lost the transitions from before the rework
  const item = getItem(s, "T-1");
  const after = s.events.slice(cut).filter((e) => e.type === "item.transition").length;
  assert.equal(may(s, QA, { ...item, transitions: item.transitions.slice(-after) }), false);
});

test("N122: a run that still counts is not read from the place of another one", () => {
  const LEAD = who("agent-9", "lead");
  const count = (x: WorkflowState) => getItem(x, "T-1").transitions.length;
  // a record from before the first run, so that each run finds some record two places too early
  let s = move(start(), { stage: "verify", status: "todo" }, "x");
  s = move(send(s, DEV), { stage: "build", status: "todo" }, "x");
  s = work(move(work(s, "dev", DEV), { status: "todo" }, "dev"), "dev", DEV, LEAD);
  const lost = count(s);
  s = verified(toVerify(s));
  s = work(move(s, { status: "todo" }, "x"), "qa", QA);
  s = move(appendEvent(s, "item.rework", "qa", { id: "T-1" }, NOW), { status: "todo" }, "qa");
  s = work(s, "qa", QA);
  assert.equal(may(s, LEAD), false);
  assert.equal(may(s, QA), true);
  // the two transitions after the second run are not in the log
  assert.equal(may(lacking(lacking(s, lost), lost), LEAD), false);
  assert.equal(may(lacking(lacking(s, lost), lost), QA), false);
});

test("N126: the roles of authors, helpers and deliverers do not lower the risk", () => {
  const run = work(start(), "dev", DEV, who("agent-9", "ops"));
  const s = deliver(toVerify(run), who("agent-10", "lead"));
  assert.deepEqual(
    ["dev", "ops", "lead", "qa", "human"].map((id) => lowers(s, id)),
    [false, false, false, true, true],
  );
  const sent = send(work(start(), "dev", DEV), QA, ["review"]);
  assert.equal(lowers(sent, "qa"), true);
  assert.equal(lowers(sent, "qa", "audit"), false);
});

test("N127: when the runs of the authors are not known, whoever was at work or sent lowers nothing", () => {
  // the run of dev has no record of its worker
  const run = send(move(start(), { status: "in_progress" }, "dev"), QA, ["review"]);
  const s = deliver(toVerify(run), who("agent-10", "lead"));
  assert.equal(may(s, who("agent-11", "ops")), false, "nobody may review");
  assert.deepEqual(
    ["dev", "qa", "lead", "ops", "human"].map((id) => lowers(s, id)),
    [false, false, false, true, true],
  );
});

test("N132: a role that the actor of a maker had on this item does not lower the risk", () => {
  const built = deliver(toVerify(work(start(), "dev", DEV)), who("agent-10", "lead"));
  assert.equal(lowers(built, "qa"), true);
  // the author, the deliverer, and another actor who was sent under the role of the author
  const second = send(built, who("agent-12", "dev"));
  for (const actor of [DEV.actor, "agent-10", "agent-12"]) {
    const s = send(second, who(actor, "qa"), ["review"]);
    assert.equal(lowers(s, "qa"), false, actor);
    // also when an independent actor has the role as well, for an assessment names no actor
    assert.equal(lowers(send(s, QA), "qa"), false, actor);
    assert.equal(lowers(s, "ops"), true, "another role leads out");
    assert.equal(lowers(s, "human"), true, "or a person");
  }
  assert.equal(lowers(send(second, QA), "qa"), true);
  // before the work too
  const early = send(start(), who(DEV.actor, "ops"));
  assert.equal(lowers(toVerify(work(early, "dev", DEV)), "ops"), false);
});
