// The question about a run that a guarded gate refused (C3-spec D18, D19; cases X71 to X79), on the real
// engine, the real evidence policy and the fake host. An approval asks the gate again and starts nothing.
import { test } from "node:test";
import assert from "node:assert/strict";
import { sampleReport } from "../common/adlc/fixtures.ts";
import { decide } from "../core/gates.ts";
import { clearBlocker, raiseBlocker } from "../core/items/blockers.ts";
import { addEvidence } from "../core/items/evidence.ts";
import { moveItem } from "../core/items/move.ts";
import { addItem, editItem } from "../core/items/record.ts";
import { init } from "../core/methodology.ts";
import type { Gate, Handoff, Methodology, Role, WorkflowState } from "../core/types.ts";
import { investigation } from "../methodologies/investigation/index.ts";
import { kanban } from "../methodologies/kanban/index.ts";
import { scrum } from "../methodologies/scrum/index.ts";
import { heldTokens } from "./admission.ts";
import { answerPending, type PersonAnswer } from "./answer.ts";
import { recordArtifact } from "./artifact.ts";
import { fakeHost, memoryStore, type FakeHost, type MemoryStore } from "./fake-host.ts";
import { at, D, optionsFixture } from "./fixtures.ts";
import { changedSince, gateAsked, leaveGate } from "./gate-question.ts";
import type { IntegratedOptions } from "./options.ts";
import type { HostPorts, Receipt, StartOrder } from "./ports.ts";
import { readRecord, type Answer, type Attempt } from "./record.ts";
import { dispatchReady } from "./dispatch.ts";
import { runIntegrated } from "./run.ts";
import { verifyAgain } from "./verify.ts";

type State = WorkflowState<string>;
type Name = "kanban" | "scrum";
const C1 = "1".repeat(40);
const A1 = `sha256:${"d".repeat(64)}`;
/** The stage in which the first run works; Kanban pulls the card into it from another one. */
const GATED: Record<Name, string> = { kanban: "dev", scrum: "in_progress" };
const methods = { kanban: () => kanban(), scrum: () => scrum() };
const role = (id: string, over: Partial<Role> = {}): Role => ({
  id,
  name: id,
  modelTier: "small",
  capabilities: ["review"],
  canApprove: [],
  inputs: [],
  outputs: [],
  do_not: [],
  ...over,
});

function board(name: Name, gate: Partial<Gate> = {}, ids = ["T-1"]): State {
  const config = {
    kanban: {},
    scrum: {
      sprintBudget: { tokens: 100_000 },
      productGoal: "v1",
      definitionOfDone: [{ kind: "evidence" as const, evidenceKind: "test-output" }],
      fallbackTokensPerWeight: 700,
    },
  }[name];
  const m = methods[name]() as unknown as Methodology<unknown, string>;
  let s: State = init({ methodology: m, config, now: at(0) }).state;
  const owner = name === "scrum" ? "product-owner" : "service-request-manager";
  for (const id of ids)
    s = addItem(s, { id, title: "one", weight: 1, acceptance: ["A"] }, owner, at(0));
  const [by, ceremony] =
    name === "scrum" ? ["scrum-master", "plan"] : ["service-request-manager", "replenishment"];
  s = m.ceremonies[ceremony!]!(s, { by: by!, now: at(0), goal: "g", items: ids }).state;
  const full: Gate = {
    id: "release",
    requires: ["human"],
    evidence: [],
    onFail: { action: "block" },
    ...gate,
  };
  const stages = s.stages.map((x) => (x.id === GATED[name] ? { ...x, gate: full } : x));
  return { ...s, stages, roles: { ...s.roles, qa: role("qa") } };
}

/** What a run brings; only a run as `qa` brings the review that the gate asks for. */
const brings =
  (handoff: Partial<Handoff> = {}) =>
  (order: StartOrder): Receipt => {
    const { identity, revisions, issuedAt } = order.envelope;
    const { handoff: _h, ...base } = sampleReport();
    const [{ verifier: _v, ...sample }] = base.evidence as [(typeof base.evidence)[number]];
    const entry = (kind: string) => ({
      ...sample,
      kind,
      ref: `ci/${identity.attemptId}/${kind}`,
      attemptId: identity.attemptId,
      commit: C1,
      artifactDigest: A1,
      harnessDigest: D,
      at: issuedAt,
    });
    const report = {
      ...base,
      identity,
      inputDigest: revisions.inputDigest,
      startedAt: issuedAt,
      endedAt: issuedAt,
      observedAt: issuedAt,
      evidence: [entry("test-run"), ...(identity.role === "qa" ? [entry("review")] : [])],
      usage: { ...base.usage, tokensIn: 300, tokensOut: 200, durationMs: 1000 },
      handoff: {
        item: identity.itemId,
        role: identity.role,
        produced: [{ kind: "test-output", ref: "ci" }],
        notes: "finished",
        do_not: [],
        open_questions: [],
        ...handoff,
      },
    };
    return { report, artifact: { hostId: "host-1", commit: C1, artifactDigest: A1 } };
  };

