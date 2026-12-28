import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { drive } from "../methodologies/drive/index.ts";
import { methodologyFactory } from "../registry.ts";
import { WorkflowError } from "../core/errors.ts";
import { init } from "../core/methodology.ts";
import type { Stage, WorkflowState } from "../core/types.ts";
import { missingPlaces, planStages } from "./profile-stages.ts";
import { bindingOf, GATE, must, NOW, Run, type AnyMethodology, site } from "./profiles.fixtures.ts";
import { withProfiles } from "./profiles.ts";
import { recordPlan } from "./profile-plan.ts";
import { next } from "../core/brief.ts";
import { withContextGrounding, withRiskGate } from "./policies.ts";

const { flowOf, FLOWS } = site(methodologyFactory, drive, readFileSync);

const stage = (id: string, gate?: string): Stage => ({
  id,
  name: id,
  entryPolicy: [],
  exitPolicy: [],
  ...(gate
    ? { gate: { id: gate, requires: ["human"], evidence: ["x"], onFail: { action: "block" } } }
    : {}),
});
const kanban = flowOf("kanban");
const refused = (stages: Stage[], over: object, re: RegExp, config: unknown = {}) =>
  assert.throws(
    () => planStages(stages, config, bindingOf(kanban, over)),
    (e) => e instanceof WorkflowError && e.code === "invalid-input" && re.test(e.message),
    String(re),
  );

test("the places are added once and what is there stays", () => {
  const made = planStages([stage("dev"), stage("review"), stage("done")], {}, bindingOf(kanban));
  assert.deepEqual(made[0]!.entryPolicy, [
    { kind: "custom", id: "profile-plan", description: "a plan of practices that still holds" },
  ]);
  assert.deepEqual(made[1], {
    ...stage("review"),
    gate: { id: GATE, requires: [], evidence: [], onFail: { action: "block" } },
  });
  assert.deepEqual(made[2], stage("done"));
  assert.deepEqual(planStages(made, {}, bindingOf(kanban)), made, "a second time changes nothing");
  const own = [stage("dev"), stage("review", GATE)];
  assert.deepEqual(planStages(own, {}, bindingOf(kanban))[1], own[1], "a gate of this id stays");
});

test("N31: an unknown stage, a stage with another gate, a gate before the start, a phase gate", () => {
  const three = [stage("dev"), stage("review"), stage("done")];
  refused(three, { start: ["nowhere"] }, /unknown stage "nowhere"/);
  refused(three, { gates: [{ id: GATE, stage: "nowhere" }] }, /unknown stage "nowhere"/);
  refused([stage("dev"), stage("review", "other")], {}, /"review" has the gate "other" already/);
  refused(
    [stage("dev"), stage("review"), stage("done", GATE)],
    {},
    /"done" has the gate "release"/,
  );
  refused([stage("review"), stage("dev")], {}, /"release" comes before a stage where work starts/);
  // behind the first start and before the second one
  refused(three, { start: ["dev", "done"] }, /comes before a stage where work starts/);
  const phases = { phases: [{ id: "p" }, null, { id: "q", gate: { id: GATE } }] };
  refused(three, {}, /"release" is the gate of a phase/, phases);
  const flow = flowOf("waterfall");
  const m = withProfiles(
    flow.plain(),
    bindingOf(flow, { gates: [{ id: "requirements-gate", stage: "review" }] }),
  );
  assert.throws(() => init({ methodology: m, config: flow.config, now: NOW }), /gate of a phase/);
});

const code = (re: RegExp, is: string) => (e: unknown) =>
  e instanceof WorkflowError && e.code === is && re.test(e.message);

