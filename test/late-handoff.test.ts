import { test } from "node:test";
import assert from "node:assert/strict";
import { next } from "../src/core/brief.ts";
import { complete } from "../src/core/complete.ts";
import { WorkflowError } from "../src/core/errors.ts";
import { clearBlocker, raiseBlocker } from "../src/core/items/blockers.ts";
import { addItem, editItem } from "../src/core/items/record.ts";
import { moveItem } from "../src/core/items/move.ts";
import { runOf } from "../src/core/items/requeue.ts";
import { releaseItem } from "../src/core/items/release.ts";
import { init } from "../src/core/methodology.ts";
import type { Handoff } from "../src/core/types.ts";
import { call, openJob, start } from "../src/methodologies/drive/fixtures.ts";
import type { DriveWorkflow } from "../src/methodologies/drive/hooks.ts";
import { drive } from "../src/methodologies/drive/index.ts";
import type { DriveAccounting, RunFacts } from "../src/methodologies/drive/usage-runs.ts";
import { kanban } from "../src/methodologies/kanban/index.ts";
import { assertValid, handoffSchema } from "../src/schema/index.ts";

const at = (n: number) => new Date(Date.UTC(2026, 11, 26) + n * 1000).toISOString();
const refused = (code: string, about: RegExp) => (e: unknown) =>
  e instanceof WorkflowError && e.code === code && about.test(e.message);
const handoff = (role: string, run?: unknown): Handoff => ({
  item: "A",
  role,
  produced: [{ kind: "test-output", ref: "r" }],
  notes: "n",
  do_not: [],
  open_questions: [],
  ...(run !== undefined && { run: run as number }),
});
const line = (role: string, run?: RunFacts): DriveAccounting => ({
  item: "A",
  role,
  model: "m",
  tokensIn: 1,
  tokensOut: 0,
  durationMs: 1,
  startedAt: at(0),
  endedAt: at(1),
  ...(run && { run }),
});

test("the brief numbers the run, and a handoff of an earlier run is refused", () => {
  const m = kanban();
  let s = init({ methodology: m, config: {}, now: at(0) }).state;
  s = addItem(s, { id: "A", title: "a", acceptance: ["x"] }, "human", at(0));
  s = m.ceremonies["replenishment"]!(s, { by: "human", now: at(0), items: ["A"] }).state;
  const first = next(s, m, { now: at(1) });
  assert.equal(first.briefs[0]!.run, 1);
  const role = first.briefs[0]!.role.id;
  s = releaseItem(first.state, m, { item: "A", by: "human", reason: "gone" }, at(2)).state;
  const second = next(s, m, { now: at(3) });
  assert.equal(second.briefs[0]!.run, 2);
  const end = (run?: unknown) =>
    complete(second.state, m, handoff(role, run), line(role), at(4)).state.items.A!.status;
  for (const run of [1, 3, 0, "2", null])
    assert.throws(() => end(run), refused("handoff-invalid", /run 2 of "A" is going on/));
  assert.notEqual(end(2), "in_progress");
  // without the number nothing can tell, as in 1.5.0
  assert.notEqual(end(), "in_progress");
});

test("the handoff schema takes the run", () => {
  assertValid(handoffSchema, handoff("dev", 2), "handoff");
  assertValid(handoffSchema, handoff("dev"), "handoff");
  assert.throws(() => assertValid(handoffSchema, handoff("dev", "2"), "handoff"));
});

const assign = (s: DriveWorkflow, n: number, agent_id: string) =>
  call(s, drive(), "assign", { now: at(n), item: "A", agent_id });

/** A unit whose agent `old` was released, started again. */
function restarted(): DriveWorkflow {
  let s = openJob([{ item: { id: "A", title: "a" } }], { now: at(0) });
  s = next(s, drive(), { now: at(1) }).state;
  s = assign(s, 1, "old");
  s = call(s, drive(), "release", { now: at(2), item: "A", reason: "gone" });
  return next(s, drive(), { now: at(3) }).state;
}
const end = (s: DriveWorkflow, agent_id: string, run?: number) =>
  complete(s, drive(), handoff("implementer", run), line("implementer", { agent_id }), at(9));

test("drive: a released agent does not finish a run that names the next one", () => {
  const s = assign(restarted(), 3, "new");
  assert.throws(
    () => end(s, "old"),
    refused("rule-violation", /agent "old" was released from "A"/),
  );
  assert.equal(end(s, "new").state.items.A!.status, "done");
  // an agent nobody released may step in, as in 1.5.0
  assert.equal(end(s, "third").state.items.A!.status, "done");
});

test("drive: the number of the run tells a late handoff when no agent is named", () => {
  const s = restarted();
  assert.throws(() => end(s, "old", 1), refused("handoff-invalid", /run 2 of "A"/));
  assert.equal(end(s, "old", 2).state.items.A!.status, "done");
  // as in 1.5.0: a released agent may be resumed without a word
  assert.equal(end(s, "old").state.items.A!.status, "done");
});

test("drive: a released agent that was started again may finish", () => {
  assert.equal(end(assign(restarted(), 3, "old"), "old").state.items.A!.status, "done");
  assert.equal(end(assign(restarted(), 3, "new"), "old", 2).state.items.A!.status, "done");
});

test("drive: late usage of the released run does not hide who was released", () => {
  const s = call(assign(restarted(), 3, "new"), drive(), "usage", {
    now: at(4),
    run: "A#1",
    model: "m",
    tokensIn: 5,
    tokensOut: 0,
  });
  assert.throws(() => end(s, "old"), refused("rule-violation", /was released/));
});

test("drive: an agent that was only blocked goes on", () => {
  let s = openJob([{ item: { id: "A", title: "a" } }], { now: at(0) });
  s = assign(start(s).state, 1, "old");
  s = raiseBlocker(s, "A", "no network", "human", "human", at(2));
  s = clearBlocker(s, "A", s.items.A!.blockers[0]!.id, "human", at(2), "back");
  s = next(s, drive(), { now: at(3) }).state;
  assert.equal(end(s, "old").state.items.A!.status, "done");
  // the blocker ended its run: once another agent has the unit, it is late
  assert.throws(() => end(assign(s, 3, "new"), "old"), refused("rule-violation", /was released/));
});

test("drive: an agent whose run ended with a handoff was not released", () => {
  let s = openJob([{ item: { id: "A", title: "a" } }], { now: at(0) });
  s = assign(start(s).state, 1, "old");
  const partial: Handoff = { ...handoff("implementer"), verdict: "partial" };
  s = complete(s, drive(), partial, line("implementer", { agent_id: "old" }), at(1)).state;
  s = editItem(s, "A", { title: "b" }, "human", at(1));
  s = assign(next(s, drive(), { now: at(3) }).state, 3, "new");
  assert.equal(end(s, "old").state.items.A!.status, "done");
});

test("a move between stages during a run starts no other run", () => {
  const m = kanban();
  let s = init({ methodology: m, config: {}, now: at(0) }).state;
  s = addItem(s, { id: "A", title: "a", acceptance: ["x"] }, "human", at(0));
  s = m.ceremonies["replenishment"]!(s, { by: "human", now: at(0), items: ["A"] }).state;
  s = next(s, m, { now: at(1) }).state;
  const { stage } = s.items.A!;
  const later = s.stages.at(-1)!;
  assert.notEqual(later.id, stage);
  s = moveItem(s, "A", { stage: later.id, status: "in_progress" }, "human", at(2));
  assert.equal(runOf(s.items.A!), 1);
});