interface Bench {
  h: FakeHost;
  store: MemoryStore;
  ports: HostPorts;
  options: IntegratedOptions;
}
const evidence = {
  gates: ["release"],
  checks: [{ kind: "test-run", harness: [D] }],
  review: { kind: "review" },
};
function bench(name: Name, state = board(name), over: Partial<IntegratedOptions> = {}): Bench {
  const h = fakeHost({ now: at(1) });
  h.script("T-1", brings());
  const store = memoryStore(state);
  const options = optionsFixture({
    methodologyAt: methods[name],
    evidence,
    actorFor: (_item, r) => `agent-${r.id}`,
    kindsFor: (_item, r) => (r.id === "qa" ? ["test-run", "review"] : undefined),
    maxParallel: 3,
    ...over,
  });
  return { h, store, ports: { ...h, store }, options };
}
const load = async (b: Bench) => (await b.store.load()).state;
const write = async (b: Bench, change: (s: State) => State) => {
  const { state, revision } = await b.store.load();
  assert.equal((await b.store.save(change(state), revision)).kind, "saved");
};
const codes = (r: Answer<unknown>) =>
  r.ok ? ["ok"] : r.refusals.map((x) => `${x.code} ${x.path}`);
const attempts = (s: State): Attempt[] => {
  const read = readRecord(s);
  return read.ok && read.value ? Object.values(read.value.attempts) : [];
};
const held = (s: State) => {
  const read = readRecord(s);
  return read.ok && read.value ? heldTokens(read.value) : 0;
};
const run = (b: Bench) => runIntegrated(b.ports, b.options);
const say = async (b: Bench, over: Partial<PersonAnswer> = {}) => {
  const pendingId = (await load(b)).pending[0]?.id ?? "p1";
  const word = { pendingId, decision: "approve" as const, by: "human", note: "", ...over };
  return answerPending(b.ports, b.options, word);
};
const verify = (b: Bench) =>
  verifyAgain(b.ports, b.options, { item: "T-1", role: "qa", by: "human" });
const statusOf = (s: State) => s.items["T-1"]!.status;
const count = (s: State, type: string) => s.events.filter((e) => e.type === type).length;
const costs = async (b: Bench) => {
  const s = await load(b);
  return [b.h.starts.length, s.accounting.length, held(s)];
};
/** The work is done, and its gate refused it: nobody reviewed. */
async function refused(name: Name, state?: State, over?: Partial<IntegratedOptions>) {
  const b = bench(name, state, over);
  const result = await run(b);
  assert.equal(result.status, "waiting", JSON.stringify(result));
  assert.deepEqual(await costs(b), [1, 1, 0]);
  return b;
}
const again = { again: true as const };

for (const name of ["kanban", "scrum"] as const)
  test(`X71: ${name}: five approvals while the gate refuses: no start, no line, no reservation, the same state`, async () => {
    const b = await refused(name);
    const before = await load(b);
    const [question, ...more] = before.pending;
    assert.deepEqual([question!.kind, question!.gate, more], ["gate", "release", []]);
    assert.equal(before.items["T-1"]!.stage, GATED[name]);
    // what a question of the engine shows comes first, then why this one is asked
    assert.match(
      question!.question,
      /^Approve gate "release" for "one" \(T-1\)\? Attempt \S+ ended, and the engine refused its handoff: ".*'review' is missing/,
    );
    assert.match(
      question!.question,
      /no run starts\. Approve with "again": plan it again\. Reject:/,
    );
    for (let n = 0; n < 5; n++) {
      const said = await say(b);
      assert.deepEqual(codes(said), ["engine-refused /decision"]);
      assert.ok(!said.ok && /"review" is missing/.test(said.refusals[0]!.message));
      assert.equal((await run(b)).status, "waiting");
      assert.deepEqual(await load(b), before);
    }
    assert.deepEqual(await costs(b), [1, 1, 0]);
  });

for (const name of ["kanban", "scrum"] as const)
  test(`X72: ${name}: a person looks again, the gate is asked again, and the item passes it once`, async () => {
    const b = await refused(name);
    assert.deepEqual(codes(await verify(b)), ["ok"]);
    assert.equal((await run(b)).status, "waiting");
    assert.deepEqual(await costs(b), [2, 2, 0]);
    assert.deepEqual(codes(await say(b)), ["ok"]);
    const s = await load(b);
    assert.notEqual(s.items["T-1"]!.stage, GATED[name]);
    assert.deepEqual([count(s, "gate.passed"), count(s, "gate.trusted")], [1, 1]);
    assert.deepEqual(s.pending, []);
    assert.equal(attempts(s)[0]!.answer!.decision, "approve");
    assert.deepEqual(codes(await say(b)), ["unsupported-transition /pendingId"]);
    // no pass is one that nobody looked at
    assert.ok((await run(b)).problems.every((p) => p.code !== "untrusted-pass"));
  });

