// Exits that core functions make between two ceremonies, and a record that does not fit its events
// (spec 33.3, "Exits").
import { test } from "node:test";
import assert from "node:assert/strict";
import { WorkflowError } from "../../core/errors.ts";
import { moveItem } from "../../core/items/move.ts";
import { releaseItem } from "../../core/items/release.ts";
import { call, finish, openJob, start, T0 } from "./fixtures.ts";
import type { DriveModule, DriveWorkflow } from "./hooks.ts";
import { drive } from "./index.ts";
import { composeDrive } from "./methodology.ts";
import { readExt, writeExt } from "../../interface/ext.ts";
import type { DriveState } from "./state.ts";

const m = drive();
const unit = (id: string, facts = {}) => ({ item: { id, title: id }, unit: facts });
const at = (hour: number) => `2026-12-25T0${hour}:00:00.000Z`;
const dies = (s: DriveWorkflow, item: string, now = T0) =>
  releaseItem(s, m, { item, by: "human", reason: "died" }, now).state;
const record = (s: DriveWorkflow) => readExt<DriveState>(s, "drive")!;
const refused = (code: string, message: RegExp) => (e: unknown) =>
  e instanceof WorkflowError && e.code === code && message.test(e.message);

for (const [name, times] of [
  ["at different times", [at(1), at(2)]],
  ["within one instant", [T0, T0]],
] as const)
  test(`a run released past the ceremonies is booked before the next one is named, ${name}`, () => {
    const [released, named] = times;
    let s = start(openJob([unit("A", { estimate: { tokens: 1000 } })]), m).state;
    s = start(dies(s, "A", released), m).state;
    s = m.ceremonies["assign"]!(s, { by: "planner", now: named, item: "A", agent_id: "a" }).state;
    s = finish(s, "A", {}, m, 500).state;
    assert.deepEqual(
      record(s).runs!.map((r) => [r.id, r.agent_id, r.reserved, r.line]),
      [
        ["A#1", undefined, 1000, undefined],
        ["A#2", "a", undefined, 1],
      ],
    );
    assert.equal(s.iterations[0]!.spent.tokens, 1500);
  });

test("a cancel settles what was released before it", () => {
  const temp = { workspace: [{ path: "/w/job/t", kind: "temp" }] };
  let s = openJob([unit("A", { ...temp, estimate: { tokens: 1000 } })], {
    job: { id: "job1", goal: "g", workspace_root: "/w/job" },
  });
  s = dies(start(s, m).state, "A");
  s = call(s, m, "close", { cancel: true, reason: "r" });
  assert.equal(record(s).runs!.length, 1);
  assert.equal(s.iterations[0]!.spent.tokens, 1000);
  assert.equal(record(s).cleanup!["A"]!.stopped, "released");
  assert.equal(s.iterations[0]!.outcome, "cancelled");
});

const module = (hooks: Partial<DriveModule>): DriveModule => ({
  id: "review",
  unit: {},
  job: {},
  record: {},
  config: {},
  ...hooks,
});

test("an item that a module drops without another exit is settled in the same call", () => {
  const seen: string[][] = [];
  const own = composeDrive([
    module({
      settle({ state }, { exits }) {
        seen.push(exits.map((e) => `${e.item} ${e.how}`));
        return state.items["R"]?.status === "todo" && Object.hasOwn(state.items, "A")
          ? moveItem(state, "R", { status: "dropped" }, "drive", T0)
          : state;
      },
    }),
  ]);
  const s = call(openJob([unit("R")], { m: own }), own, "add", { units: [unit("A")] });
  assert.deepEqual(seen, [[], [], ["R dropped"]]);
  assert.ok(s.events.filter((e) => e.type === "item.transition").at(-1)!.seq <= record(s).settled);
});

test("update still runs when a module refuses to settle, so the cause can be taken back", () => {
  const own = composeDrive([
    module({
      settle({ state, drive: { job } }, { exits }) {
        if (exits.length && job.notes === "bad")
          throw new WorkflowError("invalid-input", "bad notes", "change the notes");
        return state;
      },
    }),
  ]);
  let s = openJob([unit("A")], { m: own, job: { id: "job1", goal: "g", notes: "bad" } });
  s = releaseItem(start(s, own).state, own, { item: "A", by: "human", reason: "x" }, T0).state;
  assert.throws(() => call(s, own, "agree", { text: "t" }), refused("invalid-input", /bad notes/));
  s = call(s, own, "update", { job: { notes: "good" } });
  assert.equal(record(s).settled > 0, true);
  call(s, own, "agree", { text: "t" });
});

test("a record ahead of its events is refused by name, also when there are none", () => {
  const s = start(openJob([unit("A")]), m).state;
  const ahead = writeExt(s, "drive", { ...record(s), settled: 999 });
  assert.throws(
    () => finish(ahead, "A"),
    refused("invalid-input", /settled is 999.*last event is/),
  );
  const known = writeExt(s, "drive", { ...record(s), settled: s.events.at(-1)!.seq });
  assert.equal(record(finish(known, "A").state).runs!.length, 1);
  assert.throws(
    () => call({ ...ahead, events: [] }, m, "agree", { text: "t" }),
    refused("invalid-input", /missing/),
  );
});
