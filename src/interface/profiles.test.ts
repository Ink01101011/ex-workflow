import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { drive } from "../methodologies/drive/index.ts";
import { methodologyFactory } from "../registry.ts";
import type { Practice, Profile } from "../common/profiles/types.ts";
import { WorkflowError } from "../core/errors.ts";
import { raisePending } from "../core/gates.ts";
import { addEvidence } from "../core/items/evidence.ts";
import { addItem, editItem } from "../core/items/record.ts";
import { synthesizeBrief } from "../core/brief.ts";
import type { Stage } from "../core/types.ts";
import { withContextGrounding, withRiskGate } from "./policies.ts";
import type { ProfileBinding } from "./profile-binding.ts";
import {
  AUDITOR,
  bindingOf,
  BUG,
  FEATURE,
  GATE,
  HARNESS,
  HOSTS,
  NOW,
  RELEASE,
  Run,
  type AnyMethodology,
  type Flow,
  site,
} from "./profiles.fixtures.ts";
import { withProfiles } from "./profiles.ts";
import { withTrustedEvidence } from "./trusted-evidence.ts";

const { example, flowOf, FLOWS } = site(methodologyFactory, drive, readFileSync);

const kanban = flowOf("kanban");
/** Refused with this code and message, and the state is the one from before. */
function refuses(run: Run, act: (r: Run) => unknown, re: RegExp, code = "rule-violation") {
  const before = run.s;
  assert.throws(
    () => act(run),
    (e) =>
      e instanceof WorkflowError && e.code === code && (re.test(e.message) || re.test(e.fix ?? "")),
    `${run.flow.name}: expected ${code} ${re}`,
  );
  assert.equal(run.s, before);
}
const rebind = (run: Run, binding: ProfileBinding): Run => {
  run.binding = binding;
  run.m = withProfiles(run.flow.plain(), binding);
  return run;
};
const featureWith = (...rows: Practice[]): Profile => ({
  ...example("feature"),
  practices: [{ kind: "check", evidence: "test-run" }, ...rows],
});
const only = (flow: Flow, profile: Profile, over: Partial<ProfileBinding> = {}) =>
  bindingOf(flow, { profiles: [profile], active: ["feature@1"], ...over });
const ready = (run: Run, level = "low") => run.toGate().proof(level, ["test-run"]);
/** At the gate at high risk with everything but the word of a person; the question is open. */
const asked = (flow = kanban) =>
  new Run(flow, { item: RELEASE })
    .plan()
    .toGate()
    .proof(
      "high",
      ["test-run", "package-check", "rollback-check"],
      ["code-review", "security-review"],
    )
    .finish();

const changed: Array<[string, (b: ProfileBinding) => ProfileBinding, RegExp]> = [
  [
    "N21: other content under the same version",
    (b) =>
      bindingOf(kanban, {
        ...b,
        profiles: b.profiles.map((p) => ({
          ...p,
          practices: [...p.practices, { kind: "advice", text: "One word more." }],
        })),
      }),
    /has changed since the plan was made/,
  ],
  [
    "N22: the version is taken out of the binding",
    (b) => bindingOf(kanban, { ...b, profiles: [example("bug-fix")], active: ["bug-fix@1"] }),
    /profile "(feature|release)@1" is not there/,
  ],
  [
    "a harness is taken out of the binding",
    (b) => bindingOf(kanban, { ...b, harness: { other: [HARNESS] } }),
    /no harness for the check "test-run"/,
  ],
];
for (const [name, change, re] of changed)
  test(`${name}: refused at the start, the gate and the decision`, () => {
    const start = new Run(kanban).ground().plan();
    rebind(start, change(start.binding)).next();
    assert.equal(start.item.status, "todo");
    const gate = ready(new Run(kanban).ground().plan());
    rebind(gate, change(gate.binding));
    refuses(gate, (r) => r.finish(), re);
    const open = asked();
    rebind(open, change(open.binding));
    refuses(open, (r) => r.decide(), re, "gate-unmet");
    assert.equal(open.s.pending.length, 1, "the question stays open");
  });