/** An investigation whose first run works in the guarded stage itself: nothing moved the item into it. */
function inquiry(over: Partial<IntegratedOptions> = {}) {
  const m = investigation() as unknown as Methodology<unknown, string>;
  const config = { question: "why", maxRounds: 2, budget: { turns: 20 } };
  let s: State = init({ methodology: m, config, now: at(0) }).state;
  const predictions = [
    { hypothesis: "a", prediction: "yes" },
    { hypothesis: "b", prediction: "no" },
  ];
  const hypotheses = ["a", "b"].map((id) => ({ id, claim: id, falsifiedBy: `not ${id}` }));
  for (const [name, input] of [
    ["intake", { item: "q" }],
    ["hypotheses", { hypotheses }],
    ["preregister", { experiment: { id: "e1", procedureRef: "proc", predictions } }],
  ] as const)
    s = m.ceremonies[name]!(s, { by: "investigator", now: at(0), ...input }).state;
  const gate: Gate = {
    id: "release",
    requires: ["human"],
    evidence: [],
    onFail: { action: "block" },
  };
  const stages = s.stages.map((x) => (x.id === "execute" ? { ...x, gate } : x));
  const roles = { ...s.roles, qa: role("qa"), assessor: role("assessor") };
  const b = bench(
    "kanban",
    { ...s, stages, roles },
    { methodologyAt: () => investigation(), ...over },
  );
  const produced = [{ kind: "experiment-output", ref: "out" }];
  b.h.script(ITEM, brings({ produced }));
  return { b, produced };
}
const ITEM = "q-run-1";
const look = (b: Bench) => verifyAgain(b.ports, b.options, { item: ITEM, role: "qa", by: "human" });

test("X72: investigation: the gate is on the stage of the first run, and a good look opens it", async () => {
  const { b } = inquiry();
  assert.equal((await run(b)).status, "waiting");
  assert.equal((await load(b)).pending[0]!.kind, "gate");
  const before = await load(b);
  assert.deepEqual(codes(await say(b)), ["engine-refused /decision"]);
  assert.deepEqual(await load(b), before);
  assert.deepEqual(codes(await look(b)), ["ok"]);
  await run(b);
  assert.deepEqual(await costs(b), [2, 2, 0]);
  const looked = await load(b);
  assert.deepEqual(codes(await say(b)), ["ok"]);
  const s = await load(b);
  assert.equal(s.items[ITEM]!.stage, "observed");
  assert.deepEqual([count(s, "gate.passed"), count(s, "gate.trusted")], [1, 1]);
  // the trial is no run: the only move is the one out of the gate
  assert.equal(count(s, "item.transition"), count(looked, "item.transition") + 1);
  assert.deepEqual(await costs(b), [2, 2, 0]);
});

test("X72: investigation: a low item with a failed look waits, and a good look opens its gate", async () => {
  const { b, produced } = inquiry({
    evidence: { ...evidence, review: { kind: "review", from: "medium" } },
  });
  await run(b);
  const low = {
    kind: "risk-assessment",
    ref: "r",
    by: "assessor",
    data: { level: "low", factors: [] },
  };
  await write(b, (s) => addEvidence(s, ITEM, low, b.h.clock.now()));
  b.h.script(ITEM, (order) => {
    const r = brings({ produced })(order) as any;
    r.report.evidence[1].result = "failed";
    r.report.result = "failed";
    delete r.report.handoff;
    return r as Receipt;
  });
  assert.deepEqual(codes(await look(b)), ["ok"]);
  await run(b);
  const said = await say(b);
  assert.deepEqual(codes(said), ["engine-refused /decision"]);
  assert.ok(!said.ok && /failed/.test(said.refusals[0]!.message), JSON.stringify(said));
  b.h.script(ITEM, brings({ produced }));
  assert.deepEqual(codes(await look(b)), ["ok"]);
  await run(b);
  assert.deepEqual(codes(await say(b)), ["ok"]);
  assert.equal((await load(b)).items[ITEM]!.stage, "observed");
  assert.deepEqual(await costs(b), [3, 3, 0]);
});

test("X72: a run that asked for a review gets it after the gate", async () => {
  for (const verdict of ["done", "needs-review"] as const) {
    // the next stage is one where nobody reviews as a rule
    const start = board("kanban");
    const stages = start.stages.map(({ review: _r, ...x }) => x);
    const b = bench("kanban", { ...start, stages });
    b.h.script("T-1", brings({ verdict }));
    await run(b);
    b.h.script("T-1", brings());
    await verify(b);
    await run(b);
    assert.deepEqual(codes(await say(b)), ["ok"]);
    const { status } = (await load(b)).items["T-1"]!;
    assert.equal(status, verdict === "done" ? "todo" : "review");
  }
});

for (const name of ["kanban", "scrum"] as const)
  test(`X73: ${name}: "again" plans the item again, once, and passes no gate`, async () => {
    const b = await refused(name);
    assert.deepEqual(codes(await say(b, again)), ["ok"]);
    const s = await load(b);
    assert.deepEqual([s.items["T-1"]!.status, s.pending], ["todo", []]);
    assert.deepEqual([count(s, "gate.passed"), count(s, "gate.failed")], [0, 0]);
    // answered: it is not taken twice
    assert.deepEqual(codes(await say(b, { ...again, pendingId: "p1" })), [
      "unsupported-transition /pendingId",
    ]);
    assert.deepEqual(await load(b), s);
    assert.equal((await run(b)).status, "waiting");
    assert.deepEqual(await costs(b), [2, 2, 0]);
  });

