// Who guards the gates of a job (spec D1 section 8, N39). With a real guard: src/profiles/runtime.test.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { canonicalJson } from "../common/adlc/canonical.ts";
import { addItem } from "../core/items/record.ts";
import { init } from "../core/methodology.ts";
import type { WorkflowState } from "../core/types.ts";
import { PROFILES_KEY } from "../interface/profile-plan.ts";
import { kanban } from "../methodologies/kanban/index.ts";
import { hostProblems } from "./admission.ts";
import { decideAnswer } from "./answer.ts";
import { guardRules, setupOf } from "./current.ts";
import { decideEffect, decideRequest } from "./effect-rules.ts";
import { fakeHost } from "./fake-host.ts";
import { at, attemptFixture, D, optionsFixture, recordFixture } from "./fixtures.ts";
import { guardDigest, guardOf, guardProblems, passProblems } from "./guard.ts";
import { decideIngest } from "./ingest.ts";
import { planLaunch } from "./launch.ts";
import { nodeDigest } from "./node-ports.ts";
import type { EvidenceGuard, IntegratedOptions } from "./options.ts";
import { writeRecord, type Answer } from "./record.ts";

type State = WorkflowState<string>;
const { sha256 } = nodeDigest();
const RULE = { issuer: "human" as const, use: "once" as const, maxTtlMs: 1000 };
const settings = {
  gates: ["release"],
  checks: [{ kind: "test-run", harness: [D] }],
  review: { kind: "review" },
};
const mine: EvidenceGuard = {
  text: "mine",
  trustedHosts: ["host-1"],
  wrap: (m) => ({ ...m, rules: [...m.rules, { id: "mine", severity: "error", check: () => [] }] }),
  passes: (_state, since) => [{ item: "T-1", gate: "release", seq: since + 1 }],
  startProblems: () => [],
  reviewKinds: () => ["mine"],
  policy: (base) => ({ actions: { ...base.actions, push: RULE } }),
};
const withGuard = (over: Partial<IntegratedOptions> = {}) =>
  optionsFixture({ evidence: { guard: mine }, ...over });
const empty: State = init({ methodology: kanban(), config: {}, now: at(0) }).state;
const planned = (book: unknown): State => ({
  ...empty,
  ext: { ...empty.ext, [PROFILES_KEY]: book },
});
const codes = (r: Answer<unknown>) => (r.ok ? [] : r.refusals.map((x) => `${x.code} ${x.path}`));

test("the operator's settings, a guard or none: each is asked in the same way", () => {
  assert.equal(guardOf(optionsFixture()), undefined);
  assert.equal(guardOf(withGuard()), mine);
  const reviews = [{ kind: "code-review", from: "medium" as const }];
  const kinds = (evidence: IntegratedOptions["evidence"]) =>
    guardOf(optionsFixture({ evidence }))!.reviewKinds(empty, "T-1");
  assert.deepEqual(kinds(settings), ["review"]);
  assert.deepEqual(kinds({ ...settings, reviews }), ["review", "code-review"]);
  const policy = { actions: {} };
  assert.equal(guardOf(optionsFixture({ evidence: settings }))!.policy(policy), policy);
});

test("the rules of a guard are known by name, beside the one of #61", () => {
  assert.equal(guardRules(optionsFixture(), at(1)), undefined);
  assert.deepEqual(guardRules(withGuard(), at(1)), ["trusted-evidence", "mine"]);
});

test("the setup has the methodology and the policy of the guard", () => {
  const { methodology, policy } = setupOf(withGuard({ policy: { actions: { x: RULE } } }), at(1));
  assert.equal(methodology.rules.at(-1)!.id, "mine");
  assert.deepEqual(policy.actions, { x: RULE, push: RULE });
});

test("an action that only the guard names asks for a host that enforces grants", async () => {
  const facts = { ...(await fakeHost().facts()), grants: "advisory" as const };
  const paths = (o: IntegratedOptions) => hostProblems(facts, o).map((r) => r.path);
  assert.deepEqual(paths(optionsFixture()), []);
  assert.deepEqual(paths(withGuard()), ["/facts/grants"]);
  assert.deepEqual(paths(withGuard({ advisory: true })), []);
});

test("the text of the guard names it in the state; that of settings stays as it was", () => {
  const { evidence, trustedHosts } = optionsFixture({ evidence: settings });
  const text = canonicalJson({ evidence, trustedHosts });
  assert.ok(text.ok);
  assert.equal(guardDigest({ evidence, trustedHosts }, sha256), sha256(text.value));
  assert.equal(guardDigest(withGuard(), sha256), sha256("mine"));
});