test("N23: the class or the type is edited after the plan: refused until a new plan", () => {
  const edits = [{ tags: ["class:release"] }, { type: "bug" as const, tags: [] }];
  for (const edit of edits) {
    const run = new Run(kanban).ground().plan();
    run.s = editItem(run.s, run.id, edit, "human", NOW);
    assert.equal(run.next().item.status, "todo");
    run.plan({ by: "human", reason: "it was named wrongly" });
    assert.equal(run.next().item.status, "in_progress");
    const gate = ready(new Run(kanban).ground().plan());
    gate.s = editItem(gate.s, gate.id, edit, "human", NOW);
    refuses(gate, (r) => r.finish(), /the plan of "T-1" does not hold/);
  }
});

test("N28: high risk asks for a person and an independent security review, in all six", () => {
  for (const flow of FLOWS) {
    const run = new Run(flow, { binding: only(flow, featureWith()) }).plan();
    ready(run, "high");
    refuses(run, (r) => r.finish(), /accepted evidence "security-review" is missing/);
    run.evidence("security-review", run.worker);
    refuses(run, (r) => r.finish(), /"security-review"|not independent/);
    run.evidence("security-review", AUDITOR).finish();
    assert.equal(run.passed, false);
    assert.equal(run.item.status, "awaiting_human", flow.name);
    refuses(run, (r) => r.decide("lead"), /./, "gate-unmet");
    run.decide();
    assert.equal(run.passed, true);
  }
});

test("N29: without an assessment the item counts as critical, in all six", () => {
  for (const flow of FLOWS) {
    const run = new Run(flow, { binding: only(flow, featureWith()) }).plan();
    run.toGate().subject().evidence("test-run");
    refuses(run, (r) => r.finish(), /accepted evidence "security-review" is missing/);
    // an assessment by the worker does not count
    run.assess("low", [], run.worker.role);
    refuses(run, (r) => r.finish(), /accepted evidence "security-review" is missing/);
    run.assess("low").finish();
    assert.equal(run.passed, true, flow.name);
  }
});

test("N30: an item without a plan: not started, refused, and the question stays open; in all six", () => {
  for (const flow of FLOWS) {
    const none = new Run(flow);
    assert.equal(none.next().item.status, "todo", flow.name);
    const skipped = none.s.events.length;
    assert.ok(skipped > 0);
    // started past the wrapper, so it is at the gate without a plan
    const run = new Run(flow);
    const guarded = run.m;
    run.m = { ...flow.plain(), customPolicy: () => [] };
    run.toGate().proof("low", ["test-run"]);
    run.m = guarded;
    refuses(run, (r) => r.finish(), /has no plan/);
    if (flow.name === "experimentation") continue; // it knows no rework
    assert.equal(run.finish({ verdict: "rework" }).passed, false, "work in front of the gate");
  }
  const run = new Run(kanban);
  run.s = raisePending(run.s, { kind: "gate", item: run.id, question: "?", gate: GATE }, NOW);
  refuses(run, (r) => r.decide(), /has no plan/, "gate-unmet");
  assert.equal(run.s.pending.length, 1);
  assert.equal(run.decide("human", "reject").s.pending.length, 0, "a rejection is heard");
});

test("a rejection sends the item back also when its plan no longer holds", () => {
  const onFail = { action: "return-to" as const, stage: "dev" };
  const inside = (m: AnyMethodology): AnyMethodology => ({
    ...m,
    defaultStages: (config) =>
      m
        .defaultStages(config)
        .map((s) =>
          s.id === "review" ? { ...s, gate: { id: GATE, requires: [], evidence: [], onFail } } : s,
        ),
  });
  const run = ready(new Run(kanban, { inside }).ground().plan());
  run.s = editItem(run.s, run.id, { tags: ["class:release"] }, "human", NOW);
  run.s = raisePending(run.s, { kind: "gate", item: run.id, question: "?" }, NOW);
  refuses(run, (r) => r.decide(), /does not hold/, "gate-unmet");
  assert.equal(run.decide("human", "reject").item.stage, "dev");
});

