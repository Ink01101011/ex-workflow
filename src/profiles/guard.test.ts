// The guard that the runtime gets from a binding (spec D1 section 8). In the runtime: runtime.test.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { setupOf } from "../integration/current.ts";
import { hostProblems } from "../integration/admission.ts";
import { fakeHost } from "../integration/fake-host.ts";
import { optionsFixture } from "../integration/fixtures.ts";
import { addItem, editItem } from "../core/items/record.ts";
import type { ProfileBinding } from "../interface/profile-binding.ts";
import { profilePasses } from "../interface/profile-passes.ts";
import {
  bindingOf,
  BUG,
  FEATURE,
  HARNESS,
  HOSTS,
  RELEASE,
  Run,
  site,
} from "../interface/profiles.fixtures.ts";
import { drive } from "../methodologies/drive/index.ts";
import { methodologyFactory } from "../registry.ts";
import { profileGuard } from "./guard.ts";

const { flowOf } = site(methodologyFactory, drive, readFileSync);
const kanban = flowOf("kanban");
const binding = bindingOf(kanban);
const loose = JSON.parse(JSON.stringify(binding)) as ProfileBinding;

test("the text says the binding, and each part of it changes the text", () => {
  const { text } = profileGuard(binding);
  assert.equal(profileGuard(loose).text, text);
  const other: Partial<ProfileBinding>[] = [
    { profiles: loose.profiles.map((p) => ({ ...p, title: `${p.title}.` })) },
    { active: ["bug-fix@1"] },
    { start: ["ready"] },
    { gates: [{ ...loose.gates[0]!, integrated: true }] },
    { harness: { ...loose.harness, "test-run": [`sha256:${"9".repeat(64)}`] } },
    { trustedHosts: ["host-1"] },
  ];
  const texts = other.map((over) => profileGuard({ ...loose, ...over }).text);
  assert.equal(new Set([text, ...texts]).size, 7);
  assert.deepEqual(profileGuard(binding).trustedHosts, HOSTS);
});

test("a change of the given object after the call changes nothing; a wrong one is refused", () => {
  const given = JSON.parse(JSON.stringify(binding)) as ProfileBinding;
  const guard = profileGuard(given);
  given.trustedHosts.push("evil");
  assert.deepEqual(guard.trustedHosts, HOSTS);
  assert.throws(() => profileGuard({ ...loose, trustedHosts: [] }), /trustedHosts/);
});

test("the kinds of a review are those of the plan; without a plan that holds, the floor only", () => {
  const { reviewKinds } = profileGuard(binding);
  const kinds = (run: Run) => reviewKinds(run.s, "T-1");
  assert.deepEqual(kinds(new Run(kanban, { item: BUG }).plan()), [
    "security-review",
    "code-review",
  ]);
  assert.deepEqual(kinds(new Run(kanban, { item: FEATURE })), ["security-review"]);
  assert.deepEqual(reviewKinds(new Run(kanban).s, "T-9"), ["security-review"]);
  assert.deepEqual(reviewKinds(new Run(kanban).s, "__proto__"), ["security-review"]);
});

test("N47, X70: a start asks for the plan of the item as it is now, and of nothing else", () => {
  const { startProblems } = profileGuard(binding);
  const said = (run: Run) => startProblems(run.s, "T-1");
  const planned = new Run(kanban, { item: RELEASE }).plan();
  // no assessment and no grounding: the start policy asks for them, once
  assert.deepEqual(said(planned), []);
  const [none, ...more] = said(new Run(kanban, { item: BUG }));
  assert.match(none!, /^the plan of "T-1" does not hold: .* has no plan; record a new plan/);
  assert.deepEqual(more, []);
  const { "package-check": _p, ...harness } = loose.harness;
  const [misfit] = profileGuard({ ...loose, harness }).startProblems(planned.s, "T-1");
  assert.match(misfit!, /the binding that has it$/);
  // a question has no plan; what was made one later has lost its own
  const run = new Run(kanban, { item: BUG });
  const question = { id: "Q-1", type: "question" as const, title: "Which one?" };
  run.s = addItem(run.s, question, "human");
  assert.deepEqual(startProblems(run.s, "Q-1"), []);
  run.s = editItem(run.s, "T-1", { type: "question" }, "human");
  assert.equal(said(run).length, 1);
});

test("the policy is the stricter one, and a host without grants is refused for it", async () => {
  const evidence = { guard: profileGuard(binding) };
  const base = {
    "package.publish": { issuer: "human", use: "attempt", maxTtlMs: 900_000 },
  } as const;
  const options = optionsFixture({ evidence, trustedHosts: HOSTS, policy: { actions: base } });
  assert.deepEqual(setupOf(options, "2026-12-27T00:00:00.000Z").policy.actions, {
    "package.publish": { issuer: "human", use: "once", maxTtlMs: 600_000 },
  });
  const facts = { ...(await fakeHost().facts()), grants: "advisory" as const };
  const none = { ...options, policy: { actions: {} } };
  assert.deepEqual(
    hostProblems(facts, none).map((r) => r.path),
    ["/facts/grants"],
  );
});

test("the passes are those of profilePasses from the given position", () => {
  const run = new Run(kanban, { item: RELEASE }).plan().toGate();
  run.proof(
    "high",
    ["test-run", "package-check", "rollback-check"],
    ["code-review", "security-review"],
  );
  run.finish().decide();
  const none = profileGuard(binding);
  assert.deepEqual(none.passes(run.s, 0), []);
  const other = bindingOf(kanban, {
    harness: { ...loose.harness, "test-run": [HARNESS.replace(/d/g, "9")] },
  });
  const [pass, ...more] = profileGuard(other).passes(run.s, 0);
  assert.deepEqual([pass, more], [profilePasses(run.s, other)[0], []]);
  assert.deepEqual(profileGuard(other).passes(run.s, pass!.seq), []);
});
