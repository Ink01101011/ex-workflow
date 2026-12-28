// ADLC D1 (ex-workflow #63, spec D1 sections 6, 7 and 11): the same practices in different
// methodologies, and the floor of high risk in all six. A fake host with a fake clock: this does not
// show that a real host enforces anything.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { randomProfile, seeded } from "../src/common/profiles/fixtures.ts";
import type { OperatorWord, Profile } from "../src/common/profiles/types.ts";
import { WorkflowError } from "../src/core/errors.ts";
import type { WorkflowState } from "../src/core/types.ts";
import { planFits } from "../src/interface/profile-binding.ts";
import { profilePasses } from "../src/interface/profile-passes.ts";
import { recordPlan } from "../src/interface/profile-plan.ts";
import {
  AUDITOR,
  CODE_AUDITOR,
  bindingOf,
  BUG,
  GATE,
  HARNESS,
  must,
  NOW,
  RELEASE,
  Run,
  site,
  type Flow,
} from "../src/interface/profiles.fixtures.ts";
import { drive } from "../src/methodologies/drive/index.ts";
import { methodologyFactory } from "../src/registry.ts";

const { FLOWS, flowOf } = site(methodologyFactory, drive, readFileSync);

/** What the completion at the gate is refused for; empty when it went through. */
function refusal(run: Run, act: (r: Run) => unknown = (r) => r.finish()): string {
  const before = run.s;
  try {
    act(run);
    return "";
  } catch (e) {
    assert.ok(e instanceof WorkflowError, String(e));
    assert.equal(run.s, before);
    return e.message;
  }
}
const planOf = (run: Run) =>
  (run.s as WorkflowState & { ext: Record<string, any> }).ext["adlc-profiles"].items[run.id].at(-1)
    .plan;

test("P1: one feature in scrum and in kanban: equal requirements, another path, step by step", () => {
  const walk = (name: string) => {
    const run = new Run(flowOf(name));
    const path: string[] = [];
    const asks: string[] = [];
    const here = () => {
      const { stage, status, role } = run.item;
      path.push(`${stage}/${status}${role ? ` ${role}` : ""}`);
    };
    /** What the start or the gate still asks for before this step. */
    const ask = () => asks.push(refusal(run));
    here();
    const waits = () => run.s.events.at(-1)!.type === "planner.resolved" && run.item.status;
    run.next();
    asks.push(`without a plan: ${waits()}`);
    run.plan().next();
    asks.push(`without a snapshot: ${waits()}`);
    run.ground().next().sent();
    here();
    run.finish({ produced: [{ kind: "test-output", ref: "ci" }] });
    here();
    run.next();
    here();
    ask();
    run.subject();
    ask();
    run.assess("medium");
    ask();
    run.evidence("test-run");
    ask();
    run.evidence("code-review", CODE_AUDITOR);
    ask();
    run.finish({ produced: [{ kind: "design-alternatives", ref: "d.md" }] });
    here();
    assert.equal(run.passed, true);
    assert.equal(run.s.pending.length, 0, "no person at medium");
    assert.deepEqual(profilePasses(run.s, run.binding), []);
    const ceremonies = run.s.events
      .map((e: { type: string }) => e.type)
      .filter((t: string) => /^(sprint|cadence)\./.test(t));
    const stages = run.s.stages.map((s: { id: string }) => s.id);
    return { plan: planOf(run), asks, path, ceremonies, stages };
  };
  const s = walk("scrum");
  const k = walk("kanban");

  // equal: the plan, and what is asked at every step
  assert.deepEqual(s.plan, k.plan);
  assert.deepEqual(s.asks, k.asks);
  const missing = (...kinds: string[]) =>
    kinds.map((x) => `gate "${GATE}" on "T-1": accepted evidence "${x}" is missing`).join("; ");
  const rules = (n: number) => Array(n).fill("trusted-evidence").join(", ");
  const refused = (n: number, why: string) => `item.complete violates ${rules(n)}: ${why}`;
  assert.deepEqual(s.asks, [
    "without a plan: todo",
    "without a snapshot: todo",
    refused(1, `gate "${GATE}" on "T-1": no commit and artifact are recorded`),
    // nobody assessed the risk, so it is critical
    refused(3, missing("test-run", "security-review", "code-review")),
    refused(2, missing("test-run", "code-review")),
    refused(1, missing("code-review")),
    `gate "${GATE}" blocks "T-1": gate "${GATE}" needs evidence "design-alternatives" on item "T-1"`,
  ]);

  // different: the stages, who works, and how the work is pulled
  assert.deepEqual(s.path, [
    "sprint/todo",
    "in_progress/in_progress developer",
    "review/review",
    "review/in_progress developer",
    "done/done developer",
  ]);
  assert.deepEqual(k.path, [
    "ready/todo",
    "dev/in_progress worker",
    "review/review",
    "review/in_progress worker",
    "done/done worker",
  ]);
  assert.deepEqual(s.ceremonies, ["sprint.opened"]);
  assert.deepEqual(k.ceremonies, ["cadence.replenishment"]);
  assert.notDeepEqual(s.stages, k.stages);
});