test("a decision about no guarded gate needs no plan; one that names a gate and no item is refused", () => {
  const free = new Run(kanban);
  free.s = raisePending(free.s, { kind: "decision", item: free.id, question: "?" } as never, NOW);
  assert.equal(free.decide().s.pending.length, 0);
  const lost = new Run(kanban);
  lost.s = raisePending(lost.s, { kind: "gate", question: "?", gate: GATE }, NOW);
  const decided = () => {
    const bare = { ...lost.s.pending[0]! };
    assert.equal(bare.item, undefined);
    lost.m.afterDecide!(lost.s, bare, "approve", "human", "", NOW);
  };
  assert.throws(decided, /is about no item/);
});

test("N35: experimentation refuses the ceremony start, and only there", () => {
  const run = new Run(flowOf("experimentation")).ground().plan();
  // the word of the worker, which the ceremony takes for the plan
  const word = { kind: "policy:profile-plan", ref: "me", by: "builder" };
  run.s = addEvidence(run.s, run.id, word, NOW);
  const start = (m: AnyMethodology) =>
    m.ceremonies["start"]!(run.s, { by: "builder", now: NOW, candidate: "c" } as never);
  refuses(run, () => start(run.m), /ceremony start/);
  assert.ok(start(run.flow.plain()).state, "the ceremony itself would do it");
  // a ceremony of this name in another methodology is not touched
  const same = { ...kanban.plain() };
  same.ceremonies = { ...same.ceremonies, start: (state) => ({ state, events: [] }) as never };
  const other = withProfiles(same, bindingOf(kanban));
  assert.ok(other.ceremonies["start"]!(run.s, { by: "x", now: NOW }).state);
});

test("N38: what a worker says it produced is no evidence of a check", () => {
  const run = new Run(kanban).ground().plan().toGate().subject().assess("low");
  const produced = [{ kind: "test-run", ref: "mine", by: run.worker.role }];
  refuses(run, (r) => r.finish({ produced }), /accepted evidence "test-run" is missing/);
});

const ACCEPT: Practice = { kind: "acceptance" };
const GROUND: Practice = { kind: "grounding" };
/** The rows are asked from medium on: these two kinds have the level of their profile. */
const fromMedium = (flow: Flow, row: Practice, from: "medium" | "critical" = "medium") =>
  bindingOf(flow, {
    profiles: [
      featureWith(),
      { ...featureWith(row), id: "later", applies: { classes: ["feature"], from } },
    ],
    active: ["feature@1", "later@1"],
  });
test("acceptance and grounding from medium: asked at the start from that level, and when it is unknown", () => {
  const starts = (prepare: (r: Run) => unknown, item = FEATURE) => {
    const run = new Run(kanban, { binding: fromMedium(kanban, GROUND), item }).plan();
    prepare(run);
    return run.next().item.status === "in_progress";
  };
  const bare = { type: "task" as const, tags: ["class:feature"] };
  const nothing = () => {};
  // kanban itself asks for acceptance before it takes a card, so grounding shows the level here
  assert.equal(starts(nothing), false, "unknown is critical");
  assert.equal(
    starts((r) => r.assess("low")),
    true,
  );
  assert.equal(
    starts((r) => r.assess("medium")),
    false,
  );
  assert.equal(
    starts((r) => r.assess("medium").ground()),
    true,
  );
  assert.equal(
    starts((r) => r.assess("low", [], "lead")),
    false,
    "by a role that may not verify",
  );
  assert.equal(
    starts((r) => r.assess("low").assess("high", [], "lead")),
    false,
  );
  assert.equal(
    starts((r) => r.assess("low", ["irreversible"])),
    false,
  );
  assert.equal(
    starts((r) => r.assess("low", ["other"])),
    true,
  );
  // critical stays critical, whatever factor is named
  const binding = fromMedium(kanban, GROUND, "critical");
  const top = (level: string) =>
    new Run(kanban, { binding }).plan().assess(level, ["irreversible"]).next().item.status;
  assert.deepEqual([top("critical"), top("high")], ["todo", "in_progress"]);
  // the drive takes a unit without criteria
  const unitFlow = flowOf("drive");
  const unit = (level: string) => {
    const binding = fromMedium(unitFlow, ACCEPT);
    return new Run(unitFlow, { binding, item: bare }).plan().assess(level).next().item.status;
  };
  assert.equal(unit("low"), "in_progress");
  assert.equal(unit("medium"), "todo");
});