test("the passes of the guard are asked from the given position and told as refusals", () => {
  assert.deepEqual(passProblems(empty, optionsFixture(), 0), []);
  const [told, ...more] = passProblems(empty, withGuard(), 6);
  assert.deepEqual([told!.code, told!.path, more], ["untrusted-pass", "/events/7", []]);
  assert.match(told!.message, /"T-1" passed gate "release" at seq:7/);
});

test("N39: a plan book without a guard, whatever it holds, and other hosts are refused", () => {
  const problems = (s: State, o: IntegratedOptions) => guardProblems(s, o).map((r) => r.path);
  assert.deepEqual(problems(empty, optionsFixture()), []);
  assert.deepEqual(problems(empty, optionsFixture({ evidence: settings })), []);
  for (const book of [{ version: 1, items: {} }, null, "junk"])
    for (const evidence of ["none" as const, settings, undefined as never])
      assert.deepEqual(problems(planned(book), optionsFixture({ evidence })), [
        "/options/evidence",
      ]);
  assert.deepEqual(problems(planned({}), withGuard()), []);
  // the order says nothing
  const two = { ...mine, trustedHosts: ["host-2", "host-1"] };
  const hosts = (trustedHosts: string[]) =>
    problems(empty, withGuard({ evidence: { guard: two }, trustedHosts }));
  assert.deepEqual(hosts(["host-1", "host-2"]), []);
  for (const other of [["host-1"], ["host-1", "host-2", "host-3"], []])
    assert.deepEqual(hosts(other), ["/options/trustedHosts"]);
});

test("N39: every decision of the runtime that depends on the options refuses, and writes nothing", async () => {
  const facts = await fakeHost().facts();
  const running = attemptFixture("a-1", {
    state: "running",
    startedAt: at(1),
    deadlineAt: at(3601),
    tableId: "table-1",
    lease: { holder: "h-1", token: 9, until: at(100) },
  } as object);
  const item = { id: "T-1", title: "one", weight: 1, acceptance: ["A"] };
  const added = addItem(planned({}), item, "service-request-manager", at(0));
  const s = writeRecord(added, recordFixture([running]));
  const use = { options: optionsFixture(), now: at(2), sha256 };
  const { ref } = running;
  const request = { attempt: ref, action: "x", resource: "y" };
  const decided = {
    launch: planLaunch(s, {
      ...use,
      facts,
      holder: "h-1",
      places: 1,
      capacity: 1,
      newId: () => "i",
    } as never),
    answer: decideAnswer(s, { pendingId: "p1", decision: "approve", by: "human", note: "" }, use),
    ingest: decideIngest(s, { ...use, ref, receipt: {}, digest: D } as never),
    effect: decideEffect(s, { grantId: "g", effectKey: "k", fence: 9, request } as never, {
      ...use,
      facts,
    }),
    request: decideRequest(
      s,
      { attemptId: "a-1", action: "x", resource: "y", by: "dev" },
      { ...use, facts },
    ),
  };
  for (const [name, d] of Object.entries(decided)) {
    assert.deepEqual(codes(d.answer), ["engine-refused /options/evidence"], name);
    assert.equal(d.state, undefined, name);
  }
});

test("X69: a stage that asks for a plan of a profile, and no guard: refused before the first start", async () => {
  const facts = await fakeHost().facts();
  const custom = (id: string) => [{ kind: "custom" as const, id, description: id }];
  const stages = empty.stages.map((x) => ({ ...x, entryPolicy: custom("profile-plan") }));
  // no plan is recorded yet: the book is not there
  const s: State = { ...empty, stages };
  const plan = (options: IntegratedOptions) =>
    planLaunch(s, {
      options,
      facts,
      holder: "h-1",
      places: 1,
      capacity: 1,
      now: at(1),
      newId: () => "i",
      sha256,
    });
  for (const evidence of ["none" as const, settings]) {
    const refused = plan(optionsFixture({ evidence }));
    assert.deepEqual(codes(refused.answer), ["engine-refused /options/evidence"]);
    assert.equal(refused.state, undefined);
  }
  const quiet = { ...mine, passes: () => [] };
  assert.ok(plan(withGuard({ evidence: { guard: quiet } })).answer.ok);
  // a policy of somebody else is not ours
  const other = { ...empty.stages[0]!, entryPolicy: custom("theirs") };
  assert.deepEqual(guardProblems({ ...s, stages: [other] }, optionsFixture()), []);
});