test("P2: a low-risk bug with an independent assessment and its regression test: no review, no person", () => {
  for (const flow of FLOWS) {
    const run = new Run(flow, { item: BUG }).plan().toGate();
    run.proof("low", ["test-run"]);
    assert.match(refusal(run), /"regression-test" is missing$/, flow.name);
    run.evidence("regression-test").finish();
    assert.equal(run.passed, true, flow.name);
    assert.equal(run.events("pending.raised").length, 0, flow.name);
    assert.deepEqual(profilePasses(run.s, run.binding), [], flow.name);
  }
});

test("P3: a feature at medium: the code review is asked, no person; in all six", () => {
  for (const flow of FLOWS) {
    const run = new Run(flow).ground().plan().toGate().proof("medium", ["test-run"]);
    assert.match(refusal(run), /"code-review" is missing$/, flow.name);
    run.evidence("code-review", CODE_AUDITOR);
    const produced = [...(flow.produced ?? []), { kind: "design-alternatives", ref: "d.md" }];
    run.finish({ produced });
    assert.equal(run.passed, true, flow.name);
    assert.equal(run.events("pending.raised").length, 0, flow.name);
  }
});

const CHECKS = ["test-run", "package-check", "rollback-check"];
const REVIEWS = ["code-review", "security-review"];
test("P4: a release at high: the integrated artifact, the security review and a person, then done", () => {
  for (const flow of FLOWS) {
    const gates = [{ id: GATE, stage: flow.gate, integrated: true }];
    const run = new Run(flow, { binding: bindingOf(flow, { gates }), item: RELEASE }).plan();
    run.toGate().proof("high", CHECKS, REVIEWS);
    assert.match(refusal(run), /the artifact is not integrated/, flow.name);
    run.subject("integrated").assess("high");
    // what was seen before the integration does not speak for it
    assert.match(refusal(run), /"rollback-check" is stale/, flow.name);
    for (const kind of CHECKS) run.evidence(kind);
    run.evidence("code-review", CODE_AUDITOR);
    assert.match(refusal(run), /"security-review" is stale/, flow.name);
    run.evidence("security-review", AUDITOR).finish();
    assert.equal(run.item.status, "awaiting_human", flow.name);
    assert.notEqual(
      refusal(run, (r) => r.decide("lead")),
      "",
      flow.name,
    );
    run.decide();
    assert.equal(run.passed, true, flow.name);
    assert.deepEqual(profilePasses(run.s, run.binding), [], flow.name);
  }
});

const ROUNDS = 60;
/** What a round leaves out or does wrong; `none` is the round that has to pass. */
const FAULTS = [
  "none",
  "no review",
  "by an author",
  "the actor of the author",
  "a role decides",
] as const;
type Fault = (typeof FAULTS)[number];

/** Each kind of review of the random profiles has a reviewer of its own. */
const REVIEWERS = {
  "security-review": AUDITOR,
  "code-review": CODE_AUDITOR,
  x: { role: "third-auditor", actor: "agent-third" },
};

/** One random item at high risk at the gate; undefined when these profiles give no plan. */
function highRisk(flow: Flow, pick: (n: number) => number) {
  const one = <T>(list: readonly T[]): T => list[pick(list.length)]!;
  // one check at every level, so that most combinations give a plan
  const base: Profile = {
    id: "base",
    version: 1,
    title: "Base",
    applies: { classes: ["bug-fix"] },
    practices: [{ kind: "check", evidence: "test-run" }],
  };
  const profiles = [base, ...["a", "b"].slice(pick(3)).map((id) => randomProfile(id, pick))];
  const binding = bindingOf(flow, {
    profiles,
    active: profiles.map((p): `${string}@${number}` => `${p.id}@${p.version}`),
    harness: { "test-run": [HARNESS], x: [HARNESS] },
    reviewers: Object.values(REVIEWERS).map((w) => w.role),
  });
  const run = new Run(flow, { binding, item: BUG });
  const third = { ...run.s.roles["auditor"]!, id: "third-auditor" };
  run.s = { ...run.s, roles: { ...run.s.roles, [third.id]: third } };
  const said: OperatorWord = { by: "human", reason: "a random word" };
  if (pick(3) === 0) said.atLeast = one(["low", "medium", "high", "critical"] as const);
  if (pick(3) === 0) said.drop = [one(["acceptance", "grounding", "record:notes", "review:x"])];
  const operator = pick(2) === 0 ? { operator: said } : {};
  const input = { item: run.id, by: "human", ...operator };
  const read = recordPlan(run.s, input, binding, planFits(binding, run.s), NOW);
  if (!read.ok) return undefined;
  run.s = must(read).state;
  run.ground().toGate().subject();
  const [level, factors] = one([
    ["high", []],
    ["critical", []],
    ["low", ["irreversible"]],
    ["medium", ["irreversible"]],
    [undefined, []],
  ] as Array<[string | undefined, string[]]>);
  if (level) run.assess(level, factors);
  return run;
}