test("acceptance is asked again at the gate, at the level found there", () => {
  const unitFlow = flowOf("drive");
  const binding = fromMedium(unitFlow, ACCEPT);
  const item = { type: "task" as const, tags: ["class:feature"] };
  const run = new Run(unitFlow, { binding, item }).plan().assess("low").toGate();
  run.proof("medium", ["test-run"]);
  refuses(run, (r) => r.finish(), /acceptance/);
  // the same at a decision
  run.s = raisePending(run.s, { kind: "gate", item: run.id, question: "?" }, NOW);
  refuses(run, (r) => r.decide(), /acceptance/, "gate-unmet");
  // a snapshot is for the start only
  const later = new Run(kanban, { binding: fromMedium(kanban, GROUND) }).plan().assess("low");
  assert.equal(later.toGate().proof("medium", ["test-run"]).finish().passed, true);
  const low = new Run(unitFlow, { binding, item }).plan().assess("low").toGate();
  assert.equal(low.proof("low", ["test-run"]).finish().passed, true);
});

const RECORD: Practice = { kind: "record", evidence: "notes", from: "medium" };
const ROLE: Practice = { kind: "approval", by: { capability: "approve-gate" }, from: "medium" };
const notes = [{ kind: "notes", ref: "n.md" }];
test("a record and an approval by a role are asked from their level on, not below", () => {
  const binding = only(kanban, featureWith(RECORD, ROLE));
  const start = () => new Run(kanban, { binding }).plan();
  assert.equal(ready(start()).finish().passed, true, "low");
  const run = ready(start(), "medium");
  refuses(run, (r) => r.finish(), /needs evidence "notes"/, "gate-unmet");
});

test("a role approves where the plan names it; the worker and a role without the right do not", () => {
  const binding = only(kanban, featureWith(RECORD, ROLE));
  const run = ready(new Run(kanban, { binding }).plan(), "medium");
  // a question raised by hand carries nothing of the plan
  run.s = raisePending(run.s, { kind: "gate", item: run.id, question: "?" }, NOW);
  refuses(run, (r) => r.decide("human"), /needs evidence "notes"/, "gate-unmet");
  run.s = addEvidence(run.s, run.id, { kind: "notes", ref: "n.md", by: "worker" }, NOW);
  refuses(run, (r) => r.decide("assessor"), /may not approve/, "gate-unmet");
  assert.equal(new Run(kanban, { binding }).passed, false);
  const s = run.s;
  assert.equal(run.decide("lead").passed, true);
  run.s = s;
  assert.equal(run.decide("human").passed, true, "a person may always");
});

test("the role that completes in the stage for reviews is the approver the plan asks for", () => {
  const binding = only(kanban, featureWith(ROLE));
  const at = (by: string) => {
    const run = new Run(kanban, { binding }).plan().toGate();
    run.s = { ...run.s, items: { ...run.s.items, "T-1": { ...run.item, role: by } } };
    return run.proof("medium", ["test-run"]);
  };
  refuses(at("worker"), (r) => r.finish(), /"worker" may not approve/, "gate-unmet");
  const run = at("lead").finish();
  assert.equal(run.passed, true);
  assert.equal(run.events("pending.raised").length, 0);
});

