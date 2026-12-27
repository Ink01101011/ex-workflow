import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { drive } from "../methodologies/drive/index.ts";
import { methodologyFactory } from "../registry.ts";
import { randomProfile, seeded } from "../common/profiles/fixtures.ts";
import { resolvePlan } from "../common/profiles/resolve.ts";
import type { Profile, ResolvedPlan } from "../common/profiles/types.ts";
import { closedSettings, evidenceSettings } from "./profile-settings.ts";
import { bindingOf, GATE, HARNESS, HOSTS, must, site } from "./profiles.fixtures.ts";
import { trustedOptions } from "./trusted-evidence-options.ts";

const { example, flowOf } = site(methodologyFactory, drive, readFileSync);

const flow = flowOf("kanban");
const planOf = (cls: string, offered: Profile[]): ResolvedPlan =>
  must(resolvePlan({ item: { id: "T-1", type: "task", tags: [`class:${cls}`] }, offered }));

test("the settings of a release: each check and review with its level, no highRisk", () => {
  const gates = [{ id: GATE, stage: "review", integrated: true }];
  const plan = planOf("release", [example("release")]);
  assert.deepEqual(evidenceSettings(plan, bindingOf(flow, { gates })), {
    gates: [GATE],
    integratedGates: [GATE],
    checks: [
      { kind: "package-check", harness: [HARNESS], from: "low" },
      { kind: "rollback-check", harness: [HARNESS], from: "high" },
      { kind: "test-run", harness: [HARNESS], from: "low" },
    ],
    review: { kind: "security-review", from: "high" },
    reviews: [{ kind: "code-review", from: "low" }],
    trustedHosts: HOSTS,
  });
});

test("without a further review or an integrated gate those keys are left out", () => {
  const { practices, ...rest } = example("feature");
  const none = { ...rest, practices: practices.filter((p) => p.kind !== "review") };
  const settings = evidenceSettings(planOf("feature", [none]), bindingOf(flow));
  assert.deepEqual(
    new Set(Object.keys(settings)),
    new Set(["checks", "gates", "review", "trustedHosts"]),
  );
  assert.ok(trustedOptions(settings, "t"));
});

test("a profile that asks for the security review earlier moves its level", () => {
  const base = example("feature");
  const early: Profile = {
    ...base,
    practices: [...base.practices, { kind: "review", evidence: "security-review", from: "low" }],
  };
  const { review } = evidenceSettings(planOf("feature", [early]), bindingOf(flow));
  assert.deepEqual(review, { kind: "security-review", from: "low" });
});

test("random plans give settings that withTrustedEvidence takes", () => {
  const pick = seeded(63);
  let n = 0;
  for (let i = 0; i < 300; i++) {
    const read = resolvePlan({
      item: { id: "T-1", type: "bug" },
      offered: [randomProfile("a", pick), randomProfile("b", pick)],
    });
    if (!read.ok) continue;
    const plan = read.value;
    const kinds = plan.requirements.flatMap((r) =>
      r.practice.kind === "check" ? [[r.practice.evidence, [HARNESS]]] : [],
    );
    const binding = bindingOf(flow, { harness: Object.fromEntries(kinds) });
    assert.ok(trustedOptions(evidenceSettings(plan, binding), "t"));
    n++;
  }
  assert.ok(n > 30, `only ${n} plans`);
});

test("the closed settings are valid and name a host that no binding can have", () => {
  const closed = closedSettings(bindingOf(flow));
  assert.ok(trustedOptions(closed, "t"));
  assert.throws(() => bindingOf(flow, { trustedHosts: closed.trustedHosts }), /trustedHosts/);
});
