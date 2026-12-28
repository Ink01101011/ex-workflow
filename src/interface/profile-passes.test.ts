import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { drive } from "../methodologies/drive/index.ts";
import { methodologyFactory } from "../registry.ts";
import type { Profile } from "../common/profiles/types.ts";
import { moveItem } from "../core/items/move.ts";
import { addItem } from "../core/items/record.ts";
import { appendEvent } from "../core/state.ts";
import { bindingOf, GATE, HARNESS, NOW, Run, site } from "./profiles.fixtures.ts";
import { evidenceSettings } from "./profile-settings.ts";
import { profilePasses } from "./profile-passes.ts";
import { withProfiles } from "./profiles.ts";
import { untrustedPasses } from "./untrusted-passes.ts";

const { example, flowOf, FLOWS } = site(methodologyFactory, drive, readFileSync);

const kanban = flowOf("kanban");
const feature = example("feature");
/** Version 2 asks for one more check; version 3 asks for what 1 asks, so its settings are equal. */
const two: Profile = {
  ...feature,
  version: 2,
  practices: [...feature.practices, { kind: "check", evidence: "package-check" }],
};
const three: Profile = { ...feature, version: 3 };
const at = (n: number) =>
  bindingOf(kanban, { profiles: [feature, two, three], active: [`feature@${n}`] });
const listed = (run: Run, since?: number) =>
  profilePasses(run.s, run.binding, since).map((p) => `${p.item} ${p.gate}`);
const rebind = (run: Run, n: number) => {
  run.binding = at(n);
  run.m = withProfiles(kanban.plain(), run.binding);
  return run;
};
const good = (run = new Run(kanban, { binding: at(1) })) =>
  run.ground().plan().toGate().proof("low", ["test-run"]);
const move = (run: Run, stage: string, status: "todo" | "in_progress" | "done") => {
  run.s = moveItem(run.s, run.id, { stage, status }, "human", NOW);
  return run;
};

test("N36: a good pass is not listed; an unwrapped completion and a moved item are, in all six", () => {
  for (const flow of FLOWS) {
    const start = () => new Run(flow).ground().plan().toGate().proof("low", ["test-run"]);
    assert.deepEqual(listed(start().finish()), [], flow.name);
    const past = start();
    const from = past.s.events.at(-1)!.seq;
    past.finish({}, flow.plain());
    assert.deepEqual(listed(past), [`${past.id} ${GATE}`], flow.name);
    assert.deepEqual(listed(past, from), [`${past.id} ${GATE}`], flow.name);
    assert.deepEqual(listed(past, past.s.events.at(-1)!.seq), [], "after the last event");
    const moved = start();
    move(moved, moved.s.stages.at(-1)!.id, "done");
    assert.ok(listed(moved).includes(`${moved.id} ${GATE}`), flow.name);
  }
});

test("N36: a pass from before the first plan is listed, one of an item without a plan too", () => {
  const early = move(new Run(kanban, { binding: at(1) }), "done", "todo");
  assert.deepEqual(listed(early), [`T-1 ${GATE}`]);
  early.ground().plan();
  assert.deepEqual(listed(early), [`T-1 ${GATE}`], "the plan came later");
  const run = good();
  run.s = addItem(run.s, { id: "T-2", title: "x" }, "human", NOW);
  run.s = moveItem(run.s, "T-2", { stage: "done", status: "done" }, "human", NOW);
  assert.deepEqual(listed(run.finish()), [`T-2 ${GATE}`]);
});

test("N36: a good pass under an earlier plan is judged by that plan", () => {
  const run = good();
  // passed with the plan of version 1, then brought back and planned with version 2
  run.finish();
  const before = run.s;
  const own = before.items["T-1"]!;
  run.s = {
    ...before,
    items: { ...before.items, "T-1": { ...own, stage: "review", status: "todo" } },
  };
  rebind(run, 2).plan();
  assert.deepEqual(listed(run), []);
  // probe b: with the settings of the new plan alone the old pass would be listed
  const plan = (run.s.ext as any)["adlc-profiles"].items["T-1"].at(-1).plan;
  assert.equal(untrustedPasses(run.s, evidenceSettings(plan, run.binding)).length, 1);
  // a pass under the second plan is judged by the second
  const second = rebind(new Run(kanban, { binding: at(1) }).ground().plan(), 2).plan();
  second.toGate().proof("low", ["test-run", "package-check"]).finish();
  assert.deepEqual(listed(second), []);
});

test("a move back up after a new plan is a new pass, also when both plans ask the same", () => {
  for (const n of [2, 3]) {
    // a gate in the middle: the item goes on to a stage behind it and is not done
    const gates = [{ id: GATE, stage: "dev" }];
    const binding = (v: number) => bindingOf(kanban, { ...at(v), gates, start: ["dev"] });
    const run = new Run(kanban, { binding: binding(1) }).ground().plan().next();
    run.proof("low", ["test-run"]).finish({ produced: [{ kind: "test-output", ref: "ci" }] });
    assert.equal(run.item.stage, "review");
    assert.deepEqual(listed(run), []);
    move(run, "dev", "todo");
    const back = run.s;
    assert.deepEqual(listed(move(run, "review", "todo")), [], "the same plan: no new pass");
    run.s = back;
    run.binding = binding(n);
    run.plan();
    assert.deepEqual(listed(run), []);
    assert.deepEqual(listed(move(run, "review", "todo")), [`T-1 ${GATE}`], `version ${n}`);
  }
});

test("a binding without a harness of the plan, or a broken book, confirms nothing", () => {
  const run = good().finish();
  assert.deepEqual(listed(run), []);
  const less = bindingOf(kanban, { ...at(1), harness: { other: [HARNESS] } });
  assert.equal(profilePasses(run.s, less).length, 1);
  const ext = { ...run.s.ext, "adlc-profiles": { version: 1, items: {} } };
  assert.equal(profilePasses({ ...run.s, ext } as never, run.binding).length, 1);
});

test("a row without a readable item is always listed", () => {
  const run = good().finish();
  const moved = { from: { stage: "review" }, to: { stage: "done", status: "done" } };
  run.s = appendEvent(run.s, "item.transition", "x", { id: 7, ...moved } as never, NOW);
  assert.deepEqual(listed(run), ["? ?"]);
});

test("the binding and since are checked", () => {
  const { s, binding } = new Run(kanban);
  assert.throws(() => profilePasses(s, {} as never), /profile binding/);
  assert.throws(() => profilePasses(s, binding, -1), /since/);
});