test("a person that the plan asks for is asked again when the question was raised by hand", () => {
  const binding = only(kanban, featureWith({ kind: "approval", by: "human", from: "medium" }));
  const run = ready(new Run(kanban, { binding }).plan(), "medium");
  run.s = raisePending(run.s, { kind: "gate", item: run.id, question: "?" }, NOW);
  refuses(run, (r) => r.decide("lead"), /"lead" may not approve gate "release"/, "gate-unmet");
  assert.equal(run.decide("human").passed, true);
});

test("an irreversible factor at low risk asks what is asked at high", () => {
  const binding = only(kanban, featureWith({ ...RECORD, from: "high" } as Practice));
  const run = new Run(kanban, { binding }).plan().toGate();
  run.proof("low", ["test-run"], ["security-review"], ["irreversible"]);
  refuses(run, (r) => r.finish(), /needs evidence "notes"/, "gate-unmet");
  run.finish({ produced: notes });
  assert.equal(run.item.status, "awaiting_human");
  // the plan is named in the event of the gate
  const reason = run.events("gate.resolved").at(-1)!.reason;
  assert.equal(reason["profile-plan"], "feature@1");
  assert.equal(reason["trusted-factor"], "irreversible");
});

test("critical stays critical with an irreversible factor", () => {
  const binding = only(kanban, featureWith({ ...RECORD, from: "critical" } as Practice));
  const at = (level: string) =>
    new Run(kanban, { binding })
      .plan()
      .toGate()
      .proof(level, ["test-run"], ["security-review"], ["irreversible"]);
  refuses(at("critical"), (r) => r.finish(), /needs evidence "notes"/, "gate-unmet");
  assert.equal(at("high").finish().item.status, "awaiting_human");
});

test("a question that names another gate, or the guarded one from another stage, asks the plan too", () => {
  const binding = only(kanban, featureWith(RECORD));
  const other = ready(new Run(kanban, { binding }).plan(), "medium");
  other.s = raisePending(
    other.s,
    { kind: "gate", item: other.id, question: "?", gate: "other" },
    NOW,
  );
  refuses(other, (r) => r.decide(), /needs evidence "notes"/, "gate-unmet");
  // built and accepted, then asked while the item is in the stage before the gate
  const early = new Run(kanban, { binding }).plan().next().sent().proof("medium", ["test-run"]);
  early.s = raisePending(early.s, { kind: "gate", item: early.id, question: "?", gate: GATE }, NOW);
  refuses(early, (r) => r.decide(), /needs evidence "notes"/, "gate-unmet");
});

test("the hook of the gate: a gate that is not guarded is the inner one's, no plan asks for a person", () => {
  const inside = (m: AnyMethodology) => withRiskGate(m, { gates: ["other", GATE] });
  const run = new Run(kanban, { inside });
  const gate = (id: string) => ({
    id,
    requires: [],
    evidence: [],
    onFail: { action: "block" as const },
  });
  const other = run.m.escalateGate!(run.s, run.item, gate("other"))!;
  assert.deepEqual(
    Object.keys(other.reason).filter((k) => /plan|trusted/.test(k)),
    [],
  );
  const own = run.m.escalateGate!(run.s, run.item, gate(GATE))!;
  assert.ok(own.requires.includes("human"));
  // also when the item is known to be low
  const low = new Run(kanban);
  const guarded = low.m;
  low.m = { ...kanban.plain(), customPolicy: () => [] };
  ready(low);
  assert.deepEqual(guarded.escalateGate!(low.s, low.item, gate(GATE))!.requires, ["human"]);
  assert.equal(own.reason["profile-plan"], null);
  const bare = new Run(kanban);
  assert.equal(bare.m.escalateGate!(bare.s, bare.item, gate("other")), undefined);
});