test('X73: "again" keeps the budget: without one the item waits in its queue', async () => {
  const b = await refused("scrum");
  assert.deepEqual(codes(await say(b, again)), ["ok"]);
  await write(b, (s) => ({
    ...s,
    iterations: s.iterations.map((it) => ({ ...it, budget: { tokens: 600 } })),
  }));
  await run(b);
  assert.deepEqual(await costs(b), [1, 1, 0]);
});

test("X73: again is refused with reject, and on every other question", async () => {
  const b = await refused("scrum");
  const s = await load(b);
  for (const [over, code] of [
    [{ ...again, decision: "reject" as const }, "invalid-shape /again"],
    [{ again: false as never }, "invalid-shape /again"],
    [{ again: "yes" as never }, "invalid-shape /again"],
    [{ ...again, by: "mai" }, "engine-refused /by"],
    [{ ...again, by: "developer" }, "actor-conflict /by"],
    [{ ...again, pendingId: "p9" }, "unsupported-transition /pendingId"],
  ] as const)
    assert.deepEqual(codes(await say(b, over)), [code]);
  assert.deepEqual(await load(b), s);

  // the engine's own question at the same gate
  const own = bench("scrum", undefined, { evidence: "none" });
  await run(own);
  const [asked] = (await load(own)).pending;
  assert.deepEqual(
    [asked!.kind, asked!.question],
    ["gate", 'Approve gate "release" for "one" (T-1)?'],
  );
  assert.deepEqual(codes(await say(own, again)), ["unsupported-transition /again"]);
  assert.deepEqual(codes(await say(own)), ["ok"]);

  // a run that crashed, and a start that waits for its grant
  const crashed = bench("scrum");
  crashed.h.script("T-1", (order) => {
    const r = brings()(order);
    return { ...r, report: { ...(r.report as object), state: "crashed", result: undefined } };
  });
  await run(crashed);
  assert.equal((await load(crashed)).pending[0]!.kind, "decision");
  assert.deepEqual(codes(await say(crashed, again)), ["unsupported-transition /again"]);
  const waits = bench("scrum", undefined, {
    startGrant: () => ({ action: "run.start", resource: "r" }),
    policy: { actions: { "run.start": { issuer: "human", use: "once", maxTtlMs: 3_600_000 } } },
  });
  await run(waits);
  assert.deepEqual(codes(await say(waits, { ...again, expiresAt: at(900) })), [
    "unsupported-transition /again",
  ]);
});

for (const name of ["kanban", "scrum"] as const)
  test(`X74: ${name}: two hands at once: one start at the most`, async () => {
    const hands: Record<string, (b: Bench) => Promise<Answer<unknown>>> = {
      approve: (b) => say(b),
      again: (b) => say(b, again),
      verify,
    };
    for (const [first, second] of [
      ["approve", "again"],
      ["again", "approve"],
      ["again", "again"],
      ["again", "verify"],
      ["verify", "again"],
      ["verify", "verify"],
    ] as const) {
      const b = await refused(name);
      const both = await Promise.all([hands[first]!(b), hands[second]!(b)]);
      const at = `${first} and ${second}: ${JSON.stringify(both.map(codes))}`;
      assert.equal(both.filter((r) => r.ok).length, 1, at);
      await run(b);
      assert.deepEqual(await costs(b), [2, 2, 0], at);
    }
  });

for (const name of ["kanban", "scrum"] as const)
  test(`X74: ${name}: "again" waits for a verification that is under way`, async () => {
    const b = await refused(name);
    b.h.script("T-1", "hang");
    assert.deepEqual(codes(await verify(b)), ["ok"]);
    const s = await load(b);
    const said = await say(b, again);
    assert.deepEqual(codes(said), ["unsupported-transition /pendingId"]);
    assert.ok(!said.ok && /has not ended/.test(said.refusals[0]!.message));
    assert.deepEqual(await load(b), s);
  });

const CHANGES = {
  "item.edited": (b: Bench) =>
    write(b, (s) => editItem(s, "T-1", { acceptance: ["B"] }, "human", b.h.clock.now())),
  "evidence.subject": (b: Bench) =>
    recordArtifact(b.ports, b.options, {
      item: "T-1",
      commit: C1,
      artifactDigest: A1,
      stage: "integrated",
      hostId: "host-1",
      by: { actor: "merge-bot", role: "scrum-master" },
    }),
  "profile.resolved": (b: Bench) =>
    write(b, (s) => {
      const event = {
        seq: s.events.at(-1)!.seq + 1,
        at: b.h.clock.now(),
        type: "profile.resolved",
        by: "human",
        payload: { item: "T-1" },
      };
      return { ...s, events: [...s.events, event] };
    }),
};
for (const type of ["item.edited", "evidence.subject", "profile.resolved"] as const)
  test(`X75: ${type} after the question: its approval is refused, and a new question is asked`, async () => {
    const b = await refused("scrum");
    const old = (await load(b)).pending[0]!.id;
    b.h.clock.advance(1000);
    await CHANGES[type](b);
    // evidence that is good does not help the old question; a plan needs a guard that reads it
    const proven = type !== "profile.resolved";
    if (proven) assert.deepEqual(codes(await verify(b)), ["ok"]);
    const s = await load(b);
    const said = await say(b);
    assert.deepEqual(codes(said), ["unsupported-transition /pendingId"]);
    assert.ok(!said.ok && said.refusals[0]!.message.includes(type));
    assert.deepEqual(await load(b), s);
    // the next plan asks anew, once
    await run(b);
    const { pending } = await load(b);
    assert.equal(pending.length, 1);
    assert.notEqual(pending[0]!.id, old);
    assert.match(pending[0]!.question, new RegExp(`asked again because of ${type}`));
    await run(b);
    assert.deepEqual((await load(b)).pending, pending);
    assert.deepEqual(codes(await say(b, { pendingId: old })), [
      "unsupported-transition /pendingId",
    ]);
    if (!proven) return;
    assert.deepEqual(codes(await say(b)), ["ok"]);
    assert.equal(count(await load(b), "gate.passed"), 1);
  });

