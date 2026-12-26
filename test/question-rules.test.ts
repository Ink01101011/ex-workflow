import { test } from "node:test";
import assert from "node:assert/strict";
import { next } from "../src/core/brief.ts";
import { complete } from "../src/core/complete.ts";
import { WorkflowError } from "../src/core/errors.ts";
import { addItem } from "../src/core/items/record.ts";
import { init } from "../src/core/methodology.ts";
import { call, finish, openJob, start, T0 } from "../src/methodologies/drive/fixtures.ts";
import { drive } from "../src/methodologies/drive/index.ts";
import { kanban } from "../src/methodologies/kanban/index.ts";

const refused = (code: string, about: RegExp) => (e: unknown) =>
  e instanceof WorkflowError && e.code === code && about.test(e.message);

test("drive: a follow-up that is a question refuses the handoff, whatever its verdict", () => {
  const s = start(openJob([{ item: { id: "A", title: "a" } }])).state;
  const follow_ups = [
    { id: "W1", title: "fine" },
    { id: "W", title: "rewrite the module", type: "question" as const, role: "implementer" },
  ];
  for (const verdict of ["done", "partial", "blocked"] as const)
    assert.throws(
      () => finish(s, "A", { verdict, follow_ups }),
      refused("rule-violation", /follow-up "W" is a question/),
    );
  const ok = finish(s, "A", { follow_ups: follow_ups.slice(0, 1) }).state;
  assert.equal(ok.items.W1!.status, "todo");
});

test("drive: escalate and a question of the planner still ask", () => {
  let s = start(openJob([{ item: { id: "A", title: "a" } }])).state;
  s = finish(s, "A", { verdict: "escalate", open_questions: ["which one?"] }).state;
  assert.equal(s.items["A-q1"]!.type, "question");
  s = call(s, drive(), "add", {
    units: [{ item: { id: "Q", title: "may we?", type: "question" } }],
  });
  assert.equal(s.items["Q"]!.type, "question");
});

/** A question that a worker filed as a follow-up and a manager took up. */
function board() {
  const m = kanban();
  const manager = "service-request-manager";
  let s = init({ methodology: m, config: {}, now: T0 }).state;
  s = addItem(s, { id: "W", title: "w", type: "question", acceptance: ["a"] }, manager, T0);
  s = m.ceremonies["replenishment"]!(s, { by: manager, now: T0, items: ["W"] }).state;
  const { state, briefs } = next(s, m, { now: T0 });
  const role = briefs[0]!.role.id;
  const answer = (notes: string) =>
    complete(
      state,
      m,
      { item: "W", role, produced: [], notes, do_not: [], open_questions: [] },
      {
        item: "W",
        role,
        model: "m",
        tokensIn: 1,
        tokensOut: 0,
        durationMs: 1,
        startedAt: T0,
        endedAt: T0,
      },
      T0,
    ).state.items.W!.status;
  return answer;
}

test("kanban: a question is not done without an answer in notes", () => {
  const answer = board();
  for (const notes of ["", " \n", undefined as unknown as string])
    assert.throws(() => answer(notes), refused("handoff-invalid", /question "W" has no answer/));
  assert.equal(answer("the second one"), "done");
});