test("a question passes without a plan; an item that was made a question does not", () => {
  const run = new Run(kanban);
  const question = { id: "Q", title: "?", type: "question" as const };
  run.s = addItem(run.s, { ...question, stage: "review" } as never, "human", NOW);
  const plan = { kind: "custom" as const, id: "profile-plan", description: "" };
  assert.deepEqual(run.m.customPolicy!(run.s, run.s.items["Q"]!, plan), []);
  assert.deepEqual(
    run.m.invariants(run.s, run.s.items["Q"]!),
    kanban.plain().invariants(run.s, run.s.items["Q"]!),
  );
  // the rule lets its completion go, and has nothing to say about other actions
  const rule = run.m.rules.at(-1)!;
  const done = { type: "item.complete", payload: { handoff: { item: "Q" } } };
  assert.deepEqual(rule.check(run.s, done as never), []);
  const old = { ...run.s, stages: run.s.stages.map((s: Stage) => ({ ...s, entryPolicy: [] })) };
  assert.deepEqual(rule.check(old, { type: "item.add" } as never), []);
  assert.equal(rule.check(old, done as never).length, 1);
  run.s = raisePending(run.s, { kind: "gate", item: "Q", question: "?", gate: GATE }, NOW);
  assert.ok(run.m.afterDecide!(run.s, run.s.pending[0]!, "approve", "human", "", NOW));
  const made = ready(new Run(kanban).ground().plan());
  made.s = editItem(made.s, made.id, { type: "question" }, "human", NOW);
  refuses(made, (r) => r.finish(), /was made a question/);
  const unplanned = new Run(kanban);
  unplanned.s = editItem(unplanned.s, unplanned.id, { type: "question" }, "human", NOW);
  assert.equal(unplanned.m.customPolicy!(unplanned.s, unplanned.item, plan)!.length, 1);
});

test("another policy goes to the inner hook, and grounding is answered", () => {
  const seen: string[] = [];
  const inside = (m: AnyMethodology): AnyMethodology => ({
    ...m,
    customPolicy: (_s, _i, p) => (seen.push(p.id), []),
  });
  const run = new Run(kanban, { inside });
  const ask = (id: string) =>
    run.m.customPolicy!(run.s, run.item, { kind: "custom", id, description: "" });
  assert.deepEqual(ask("mine"), []);
  assert.deepEqual(seen, ["mine"]);
  assert.equal(ask("context-grounded")!.length, 1);
  assert.match(ask("profile-plan")![0]!.message, /has no plan/);
  assert.deepEqual(seen, ["mine"]);
});

test("the brief says what is asked, from which level and by whom", () => {
  const run = new Run(kanban, { item: RELEASE });
  const lines = () => run.m.invariants(run.s, run.item);
  const inner = kanban.plain().invariants(run.s, run.item);
  assert.deepEqual(lines(), inner, "no plan, no line");
  run.plan({ by: "human", reason: "first of its kind", atLeast: "high" });
  assert.deepEqual(lines().slice(0, inner.length), inner);
  const own = lines().slice(inner.length).join("\n");
  assert.match(own, /^Practices for class release\nprofiles: release@1\noperator "human"/);
  assert.match(own, /asked: check "rollback-check" on a pinned harness.*; from risk level /);
  assert.match(own, /asked: approval by a person; by .*; from risk level /);
  assert.match(own, /constraint: "Release only the commit that was checked."; nothing checks this/);
  assert.equal(own.split("\n").filter((l) => l.startsWith("asked:")).length, 8);
  run.ground().next();
  const brief = synthesizeBrief(run.s, run.m, run.item);
  assert.ok(brief.context, "the snapshot is in the brief");
  assert.ok(brief.invariants.some((l) => l.includes("rollback-check")));
});

test("P8 and P9: version 2 is activated while 1 stays, then 1 again; a running item keeps its plan", () => {
  const one = example("feature");
  const two: Profile = {
    ...one,
    version: 2,
    practices: [...one.practices, { kind: "check", evidence: "package-check" }],
  };
  const with2 = bindingOf(kanban, { profiles: [one, two], active: ["feature@2"] });
  const back = bindingOf(kanban, { profiles: [one, two], active: ["feature@1"] });
  const running = ready(new Run(kanban).ground().plan());
  assert.equal(rebind(running, with2).finish().passed, true, "it goes on with 1");
  const run = rebind(new Run(kanban).ground().plan(), with2).plan();
  const refs = () =>
    (run.s.ext as any)["adlc-profiles"].items[run.id].map((r: any) => r.plan.profiles[0]);
  assert.deepEqual(refs(), ["feature@1", "feature@2"]);
  const at2 = run.s;
  ready(run);
  refuses(run, (r) => r.finish(), /"package-check" is missing/);
  run.s = at2;
  rebind(run, back).plan({ by: "human", reason: "version 2 asks too much" });
  assert.deepEqual(refs(), ["feature@1", "feature@2", "feature@1"]);
  assert.equal(ready(run).finish().passed, true);
});

