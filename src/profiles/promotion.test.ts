// The integrated runtime with a promotion job (E5-spec section 4, PE13), on the fake host with a fake
// clock: this does not show that a real host enforces anything.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { sampleReport } from "../common/adlc/fixtures.ts";
import type { Digest } from "../common/adlc/types.ts";
import { answerPending } from "../integration/answer.ts";
import { fakeHost, memoryStore } from "../integration/fake-host.ts";
import type { IntegratedOptions } from "../integration/options.ts";
import type { HostPorts, Receipt, StartOrder } from "../integration/ports.ts";
import { runIntegrated } from "../integration/run.ts";
import { promotionOptions, withPromotion } from "../interface/profile-promotion.ts";
import {
  candidateOf,
  CHECKS,
  nextOf,
  PromotionRun,
  promotionSite,
} from "../interface/profile-promotion.fixtures.ts";
import { HARNESS, site } from "../interface/profiles.fixtures.ts";
import { drive } from "../methodologies/drive/index.ts";
import { methodologyFactory } from "../registry.ts";

const { flowOf } = site(methodologyFactory, drive, readFileSync);
const NOW = "2026-12-28T00:00:00.000Z";
const COMMIT = "1".repeat(40);
const sha = (text: string): Digest => `sha256:${createHash("sha256").update(text).digest("hex")}`;

const receiptOf =
  (kinds: string[], artifactDigest: Digest) =>
  (order: StartOrder): Receipt => {
    const { identity, revisions, issuedAt } = order.envelope;
    const { handoff: _h, ...base } = sampleReport();
    const [{ verifier: _v, harnessDigest: _d, ...sample }] = base.evidence as any[];
    const from = { source: "host", hostId: "fake-host" } as const;
    const evidence = kinds.map((kind) => ({
      ...sample,
      kind,
      ref: `ci/${identity.attemptId}/${kind}`,
      by: identity.actor,
      at: issuedAt,
      attemptId: identity.attemptId,
      commit: COMMIT,
      artifactDigest,
      provenance: from,
      ...(CHECKS.includes(kind)
        ? { harnessDigest: HARNESS }
        : { verifier: { actor: "agent-audit", role: "auditor", hostId: "fake-host" } }),
    }));
    const report = {
      ...base,
      identity,
      inputDigest: revisions.inputDigest,
      reportedBy: { hostId: "fake-host" },
      startedAt: issuedAt,
      endedAt: issuedAt,
      observedAt: issuedAt,
      evidence,
      usage: { ...base.usage, tokensIn: 3, tokensOut: 2, durationMs: 1, provenance: from },
      handoff: {
        item: identity.itemId,
        role: identity.role,
        produced: [{ kind: "test-output", ref: "ci" }],
        notes: "finished",
        do_not: [],
        open_questions: [],
      },
    } as Receipt["report"];
    return { report, artifact: { hostId: "fake-host", commit: COMMIT, artifactDigest } };
  };

function bench(name: string, kinds: string[], digestOf = sha) {
  const flow = flowOf(name);
  const own = promotionSite(flow, { trustedHosts: ["fake-host"] });
  const r = new PromotionRun(flow, sha, { site: own })
    .baseline()
    .candidate(candidateOf(nextOf(flow.examples[0]!)));
  const store = memoryStore(r.s);
  const host = fakeHost({ now: NOW });
  host.script("T-1", receiptOf(kinds, digestOf(r.text)));
  const { trustedHosts, ...evidence } = promotionOptions(own);
  const ports: HostPorts = { ...host, store };
  const options: IntegratedOptions = {
    methodologyAt: () => withPromotion(flow.plain(), own),
    trustedHosts,
    evidence,
    policy: { actions: {} },
    facts: () => ({}),
    startGrant: () => undefined,
    actorFor: (_item, role) => `agent-${role.id}`,
    modelFor: () => "model-x",
    maxParallel: 1,
  };
  const events = async (type: string) =>
    (await store.load()).state.events.filter((e) => e.type === type);
  return { r, store, ports, options, events };
}
const ALL = [...CHECKS, "candidate-review"];

for (const name of ["kanban", "scrum", "waterfall"])
  test(`PE13: ${name}: the runtime takes a candidate to a person, the gate opens, and it is approved`, async () => {
    const b = bench(name, ALL);
    const waits = await runIntegrated(b.ports, b.options);
    assert.equal(waits.status, "waiting", JSON.stringify(waits));
    assert.equal((await b.events("gate.trusted")).length, 0);
    const word = {
      pendingId: waits.pending[0]!.id,
      decision: "approve" as const,
      by: "human",
      note: "ok",
    };
    const said = await answerPending(b.ports, b.options, word);
    assert.ok(said.ok, JSON.stringify(said));
    const end = await runIntegrated(b.ports, b.options);
    assert.equal(end.status, "done", JSON.stringify(end));
    assert.equal((await b.store.load()).state.items["T-1"]!.status, "done");
    const passes = await b.events("gate.trusted");
    assert.ok(passes.length >= 1);
    for (const e of passes) assert.equal((e.payload as any).subject.artifactDigest, sha(b.r.text));

    // the approval stands on the state that the runtime left
    b.r.s = (await b.store.load()).state;
    b.r.approve();
    const [approved] = b.r.events("candidate.approved");
    assert.deepEqual([approved!.by, approved!.digest], ["kk", sha(b.r.text)]);
  });

test("PE13: without the held-out run the runtime opens no gate", async () => {
  const b = bench("kanban", ALL.slice(1));
  const end = await runIntegrated(b.ports, b.options);
  assert.notEqual(end.status, "done");
  for (const { id } of end.pending)
    await answerPending(b.ports, b.options, {
      pendingId: id,
      decision: "approve",
      by: "human",
      note: "",
    });
  assert.equal((await b.events("gate.trusted")).length, 0);
  assert.notEqual((await b.store.load()).state.items["T-1"]!.status, "done");
});
