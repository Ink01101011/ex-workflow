// The integrated runtime with a promotion job (E5-spec section 4, PE13), on the fake host with a fake
// clock: this does not show that a real host enforces anything.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import ts from "typescript";
import { sampleReport } from "../common/adlc/fixtures.ts";
import type { Digest } from "../common/adlc/types.ts";
import { answerPending } from "../integration/answer.ts";
import { fakeHost, memoryStore } from "../integration/fake-host.ts";
import type { IntegratedOptions } from "../integration/options.ts";
import type { HostPorts, Receipt, StartOrder } from "../integration/ports.ts";
import { runIntegrated } from "../integration/run.ts";
import { verifyAgain } from "../integration/verify.ts";
import { updateState } from "../integration/update.ts";
import { promotionOptions, withPromotion } from "../interface/profile-promotion.ts";
import {
  candidateOf,
  CHECKS,
  nextOf,
  PromotionRun,
  promotionSite,
} from "../interface/profile-promotion.fixtures.ts";
import { bindingOf, HARNESS, must, site } from "../interface/profiles.fixtures.ts";
import { promotionBook } from "../interface/profile-candidate.ts";
import { drive } from "../methodologies/drive/index.ts";
import { methodologyFactory } from "../registry.ts";
import * as entry from "./index.ts";

const { flowOf } = site(methodologyFactory, drive, readFileSync);
const NOW = "2026-12-28T00:00:00.000Z";
const COMMIT = "1".repeat(40);
const sha = (text: string): Digest => `sha256:${createHash("sha256").update(text).digest("hex")}`;

