// FX-2: an id and an actor are texts wherever a function of the core takes one. As an object key the
// list `["A"]` is the text `"A"`, so it found the item and then missed every comparison with it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { correctAccounting } from "../src/core/accounting.ts";
import { next } from "../src/core/brief.ts";
import { complete } from "../src/core/complete.ts";
import { WorkflowError } from "../src/core/errors.ts";
import { clearBlocker, raiseBlocker } from "../src/core/items/blockers.ts";
import { addEvidence } from "../src/core/items/evidence.ts";
import { moveItem } from "../src/core/items/move.ts";
import { addItem, editItem, getItem } from "../src/core/items/record.ts";
import { init } from "../src/core/methodology.ts";
import type { Handoff, WorkflowState } from "../src/core/types.ts";
import { scrum } from "../src/methodologies/scrum/index.ts";

const NOW = "2026-12-29T10:00:00.000Z";
const PO = "product-owner";
const m = scrum();
const proof = [{ kind: "test-output", ref: "ci" }];

/** A sprint with the item A in progress. */
function running(): WorkflowState {
  const definitionOfDone = [{ kind: "evidence", evidenceKind: "test-output" }];
  const config = { productGoal: "p", sprintBudget: { tokens: 900000 }, definitionOfDone };
  let s = init({ methodology: m, config, now: NOW }).state;
  s = addItem(s, { id: "A", title: "A", weight: 1, acceptance: ["ok"] }, PO, NOW);
  s = m.ceremonies["plan"]!(s, { by: "scrum-master", now: NOW, goal: "g", items: ["A"] }).state;
  return next(s, m, { now: NOW }).state;
}
function finish(state: WorkflowState, more: Partial<Handoff> = {}): WorkflowState {
  const role = getItem(state, "A").role!;
  const handoff = { item: "A", role, produced: [], notes: "n", do_not: [], open_questions: [] };
  const usage = { model: "m", tokensIn: 1, tokensOut: 1, durationMs: 1 };
  const line = { item: "A", role, ...usage, startedAt: NOW, endedAt: NOW };
  return complete(state, m, { ...handoff, ...more }, line, NOW).state;
}
const again = (s: WorkflowState) => next(s, m, { now: NOW }).state;
const unknown = (e: unknown) => e instanceof WorkflowError && e.code === "unknown-item";
const noText = (e: unknown) =>
  e instanceof WorkflowError && e.code === "invalid-input" && /by must be a text/.test(e.message);

const LISTS = [["A"], [["A"]], new String("A")] as unknown as string[];

test("a function that takes an id refuses a list", () => {
  const s = running();
  const blocked = raiseBlocker(s, "A", "r", PO, PO, NOW);
  const b = getItem(blocked, "A").blockers[0]!.id;
  const once = finish(s, { verdict: "partial" });
  for (const id of LISTS) {
    const calls: Record<string, () => unknown> = {
      getItem: () => getItem(s, id),
      editItem: () => editItem(s, id, { title: "z" }, PO, NOW),
      moveItem: () => moveItem(s, id, { status: "dropped" }, PO, NOW),
      addEvidence: () => addEvidence(s, id, { ...proof[0]!, by: PO }, NOW),
      raiseBlocker: () => raiseBlocker(s, id, "r", PO, PO, NOW),
      clearBlocker: () => clearBlocker(blocked, id, b, PO, NOW),
      complete: () => finish(s, { item: id }),
      correctAccounting: () => correctAccounting(once, id, { tokensIn: 5 }, PO, NOW),
      "next items": () => next(once, m, { now: NOW, items: [id] }),
    };
    for (const [name, call] of Object.entries(calls)) assert.throws(call, unknown, name);
  }
  assert.throws(() => getItem(s, ["A"] as unknown as string), /item \["A"\] does not exist/);
  assert.throws(() => getItem(s, "Z"), /item "Z" does not exist/);
});

test("an actor that is a list is refused where the event is written", () => {
  const s = running();
  const blocked = raiseBlocker(s, "A", "r", PO, PO, NOW);
  const b = getItem(blocked, "A").blockers[0]!.id;
  const once = finish(s, { verdict: "partial" });
  for (const by of [[PO], ["human"], 7, null] as unknown as string[]) {
    const calls: Record<string, () => unknown> = {
      addItem: () => addItem(s, { id: "Z", title: "z" }, by, NOW),
      editItem: () => editItem(s, "A", { title: "z" }, by, NOW),
      moveItem: () => moveItem(s, "A", { status: "dropped" }, by, NOW),
      addEvidence: () => addEvidence(s, "A", { ...proof[0]!, by }, NOW),
      raiseBlocker: () => raiseBlocker(s, "A", "r", PO, by, NOW),
      clearBlocker: () => clearBlocker(blocked, "A", b, by, NOW),
      correctAccounting: () => correctAccounting(once, "A", { tokensIn: 5 }, by, NOW),
    };
    for (const [name, call] of Object.entries(calls)) assert.throws(call, noText, name);
  }
});

// the rework was stored under the list, so the evidence from before it still counted
test("work that was sent back needs new evidence, and a list cannot hide the rework", () => {
  const reviewed = again(finish(running(), { produced: proof }));
  const sent = { verdict: "rework", notes: "wrong" } as const;
  assert.throws(() => finish(reviewed, { ...sent, item: ["A"] as unknown as string }), unknown);
  const redone = again(finish(again(finish(reviewed, sent))));
  assert.throws(() => finish(redone), /cannot leave "review"/);
  assert.equal(getItem(finish(redone, { produced: proof }), "A").status, "done");
});

test("the run and the verdict of a handoff are compared by type", () => {
  const s = running();
  const wrong = (e: unknown) => e instanceof WorkflowError && e.code === "handoff-invalid";
  assert.throws(() => finish(s, { run: ["1"] as unknown as number }), wrong);
  assert.throws(() => finish(s, { run: "1" as unknown as number }), wrong);
  assert.throws(() => finish(s, { verdict: ["done"] as unknown as "done" }), wrong);
  assert.throws(() => finish(s, { role: ["developer"] as unknown as string }), wrong);
  const follow_ups = [{ id: ["F"] as unknown as string, title: "f" }];
  assert.throws(() => finish(s, { follow_ups }), wrong);
  assert.equal(getItem(finish(s, { run: 1 }), "A").stage, "review");
});