for (const flow of FLOWS)
  test(`I2 ${flow.name}: no profile, operator or binding opens the gate at high risk without a person and an independent security review`, () => {
    const pick = seeded(6300 + FLOWS.indexOf(flow));
    const seen = new Map<Fault, number>();
    for (let round = 0; round < ROUNDS; round++) {
      const run = highRisk(flow, pick);
      if (!run) continue;
      const fault = FAULTS[round % FAULTS.length]!;
      const at = `${flow.name} round ${round}: ${fault}`;
      const rows = planOf(run).requirements.map((r: any) => r.practice);
      for (const { kind, evidence } of rows) {
        if (kind === "check") run.evidence(evidence);
        if (kind === "review" && evidence !== "security-review") review(run, evidence);
      }
      if (fault === "by an author") review(run, "security-review", run.worker);
      else if (fault === "the actor of the author") {
        // another role, but the actor of the author
        review(run, "security-review", { role: AUDITOR.role, actor: run.worker.actor });
      } else if (fault !== "no review") review(run, "security-review");
      const produced = [...(flow.produced ?? []), { kind: "notes", ref: "n.md" }];
      const why = refusal(run, (r) => r.finish({ produced }));
      // where the plan asks for a role at this level, the one that completes must be it, and none is
      if (/needs capability/.test(why)) {
        assert.ok(
          rows.some((p: any) => p.kind === "approval" && p.by !== "human"),
          at,
        );
        assert.equal(run.passed, false, at);
        continue;
      }
      seen.set(fault, (seen.get(fault) ?? 0) + 1);
      if (fault === "none" || fault === "a role decides") {
        assert.equal(why, "", at);
        assert.equal(run.item.status, "awaiting_human", at);
        assert.equal(run.passed, false, at);
        for (const by of ["lead", "assessor", run.worker.role])
          assert.notEqual(
            refusal(run, (r) => r.decide(by)),
            "",
            at,
          );
        if (fault === "none") assert.equal(run.decide().passed, true, at);
      } else {
        assert.match(why, /security-review|is not independent/, at);
        assert.equal(run.passed, false, at);
      }
      if (fault !== "none") assert.equal(run.events("gate.trusted").length, 0, at);
    }
    for (const fault of FAULTS) assert.ok((seen.get(fault) ?? 0) >= 3, `${fault}: too few rounds`);
  });

const review = (run: Run, kind: string, who = REVIEWERS[kind as keyof typeof REVIEWERS]) =>
  run.evidence(kind, who);

/** The flows with the gate on the stage of the author, and those with a stage for reviews. */
const OWN_STAGE = FLOWS.filter((f) =>
  ["drive", "investigation", "experimentation"].includes(f.name),
);
const REVIEW_STAGE = FLOWS.filter((f) => !OWN_STAGE.includes(f));

test("P4: with a stage for reviews one reviewer brings both reviews of a release", () => {
  assert.equal(REVIEW_STAGE.length, 3);
  for (const flow of REVIEW_STAGE) {
    const binding = bindingOf(flow, { reviewers: [AUDITOR.role] });
    const run = new Run(flow, { binding, item: RELEASE }).plan().toGate().proof("high", CHECKS);
    for (const kind of REVIEWS) run.evidence(kind, AUDITOR);
    assert.equal(run.finish().item.status, "awaiting_human", flow.name);
    assert.equal(run.decide().passed, true, flow.name);
  }
});

test("N44b: one reviewer in the author's run does not bring both reviews", () => {
  assert.equal(OWN_STAGE.length, 3);
  for (const flow of OWN_STAGE) {
    const run = new Run(flow, { item: RELEASE }).plan().toGate().proof("high", CHECKS);
    for (const kind of REVIEWS) run.evidence(kind, AUDITOR);
    assert.match(refusal(run), /review by "auditor" is not independent/, flow.name);
    run.evidence("code-review", CODE_AUDITOR);
    // the auditor was sent for the other kind, and that stays so
    assert.match(refusal(run), /review by "auditor" is not independent/, flow.name);
    run.evidence("security-review", { role: "assessor", actor: "agent-20" });
    assert.equal(run.finish().item.status, "awaiting_human", flow.name);
    assert.equal(run.decide().passed, true, flow.name);
  }
});
