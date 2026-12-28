// The integrated runtime with the guard of the profiles (spec D1 sections 8, 10 and 11; N39, N40 and
// P13), on the fake host with a fake clock: this does not show that a real host enforces anything.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { sampleReport } from "../common/adlc/fixtures.ts";
import type { Digest } from "../common/adlc/types.ts";
import { addEvidence } from "../core/items/evidence.ts";
import { addItem, editItem } from "../core/items/record.ts";
import { init } from "../core/methodology.ts";
import type { Methodology, Role, WorkflowState } from "../core/types.ts";
import { answerPending } from "../integration/answer.ts";
import { fakeHost, memoryStore } from "../integration/fake-host.ts";
import type { EvidenceGuard, IntegratedOptions } from "../integration/options.ts";
import type { HostPorts, Receipt, StartOrder } from "../integration/ports.ts";
import { readRecord, type Attempt } from "../integration/record.ts";
import { runIntegrated } from "../integration/run.ts";
import { updateState } from "../integration/update.ts";
import { verifyAgain } from "../integration/verify.ts";
import { PROFILES_KEY } from "../interface/profile-plan.ts";
import type { ProfileBinding } from "../interface/profile-binding.ts";
import { candidateOf, nextOf, PromotionRun } from "../interface/profile-promotion.fixtures.ts";
import { activateCandidate, bindingFor } from "../interface/profile-versions.ts";
import { withProfiles } from "../interface/profiles.ts";
import {
  BUG,
  bindingOf,
  GATE,
  HARNESS,
  must,
  RELEASE,
  site,
  type Flow,
  type ItemOf,
} from "../interface/profiles.fixtures.ts";
import { drive } from "../methodologies/drive/index.ts";
import { methodologyFactory } from "../registry.ts";
import { profileGuard } from "./guard.ts";
import { recordPlan } from "./plan.ts";

type State = WorkflowState<any>;
const { flowOf } = site(methodologyFactory, drive, readFileSync);
const NOW = "2026-12-27T00:00:00.000Z";
const COMMIT = "1".repeat(40);
const sha = (text: string): Digest => `sha256:${createHash("sha256").update(text).digest("hex")}`;
const ARTIFACT: Digest = `sha256:${"e".repeat(64)}`;
const CHECKS = ["test-run", "regression-test", "package-check", "rollback-check"];
const REVIEWS = ["code-review", "security-review"];

/** One job: the items T-1, T-2, ... planned by their profiles, and a level for each. */
interface Job {
  flow: Flow;
  binding: ProfileBinding;
  items: { of: ItemOf; level: string }[];
}
const jobOf = (name: string, items: Job["items"], over: Partial<ProfileBinding> = {}): Job => {
  const flow = flowOf(name);
  return { flow, binding: bindingOf(flow, { trustedHosts: ["fake-host"], ...over }), items };
};
const idOf = (n: number) => `T-${n + 1}`;
const role = (id: string): Role => ({
  id,
  name: id,
  modelTier: "small",
  capabilities: ["verify"],
  canApprove: [],
  inputs: [],
  outputs: [],
  do_not: [],
});
/** They work on no item: one says the level, the other reviews inside a run. */
const OTHERS = [role("assessor"), role("auditor")];

/** The job before anybody made a plan. */
function unplanned({ flow, binding, items }: Job): State {
  const m = withProfiles(flow.plain(), binding);
  const roles = [...m.defaultRoles(m.validateConfig(flow.config)), ...OTHERS];
  let s: State = init({ methodology: m, config: flow.config, roles, now: NOW }).state;
  const [by, name, more] =
    flow.name === "scrum"
      ? ["scrum-master", "plan", { goal: "g" }]
      : ["service-request-manager", "replenishment", {}];
  const owner = flow.name === "scrum" ? "product-owner" : by!;
  items.forEach(({ of }, n) => {
    s = addItem(s, { id: idOf(n), title: "The work", weight: 1, ...of }, owner, NOW);
  });
  const ids = items.map((_, n) => idOf(n));
  s = m.ceremonies[name as string]!(s, {
    by: by!,
    now: NOW,
    items: ids,
    ...(more as object),
  }).state;
  return s;
}

