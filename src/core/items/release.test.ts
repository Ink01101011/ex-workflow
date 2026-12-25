import { test } from "node:test";
import assert from "node:assert/strict";
import { authorsOf } from "../authors.ts";
import { next } from "../brief.ts";
import { estimateTokens } from "../budget.ts";
import { complete } from "../complete.ts";
import { raisePending } from "../gates.ts";
import { preview } from "../preview.ts";
import type { Methodology, WorkflowState } from "../types.ts";
import { addItem, getItem, patchItem } from "./record.ts";
import { releaseItem } from "./release.ts";
import { T0, acc, code, flow, handoff, started, waiting } from "./run.fixtures.ts";

const T1 = "2026-10-19T01:00:00.000Z";
const input = { item: "A", by: "host", reason: "agent died" };
const go = (s: WorkflowState) => next(s, flow, { now: T0 });

test("releaseItem returns the item, records the run with unknown usage, and it starts again", () => {
  const { state: s, warnings } = releaseItem(started(), flow, input, T1);
  assert.deepEqual(warnings, []);
  const a = getItem(s, "A");
  assert.deepEqual([a.stage, a.status, a.role], ["todo", "todo", "dev"]);
  const ev = s.events.at(-1)!;
  assert.deepEqual([ev.type, ev.by, ev.at], ["item.released", "host", T1]);
  assert.deepEqual(ev.payload, {
    id: "A",
    role: "dev",
    reason: "agent died",
    stage: "todo",
    startedAt: T0,
    usage: "unknown",
  });
  // no accounting line and no invented figure; the run cost one turn
  assert.deepEqual(s.accounting, []);
  assert.deepEqual(s.iterations[0]!.spent, { tokens: 0, turns: 1, wallclockMs: 0 });
  assert.equal(estimateTokens(s, 1, 7), 7);

  const again = go(s);
  assert.deepEqual(
    again.briefs.map((b) => b.item.id),
    ["A"],
  );
  const runs = getItem(again.state, "A").transitions.filter((t) => t.to.status === "in_progress");
  assert.equal(runs.length, 2);
  assert.equal(again.state.events.filter((e) => e.type === "item.released").length, 1);
  assert.equal(
    getItem(complete(again.state, flow, handoff(), acc(), T1).state, "A").status,
    "review",
  );
});

test("a released run uses up the turns budget, so a dying agent is not restarted without end", () => {
  let s = started();
  for (let i = 0; i < 4; i++) s = go(releaseItem(s, flow, input, T1).state).state;
  s = releaseItem(s, flow, input, T1).state;
  const end = go(s);
  assert.deepEqual([end.briefs.length, end.reason], [0, "budget-exhausted"]);
});

test("releaseItem refuses an item that is not in progress, a second release, and an empty reason", () => {
  const refused = (s: WorkflowState, want: string, over = {}) => {
    const before = structuredClone(s);
    assert.throws(
      () => releaseItem(s, flow, { ...input, ...over }, T1),
      (e) => code(e) === want,
    );
    assert.deepEqual(s, before);
  };
  refused(waiting(), "invalid-transition");
  refused(releaseItem(started(), flow, input, T1).state, "invalid-transition");
  refused(
    raisePending(started(), { kind: "gate", item: "A", gate: "g", question: "?" }, T0),
    "invalid-transition",
  );
  refused(started(), "unknown-item", { item: "Z" });
  refused(started(), "invalid-input", { reason: " " });
});

test("a release from the review stage waits for review; the released reviewer did not author the work", () => {
  let s = go(complete(started(), flow, handoff(), acc(), T0).state).state;
  s = releaseItem(s, flow, input, T1).state;
  const a = getItem(s, "A");
  assert.deepEqual([a.stage, a.status, a.role], ["review", "review", "qa"]);
  assert.deepEqual(authorsOf(s, a), ["dev"]);
  assert.equal((s.events.at(-1)!.payload as { role: string }).role, "qa");
});

test("a release with an open question of the item waits for the answer; another item is untouched", () => {
  let s = addItem(started(), { id: "A-q1", title: "?", type: "question", role: "lead" }, "dev", T0);
  s = patchItem(s, "A", (i) => ({ ...i, dependsOn: ["A-q1"] }));
  s = releaseItem(s, flow, input, T1).state;
  assert.deepEqual(
    go(s).briefs.map((b) => b.item.id),
    ["A-q1"],
  );
});

test("a methodology rule sees item.release and may refuse it", () => {
  const strict: Methodology = {
    ...flow,
    rules: [
      {
        id: "no-release",
        severity: "error",
        check: (_s, a) =>
          a.type === "item.release"
            ? [{ rule: "no-release", severity: "error", message: `${a.by}: no`, fix: "-" }]
            : [],
      },
    ],
  };
  assert.throws(
    () => releaseItem(started(), strict, input, T1),
    (e) => code(e) === "rule-violation",
  );
});

test("preview offers a released item again and still holds the items behind it", () => {
  const s0 = addItem(started(), { id: "B", title: "b", dependsOn: ["A"] }, "po", T0);
  assert.deepEqual(preview(s0, flow).ready, []);
  const s = releaseItem(s0, flow, input, T1).state;
  const before = structuredClone(s);
  const p = preview(s, flow);
  assert.deepEqual([p.batches, p.ready], [[["A"], ["B"]], ["A"]]);
  assert.deepEqual(
    p.held.map((h) => [h.id, h.by]),
    [["B", ["A"]]],
  );
  assert.deepEqual(s, before);
  assert.deepEqual(
    go(s).briefs.map((b) => b.item.id),
    p.ready,
  );
});