test('X75: "again" is about the item as it is now: a change does not refuse it', async () => {
  const b = await refused("scrum");
  await CHANGES["item.edited"](b);
  assert.deepEqual(codes(await say(b, again)), ["ok"]);
});

test("X75: a blocked item gets its new question when it is free again", async () => {
  const b = await refused("scrum");
  await write(b, (s) => raiseBlocker(s, "T-1", "stop", "human", "human", b.h.clock.now()));
  await CHANGES["item.edited"](b);
  const s = await load(b);
  await run(b);
  assert.deepEqual([(await load(b)).pending, statusOf(await load(b))], [s.pending, "blocked"]);
  await write(b, (x) => clearBlocker(x, "T-1", "T-1-b1", "human", b.h.clock.now()));
  await run(b);
  const [question] = (await load(b)).pending;
  assert.notEqual(question!.id, s.pending[0]!.id);
});

test("X75: what cannot be read counts as a change, and a question of another stage is none of the gate", async () => {
  const s = await load(await refused("scrum"));
  const { id } = s.pending[0]!;
  assert.deepEqual([changedSince(s, "T-1", id), gateAsked(s, "T-1", id)], [undefined, "release"]);
  const seq = s.events.at(-1)!.seq + 1;
  const odd = { seq, at: at(9), by: "x", type: "item.edited", payload: { id: "T-1" } };
  assert.equal(
    changedSince({ ...s, events: [...s.events, odd] }, "T-1", id),
    `item.edited at seq:${seq}`,
  );
  const moved = leaveGate(s, "T-1", at(9));
  assert.deepEqual([moved.items["T-1"]!.stage, statusOf(moved)], ["sprint", "awaiting_human"]);
  assert.equal(gateAsked(moved, "T-1", id), undefined);
  assert.equal(leaveGate(moved, "T-1", at(9)), moved);
});

test("X75: a change of another item, or of a field that no evidence is about, leaves the question", async () => {
  const b = await refused("scrum", board("scrum", {}, ["T-1"]));
  await write(b, (s) => {
    const more = addItem(s, { id: "T-2", title: "two" }, "product-owner", at(9));
    const other = editItem(more, "T-2", { acceptance: ["B"] }, "human", at(9));
    return editItem(other, "T-1", { priority: 7 }, "human", at(9));
  });
  const other = { item: "T-2", commit: C1, artifactDigest: A1, stage: "delivered" as const };
  const by = { actor: "agent-2", role: "developer" };
  assert.ok((await recordArtifact(b.ports, b.options, { ...other, hostId: "host-1", by })).ok);
  const [asked] = (await load(b)).pending;
  await verify(b);
  await run(b);
  assert.deepEqual((await load(b)).pending, [asked]);
  assert.deepEqual(codes(await say(b)), ["ok"]);
});

/** The ports of a process that is gone at its write number `n`. */
function mortal(b: Bench, n: number, when: "before" | "after") {
  let writes = 0;
  let die = () => {};
  const died = new Promise<"died">((resolve) => (die = () => resolve("died")));
  const never = new Promise<never>(() => {});
  const alive = <T extends object>(port: T): T =>
    Object.fromEntries(
      Object.entries(port).map(([key, call]) => [
        key,
        (...given: unknown[]) =>
          writes >= n ? never : (call as (...all: unknown[]) => unknown)(...given),
      ]),
    ) as T;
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
    store: alive({ load: () => store.load(), save }),
    runner: alive({ ...runner }),
    receipts: alive({ ...receipts }),
    ...alive({ facts }),
  };
  return { b: { ...b, ports }, died };
}
for (const name of ["kanban", "scrum"] as const)
  test(`X76: ${name}: a death at each write, and the same said again: one start and one line at the most`, async () => {
    for (const [what, act] of [
      ["again", (b: Bench) => say(b, { ...again, pendingId: "p1" })],
      // a person who sees that the first one is known does not ask for another
      [
        "verifyAgain",
        async (b: Bench) => attempts(await load(b)).length === 1 && void (await verify(b)),
      ],
    ] as const) {
      let deaths = 0;
      for (const when of ["before", "after"] as const)
        for (let n = 1; ; n++) {
          const b = await refused(name);
          const dying = mortal(b, n, when);
          const whole = act(dying.b).then(() => run(dying.b));
          const ended = await Promise.race([dying.died, whole.then(() => "ended" as const)]);
          b.h.clock.advance(300_000);
          if (ended === "died") {
            deaths++;
            await act(b);
          }
          await run(b);
          const [starts, lines, tokens] = await costs(b);
          assert.ok(starts! <= 2 && lines! <= 2, `${what}, ${when} write ${n}: ${starts} ${lines}`);
          assert.equal(tokens, 0);
          if (ended === "ended") break;
        }
      assert.ok(deaths >= 4, `${what} ${deaths}`);
    }
  });

