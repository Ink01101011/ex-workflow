import { test } from "node:test";
import assert from "node:assert/strict";
import { WorkflowError } from "../core/errors.ts";
import { moveItem } from "../core/items/move.ts";
import { addItem, editItem, getItem } from "../core/items/record.ts";
import { appendEvent, createState } from "../core/state.ts";
import type { ItemStatus, NewItem, Stage, WorkflowState } from "../core/types.ts";
import {
  gateSettings,
  trustedOptions,
  type TrustedEvidenceOptions,
} from "./trusted-evidence-options.ts";
import { untrustedPasses } from "./untrusted-passes.ts";

// The logs are written by hand here: only the reader is under test. The flows through the policy
// and the real ceremonies are in trusted-evidence.test.ts and test/adlc-authorization.e2e.test.ts.
const NOW = "2026-12-18T00:20:00.000Z";
const OPTIONS: TrustedEvidenceOptions = {
  gates: ["release", "deploy"],
  checks: [{ kind: "test-run", harness: [`sha256:${"d".repeat(64)}`] }],
  review: { kind: "review" },
  trustedHosts: ["host-1"],
};
const stage = (id: string, gate?: string): Stage => ({
  id,
  name: id,
  entryPolicy: [],
  exitPolicy: [],
  ...(gate ? { gate: { id: gate, requires: [], evidence: [], onFail: { action: "block" } } } : {}),
});
const start = (item: Partial<NewItem> = {}): WorkflowState =>
  addItem(
    createState({
      methodology: "kanban",
      config: {},
      stages: [
        stage("queue"),
        stage("build", "release"),
        stage("review"),
        stage("qa"),
        stage("ship", "deploy"),
        stage("done"),
      ],
      roles: [],
      now: NOW,
    }),
    { id: "T-1", title: "x", ...item },
    "human",
    NOW,
  );
const move = (s: WorkflowState, to: string, status: ItemStatus = "todo") =>
  moveItem(s, "T-1", { stage: to, status }, "human", NOW);
const event = (s: WorkflowState, type: string, payload: unknown) =>
  appendEvent(s, type, "x", payload, NOW);
const confirm = (s: WorkflowState, gate = "release", item = "T-1") => {
  const settings = gateSettings(trustedOptions(OPTIONS, "test"), gate);
  return event(s, "gate.trusted", { item, gate, settings });
};
const found = (s: WorkflowState, since?: number) =>
  untrustedPasses(s, OPTIONS, since).map((x) => `${x.item} ${x.gate}`);
const RELEASE = ["T-1 release"];
/** T-1 passed `release` trusted and is in review. */
const passed = () => confirm(move(move(start(), "build"), "review"));

test("a trusted pass confirms the move just before it, and that gate and item only", () => {
  const s = move(move(start(), "build"), "review");
  assert.deepEqual(found(s), RELEASE);
  assert.deepEqual(found(confirm(s)), []);
  assert.deepEqual(found(confirm(s, "deploy")), RELEASE);
  assert.deepEqual(found(confirm(s, "release", "T-2")), RELEASE);
  assert.deepEqual(found(confirm(move(s, "qa"))), RELEASE);
  assert.deepEqual(found(event(s, "gate.trusted", { item: "T-1", gate: "release" })), RELEASE);
});

test("P22: a move back to a stage that was reached through a trusted pass is no pass", () => {
  const back = move(passed(), "queue");
  assert.deepEqual(found(move(back, "review")), []);
  assert.deepEqual(found(move(back, "review", "review")), []);
  assert.deepEqual(found(move(back, "build")), []);
  // twice, and with the pass before `since`
  const again = move(move(move(back, "review"), "queue"), "review");
  assert.deepEqual(found(again), []);
  assert.deepEqual(found(again, passed().events.length), []);
  // it went on without a gate, came back and goes there again
  assert.deepEqual(found(move(move(move(passed(), "qa"), "queue"), "qa")), []);
});

test("a move back is still listed when it goes further, or ends the item", () => {
  const back = move(passed(), "queue");
  assert.deepEqual(found(move(back, "qa")), RELEASE);
  assert.deepEqual(found(move(back, "review", "done")), RELEASE);
  assert.deepEqual(found(move(back, "done", "done")), ["T-1 release", "T-1 deploy"]);
  // the pass that was listed reached nothing either
  assert.deepEqual(found(move(move(move(back, "qa"), "queue"), "qa")), [...RELEASE, ...RELEASE]);
  // the first pass was not trusted, so it reached nothing
  const loose = move(move(move(move(start(), "build"), "review"), "queue"), "review");
  assert.deepEqual(found(loose), [...RELEASE, ...RELEASE]);
  // the stage it reached does not exist any more
  const s = move(back, "review");
  const gone = s.stages.map((x) => (x.id === "review" ? { ...x, id: "check" } : x));
  assert.deepEqual(found({ ...s, stages: gone }), ["T-1 ?"]);
});