const receiptOf =
  (kinds: string[], artifactDigest: Digest, result = "succeeded") =>
  (order: StartOrder): Receipt => {
    const { identity, revisions, issuedAt } = order.envelope;
    const { handoff: _h, ...base } = sampleReport();
    const [{ verifier: _v, harnessDigest: _d, ...sample }] = base.evidence as any[];
    const from = { source: "host", hostId: "fake-host" } as const;
    const evidence = kinds.map((kind) => ({
      ...sample,
      kind,
      result,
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
      result,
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
  return { r, store, host, ports, options, events };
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

/** The gate waits for a person, and a second run is sent, for these kinds, that does not end. */
async function withSecondRun(kinds: string[] | undefined) {
  const b = bench("kanban", ALL);
  const orders: StartOrder[] = [];
  const start = (order: StartOrder) => {
    orders.push(order);
    return b.host.runner.start(order);
  };
  b.ports.runner = { ...b.host.runner, start };
  const waits = await runIntegrated(b.ports, b.options);
  assert.equal(waits.status, "waiting");
  b.host.script("T-1", "hang");
  const options = {
    ...b.options,
    actorFor: () => "agent-second",
    maxParallel: 3,
    ...(kinds ? { kindsFor: () => kinds } : {}),
  };
  const ask = { item: "T-1", role: "auditor", by: "human" };
  const run = await verifyAgain(b.ports, options, ask);
  assert.ok(run.ok, JSON.stringify(run));
  const more = await verifyAgain(b.ports, options, ask);
  assert.ok(!more.ok && /has not ended/.test(more.refusals[0]!.message), "one run at a time");
  const open = async () => {
    const id = waits.pending[0]!.id;
    const word = { pendingId: id, decision: "approve" as const, by: "human", note: "ok" };
    const said = await answerPending(b.ports, options, word);
    b.r.s = (await b.store.load()).state;
    return said.ok ? [] : said.refusals.map((x) => x.message);
  };
  const { attemptId } = run.value.ref;
  /** The attempt ends at its host like this, and the runtime sees it. */
  const ends = async (end: Parameters<typeof b.host.finish>[1]) => {
    b.host.finish(attemptId, end);
    b.host.clock.advance(1000);
    await runIntegrated(b.ports, options);
    b.r.s = (await b.store.load()).state;
    return b.r.events("evidence.accepted").some((e) => e.id.endsWith(attemptId));
  };
  /** The host says that it was lost: a report without a verdict, stored by the host itself. */
  const lost = () =>
    updateState<string, any>(b.store, (state) => {
      const { envelope } = orders.find((o) => o.envelope.identity.attemptId === attemptId)!;
      const { report } = receiptOf([], sha(b.r.text))(orders.at(-1)!) as { report: any };
      const { result: _r, handoff: _h, ...rest } = report;
      const { runId, dispatchId, itemId } = envelope.identity;
      const ref = { runId, dispatchId, itemId, attemptId };
      const attempt = { ref, state: "running" as const, at: envelope.issuedAt };
      const crashed = { ...rest, state: "crashed" };
      const ctx = { dispatch: envelope, attempt, trustedHosts: ["fake-host"] };
      const done = entry.acceptExecution(state, crashed, ctx, b.host.clock.now());
      return done.ok
        ? { answer: { ok: true, value: true }, state: done.value.state }
        : ({ answer: { ok: false, refusals: done.rejections } } as any);
    });
  return { b, options, attemptId, open, ends, lost };
}

for (const [kinds, shut] of [
  [["held-out"], true],
  [undefined, true],
  [["notes"], false],
] as const)
  test(`NE17: a second run of the runtime for ${kinds ?? "nobody knows what"} is out: the gate is ${shut ? "shut" : "open"}`, async () => {
    const at = await withSecondRun(kinds && [...kinds]);
    const refused = await at.open();
    assert.equal(refused.length, shut ? 1 : 0, refused.join());
    assert.equal(at.b.r.item.status, shut ? "awaiting_human" : "done");
    if (!shut) return;
    assert.ok(refused[0]!.includes(at.attemptId), refused[0]);
    // nothing is lost: the failed report is stored, and it says no
    assert.ok(await at.ends(receiptOf(["held-out"], sha(at.b.r.text), "failed")));
    assert.match((await at.open()).join(), /held-out/);
    assert.equal(at.b.r.passed, false);
  });

test("NE17: the runtime lost a look: the host records its end, a new look runs, and the gate opens", async () => {
  const at = await withSecondRun(["held-out"]);
  const { b, attemptId } = at;
  assert.equal(await at.ends("lose"), false);
  // the runtime knows only that nobody knows; the gate waits for the word of the host
  assert.match((await at.open()).join(), new RegExp(attemptId));
  const stored = await at.lost();
  assert.ok(stored.ok, JSON.stringify(stored));
  b.host.script("T-1", receiptOf(["held-out"], sha(b.r.text)));
  const again = await verifyAgain(b.ports, at.options, {
    item: "T-1",
    role: "auditor",
    by: "human",
  });
  assert.ok(again.ok, JSON.stringify(again));
  await runIntegrated(b.ports, at.options);
  assert.deepEqual(await at.open(), []);
  assert.equal(b.r.item.status, "done");
  b.r.approve();
});

// ---- the acts through the store of the runtime (NE30, NE31)

const LINE = { kind: "constraint" as const, text: "Say what broke." };
/** Two approved candidates of one profile on one base, and a host with a store. */
function site2() {
  const flow = flowOf("kanban");
  const bug = flow.examples.find((p) => p.id === "bug-fix")!;
  const one = new PromotionRun(flow, sha).baseline().toPass(candidateOf(nextOf(bug, [LINE])));
  const two = one
    .approve()
    .twin("T-2", 200)
    .toPass(candidateOf(nextOf(bug, [], 2)))
    .approve();
  const store = memoryStore(two.s);
  const binding = bindingOf(flow);
  const activate = (item: string) =>
    updateState<string, any>(store, (state) => {
      const done = entry.activateCandidate(state, { item, binding }, two.site, NOW);
      if (!done.ok) return { answer: { ok: true, value: done.rejections[0]!.path } } as any;
      const { added, state: next } = done.value;
      const answer = { ok: true, value: added ? "added" : "there" };
      return (added ? { answer, state: next } : { answer }) as any;
    });
  const acts = async () => must(promotionBook((await store.load()).state)).acts.map((a) => a.act);
  return { store, binding, activate, acts };
}
const said = (answer: unknown) => (answer as { value: string }).value;

test("NE30: two writers at the store of the runtime: one act, for one item and for two", async () => {
  for (const [a, b, other] of [
    ["T-1", "T-1", "there"],
    ["T-1", "T-2", "/base"],
    ["T-2", "T-1", "/base"],
  ] as const) {
    const s = site2();
    const all = await Promise.all([s.activate(a), s.activate(b)]);
    assert.deepEqual(new Set(all.map(said)), new Set(["added", other]));
    assert.deepEqual(await s.acts(), ["baseline", "activate"]);
    assert.equal(s.store.writes, 1);
  }
});

for (const when of ["before", "after"] as const)
  test(`NE31: the save of an act fails ${when} it wrote: one act, and the binding follows`, async () => {
    const s = site2();
    s.store.failNext(when);
    assert.equal(said(await s.activate("T-1")), when === "before" ? "added" : "there");
    assert.deepEqual(await s.acts(), ["baseline", "activate"]);
    // the host died before it stored the binding: the next start derives it again
    const first = must(entry.bindingFor((await s.store.load()).state, s.binding));
    assert.deepEqual(must(entry.bindingFor((await s.store.load()).state, first.binding)), first);
    assert.ok(first.binding.active.includes("bug-fix@2"));
  });

// ---- the guide

test("the examples of the guide run, one after the other, with the entry alone", () => {
  const guide = readFileSync(new URL("../../docs/guide/promotion.md", import.meta.url), "utf8");
  const blocks = [...guide.matchAll(/```ts\n([\s\S]*?)```/g)].map((m) => m[1]!);
  assert.equal(blocks.length, 8);
  const named = [...blocks[0]!.matchAll(/^ {2}(?:type )?(\w+),$/gm)].map((m) => m[1]!);
  for (const name of named.filter((n) => /^[a-z]/.test(n))) assert.ok(name in entry, name);
  const flow = flowOf("kanban");
  // the site of the guide
  const own = promotionSite(flow, { trustedHosts: ["host-1"] });
  const r = new PromotionRun(flow, sha, { site: own });
  const given: Record<string, unknown> = {
    ...entry,
    kanban: flow.plain,
    harness: HARNESS,
    sha256: sha,
    now: NOW,
    users: [],
    binding: bindingOf(flow),
    state: r.s,
  };
  const body = blocks
    .map((block) => block.replace(/^import [\s\S]*? from ".*";$/gm, ""))
    .join("\nstate = yield { state, binding, site };\n");
  const { outputText } = ts.transpileModule(
    `function* guide() {${body}\nreturn { state, binding };}`,
    {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
    },
  );
  const make = new Function(...Object.keys(given), `${outputText}\nreturn guide();`);
  const steps = make(...Object.values(given)) as Generator<any, any, unknown>;
  const active: string[] = [];
  let step = steps.next();
  for (let n = 1; !step.done; n++) {
    assert.ok(entry.promotionOptions(step.value.site));
    active.push(step.value.binding.active.find((ref: string) => ref.startsWith("bug-fix@")));
    r.s = step.value.state;
    // after the third block the item goes through its gate
    if (n === 3) r.toGate().candidateSubject().assess("low").proven().finish().decide();
    step = steps.next(r.s);
  }
  active.push(step.value.binding.active.find((ref: string) => ref.startsWith("bug-fix@")));
  assert.deepEqual(active, [...Array(6).fill("bug-fix@1"), "bug-fix@2", "bug-fix@1"]);
  const { acts } = must(promotionBook(step.value.state));
  assert.deepEqual(
    acts.map((a) => a.act),
    ["baseline", "activate", "rollback"],
  );
});