test("X77: the approval is not looser than the gate: what it asks beside the guard is asked too", async () => {
  // evidence of the gate itself, which nobody brought
  const b = await refused("scrum", board("scrum", { evidence: ["sign-off"] }));
  await verify(b);
  await run(b);
  const s = await load(b);
  const said = await say(b);
  assert.deepEqual(codes(said), ["engine-refused /decision"]);
  assert.ok(!said.ok && /needs evidence "sign-off"/.test(said.refusals[0]!.message));
  assert.deepEqual(await load(b), s);
  // what the run produced was kept: the definition of done asks for it
  assert.ok(s.items["T-1"]!.evidence.some((e) => e.kind === "test-output"));
});

test("X77: the guard is content and the gate is not: the same question, and what it asks for opens it", async () => {
  const b = bench("scrum", board("scrum", { evidence: ["sign-off"] }));
  b.h.script("T-1", (order) => {
    const r = brings()(order) as { report: { evidence: object[] } };
    const verifier = { actor: "agent-qa", role: "qa", hostId: "host-1" };
    const [first] = r.report.evidence;
    r.report.evidence.push({ ...first, kind: "review", ref: "r", verifier });
    return r as Receipt;
  });
  await run(b);
  const [question] = (await load(b)).pending;
  assert.equal(question!.kind, "gate");
  assert.match(question!.question, /needs evidence 'sign-off'/);
  assert.deepEqual(codes(await say(b)), ["engine-refused /decision"]);
  const sign = { kind: "sign-off", ref: "s", by: "human" };
  await write(b, (s) => addEvidence(s, "T-1", sign, b.h.clock.now()));
  assert.deepEqual(codes(await say(b)), ["ok"]);
});

test("X77: no role decides it, also by a plain decide()", async () => {
  const gate = { requires: [{ capability: "approve-gate" as const }] };
  const start = board("scrum", gate);
  const lead = role("lead", { capabilities: ["approve-gate"], canApprove: ["release"] });
  const b = await refused("scrum", { ...start, roles: { ...start.roles, lead } });
  const s = await load(b);
  const { id } = s.pending[0]!;
  assert.throws(
    () => decide(s, id, "approve", "lead", "", at(9)),
    /"lead" may not decide gate "release"/,
  );
  assert.deepEqual(codes(await say(b, { by: "mai" })), ["engine-refused /by"]);
});

for (const onFail of [
  { action: "block" as const },
  { action: "return-to" as const, stage: "sprint" },
])
  test(`X78: reject keeps the item stopped, with one blocker, when the gate says ${onFail.action}`, async () => {
    const b = await refused("scrum", board("scrum", { onFail }));
    assert.deepEqual(codes(await say(b, { decision: "reject", note: "not now" })), ["ok"]);
    await run(b);
    const { status, blockers } = (await load(b)).items["T-1"]!;
    assert.deepEqual([status, blockers.length], ["blocked", 1]);
    assert.match(blockers[0]!.reason, /not now/);
    assert.deepEqual(await costs(b), [1, 1, 0]);
    await write(b, (s) => clearBlocker(s, "T-1", blockers[0]!.id, "human", b.h.clock.now()));
    await run(b);
    assert.deepEqual(await costs(b), [2, 2, 0]);
  });

test("X78: a plain reject of an item that went on by hand stops it too", async () => {
  const b = await refused("scrum");
  await write(b, (s) => {
    const now = b.h.clock.now();
    const on = moveItem(s, "T-1", { status: "todo" }, "human", now);
    return decide(on, on.pending[0]!.id, "reject", "human", "no", now, scrum() as never);
  });
  await run(b);
  assert.equal(statusOf(await load(b)), "blocked");
  assert.deepEqual(await costs(b), [1, 1, 0]);
});

test("X78: a question that is gone without an answer is asked again at the gate", async () => {
  const b = await refused("scrum");
  await write(b, (s) => ({ ...s, pending: [] }));
  await run(b);
  const [question] = (await load(b)).pending;
  assert.deepEqual([question!.kind, question!.gate], ["gate", "release"]);
  assert.deepEqual(await costs(b), [1, 1, 0]);
});

test("X78: a question of an older release about a refused run is answered as its own text says", async () => {
  const b = await refused("scrum");
  const older = (s: State): State => ({
    ...s,
    // it waited in its queue
    items: { "T-1": { ...s.items["T-1"]!, stage: "sprint" } },
    pending: s.pending.map(({ gate: _g, ...p }) => ({
      ...p,
      kind: "decision",
      question: "Approve: plan it again. Reject: keep it stopped.",
    })),
    events: s.events
      .filter((e) => e.type !== "gate.resolved")
      .map((e) =>
        e.type === "pending.raised"
          ? { ...e, payload: { ...(e.payload as object), kind: "decision", gate: null } }
          : e,
      ),
  });
  await write(b, older);
  const s = await load(b);
  await run(b);
  assert.deepEqual(await load(b), s);
  assert.deepEqual(codes(await say(b, again)), ["unsupported-transition /again"]);
  assert.deepEqual(codes(await verify(b)), ["unsupported-transition /item"]);
  assert.deepEqual(codes(await say(b)), ["ok"]);
  await run(b);
  assert.deepEqual(await costs(b), [2, 2, 0]);
});

