import { test } from "node:test";
import assert from "node:assert/strict";
import { kanban } from "../../methodologies/kanban/index.ts";
import type { Accounting, Handoff, Role, WorkflowState } from "../types.ts";
import { next } from "../brief.ts";
import { complete } from "../complete.ts";
import { WorkflowError } from "../errors.ts";
import { addItem, editItem } from "../items/record.ts";
import { releaseItem } from "../items/release.ts";
import { init } from "../methodology.ts";
import { createState } from "../state.ts";
import { registerRole, retireRole } from "./registry.ts";

const T0 = "2026-12-26T00:00:00.000Z";
const m = kanban();
const fresh = () => init({ methodology: m, config: {}, now: T0 }).state;
const roles = () => Object.values(fresh().roles);
const deliverer = () => roles().find((r) => r.capabilities.includes("deliver"))!;
const reserved = (id: string) => (e: unknown) =>
  e instanceof WorkflowError &&
  e.code === "invalid-input" &&
  e.message.includes(`role id "${id}" is reserved`) &&
  e.fix.includes("retireRole");

test("no role is made with an id that stands for a person or the engine", () => {
  for (const id of ["human", "system"]) {
    const role: Role = { ...deliverer(), id };
    assert.throws(() => registerRole(fresh(), role, "human", T0), reserved(id));
    assert.throws(
      () => init({ methodology: m, config: {}, roles: [...roles(), role], now: T0 }),
      reserved(id),
    );
    const { stages } = fresh();
    const input = { methodology: "kanban" as const, config: {}, stages, now: T0 };
    assert.throws(() => createState({ ...input, roles: [role] }), reserved(id));
  }
  assert.ok(registerRole(fresh(), { ...deliverer(), id: "humanist" }, "human", T0).roles.humanist);
});

/** As an older release could write it: the deliverer is called `human`. */
function stored(status: "todo" | "in_progress"): WorkflowState {
  let s = addItem(fresh(), { id: "A", title: "a", acceptance: ["x"] }, "human", T0);
  s = m.ceremonies["replenishment"]!(s, { by: "human", now: T0, items: ["A"] }).state;
  if (status === "in_progress") s = next(s, m, { now: T0 }).state;
  const { id } = deliverer();
  const { [id]: role, ...others } = s.roles;
  const A = { ...s.items.A!, ...(status === "in_progress" && { role: "human" }) };
  return { ...s, roles: { ...others, human: { ...role!, id: "human" } }, items: { A } };
}

test("a stored role of that name starts nothing, and the refusal says the way out", () => {
  const s = stored("todo");
  assert.throws(() => next(s, m, { now: T0 }), reserved("human"));
  const named = registerRole(s, deliverer(), "human", T0);
  const { briefs } = next(retireRole(named, "human", "human", T0), m, { now: T0 });
  assert.equal(briefs[0]!.role.id, deliverer().id);
});

test("a stored role of that name finishes nothing either; its item can be released", () => {
  let s = stored("in_progress");
  const handoff: Handoff = {
    item: "A",
    role: "human",
    produced: [],
    notes: "n",
    do_not: [],
    open_questions: [],
  };
  const line: Accounting = {
    item: "A",
    role: "human",
    model: "m",
    tokensIn: 1,
    tokensOut: 0,
    durationMs: 1,
    startedAt: T0,
    endedAt: T0,
  };
  assert.throws(() => complete(s, m, handoff, line, T0), reserved("human"));
  s = releaseItem(s, m, { item: "A", by: "human", reason: "renamed" }, T0).state;
  s = registerRole(s, deliverer(), "human", T0);
  s = editItem(s, "A", { role: deliverer().id }, "human", T0);
  assert.equal(next(retireRole(s, "human", "human", T0), m, { now: T0 }).briefs.length, 1);
});

test("a role is taken from an item in progress, and retired, as the refusals say", () => {
  const { id } = deliverer();
  let s = addItem(fresh(), { id: "A", title: "a", acceptance: ["x"] }, "human", T0);
  s = m.ceremonies["replenishment"]!(s, { by: "human", now: T0, items: ["A"] }).state;
  s = registerRole(next(s, m, { now: T0 }).state, { ...deliverer(), id: "other" }, "human", T0);
  const says = (e: unknown) =>
    e instanceof WorkflowError && /releaseItem/.test(e.fix) && /partial/.test(e.fix);
  assert.throws(() => retireRole(s, id, "human", T0), says);
  assert.throws(() => editItem(s, "A", { role: "other" }, "human", T0), says);
  const handoff = { item: "A", role: id, produced: [], notes: "n", do_not: [], open_questions: [] };
  const line = { item: "A", role: id, model: "m", tokensIn: 1, tokensOut: 0, durationMs: 1 };
  const waits = [
    releaseItem(s, m, { item: "A", by: "human", reason: "role retires" }, T0).state,
    complete(s, m, { ...handoff, verdict: "partial" }, { ...line, startedAt: T0, endedAt: T0 }, T0)
      .state,
  ];
  for (const w of waits) {
    const free = retireRole(editItem(w, "A", { role: "other" }, "human", T0), id, "human", T0);
    assert.equal(next(free, m, { now: T0 }).briefs[0]!.role.id, "other");
  }
});
