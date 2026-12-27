import { test } from "node:test";
import assert from "node:assert/strict";
import { ARTIFACT, COMMIT } from "../common/adlc/fixtures.ts";
import type { Checked } from "../common/adlc/types.ts";
import type { EvidenceBook, WorkerActor } from "../common/adlc/evidence-book.ts";
import { deepFreeze } from "../common/deep-freeze.ts";
import { complete } from "../core/complete.ts";
import { moveItem } from "../core/items/move.ts";
import { addItem, editItem, getItem } from "../core/items/record.ts";
import { appendEvent, createState } from "../core/state.ts";
import type { Role, Stage, WorkflowState } from "../core/types.ts";
import { kanban } from "../methodologies/kanban/index.ts";
import { independentIn } from "./evidence-independence.ts";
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
const send = (s: WorkflowState, worker: WorkerActor) => {
  const attempt = { runId: "r", dispatchId: "d", itemId: "T-1", attemptId: `a-${++attempts}` };
  return value(recordDispatch(s, { attempt, worker }, NOW));
};
/** One run of the item in its stage, with a dispatch record for each of `workers`. */
const work = (s: WorkflowState, by: string, ...workers: WorkerActor[]) =>
  workers.reduce(send, move(s, { status: "in_progress" }, by));
const toVerify = (s: WorkflowState) => move(s, { stage: "verify", status: "todo" }, "dev");
const deliver = (s: WorkflowState, by: WorkerActor, commit = COMMIT) => {
  const fact = { item: "T-1", commit, artifactDigest: ARTIFACT, stage: "delivered" as const };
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
const may = (s: WorkflowState, reviewer: WorkerActor, item = getItem(s, "T-1")) => {
  const entry = readExt<EvidenceBook>(s, EVIDENCE_KEY)?.items["T-1"];
  return independentIn(
    deepFreeze(s),
    item,
    entry ?? { subjects: [], dispatches: [], reports: [] },
  )(reviewer);
};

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
  s = deliver(s, who("agent-9", "lead"), "f".repeat(40));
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