test("N108: rework, a failed gate, a new subject or work in front of the gate end what was reached", () => {
  const cases: [string, object][] = [
    ["item.rework", { id: "T-1" }],
    ["gate.failed", { item: "T-1", gate: "deploy" }],
    ["evidence.subject", { item: "T-1" }],
  ];
  for (const [type, payload] of cases) {
    assert.deepEqual(found(move(move(event(passed(), type, payload), "queue"), "review")), RELEASE);
    assert.deepEqual(found(move(event(move(passed(), "queue"), type, payload), "review")), RELEASE);
    const other = event(passed(), type, { id: "T-2", item: "T-2" });
    assert.deepEqual(found(move(move(other, "queue"), "review")), [], type);
  }
  // somebody works on it again before the gate
  const worked = move(move(move(passed(), "queue"), "build"), "build", "in_progress");
  assert.deepEqual(found(move(worked, "review")), RELEASE);
  // work behind the gate changes nothing
  const behind = move(passed(), "review", "in_progress");
  assert.deepEqual(found(move(move(behind, "queue"), "review")), []);
});

test("an approval without its confirmation is listed also after a move back", () => {
  const s = event(move(move(passed(), "queue"), "review"), "gate.passed", {
    item: "T-1",
    gate: "release",
  });
  assert.deepEqual(found(s), RELEASE);
  assert.deepEqual(found(confirm(s)), []);
  assert.deepEqual(found(event(passed(), "gate.passed", { item: "T-1", gate: "other" })), []);
});

test("N109: an item that is added behind a guarded gate", () => {
  assert.deepEqual(found(start()), []);
  assert.deepEqual(found(start({ stage: "build" })), []);
  assert.deepEqual(found(start({ stage: "review" })), RELEASE);
  assert.deepEqual(found(start({ stage: "done" })), ["T-1 release", "T-1 deploy"]);
  assert.deepEqual(found(start({ stage: "review", type: "change-request" })), RELEASE);
  // P24: a question is answered, not delivered; one that was a task before is not believed
  assert.deepEqual(found(start({ stage: "review", type: "question" })), []);
  const made = editItem(start({ stage: "review" }), "T-1", { type: "question" }, "x", NOW);
  assert.deepEqual(found(made), RELEASE);
  const gone = start().stages.filter((x) => x.id !== "queue");
  assert.deepEqual(found({ ...start(), stages: gone }), ["T-1 ?"]);
});

test("N110: a change request jumps over a gate only with an approved decision", () => {
  const cr = start({ type: "change-request" });
  const jumped = move(cr, "done", "done");
  const decided = (s: WorkflowState, over = {}) =>
    event(s, "change.decided", { change: "T-1", decision: "approve", ...over });
  const both = ["T-1 release", "T-1 deploy"];
  assert.deepEqual(found(jumped), both);
  assert.deepEqual(found(decided(jumped)), []);
  assert.deepEqual(found(decided(jumped, { decision: "reject" })), both);
  assert.deepEqual(found(decided(jumped, { change: "T-2" })), both);
  assert.deepEqual(found(move(decided(cr), "done", "done")), both);
  assert.deepEqual(
    found(event(jumped, "change.recommended", { change: "T-1", decision: "approve" })),
    both,
  );
  // it leaves the guarded stage itself, or it was something else before
  assert.deepEqual(found(decided(move(move(cr, "build"), "done", "done"))), RELEASE);
  const made = editItem(start(), "T-1", { type: "change-request" }, "x", NOW);
  assert.deepEqual(found(decided(move(made, "done", "done"))), both);
});

test("N111: an edit that sets the stage or the status", () => {
  const edit = (patch: object) => editItem(start(), "T-1", patch, "x", NOW);
  assert.equal(getItem(edit({ stage: "ship" }), "T-1").stage, "ship");
  for (const patch of [{ stage: "ship" }, { status: "done" }, { title: "y", stage: "ship" }])
    assert.deepEqual(found(edit(patch)), ["T-1 ?"]);
  assert.deepEqual(found(edit({ title: "y", priority: 1 })), []);
  assert.deepEqual(found(event(start(), "item.edited", { id: "T-1" })), ["T-1 ?"]);
  assert.deepEqual(found(event(start(), "item.edited", null)), ["? ?"]);
});

test("since: a pass up to it is not listed, but what it reached is known", () => {
  const s = move(start({ stage: "review" }), "qa");
  assert.deepEqual(found(s), RELEASE);
  assert.deepEqual(found(s, 2), []);
  for (const since of [-1, 0.5, Number.NaN])
    assert.throws(
      () => found(s, since),
      (e) => e instanceof WorkflowError && e.code === "invalid-input",
    );
});

test("N115: an edit of what the item asks for ends what was reached, also an edit of the type", () => {
  const edit = (s: WorkflowState, patch: object) => editItem(s, "T-1", patch, "x", NOW);
  for (const patch of [{ acceptance: ["B"] }, { title: "y" }, { type: "question" }]) {
    let s = edit(move(passed(), "queue"), patch);
    if ("type" in patch) s = edit(s, { type: "task" });
    assert.deepEqual(found(move(s, "review")), RELEASE, JSON.stringify(patch));
  }
  const unread = event(move(passed(), "queue"), "item.edited", { id: "T-1" });
  assert.deepEqual(found(move(unread, "review")), ["T-1 ?", ...RELEASE]);
});

test("P28: an edit that changes nothing for evidence, or a config or repository change, ends nothing", () => {
  const back = move(passed(), "queue");
  for (const s of [
    editItem(back, "T-1", { priority: 2 }, "x", NOW),
    event(back, "item.edited", { id: "T-1", changed: ["role"] }),
    event(back, "item.edited", { id: "T-2", changed: ["title"] }),
    event(back, "config.changed", {}),
    event(back, "repo.changed", { revision: "c", paths: ["a"] }),
  ])
    assert.deepEqual(found(move(s, "review")), []);
});