function opened(job: Job): State {
  let s = unplanned(job);
  const { binding } = job;
  for (const item of Object.keys(s.items))
    s = must(recordPlan(s, { item, by: "human" }, binding, NOW)).state;
  return s;
}

const receiptOf =
  (kinds: (order: StartOrder) => string[]) =>
  (order: StartOrder): Receipt => {
    const { identity, revisions, issuedAt } = order.envelope;
    const { handoff: _h, ...base } = sampleReport();
    const [{ verifier: _v, harnessDigest: _d, ...sample }] = base.evidence as any[];
    const from = { source: "host", hostId: "fake-host" } as const;
    const evidence = kinds(order).map((kind) => ({
      ...sample,
      kind,
      ref: `ci/${identity.attemptId}/${kind}`,
      by: identity.actor,
      at: issuedAt,
      attemptId: identity.attemptId,
      commit: COMMIT,
      artifactDigest: ARTIFACT,
      provenance: from,
      // the worker of the stage is the author in both: the host names who reviewed (C5 D32)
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
        produced: [
          { kind: "test-output", ref: "ci" },
          { kind: "design-alternatives", ref: "d.md" },
        ],
        notes: "finished",
        do_not: [],
        open_questions: [],
      },
    };
    return { report, artifact: { hostId: "fake-host", commit: COMMIT, artifactDigest: ARTIFACT } };
  };

type Kinds = (order: StartOrder) => string[];
function bench(
  job: Job,
  {
    state = opened(job),
    kinds = () => [...CHECKS, ...REVIEWS],
  }: { state?: State; kinds?: Kinds } = {},
) {
  const store = memoryStore(state);
  const host = fakeHost({ now: NOW });
  job.items.forEach((_, n) => {
    host.script(idOf(n), receiptOf(kinds));
  });
  /** An assessor who works on no item says the level again when the artifact is known. */
  const start: HostPorts["runner"]["start"] = async (order) => {
    const { itemId } = order.envelope.identity;
    const { level } = job.items[Number(itemId.slice(2)) - 1]!;
    for (;;) {
      const { state: s, revision } = await store.load();
      const e = {
        kind: "risk-assessment",
        ref: "risk.md",
        by: "assessor",
        data: { level, factors: [] },
      };
      const saved = await store.save(addEvidence(s, itemId, e, host.clock.now()), revision);
      if (saved.kind === "saved") break;
    }
    return host.runner.start(order);
  };
  const ports: HostPorts = { ...host, store, runner: { ...host.runner, start } };
  const options: IntegratedOptions = {
    methodologyAt: () => job.flow.plain(),
    trustedHosts: ["fake-host"],
    evidence: { guard: profileGuard(job.binding) },
    policy: { actions: {} },
    facts: () => ({}),
    startGrant: () => undefined,
    actorFor: (_item, role) => `agent-${role.id}`,
    modelFor: () => "model-x",
    maxParallel: 2,
  };
  return { store, host, ports, options };
}
type Bench = ReturnType<typeof bench>;
const load = async (b: Bench): Promise<State> => (await b.store.load()).state;
const attemptsOf = (s: State): Attempt[] => {
  const read = readRecord(s);
  return read.ok && read.value ? Object.values(read.value.attempts) : [];
};

/** Runs the job to its end; a person approves what is asked. Gives the items that asked. */
async function work(b: Bench, ports = b.ports, options = b.options): Promise<string[]> {
  const asked: string[] = [];
  for (let n = 0; n < 12; n++) {
    const result = await runIntegrated(ports, options);
    if (result.status === "done") return asked;
    assert.equal(result.status, "waiting", JSON.stringify(result));
    const { id, item } = result.pending[0]!;
    asked.push(item!);
    const word = { pendingId: id, decision: "approve" as const, by: "human", note: "ok" };
    const said = await answerPending(ports, options, word);
    assert.ok(said.ok, JSON.stringify(said));
  }
  throw new Error("a person is asked for ever");
}
const passesIn = (s: State) =>
  s.events
    .filter((e: { type: string }) => e.type === "gate.trusted")
    .map((e: { payload: any }) => `${e.payload.item} ${e.payload.gate}`);

const LOW = { of: BUG, level: "low" };
const HIGH = { of: RELEASE, level: "high" };

for (const name of ["kanban", "scrum"])
  test(`P13: ${name}: a low item without a person, one at high with a person, both done by the runtime`, async () => {
    const job = jobOf(name, [LOW, HIGH]);
    const b = bench(job);
    assert.deepEqual(await work(b), ["T-2"]);
    const s = await load(b);
    assert.deepEqual(
      Object.values(s.items).map((i: any) => i.status),
      ["done", "done"],
    );
    assert.deepEqual(passesIn(s).toString(), "T-1 release,T-2 release");
    assert.equal(b.host.starts.length, 4);
    assert.ok(attemptsOf(s).every((a) => a.outcome === "accepted"));
  });

test("P13: another plan for the item gives its next attempt another profile revision", async () => {
  const revisions = async (atLeast?: "high") => {
    const job = jobOf("kanban", [LOW]);
    let s = opened(job);
    if (atLeast) {
      const operator = { by: "human", reason: "it touches the payment", atLeast };
      s = must(recordPlan(s, { item: "T-1", by: "human", operator }, job.binding, NOW)).state;
    }
    const b = bench(job, { state: s });
    assert.deepEqual(await work(b), atLeast ? ["T-1"] : []);
    return attemptsOf(await load(b)).map((a) => a.profileRevision);
  };
  const [first, again, high] = [await revisions(), await revisions(), await revisions("high")];
  assert.deepEqual(first, again);
  assert.equal(first.length, 2);
  first.forEach((digest, n) => assert.notEqual(digest, high[n]));
});

test("PE4: an attempt of an item planned before the promotion has the revision of before, a new item another", async () => {
  const job = jobOf("kanban", [LOW]);
  const { flow } = job;
  const alone = bench(job);
  await work(alone);
  const before = attemptsOf(await load(alone)).map((a) => a.profileRevision);

  const bug = flow.examples.find((p) => p.id === "bug-fix")!;
  const next = nextOf(bug, [{ kind: "constraint", text: "Say what broke." }]);
  const r = new PromotionRun(flow, sha).baseline(job.binding).toPass(candidateOf(next)).approve();
  const own = { item: r.id, binding: job.binding };
  const { state } = must(activateCandidate(r.s, own, r.site, NOW));
  const { binding } = must(bindingFor(state, job.binding));
  assert.ok(binding.active.includes("bug-fix@2"));
  const revisions = async (s: State) => {
    const b = bench({ ...job, binding }, { state: s });
    await work(b);
    const end = await load(b);
    assert.equal(end.items["T-1"]!.status, "done");
    return attemptsOf(end).map((a) => a.profileRevision);
  };
  assert.deepEqual(await revisions(opened(job)), before);
  const after = await revisions(opened({ ...job, binding }));
  assert.equal(after.length, before.length);
  after.forEach((digest, n) => assert.notEqual(digest, before[n]));
});

// ---- N39: options that are not those of the job

const codesOf = (r: { problems: { code: string; path: string }[] }) =>
  r.problems.map((p) => `${p.code} ${p.path}`);
const WRONG: [string, (o: IntegratedOptions) => Partial<IntegratedOptions>, string][] = [
  ["no guard", () => ({ evidence: "none" }), "/options/evidence"],
  [
    "settings instead of a guard",
    () => ({
      evidence: {
        gates: [GATE],
        checks: [{ kind: "test-run", harness: [HARNESS] }],
        review: { kind: "code-review" },
      },
    }),
    "/options/evidence",
  ],
  ["one host more", () => ({ trustedHosts: ["fake-host", "other"] }), "/options/trustedHosts"],
  ["another host", () => ({ trustedHosts: ["other"] }), "/options/trustedHosts"],
  ["no host", () => ({ trustedHosts: [] }), "/options/trustedHosts"],
];
for (const [name, change, path] of WRONG)
  test(`N39: ${name}: nothing starts, no receipt and no answer is taken, and the job goes on with the right options`, async () => {
    const wrong = (b: Bench) => ({ ...b.options, ...change(b.options) });
    const refusal = `engine-refused ${path}`;
    const fresh = bench(jobOf("scrum", [HIGH]));
    const before = await load(fresh);
    const result = await runIntegrated(fresh.ports, wrong(fresh));
    assert.deepEqual([result.status, codesOf(result)], ["idle", [refusal]]);
    assert.deepEqual(await load(fresh), before);
    assert.equal(fresh.host.starts.length, 0);

    // a question at the gate is open: neither the person nor a new run can get around the plan
    const b = bench(jobOf("scrum", [HIGH]));
    const { pending } = await runIntegrated(b.ports, b.options);
    const open = await load(b);
    const word = { pendingId: pending[0]!.id, decision: "approve" as const, by: "human", note: "" };
    const ask = { item: "T-1", role: "auditor", by: "human" };
    for (const answer of [
      await answerPending(b.ports, wrong(b), word),
      await verifyAgain(b.ports, wrong(b), ask),
    ]) {
      assert.equal(answer.ok, false);
      assert.deepEqual(codesOf({ problems: answer.ok ? [] : answer.refusals }), [refusal]);
    }
    assert.deepEqual(await load(b), open);
    assert.deepEqual(await work(b), ["T-1"]);
  });

test("N39: a receipt that waits is left with the host while the options are wrong", async () => {
  const b = bench(jobOf("kanban", [LOW]));
  b.host.script("T-1", "hang");
  const stop = new AbortController();
  const start = b.ports.runner.start;
  const once: HostPorts = {
    ...b.ports,
    runner: { ...b.ports.runner, start: (o) => start(o).finally(() => stop.abort()) },
  };
  assert.equal((await runIntegrated(once, b.options, stop.signal)).status, "stopped");
  const [order] = b.host.starts;
  b.host.finish(
    order!.envelope.identity.attemptId,
    receiptOf(() => [...CHECKS, ...REVIEWS]),
  );
  b.host.script(
    "T-1",
    receiptOf(() => [...CHECKS, ...REVIEWS]),
  );
  const result = await runIntegrated(b.ports, { ...b.options, evidence: "none" });
  assert.ok(codesOf(result).some((c) => c.endsWith("/options/evidence")));
  const [attempt] = attemptsOf(await load(b));
  assert.deepEqual([attempt!.state, attempt!.outcome], ["running", undefined]);
  assert.deepEqual(await work(b), []);
  assert.equal(b.host.starts.length, 2);
});

test("N39: the key of the plan book in the runtime is the one of the profiles", () => {
  const source = readFileSync(new URL("../integration/guard.ts", import.meta.url), "utf8");
  assert.ok(source.includes(`const PLAN_BOOK = ${JSON.stringify(PROFILES_KEY)};`));
});

test("N46, X69: the policy of the start stage in the runtime is the one of the profiles", () => {
  const stages = unplanned(jobOf("kanban", [LOW])).stages.flatMap((s) => s.entryPolicy);
  const source = readFileSync(new URL("../integration/guard.ts", import.meta.url), "utf8");
  const [policy] = stages.filter((p) => p.kind === "custom");
  assert.ok(policy?.kind === "custom");
  assert.ok(source.includes(`const PLAN_POLICY = ${JSON.stringify(policy.id)};`));
});

for (const name of ["kanban", "scrum"])
  test(`N46, X69: ${name}: no plan and no guard, and a worker wrote that the policy is met: nothing starts`, async () => {
    const job = jobOf(name, [LOW]);
    const claim = { kind: "policy:profile-plan", ref: "me", by: "assessor" };
    const b = bench(job, { state: addEvidence(unplanned(job), "T-1", claim, NOW) });
    const before = await load(b);
    const result = await runIntegrated(b.ports, { ...b.options, evidence: "none" });
    assert.deepEqual(
      [result.status, codesOf(result)],
      ["idle", ["engine-refused /options/evidence"]],
    );
    assert.deepEqual(await load(b), before);
    // what leads out: the guard, and then the plan
    assert.equal((await runIntegrated(b.ports, b.options)).status, "idle");
    assert.equal(b.host.starts.length, 0);
    const { state, revision } = await b.store.load();
    const plan = must(recordPlan(state, { item: "T-1", by: "human" }, job.binding, NOW)).state;
    await b.store.save(plan, revision);
    assert.deepEqual(await work(b), []);
    assert.equal(b.host.starts.length, 2);
  });

// ---- X70: the plan is asked about at every start

const write = async (b: Bench, change: (s: State) => State) => {
  const { state, revision } = await b.store.load();
  assert.equal((await b.store.save(change(state), revision)).kind, "saved");
};
/** What the item is changes, so its plan does not say any more what its gate asks. */
const retyped = (s: State) =>
  editItem(s, "T-1", { type: "task", tags: ["class:feature"] }, "human", NOW);
const released = (s: State) =>
  editItem(s, "T-1", { type: "task", tags: RELEASE.tags! }, "human", NOW);
const WORD = { by: "human", reason: "it is another kind of work" };
const replanned = (job: Job) => (s: State) =>
  must(recordPlan(s, { item: "T-1", by: "human", operator: WORD }, job.binding, NOW)).state;
const without = (binding: ProfileBinding, id: string): ProfileBinding => ({
  ...binding,
  profiles: binding.profiles.filter((p) => p.id !== id),
  active: binding.active.filter((ref) => !ref.startsWith(`${id}@`)),
});

for (const name of ["kanban", "scrum"])
  test(`N47, X70: ${name}: a plan that does not hold any more stops the next run of the item, until there is a new one`, async () => {
    const job = jobOf(name, [LOW]);
    const b = bench(job);
    // the item is edited while its first run works
    const start: HostPorts["runner"]["start"] = async (order) => {
      if (b.host.starts.length === 0) await write(b, retyped);
      return b.ports.runner.start(order);
    };
    const ports = { ...b.ports, runner: { ...b.ports.runner, start } };
    const result = await runIntegrated(ports, b.options);
    assert.deepEqual(
      [result.status, codesOf(result)],
      ["idle", ["engine-refused /items/T-1/plan"]],
    );
    assert.match(result.problems[0]!.message, /"T-1" does not hold: .*recordPlan/);
    const stopped = await load(b);
    assert.deepEqual([b.host.starts.length, attemptsOf(stopped).length], [1, 1]);
    // nothing is written while it waits
    await runIntegrated(b.ports, b.options);
    assert.deepEqual(await load(b), stopped);
    await write(b, replanned(job));
    await runIntegrated(b.ports, b.options);
    assert.equal(b.host.starts.length, 2);
  });

test("N47, X70: a binding without the profile of the plan starts no later run; the right one goes on", async () => {
  const job = jobOf("kanban", [LOW]);
  const b = bench(job);
  const id = ((await load(b)).ext![PROFILES_KEY] as any).items["T-1"][0].plan.profiles[0];
  const wrong = without(job.binding, String(id).split("@")[0]!);
  const options = { ...b.options, evidence: { guard: profileGuard(wrong) } };
  // the first run is over, the second is asked about with the other binding
  let calls = 0;
  const once: IntegratedOptions = {
    ...b.options,
    actorFor: (item, role) => {
      if (calls++ > 0) throw new Error("later");
      return b.options.actorFor(item, role);
    },
  };
  await runIntegrated(b.ports, once);
  assert.equal(b.host.starts.length, 1);
  const before = await load(b);
  const result = await runIntegrated(b.ports, options);
  assert.ok(
    codesOf(result).includes("engine-refused /items/T-1/plan"),
    JSON.stringify(result.problems),
  );
  assert.deepEqual((await load(b)).accounting, before.accounting);
  assert.equal(b.host.starts.length, 1);
  assert.deepEqual(await work(b), []);
  assert.equal(b.host.starts.length, 2);
});

// ---- N40: what was looked at is looked at again when the binding is another one

test("N40: a binding that changes after a clean look: the old passes are looked at again", async () => {
  const job = jobOf("kanban", [LOW]);
  const b = bench(job);
  await work(b);
  const s = await load(b);
  const seen: number[] = [];
  const spied = (binding: ProfileBinding): IntegratedOptions => {
    const guard = profileGuard(binding);
    const passes: EvidenceGuard["passes"] = (state, since) => {
      seen.push(since);
      return guard.passes(state, since);
    };
    return { ...b.options, evidence: { guard: { ...guard, passes } } };
  };
  const { upTo } = (s.ext as any)["integrated-trust"];
  assert.ok(upTo > 0);
  assert.equal((await runIntegrated(b.ports, spied(job.binding))).status, "done");
  assert.deepEqual([...new Set(seen)], [upTo]);
  seen.length = 0;
  // the pinned harness is another one: what it proved then is not confirmed now
  const harness = { ...job.binding.harness, "test-run": [`sha256:${"9".repeat(64)}`] };
  const result = await runIntegrated(
    b.ports,
    spied(bindingOf(job.flow, { ...job.binding, harness })),
  );
  assert.deepEqual([...new Set(seen)], [0]);
  assert.ok(codesOf(result).length > 0);
  assert.ok(codesOf(result).every((c) => c.startsWith("untrusted-pass /events/")));
});

// ---- a runner that dies

/** The ports of a process that is gone at its write number `n`; `died` then settles. */
function mortal(b: Bench, n: number, when: "before" | "after") {
  let writes = 0;
  let die = () => {};
  const died = new Promise<"died">((resolve) => (die = () => resolve("died")));
  const never = new Promise<never>(() => {});
  const alive =
    <A extends unknown[], R>(call: (...given: A) => Promise<R>) =>
    (...given: A): Promise<R> =>
      writes >= n ? never : call(...given);
  const { store, runner, receipts, facts } = b.ports;
  const save: typeof store.save = async (state, expected) => {
    if (writes + 1 < n) {
      writes++;
      return store.save(state, expected);
    }
    writes = n;
    if (when === "after") await store.save(state, expected);
    die();
    return never;
  };
  const ports: HostPorts = {
    ...b.ports,
    store: { load: alive(() => store.load()), save: alive(save) },
    runner: {
      capacity: alive(() => runner.capacity()),
      start: alive((o) => runner.start(o)),
      status: alive((ref, fence) => runner.status(ref, fence)),
      cancel: alive((ref, fence, reason) => runner.cancel(ref, fence, reason)),
    },
    receipts: {
      pending: alive((id) => receipts.pending(id)),
      read: alive((ref) => receipts.read(ref)),
      acknowledge: alive((ref, digest) => receipts.acknowledge(ref, digest)),
    },
    facts: alive(() => facts()),
  };
  return { ports, died };
}

for (const name of ["kanban", "scrum"])
  test(`a runner that dies at any write of a low and a high item, in ${name}: nothing starts twice`, async () => {
    let crashes = 0;
    for (const when of ["before", "after"] as const)
      for (let n = 1; ; n++) {
        const b = bench(jobOf(name, [LOW, HIGH]));
        const { ports, died } = mortal(b, n, when);
        const ended = await Promise.race([died, work(b, ports).then(() => "ended" as const)]);
        if (ended === "died") {
          crashes++;
          b.host.clock.advance(300_000);
          assert.ok((await work(b)).every((item) => item === "T-2"));
        }
        const s = await load(b);
        const at = `${when} write ${n}`;
        assert.ok(
          Object.values(s.items).every((i: any) => i.status === "done"),
          at,
        );
        assert.equal(passesIn(s).toString(), "T-1 release,T-2 release", at);
        assert.equal(b.host.starts.length, 4, at);
        assert.equal(attemptsOf(s).filter((a) => a.outcome === "accepted").length, 4, at);
        assert.equal(s.accounting.length, 4, at);
        const yes = s.events.filter((e: any) => e.type === "pending.decided");
        assert.equal(yes.length, 1, at);
        if (ended === "ended") break;
      }
    // the harness has really been in the launch, the reports and the answer
    assert.ok(crashes >= 12, `${crashes}`);
  });

// ---- the ceremonies: the host calls those of the wrapped methodology

test("a ceremony of the wrapped methodology between two runs keeps the plan asked for; the plain one stops the job", async () => {
  const review = (m: Methodology<any, any>, s: State): State =>
    m.ceremonies["service-delivery-review"]!(s, {
      by: "service-delivery-manager",
      now: NOW,
      policies: { ready: [{ kind: "acceptance-written" }, { kind: "no-open-blockers" }] },
    } as never).state;
  const job = jobOf("kanban", [LOW]);
  const own = withProfiles(job.flow.plain(), job.binding);
  const good = bench(job, { state: review(own, opened(job)) });
  assert.deepEqual(await work(good), []);
  const b = bench(job, { state: review(job.flow.plain(), opened(job)) });
  const result = await runIntegrated(b.ports, b.options);
  assert.equal(result.status, "idle");
  assert.match(result.problems[0]!.message, /withProfiles/);
  assert.equal(b.host.starts.length, 0);
});

for (const name of ["kanban", "scrum"])
  test(`N49: ${name}: a runner that dies at any write while the plan gets old and a new one comes: nothing starts twice`, async () => {
    const need = { action: "run.start", resource: "repo:o/r" };
    /** Until the job is done: a person answers, and the item changes while its first start waits. */
    const drive = async (b: Bench, ports: HostPorts, job: Job) => {
      const change = (to: (s: State) => State) =>
        updateState(ports.store, (s) => ({ state: to(s), answer: { ok: true, value: undefined } }));
      for (let n = 0; n < 30; n++) {
        const result = await runIntegrated(ports, b.options);
        if (result.status === "done") return "ended" as const;
        const s = (await ports.store.load()).state as State;
        const [question] = result.pending;
        if (question && !question.item && s.items["T-1"]!.type === "bug") await change(released);
        else if (question) {
          const now = b.host.clock.now();
          const expiresAt = new Date(Date.parse(now) + 900_000).toISOString();
          await answerPending(ports, b.options, {
            pendingId: question.id,
            decision: "approve",
            by: "human",
            note: "",
            ...(question.item ? {} : { expiresAt }),
          });
        } else if (codesOf(result).some((c) => c.endsWith("/plan"))) await change(replanned(job));
        else throw new Error(JSON.stringify(result));
      }
      throw new Error("no end");
    };
    let deaths = 0;
    for (const when of ["before", "after"] as const)
      for (let n = 1; ; n++) {
        const job = jobOf(name, [LOW]);
        const b = bench(job);
        b.options.startGrant = () => need;
        b.options.policy = {
          actions: { "run.start": { issuer: "human", use: "once", maxTtlMs: 3_600_000 } },
        };
        const { ports, died } = mortal(b, n, when);
        const ended = await Promise.race([died, drive(b, ports, job)]);
        if (ended === "died") {
          deaths++;
          b.host.clock.advance(300_000);
          await drive(b, b.ports, job);
        }
        const s = await load(b);
        const at = `${when} write ${n}`;
        const started = b.host.starts.map((o) => o.envelope.identity.attemptId);
        assert.equal(new Set(started).size, started.length, at);
        // two stages, one run each, whatever died
        assert.deepEqual([started.length, s.accounting.length], [2, 2], at);
        const read = readRecord(s);
        assert.ok(read.ok);
        const lines = Object.values(read.value!.ledger.lines);
        assert.ok(
          lines.every((l) => l.status !== "reserved"),
          at,
        );
        assert.equal(lines.filter((l) => l.status === "reconciled").length, 2, at);
        // the start that waited with the old plan never went out
        assert.ok(
          attemptsOf(s).some((a) => a.outcome === "denied"),
          at,
        );
        assert.equal(s.events.filter((e: any) => e.type === "profile.resolved").length, 2, at);
        if (ended === "ended") break;
      }
    assert.ok(deaths > 20, String(deaths));
  });

for (const name of ["kanban", "scrum"])
  test(`N48, X71: ${name}: five approvals of a high item that nobody reviewed start nothing; a new look opens the gate`, async () => {
    const b = bench(jobOf(name, [HIGH]), {
      kinds: (order) =>
        order.envelope.identity.role === "auditor" ? [...CHECKS, ...REVIEWS] : CHECKS,
    });
    await runIntegrated(b.ports, b.options);
    const before = await load(b);
    const word = { decision: "approve" as const, by: "human", note: "" };
    for (let n = 0; n < 5; n++) {
      const said = await answerPending(b.ports, b.options, {
        ...word,
        pendingId: before.pending[0]!.id,
      });
      assert.equal(said.ok, false);
      await runIntegrated(b.ports, b.options);
      assert.deepEqual(await load(b), before);
    }
    assert.equal(b.host.starts.length, 2);
    const ask = { item: "T-1", role: "auditor", by: "human" };
    assert.ok((await verifyAgain(b.ports, b.options, ask)).ok);
    assert.deepEqual(await work(b), ["T-1"]);
    assert.equal(b.host.starts.length, 3);
  });