test("X78: without a guard a refused completion is asked about as before", async () => {
  const b = bench("scrum", board("scrum", { evidence: ["sign-off"] }), { evidence: "none" });
  await run(b);
  const [question] = (await load(b)).pending;
  assert.equal(question!.kind, "decision");
  assert.match(question!.question, /Approve: plan it again\. Reject: keep it stopped\.$/);
});

// ---- X79: verify again where the methodology has no iterations

test("X79: Kanban has no iterations: a verification is booked as every run of it is", async () => {
  const b = await refused("kanban");
  b.h.script("T-1", "hang");
  const { role: who, purpose, lease } = ((await verify(b)) as { value: Attempt }).value;
  assert.deepEqual([who, purpose, lease!.token], ["qa", "verify", 2]);
  // it holds what an ordinary run would hold here
  const ordinary = await refused("kanban");
  await say(ordinary, again);
  const stop = new AbortController();
  ordinary.h.script("T-1", "hang");
  const start: HostPorts["runner"]["start"] = (o) =>
    ordinary.h.runner.start(o).finally(() => stop.abort());
  const ports = { ...ordinary.ports, runner: { ...ordinary.h.runner, start } };
  await runIntegrated(ports, ordinary.options, stop.signal);
  assert.ok(held(await load(b)) > 0);
  assert.equal(held(await load(b)), held(await load(ordinary)));
  assert.deepEqual(codes(await verify(b)), ["unsupported-transition /item"]);
  assert.deepEqual(b.h.starts.length, 2);
});

test("X79: a methodology with iterations is refused without an open one, whatever is in the state", async () => {
  const b = await refused("scrum");
  const s = await load(b);
  for (const iterations of [[], s.iterations.map((it) => ({ ...it, endedAt: at(9) }))]) {
    await write(b, (x) => ({ ...x, iterations }));
    assert.deepEqual(codes(await verify(b)), ["unsupported-transition /item"]);
  }
  // one that nobody here knows may have some
  const other = await refused("kanban");
  await write(other, (x) => ({ ...x, methodology: "mine" }));
  other.options.methodologyAt = () => ({ ...kanban(), name: "mine" }) as never;
  assert.deepEqual(codes(await verify(other)), ["unsupported-transition /item"]);
});

test("X79: in Kanban it meets the limits of an ordinary start: the places of the column and of the role", async () => {
  const b = await refused("kanban");
  const limited = (wip: number, cap: number) => (s: State) => {
    const card = s.items["T-1"]!;
    const active = { ...card, id: "T-2", status: "in_progress" as const, role: "qa" };
    return {
      ...s,
      items: { ...s.items, "T-2": active },
      stages: s.stages.map((x) => (x.id === "dev" ? { ...x, wipLimit: wip } : x)),
      roles: { ...s.roles, qa: role("qa", { maxConcurrent: cap }) },
    };
  };
  for (const [wip, cap, message] of [
    [1, 2, /stage "dev" is at its WIP limit of 1/],
    [2, 1, /resource class "qa" is at its cap of 1/],
  ] as const) {
    await write(b, limited(wip, cap));
    const before = await load(b);
    const said = await verify(b);
    assert.deepEqual(codes(said), ["over-budget /item"]);
    assert.ok(!said.ok && message.test(said.refusals[0]!.message));
    assert.deepEqual(await load(b), before);
  }
  // its own card takes no second place
  await write(b, limited(2, 2));
  assert.deepEqual(codes(await verify(b)), ["ok"]);
});

test("X79: another verification that is under way takes a place of the role", async () => {
  for (const [wip, cap, count] of [
    [2, 1, 0],
    [2, 2, 1],
  ] as const) {
    const start = board("kanban", {}, ["T-1", "T-2"]);
    const roles = { ...start.roles, qa: role("qa", { maxConcurrent: cap }) };
    const stages = start.stages.map((x) => (x.id === "dev" ? { ...x, wipLimit: wip } : x));
    const b = bench("kanban", { ...start, roles, stages });
    b.h.script("T-2", brings());
    await run(b);
    b.h.script("T-1", "hang");
    b.h.script("T-2", "hang");
    assert.deepEqual(codes(await verify(b)), ["ok"]);
    const second = await verifyAgain(b.ports, b.options, { item: "T-2", role: "qa", by: "human" });
    assert.equal(second.ok ? 1 : 0, count, JSON.stringify(second));
  }
});

// ---- X82: the places of a role are one count for work and for checks