test("N44: a plan is asked for its reviewers at the start and at the gate too", () => {
  const nobody = bindingOf(kanban, { reviewers: ["worker"] });
  const run = rebind(new Run(kanban).ground().plan(), nobody);
  assert.equal(run.next().item.status, "todo", "no run is paid for");
  // the way out: the binding names another role; the plan is still good
  ready(rebind(run, bindingOf(kanban)));
  refuses(rebind(run, nobody), (r) => r.finish(), /every reviewer of the binding works on "T-1"/);
  assert.equal(rebind(run, bindingOf(kanban)).finish().passed, true);
});

test("P10: other wrappers inside or around ask the same and only add", () => {
  const site = {
    gates: [GATE],
    checks: [{ kind: "site-check", harness: [HARNESS] }],
    review: { kind: "site-review" },
    trustedHosts: HOSTS,
  };
  const wrappers: Array<[string, (m: AnyMethodology) => AnyMethodology]> = [
    ["risk", (m) => withRiskGate(m, { gates: [GATE] })],
    ["grounding", (m) => withContextGrounding(m, { entry: ["review"] })],
    ["evidence", (m) => withTrustedEvidence(m, site)],
  ];
  const binding = bindingOf(kanban, {
    harness: { "test-run": [HARNESS], "site-check": [HARNESS] },
    profiles: [example("feature")],
    active: ["feature@1"],
  });
  for (const [name, wrap] of wrappers)
    for (const side of ["inside", "around"] as const) {
      const at = `${name} ${side}`;
      const run = new Run(kanban, { [side]: wrap, binding });
      assert.equal(run.next().item.status, "todo", at);
      run.ground().plan().toGate().subject().assess("low");
      refuses(run, (r) => r.finish(), /accepted evidence "test-run" is missing/);
      run.evidence("test-run");
      if (name === "evidence") {
        refuses(run, (r) => r.finish(), /accepted evidence "site-check" is missing/);
        run.evidence("site-check");
      }
      assert.equal(run.finish().passed, true, at);
      assert.equal(run.events("gate.trusted").length, name === "evidence" ? 2 : 1, at);
    }
});

test("the hooks of the wrapped methodology are called, with and without a guarded gate", () => {
  const seen: string[] = [];
  const inside = (m: AnyMethodology): AnyMethodology => ({
    ...m,
    afterComplete: (s) => (seen.push("complete"), s),
    afterDecide: (s, _e, d) => (seen.push(d), s),
  });
  const run = new Run(kanban, { inside, item: BUG }).plan().toGate();
  assert.deepEqual(seen, ["complete"]);
  run.proof("low", ["test-run", "regression-test"]).finish();
  assert.deepEqual(seen, ["complete", "complete"]);
  seen.length = 0;
  run.s = new Run(kanban, { inside }).s;
  run.s = raisePending(run.s, { kind: "decision", item: run.id, question: "?" } as never, NOW);
  const again = run.s;
  run.decide("human", "reject");
  run.s = again;
  run.decide();
  assert.deepEqual(seen, ["reject", "approve"]);
});

test("the binding of the caller may change later without an effect", () => {
  const input = structuredClone(bindingOf(kanban)) as ProfileBinding;
  const m = withProfiles(kanban.plain(), input);
  input.gates.length = 0;
  const config = m.validateConfig({});
  assert.ok(m.defaultStages(config).some((s: Stage) => s.gate?.id === GATE));
});