test("N31: a state from before the wrapper is refused at init, next() and complete(), six times", () => {
  for (const flow of FLOWS) {
    const m = flow.plain();
    const config = m.validateConfig(flow.config);
    const guarded = withProfiles(m, bindingOf(flow));
    const stages = m.defaultStages(config);
    const at = (what: string) => `${flow.name} ${what}`;
    assert.throws(
      () => init({ methodology: guarded, config: flow.config, stages, now: NOW }),
      code(/does not ask for a plan/, "rule-violation"),
      at("init"),
    );
    const old: WorkflowState<any> = init({ methodology: m, config: flow.config, now: NOW }).state;
    assert.throws(
      () => next(old, guarded as AnyMethodology, { now: NOW }),
      code(/does not ask for a plan/, "invalid-input"),
      at("next"),
    );
    // one place is there and the other is not
    const run = new Run(flow).ground().plan().toGate();
    const whole = run.s;
    const cut = (change: (s: Stage) => Stage) => {
      run.s = { ...whole, stages: whole.stages.map(change) };
      return () => run.finish({ verdict: "rework" });
    };
    const noGate = cut(({ gate, ...s }) =>
      gate?.id === GATE ? s : { ...s, ...(gate ? { gate } : {}) },
    );
    assert.throws(noGate, code(/does not have the guarded gate/, "rule-violation"), at("gate"));
    const noStart = cut((s) => ({
      ...s,
      entryPolicy: s.entryPolicy.filter((p) => !(p.kind === "custom" && p.id === "profile-plan")),
    }));
    assert.throws(noStart, code(/does not ask for a plan/, "rule-violation"), at("start"));
  }
});

test("a gate moved in front of the start is named, and a whole state lacks nothing", () => {
  const { s, binding } = new Run(kanban);
  assert.deepEqual(missingPlaces(s, binding, "r"), []);
  const turned = { ...s, stages: [...s.stages].reverse() };
  assert.match(missingPlaces(turned, binding, "r")[0]!.message, /comes before a stage/);
  // the gate is there, but on another stage
  const gate = s.stages.find((x: Stage) => x.gate)!.gate!;
  const moved = s.stages.map(({ gate: _own, ...x }: Stage) =>
    x.id === "done" ? { ...x, gate } : x,
  );
  assert.match(
    missingPlaces({ ...s, stages: moved }, binding, "r")[0]!.message,
    /"review" does not/,
  );
});

test("the service delivery review of kanban writes a policy anew and the plan is still asked", () => {
  const run = new Run(kanban);
  const review = (m: AnyMethodology) =>
    m.ceremonies["service-delivery-review"]!(run.s, {
      by: "service-delivery-manager",
      now: NOW,
      policies: {
        [run.s.stages[0]!.id]: [{ kind: "acceptance-written" }],
        ready: [{ kind: "acceptance-written" }, { kind: "no-open-blockers" }],
      },
    } as never).state as WorkflowState<any>;
  const asks = (s: WorkflowState<any>) =>
    s.stages.filter((x) => x.entryPolicy.some((p) => p.kind === "custom")).map((x) => x.id);
  assert.deepEqual(asks(run.s), ["dev"]);
  run.s = review(run.m);
  assert.deepEqual(asks(run.s), ["dev"]);
  assert.equal(run.next().item.status, "todo", "no plan, no start");
  // a ceremony that leaves the policies alone gives its own state
  const own = { ...run.s };
  const plain = kanban.plain();
  const m = { ...plain, ceremonies: { mine: () => ({ state: own, events: [] }) as never } };
  const same = withProfiles(m, run.binding).ceremonies["mine"]!(run.s, { by: "x", now: NOW });
  assert.equal(same.state, own);
  assert.equal(run.ground().plan().next().item.status, "in_progress");
});

test("N32: a methodology is wrapped once, also with another wrapper in between", () => {
  for (const between of [
    (m: AnyMethodology) => m,
    (m: AnyMethodology) => withRiskGate(m, { gates: [GATE] }),
    (m: AnyMethodology) => withContextGrounding(m, { entry: ["dev"] }),
  ])
    assert.throws(
      () =>
        withProfiles(between(withProfiles(kanban.plain(), bindingOf(kanban))), bindingOf(kanban)),
      code(/has profiles already/, "invalid-input"),
    );
});

test("a plan is asked wherever work starts, also in two stages", () => {
  const binding = bindingOf(kanban, { start: ["ready", "dev"] });
  const run = new Run(kanban, { binding });
  const asked = run.s.stages.filter((x: Stage) => x.entryPolicy.length > 0 && x.id !== "options");
  assert.ok(asked.some((x: Stage) => x.id === "dev") && asked.some((x: Stage) => x.id === "ready"));
  assert.ok(must(recordPlan(run.s, { item: "T-1", by: "human" }, binding, () => [], NOW)));
});