const MAKER: Record<Name, string> = { kanban: "worker", scrum: "developer" };
/** T-1 waits at its gate, the others are ready; the role that checks and the one that works share a machine. */
async function shared(name: Name, cap: number, ids: string[], other = "gpu") {
  const rest = ids.slice(1);
  let start = board(name, {}, ids);
  for (const id of rest) start = raiseBlocker(start, id, "later", "human", "human", at(0));
  const b = await refused(name, start);
  await write(b, (s) => {
    let next = s;
    for (const id of rest) next = clearBlocker(next, id, `${id}-b1`, "human", b.h.clock.now());
    const [maker, qa] = [next.roles[MAKER[name]]!, next.roles["qa"]!];
    const roles = {
      ...next.roles,
      [maker.id]: { ...maker, resourceClass: "gpu", maxConcurrent: cap },
      qa: { ...qa, resourceClass: other },
    };
    return { ...next, roles };
  });
  for (const id of ids) b.h.script(id, "hang");
  return b;
}
const launched = async (b: Bench) => {
  const sent = await dispatchReady(b.ports, b.options, "h-2");
  assert.ok(sent.ok, JSON.stringify(sent));
  return sent.value;
};
const items = (sent: { orders: StartOrder[] }) =>
  sent.orders.map((o) => o.envelope.identity.itemId);

for (const name of ["kanban", "scrum"] as const) {
  test(`X82: ${name}: a check takes the place of its role: no card starts beside it until it ends`, async () => {
    const b = await shared(name, 1, ["T-1", "T-2"]);
    assert.deepEqual(codes(await verify(b)), ["ok"]);
    const checking = await load(b);
    const full = await launched(b);
    assert.deepEqual([items(full), full.refused, full.reason], [[], [], "wip-full"]);
    const [skipped] = full.skipped.filter((x) => x.id === "T-2");
    assert.deepEqual(
      [skipped!.reason, skipped!.detail],
      ["resource-cap", 'resource class "gpu" is at its cap of 1'],
    );
    assert.equal(b.h.starts.length, 2);
    assert.deepEqual(await load(b), checking);
    // the check ends, and the card starts
    b.h.script("T-2", brings());
    b.h.finish(attempts(checking).at(-1)!.ref.attemptId, brings());
    b.h.clock.advance(300_000);
    await run(b);
    assert.deepEqual(items({ orders: b.h.starts }), ["T-1", "T-1", "T-2"]);
    // two places: the card starts beside the check
    const two = await shared(name, 2, ["T-1", "T-2"]);
    assert.deepEqual(codes(await verify(two)), ["ok"]);
    assert.deepEqual(items(await launched(two)), ["T-2"]);
  });

  test(`X82: ${name}: a check of another class takes no place`, async () => {
    const b = await shared(name, 1, ["T-1", "T-2"], "cpu");
    assert.deepEqual(codes(await verify(b)), ["ok"]);
    assert.deepEqual(items(await launched(b)), ["T-2"]);
  });

  test(`X82: ${name}: a card at work takes the place of its role: no check starts beside it`, async () => {
    const b = await shared(name, 1, ["T-1", "T-2"]);
    assert.deepEqual(items(await launched(b)), ["T-2"]);
    const before = await load(b);
    const said = await verify(b);
    assert.deepEqual(codes(said), ["over-budget /item"]);
    assert.ok(!said.ok && /"gpu" is at its cap of 1/.test(said.refusals[0]!.message));
    assert.deepEqual(await load(b), before);
    const two = await shared(name, 2, ["T-1", "T-2"]);
    assert.deepEqual(items(await launched(two)), ["T-2"]);
    assert.deepEqual(codes(await verify(two)), ["ok"]);
  });

  test(`X82: ${name}: beside one check the first of two cards gets the place that is left`, async () => {
    const b = await shared(name, 2, ["T-1", "T-2", "T-3"]);
    assert.deepEqual(codes(await verify(b)), ["ok"]);
    // the one that starts when there is one place and no check
    const first = items(await launched(await shared(name, 1, ["T-1", "T-2", "T-3"])));
    assert.equal(first.length, 1);
    assert.deepEqual(items(await launched(b)), first);
  });

  test(`X82: ${name}: a check and a start at once, and a death at each write: never two on one place`, async () => {
    for (const order of [0, 1]) {
      const b = await shared(name, 1, ["T-1", "T-2"]);
      const acts = [() => verify(b), () => dispatchReady(b.ports, b.options, "h-2")];
      await Promise.all((order ? acts : acts.reverse()).map((act) => act()));
      assert.equal(b.h.starts.length, 2, `order ${order}`);
    }
    let deaths = 0;
    for (const first of ["check", "card"])
      for (const when of ["before", "after"] as const)
        for (let n = 1; ; n++) {
          const b = await shared(name, 1, ["T-1", "T-2"]);
          const act = async (by: Bench) => {
            const start = () => dispatchReady(by.ports, by.options, "h-2");
            if (first === "check") await verify(by);
            await start();
            if (first === "card") await verify(by);
          };
          const dying = mortal(b, n, when);
          const whole = act(dying.b).then(() => "ended" as const);
          const ended = await Promise.race([dying.died, whole]);
          if (ended === "died") deaths++;
          await act(b);
          const open = attempts(await load(b)).filter((a) => a.state === "running");
          const at = `${first}, ${when} write ${n}`;
          assert.deepEqual([open.length, b.h.starts.length <= 2], [1, true], at);
          if (ended === "ended") break;
        }
    assert.ok(deaths >= 4, String(deaths));
  });
}
