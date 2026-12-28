// Verify again (C3-spec section 7 and D16; cases X45 and X46) on the real engine, the real evidence
// policy and the fake host: a person asks, one run brings fresh evidence, the item does not move.
import { test } from "node:test";
import assert from "node:assert/strict";
import { sampleReport } from "../common/adlc/fixtures.ts";
import { clearBlocker, raiseBlocker } from "../core/items/blockers.ts";
import { moveItem } from "../core/items/move.ts";
import { addItem, editItem } from "../core/items/record.ts";
import { init } from "../core/methodology.ts";
import type { Methodology, Role, WorkflowState } from "../core/types.ts";
import { EVIDENCE_KEY, recordDispatch } from "../interface/evidence-state.ts";
import { withTrustedEvidence } from "../interface/trusted-evidence.ts";
import { openJob } from "../methodologies/drive/fixtures.ts";
import { scrum } from "../methodologies/scrum/index.ts";
import { heldTokens } from "./admission.ts";
import { answerPending } from "./answer.ts";
import { recordArtifact } from "./artifact.ts";
import { dispatchReady } from "./dispatch.ts";
import { fakeHost, memoryStore, type FakeHost, type MemoryStore } from "./fake-host.ts";
import { at, D, optionsFixture } from "./fixtures.ts";
import { ingestReceipt } from "./ingest.ts";
import type { PlanInput } from "./launch.ts";
import { takeOver } from "./lease.ts";
import type { EvidenceGuard, IntegratedOptions } from "./options.ts";
import type { HostPorts, Receipt, StartOrder } from "./ports.ts";
import { readRecord, writeRecord, type Answer, type Attempt, type Hold } from "./record.ts";
import { updateState } from "./update.ts";
import { planVerify, verifyAgain } from "./verify.ts";

type State = WorkflowState<string>;
const C1 = "1".repeat(40);
const C2 = "2".repeat(40);
const A1 = `sha256:${"d".repeat(64)}`;
const evidence = {
  gates: ["release"],
  checks: [{ kind: "test-run", harness: [D] }],
  review: { kind: "review" },
};
const role = (id: string, capabilities: Role["capabilities"]): Role => ({
  id,
  name: id,
  modelTier: "small",
  capabilities,
  canApprove: [],
  inputs: [],
  outputs: [],
  do_not: [],
});
const optionsWith = (over: Partial<IntegratedOptions> = {}) =>
  optionsFixture({
    methodologyAt: () => scrum(),
    evidence,
    actorFor: (_item, r) => (r.id === "developer" ? "agent-7" : "agent-9"),
    kindsFor: (_item, r) => (r.id === "qa" ? ["test-run", "review"] : undefined),
    ...over,
  });
const options = optionsWith();

/** T-1 in the sprint; the gate "release" stands at the end of the work. */
function sprint(tokens = 100_000): State {
  const m = scrum();
  const config = {
    sprintBudget: { tokens },
    productGoal: "v1",
    definitionOfDone: [{ kind: "evidence" as const, evidenceKind: "test-output" }],
    fallbackTokensPerWeight: 700,
  };
  let s = init({ methodology: m, config, now: at(0) }).state;
  s = addItem(s, { id: "T-1", title: "one", weight: 1, acceptance: ["A"] }, "product-owner", at(0));
  const goal = { by: "scrum-master", now: at(0), goal: "g", items: ["T-1"] };
  const state = m.ceremonies["plan"]!(s, goal).state as State;
  const onFail = { action: "block" as const };
  const gate = { id: "release", requires: ["human" as const], evidence: [], onFail };
  return {
    ...state,
    stages: state.stages.map((x) => (x.id === "in_progress" ? { ...x, gate } : x)),
    roles: { ...state.roles, qa: role("qa", ["review"]), ops: role("ops", ["verify"]) },
  };
}

/** What a run brings: a check and a review, on the commit, 500 tokens. Its own verifier is not named (C5 D32). */
const brings =
  (commit = C1, over: object = {}) =>
  (order: StartOrder): Receipt => {
    const { identity, revisions, issuedAt } = order.envelope;
    const { handoff: _h, ...base } = sampleReport();
    const [{ verifier: _v, ...sample }] = base.evidence as [(typeof base.evidence)[number]];
    const second = (n: number) => new Date(Date.parse(issuedAt) + n * 1000).toISOString();
    const entry = (kind: string) => ({
      ...sample,
      kind,
      ref: `ci/${identity.attemptId}/${kind}`,
      attemptId: identity.attemptId,
      commit,
      artifactDigest: A1,
      harnessDigest: D,
      at: second(1),
      ...(identity.role === "qa"
        ? {}
        : { verifier: { actor: "agent-9", role: "qa", hostId: "host-1" } }),
    });
    const usage = { ...base.usage, tokensIn: 300, tokensOut: 200, durationMs: 1000 };
    const handoff = {
      item: identity.itemId,
      role: identity.role,
      produced: [{ kind: "code", ref: "a.ts" }],
      notes: "finished",
      do_not: [],
      open_questions: [],
    };
    const report = {
      ...base,
      identity,
      inputDigest: revisions.inputDigest,
      startedAt: issuedAt,
      endedAt: second(1),
      observedAt: second(1),
      evidence: [entry("test-run"), entry("review")],
      usage,
      handoff,
      ...over,
    };
    return { report, artifact: { hostId: "host-1", commit, artifactDigest: A1 } };
  };

const value = <T>(r: Answer<T>): T => {
  if (!r.ok) throw new Error(JSON.stringify(r.refusals));
  return r.value;
};
const codes = (r: Answer<unknown>) =>
  r.ok ? ["ok"] : r.refusals.map((x) => `${x.code} ${x.path}`);
interface Bench {
  h: FakeHost;
  store: MemoryStore;
  ports: HostPorts;
}
function bench(state: State): Bench {
  const h = fakeHost({ now: at(1) });
  const store = memoryStore(state);
  return { h, store, ports: { ...h, store } };
}
const load = async ({ store }: Pick<Bench, "store">) => (await store.load()).state;
const recordIn = (s: State) => value(readRecord(s))!;
const attempts = (s: State): Attempt[] => Object.values(recordIn(s).attempts);
const cost = (s: State) => ({
  lines: s.accounting.map((a) => [a.role, a.tokensIn + a.tokensOut]),
  tokens: s.iterations[0]!.spent.tokens,
  turns: s.iterations[0]!.spent.turns,
});
const ask = { item: "T-1", role: "qa", by: "human" };

/** What the run loop does with a run that ended: it takes the lease and commits the receipt. */
async function collect({ h, store, ports }: Bench, given: IntegratedOptions = options) {
  h.clock.advance(5000);
  const holds = value(
    await updateState(store, (s) => {
      const times = { leaseMs: 120_000, skewMs: 30_000 };
      const taken = takeOver(recordIn(s), "h-loop", h.clock.now(), times, { attemptMs: 3_600_000 });
      return { state: writeRecord(s, taken.record), answer: { ok: true, value: taken.holds } };
    }),
  );
  const kinds: string[] = [];
  for (const hold of holds) {
    const { ref } = attempts(await load({ store })).find(
      (a) => a.ref.attemptId === hold.attemptId,
    )!;
    kinds.push(value(await ingestReceipt(ports, given, hold, ref)).kind);
  }
  return kinds;
}
/** T-1 worked on, its evidence accepted, and the question of the gate open. */
async function atGate(
  given: IntegratedOptions = options,
  tokens?: number,
  during: (s: State) => State = (s) => s,
): Promise<Bench> {
  const b = bench(sprint(tokens));
  b.h.script("T-1", brings());
  const sent = value(await dispatchReady(b.ports, given, "h-1"));
  const [hold] = sent.holds as [Hold];
  await updateState(b.store, (s) => ({
    state: during(s),
    answer: { ok: true, value: undefined },
  }));
  b.h.clock.advance(5000);
  const done = await ingestReceipt(b.ports, given, hold, sent.orders[0]!.envelope.identity);
  assert.equal(value(done).kind, "committed");
  const s = await load(b);
  assert.equal(attempts(s)[0]!.outcome, "accepted", attempts(s)[0]!.why);
  assert.deepEqual(
    [s.items["T-1"]!.status, s.pending.map((p) => p.gate)],
    ["awaiting_human", ["release"]],
  );
  b.h.clock.advance(1000);
  return b;
}
const edit = ({ store, h }: Bench) =>
  updateState(store, (s) => ({
    state: editItem(s, "T-1", { acceptance: ["B"] }, "product-owner", h.clock.now()),
    answer: { ok: true, value: undefined },
  }));
async function say(b: Bench, decision: "approve" | "reject" = "approve", given = options) {
  const s = await load(b);
  const pendingId = s.pending[0]?.id ?? "p1";
  return answerPending(b.ports, given, { pendingId, decision, by: "human", note: "" });
}

test("without a change the gate opens on the evidence of the work, and nobody verifies again", async () => {
  const b = await atGate();
  assert.deepEqual(codes(await say(b)), ["ok"]);
  assert.equal((await load(b)).items["T-1"]!.stage, "review");
});

const integrated = {
  item: "T-1",
  commit: C2,
  artifactDigest: A1,
  stage: "integrated" as const,
  hostId: "host-1",
  by: { actor: "merge-bot", role: "scrum-master" },
};
for (const [how, commit, change] of [
  ["an edit", C1, edit],
  ["an integration", C2, (b: Bench) => recordArtifact(b.ports, options, integrated)],
] as const)
  test(`X45: stale after ${how}: approve is refused, one verification, then it passes once`, async () => {
    const b = await atGate();
    assert.ok((await change(b)).ok);
    const stale = await load(b);
    assert.deepEqual(codes(await say(b)), ["engine-refused /decision"]);
    assert.deepEqual(await load(b), stale);

    b.h.script("T-1", brings(commit));
    b.h.clock.advance(1000);
    const run = value(await verifyAgain(b.ports, options, ask));
    assert.deepEqual(
      [run.purpose, run.role, run.actor, run.state],
      ["verify", "qa", "agent-9", "running"],
    );
    assert.equal(b.h.starts.length, 2);
    // the evidence is not in the book before the receipt is
    assert.deepEqual(codes(await say(b)), ["engine-refused /decision"]);
    assert.deepEqual(await collect(b), ["committed"]);
    const checked = await load(b);
    assert.deepEqual(
      attempts(checked).map((a) => a.outcome),
      ["accepted", "verified"],
    );
    const { evidence: _e, ...item } = checked.items["T-1"]!;
    const { evidence: _f, ...before } = stale.items["T-1"]!;
    assert.deepEqual([item, checked.pending], [before, stale.pending]);

    assert.deepEqual(codes(await say(b)), ["ok"]);
    const s = await load(b);
    const moves = s.items["T-1"]!.transitions.slice(before.transitions.length);
    assert.deepEqual(
      moves.map((t) => [t.to.stage, t.to.status]),
      [["review", "review"]],
    );
    assert.equal(s.events.filter((e) => e.type === "gate.passed").length, 1);
    assert.deepEqual(cost(s), {
      lines: [
        ["developer", 500],
        ["qa", 500],
      ],
      tokens: 1000,
      turns: 2,
    });
    assert.equal(heldTokens(recordIn(s)), 0);
    // the merge stays a merge, and the person who delivered it stays too
    const book = s.ext![EVIDENCE_KEY] as {
      items: Record<string, { subjects: Array<{ stage: string; by: { actor: string } }> }>;
    };
    const subject = book.items["T-1"]!.subjects.at(-1)!;
    const expected = how === "an edit" ? ["delivered", "agent-7"] : ["integrated", "merge-bot"];
    assert.deepEqual([subject.stage, subject.by.actor], expected);
    // nothing of it can be said twice
    assert.deepEqual(codes(await say(b)), ["unsupported-transition /pendingId"]);
    assert.deepEqual(codes(await verifyAgain(b.ports, options, ask)), [
      "unsupported-transition /item",
    ]);
    assert.deepEqual(await load(b), s);
  });

test("X45: a verification that failed leaves the gate shut, and a person may ask for another", async () => {
  const b = await atGate();
  await edit(b);
  b.h.script("T-1", brings(C1, { result: "failed" }));
  value(await verifyAgain(b.ports, options, ask));
  assert.deepEqual(await collect(b), ["committed"]);
  assert.deepEqual(codes(await say(b)), ["engine-refused /decision"]);
  b.h.script("T-1", brings());
  value(await verifyAgain(b.ports, options, ask));
  await collect(b);
  assert.deepEqual(codes(await say(b)), ["ok"]);
  assert.deepEqual(cost(await load(b)).turns, 3);
});

let ids = 0;
/** `planVerify` on a state, with a host and ids of its own. */
function plan(
  s: State,
  {
    ask: over = {},
    options: given = options,
    ...input
  }: { ask?: object } & Partial<PlanInput<string>> = {},
) {
  return planVerify(
    s,
    { ...ask, ...over },
    {
      options: given,
      facts: {
        hostId: "host-1",
        tableId: "table-1",
        kind: "fake",
        contractVersions: [1],
        idempotentStart: true,
        fencing: true,
        seals: true,
        durableReceipts: true,
        grants: "enforced",
        isolation: "enforced",
        usage: "actual",
      },
      holder: "h-1",
      places: 1,
      capacity: 1,
      now: at(20),
      newId: (kind) => `${kind}-v${++ids}`,
      sha256: fakeHost().digest.sha256,
      ...input,
    },
  );
}
type Plan = ReturnType<typeof plan>;
function refuses(d: Plan, expected: string) {
  assert.deepEqual([codes(d.answer)[0], d.state], [expected, undefined]);
}

test("the plan: its own dispatch, reservation, lease and brief; the item keeps its role", async () => {
  const s = await load(await atGate());
  const d = plan(s);
  const order = value(d.answer);
  const next = d.state!;
  const a = attempts(next).at(-1)!;
  assert.deepEqual([next.items, next.pending], [s.items, s.pending]);
  assert.deepEqual(
    [a.purpose, a.state, a.role, a.actor, a.run, a.workflowRevision, a.lane, a.lease],
    [
      "verify",
      "running",
      "qa",
      "agent-9",
      1,
      `seq:${s.events.at(-1)!.seq}`,
      "enforced",
      { holder: "h-1", token: 2, until: at(140) },
    ],
  );
  const { envelope, ...rest } = order;
  assert.deepEqual(envelope.identity, { ...a.ref, role: "qa", actor: "agent-9" });
  assert.equal(envelope.brief.role.id, "qa");
  assert.equal(envelope.revisions.inputDigest, a.inputDigest);
  assert.notEqual(a.inputDigest, attempts(s)[0]!.inputDigest);
  assert.deepEqual(rest, {
    key: envelope.reservation.key,
    fence: 2,
    model: "model-x",
    lane: "enforced",
    tableId: "table-1",
  });
  assert.equal(heldTokens(recordIn(next)), envelope.reservation.tokens);
  const added = next.events.slice(s.events.length);
  assert.deepEqual(
    added.map((e) => e.type),
    ["evidence.dispatched"],
  );
  const { kinds, worker } = added[0]!.payload as { kinds: string[]; worker: object };
  assert.deepEqual([kinds, worker], [["test-run", "review"], { actor: "agent-9", role: "qa" }]);
  const { kindsFor: _k, ...open } = options;
  const unnamed = plan(s, { options: open }).state!.events.at(-1)!.payload as object;
  assert.equal("kinds" in unnamed, false);
});

test("X46: only a person starts one: no role, engine, worker or nobody", async () => {
  const s = await load(await atGate());
  const cases: Array<[unknown, string]> = [
    ["developer", "actor-conflict /by"],
    ["qa", "actor-conflict /by"],
    ["system", "actor-conflict /by"],
    ["agent-7", "actor-conflict /by"],
    ["", "invalid-shape /by"],
    ["human ", "invalid-shape /by"],
    [undefined, "invalid-shape /by"],
    [7, "invalid-shape /by"],
  ];
  for (const [by, expected] of cases) refuses(plan(s, { ask: { by } }), expected);
});

test("X46: one open verification of an item, also when two people ask at once", async () => {
  const b = await atGate();
  const many = optionsWith({ maxParallel: 5 });
  const both = await Promise.all([
    verifyAgain(b.ports, many, ask),
    verifyAgain(b.ports, many, { ...ask, by: "second-person" }),
  ]);
  assert.deepEqual(both.map(codes), [["ok"], ["unsupported-transition /item"]]);
  assert.equal(b.h.starts.length, 2);
  const s = await load(b);
  assert.deepEqual(
    attempts(s).map((a) => a.outcome ?? a.state),
    ["accepted", "running"],
  );
  assert.equal(heldTokens(recordIn(s)), 500);
});

test("X46: over the budget: what is spent and held counts", async () => {
  const b = await atGate(options, 1000);
  // 500 spent, 500 needed
  assert.ok(plan(await load(b)).answer.ok);
  const s = await load(b);
  const [it] = s.iterations;
  const having = (over: object, spent: object = {}): State => ({
    ...s,
    iterations: [{ ...it!, ...over, spent: { ...it!.spent, ...spent } }],
  });
  refuses(plan(having({ budget: { tokens: 999 } })), "over-budget /item");
  refuses(plan(having({ budget: { tokens: 500 } })), "over-budget /item");
  refuses(plan(having({ closing: true })), "over-budget /item");
  refuses(plan(having({ budget: { turns: 1 } })), "over-budget /item");
  assert.ok(plan(having({ budget: { turns: 2 } })).answer.ok);
  refuses(plan(having({ budget: { wallclockMs: 1 } })), "over-budget /item");
  assert.ok(plan(having({ budget: {} })).answer.ok);
  // nothing starts on nothing, also a run that is estimated to need nothing
  const m = scrum() as unknown as Methodology<unknown, string>;
  const free = optionsWith({
    methodologyAt: () => ({
      ...m,
      plannerOptions: (x) => ({ ...m.plannerOptions(x), tokensOf: () => 0 }),
    }),
  });
  refuses(plan(having({ budget: { tokens: 500 } }), { options: free }), "over-budget /item");
  assert.ok(plan(having({ budget: { tokens: 501 } }), { options: free }).answer.ok);
  // a run of another item holds its tokens and its turn
  const [first] = attempts(s);
  const { outcome: _o, receipt: _r, line: _l, result: _t, ...open } = first!;
  const other = { ...open.ref, dispatchId: "d-o", itemId: "T-2", attemptId: "o" };
  const lease = { holder: "h-2", token: 1, until: at(99) };
  const record = recordIn(s);
  const key = `${other.runId}/d-o/o`;
  const line = { key, reserved: 1, charged: 0, status: "reserved" as const, at: at(1) };
  const busy = (over: object, purpose: Attempt["purpose"] = "work"): State =>
    writeRecord(
      {
        ...having(over),
        items: {
          ...s.items,
          "T-2": {
            ...s.items["T-1"]!,
            id: "T-2",
            status: purpose === "work" ? "in_progress" : "awaiting_human",
          },
        },
      },
      {
        ...record,
        attempts: {
          ...record.attempts,
          o: { ...open, ref: other, state: "running", lease, purpose },
        },
        ledger: { lines: { ...record.ledger.lines, [key]: line } },
      },
    );
  refuses(plan(busy({ budget: { tokens: 1000 } }, "verify")), "over-budget /item");
  assert.ok(plan(busy({ budget: { tokens: 1001 } }, "verify")).answer.ok);
  for (const purpose of ["work", "verify"] as const) {
    refuses(plan(busy({ budget: { turns: 2 } }, purpose)), "over-budget /item");
    assert.ok(plan(busy({ budget: { turns: 3 } }, purpose)).answer.ok);
  }
});

test("only an item that waits at an open gate, in an iteration that can pay", async () => {
  const s = await load(await atGate());
  const [question] = s.pending;
  const having = (over: object): State => ({ ...s, ...over });
  refuses(plan(having({ pending: [] })), "unsupported-transition /item");
  refuses(
    plan(having({ pending: [{ ...question!, kind: "decision" }] })),
    "unsupported-transition /item",
  );
  refuses(
    plan(having({ pending: [{ ...question!, item: "T-9" }] })),
    "unsupported-transition /item",
  );
  refuses(
    plan(moveItem(s, "T-1", { status: "todo" }, "human", at(9))),
    "unsupported-transition /item",
  );
  // it went on and waits again, for something else
  const left = moveItem(s, "T-1", { status: "todo" }, "human", at(9));
  const back = moveItem(left, "T-1", { status: "awaiting_human" }, "human", at(9));
  refuses(plan(back), "unsupported-transition /item");
  refuses(
    plan(moveItem(s, "T-1", { status: "blocked" }, "human", at(9))),
    "unsupported-transition /item",
  );
  const [it] = s.iterations;
  refuses(
    plan(having({ iterations: [{ ...it!, endedAt: at(9) }] })),
    "unsupported-transition /item",
  );
  refuses(plan(having({ iterations: [] })), "unsupported-transition /item");
  const { iteration: _i, ...free } = s.items["T-1"]!;
  const foreign = having({ iterations: [{ ...it!, committed: [] }], items: { "T-1": free } });
  refuses(plan(foreign), "unsupported-transition /item");
  const own = having({
    iterations: [{ ...it!, committed: [] }],
    items: { "T-1": { ...free, iteration: it!.id } },
  });
  assert.ok(plan(own).answer.ok);
  assert.ok(plan(having({ items: { "T-1": free } })).answer.ok);
});

test("X68: an item with an open blocker is not verified again either, until that is cleared", async () => {
  const s = await load(await atGate());
  // the item waits at its gate; the blocker is one of before
  const { blockers } = raiseBlocker(s, "T-1", "stop", "human", "human", at(9)).items["T-1"]!;
  const held = { ...s, items: { ...s.items, "T-1": { ...s.items["T-1"]!, blockers } } };
  refuses(plan(held), "unsupported-transition /blockers/T-1-b1");
  assert.ok(plan(clearBlocker(held, "T-1", "T-1-b1", "human", at(9))).answer.ok);
});

test("drive has no stage gate", async () => {
  const s = await load(await atGate());
  refuses(plan({ ...s, methodology: "drive" }), "unsupported-transition /item");
  const job = openJob([{ item: { id: "T-1", title: "one", acceptance: ["ok"] } }]);
  const [r] = Object.keys(job.roles);
  refuses(plan(job as unknown as State, { ask: { role: r } }), "unsupported-transition /item");
});

test("the actor must be able to be independent", async () => {
  const b = await atGate();
  const s = await load(b);
  // who did the work, under another role; and the role that did it
  refuses(
    plan(s, { options: optionsWith({ actorFor: () => "agent-7" }) }),
    "actor-conflict /actor",
  );
  const developer = {
    ask: { role: "developer" },
    options: optionsWith({ actorFor: () => "agent-8" }),
  };
  refuses(plan(s, developer), "actor-conflict /actor");
  // who delivered the present artifact
  value(
    await recordArtifact(b.ports, options, {
      ...integrated,
      by: { actor: "agent-9", role: "scrum-master" },
    }),
  );
  refuses(plan(await load(b)), "actor-conflict /actor");
  assert.ok(plan(await load(b), { options: optionsWith({ actorFor: () => "agent-8" }) }).answer.ok);
  // the same rule where no gate is guarded
  const plain = optionsWith({ evidence: "none" });
  assert.ok(plan(s, { options: plain }).answer.ok);
  refuses(plan(s, { options: { ...plain, actorFor: () => "agent-7" } }), "actor-conflict /actor");
});

test("X65, X66: an actor with the name of a person, the engine or a role, or a callback that throws: no run", async () => {
  const s = await load(await atGate());
  for (const name of ["human", "system", "ops"])
    refuses(plan(s, { options: optionsWith({ actorFor: () => name }) }), "actor-conflict /actor");
  const down = () => {
    throw new Error("directory is down");
  };
  for (const name of ["actorFor", "modelFor", "startGrant", "facts", "kindsFor"])
    refuses(plan(s, { options: optionsWith({ [name]: down }) }), "engine-refused /item");
});

test("who was sent for nothing but the review while the author worked is no author", async () => {
  const sent = (kinds: string[]) => (s: State) => {
    const attempt = { runId: "r", dispatchId: "d", itemId: "T-1", attemptId: "x" };
    const worker = { actor: "agent-9", role: "qa" };
    const r = recordDispatch(s, { attempt, worker, kinds }, at(3));
    assert.ok(r.ok);
    return r.value;
  };
  const s = await load(await atGate(options, undefined, sent(["review"])));
  assert.ok(plan(s).answer.ok);
  // every kind the gate takes for a review counts here too, also of a guard that is given
  const unguarded = optionsWith({ evidence: "none" });
  const further = await load(await atGate(unguarded, undefined, sent(["review", "code-review"])));
  refuses(plan(further), "actor-conflict /actor");
  // for each of the two reviews the other one is a part of the work, also when both are the gate's
  const reviews = [{ kind: "code-review", from: "low" as const }];
  refuses(
    plan(further, { options: optionsWith({ evidence: { ...evidence, reviews } }) }),
    "actor-conflict /actor",
  );
  const settings = { ...evidence, trustedHosts: ["host-1"] };
  const guard = (kinds: string[]) => ({
    guard: {
      text: "mine",
      trustedHosts: ["host-1"],
      wrap: (m) => withTrustedEvidence(m, settings),
      passes: () => [],
      startProblems: () => [],
      reviewKinds: (_state, item) => (item === "T-1" ? kinds : []),
      policy: (base) => base,
    } satisfies EvidenceGuard,
  });
  const under = (kinds: string[]) =>
    plan(further, { options: optionsWith({ evidence: guard(kinds) }) });
  refuses(under(["review", "code-review"]), "actor-conflict /actor");
  refuses(under(["review"]), "actor-conflict /actor");
});

test("X80: a run is asked about once for each review it is to bring, as the gate asks", async () => {
  const attempt = { runId: "r", dispatchId: "d", itemId: "T-1", attemptId: "x" };
  const worker = { actor: "agent-9", role: "qa" };
  // sent into the run of the author, for the one review
  const sent = (s: State) => {
    const r = recordDispatch(s, { attempt, worker, kinds: ["code-review"] }, at(3));
    assert.ok(r.ok);
    return r.value;
  };
  const s = await load(await atGate(optionsWith({ evidence: "none" }), undefined, sent));
  const both = { ...evidence, reviews: [{ kind: "code-review", from: "low" as const }] };
  const settings = { ...both, review: { kind: "security-review", from: "low" as const } };
  const ask = (kindsFor?: () => string[] | undefined) => {
    const { kindsFor: _k, ...open } = optionsWith({ evidence: settings });
    return plan(s, { options: { ...open, ...(kindsFor ? { kindsFor } : {}) } });
  };
  for (const kinds of [["security-review"], ["code-review", "security-review"], undefined])
    refuses(
      ask(() => kinds),
      "actor-conflict /actor",
    );
  refuses(ask(), "actor-conflict /actor");
  // what leads out: the review it was sent for, by itself
  assert.ok(ask(() => ["code-review"]).answer.ok);
  // no review at all: who made nothing but a review is no author
  assert.ok(ask(() => ["test-run"]).answer.ok);
});

test("X70: nothing is verified for an item whose plan does not hold", async () => {
  const s = await load(await atGate());
  const settings = { ...evidence, trustedHosts: ["host-1"] };
  const said = (why: string[]) => {
    const guard = {
      text: "mine",
      trustedHosts: ["host-1"],
      wrap: (m) => withTrustedEvidence(m, settings),
      passes: () => [],
      startProblems: (_state, item) => (item === "T-1" ? why : []),
      reviewKinds: () => ["review"],
      policy: (base) => base,
    } satisfies EvidenceGuard;
    return plan(s, { options: optionsWith({ evidence: { guard } }) });
  };
  refuses(said(["no plan"]), "engine-refused /plan");
  assert.ok(said([]).answer.ok);
});

test("an actor of a lost verification may come back under the same role only", async () => {
  const b = await atGate();
  b.h.script("T-1", "hang");
  value(await verifyAgain(b.ports, options, ask));
  const s = await load(b);
  const record = recordIn(s);
  const lost = attempts(s).at(-1)!;
  const { lease: _l, ...rest } = lost;
  const usage = {
    kind: "unknown" as const,
    reason: "lost",
    provenance: { source: "host" as const, hostId: "host-1" },
  };
  const key = `${lost.ref.runId}/${lost.ref.dispatchId}/${lost.ref.attemptId}`;
  const ended = writeRecord(s, {
    ...record,
    attempts: {
      ...record.attempts,
      [lost.ref.attemptId]: { ...rest, state: "crashed", outcome: "unknown", why: "was lost" },
    },
    ledger: {
      lines: {
        ...record.ledger.lines,
        [key]: { ...record.ledger.lines[key]!, status: "reconciled", charged: 700, usage },
      },
    },
  });
  assert.ok(readRecord(ended).ok);
  assert.ok(plan(ended).answer.ok);
  refuses(plan(ended, { ask: { role: "ops" } }), "actor-conflict /actor");
});

test("a book or record that cannot be read verifies nothing", async () => {
  const s = await load(await atGate());
  const broken = (key: string, v: unknown): State => ({ ...s, ext: { ...s.ext, [key]: v } });
  refuses(plan(broken("integrated", { v: 2 })), "invalid-record /ext/integrated/runId");
  const d = plan(broken(EVIDENCE_KEY, { version: 9 }));
  assert.deepEqual([d.answer.ok, d.state], [false, undefined]);
});

test("an item that no attempt of the runtime worked on begins the record", async () => {
  const s = await load(await atGate(optionsWith({ evidence: "none" })));
  const { integrated: _i, ...ext } = s.ext as Record<string, unknown>;
  const d = plan({ ...s, ext } as State, { options: optionsWith({ evidence: "none" }) });
  value(d.answer);
  const record = recordIn(d.state!);
  assert.match(record.runId, /^run-v\d+$/);
  assert.equal(attempts(d.state!).length, 1);
});

test("nothing starts after a pass that nobody can explain", async () => {
  const s = await load(await atGate());
  const passed = {
    ...s,
    events: [
      ...s.events,
      {
        seq: s.events.at(-1)!.seq + 1,
        at: at(9),
        type: "gate.passed",
        by: "human",
        payload: { item: "T-1", gate: "release" },
      },
    ],
  };
  refuses(plan(passed), `untrusted-pass /events/${passed.events.at(-1)!.seq}`);
  assert.ok(
    plan(passed, { options: optionsWith({ trustSince: passed.events.at(-1)!.seq }) }).answer.ok,
  );
});

test("no place, no capacity, no fact of the host: nothing starts", async () => {
  const s = await load(await atGate());
  for (const bad of [0, -1, 0.5, Number.NaN, undefined as never]) {
    refuses(plan(s, { places: bad }), "over-budget /places");
    refuses(plan(s, { capacity: bad }), "over-budget /places");
  }
  refuses(plan(s, { facts: undefined as never }), "unsupported-host /facts");
  const b = await atGate();
  b.h.failNext("facts", "before");
  assert.deepEqual(codes(await verifyAgain(b.ports, options, ask)), ["unsupported-host /facts"]);
  b.h.failNext("capacity", "before");
  assert.deepEqual(codes(await verifyAgain(b.ports, options, ask)), ["over-budget /places"]);
  assert.equal(b.h.starts.length, 1);
  const { writes } = b.store;
  await verifyAgain(b.ports, options, { ...ask, by: "qa" });
  assert.equal(b.store.writes, writes);
});

test("a free place is what the operator allows less what runs", async () => {
  const b = await atGate();
  const zero = optionsWith({ maxParallel: 0 });
  assert.deepEqual(codes(await verifyAgain(b.ports, zero, ask)), ["over-budget /places"]);
  // an attempt of another item is under way
  await updateState(b.store, (s) => {
    const record = recordIn(s);
    const { outcome: _o, receipt: _r, line: _l, result: _t, ...open } = attempts(s)[0]!;
    const ref = { ...open.ref, dispatchId: "d-o", itemId: "T-2", attemptId: "o" };
    const key = `${ref.runId}/d-o/o`;
    const lease = { holder: "h-2", token: 1, until: at(99) };
    const line = { key, reserved: 1, charged: 0, status: "reserved" as const, at: at(1) };
    const state = writeRecord(
      { ...s, items: { ...s.items, "T-2": { ...s.items["T-1"]!, id: "T-2" } } },
      {
        ...record,
        attempts: { ...record.attempts, o: { ...open, ref, state: "running", lease } },
        ledger: { lines: { ...record.ledger.lines, [key]: line } },
      },
    );
    return { state, answer: { ok: true, value: undefined } };
  });
  assert.deepEqual(codes(await verifyAgain(b.ports, options, ask)), ["over-budget /places"]);
  assert.deepEqual(codes(await verifyAgain(b.ports, optionsWith({ maxParallel: 2 }), ask)), ["ok"]);
});

test("a verification that would need a start grant is refused: it cannot get one", async () => {
  const s = await load(await atGate());
  const seen: string[] = [];
  const need = optionsWith({
    startGrant: (brief) => {
      seen.push(brief.role.id);
      return { action: "run.start", resource: "r" };
    },
  });
  refuses(plan(s, { options: need }), "grant-denied /role");
  assert.deepEqual(seen, ["qa"]);
});

test("without enforced grants its lane is advisory", async () => {
  const s = await load(await atGate());
  const facts = { ...(await fakeHost().facts()), grants: "unsupported" as const };
  assert.equal(value(plan(s, { facts }).answer).lane, "advisory");
});

test("junk in every field is refused, changes nothing and does not throw", async () => {
  const s = await load(await atGate());
  refuses(plan(s, { now: "noon" }), "invalid-shape /now");
  for (const name of ["toString", "__proto__", "T-9"]) {
    refuses(plan(s, { ask: { item: name } }), "unknown-key /item");
    refuses(plan(s, { ask: { role: name } }), "unknown-key /role");
  }
  const junk: unknown[] = [
    undefined,
    null,
    0,
    Number.NaN,
    "",
    " ",
    "__proto__",
    "toString",
    [],
    {},
    () => 1,
    10n,
  ];
  for (const j of junk) {
    for (const key of ["item", "role", "by"]) {
      const d = plan(s, { ask: { [key]: j } });
      // any other name is a person as far as the engine knows
      if (key === "by" && (j === "__proto__" || j === "toString")) continue;
      assert.deepEqual([d.answer.ok, d.state], [false, undefined], `${key} ${String(j)}`);
    }
    const whole = planVerify(s, j as never, { options, now: at(20) } as never);
    assert.deepEqual([whole.answer.ok, whole.state], [false, undefined]);
  }
  for (const over of [
    { now: "noon" },
    { holder: "" },
    { newId: () => "no id" },
    { sha256: () => "short" },
    { options: optionsWith({ attemptMs: 0 }) },
    { options: optionsWith({ modelFor: () => undefined as never }) },
    { options: optionsWith({ actorFor: () => "" }) },
    { options: optionsWith({ kindsFor: () => [""] }) },
  ] as Array<Partial<PlanInput<string>>>) {
    const d = plan(s, over);
    assert.deepEqual([d.answer.ok, d.state], [false, undefined], Object.keys(over).join());
  }
});

const GIVEN_UP = "1970-01-01T00:00:00.000Z";
test("the lease is given up after the start, so the loop takes the run over at once", async () => {
  const b = await atGate();
  b.h.script("T-1", "hang");
  const seen: string[] = [];
  const start: FakeHost["runner"]["start"] = async (order) => {
    seen.push(attempts(await load(b)).at(-1)!.lease!.until);
    return b.h.runner.start(order);
  };
  const ports = { ...b.ports, runner: { ...b.h.runner, start } };
  const a = value(await verifyAgain(ports, options, ask));
  assert.deepEqual(seen, [new Date(Date.parse(a.startedAt!) + 120_000).toISOString()]);
  assert.equal(a.lease!.until, GIVEN_UP);
  assert.deepEqual(a, attempts(await load(b)).at(-1));
});

test("a start whose answer is lost is not sent again, and the lease is still given up", async () => {
  for (const when of ["before", "after"] as const) {
    const b = await atGate();
    b.h.failNext("start", when);
    const a = value(await verifyAgain(b.ports, options, ask));
    assert.equal(a.lease!.until, GIVEN_UP);
    assert.equal(b.h.calls.filter((c) => c.method === "start").length, 2);
  }
});

test("a host call that hangs is given up", async () => {
  const never = () => new Promise<never>(() => {});
  for (const [method, expected] of [
    ["facts", ["unsupported-host /facts"]],
    ["capacity", ["over-budget /places"]],
    ["start", ["ok"]],
  ] as const) {
    const b = await atGate();
    const ports = {
      ...b.ports,
      ...(method === "facts" ? { facts: never } : {}),
      runner: { ...b.h.runner, ...(method === "facts" ? {} : { [method]: never }) },
    };
    let answer: Answer<Attempt> | undefined;
    void verifyAgain(ports, options, ask).then((a) => (answer = a));
    for (let i = 0; i < 10 && !answer; i++) {
      for (let k = 0; k < 5; k++) await new Promise((r) => setImmediate(r));
      if (!answer) b.h.clock.advance(20_000);
    }
    assert.ok(answer, `${method} hangs`);
    assert.deepEqual(codes(answer), expected, method);
    if (answer.ok) assert.equal(answer.value.lease!.until, GIVEN_UP);
  }
});

test("the save of the launch throws: before it wrote one run starts; after it wrote none", async () => {
  const first = await atGate();
  first.store.failNext("before");
  value(await verifyAgain(first.ports, options, ask));
  assert.equal(first.h.starts.length, 2);
  const second = await atGate(optionsWith({ maxParallel: 5 }));
  second.store.failNext("after");
  const answer = await verifyAgain(second.ports, optionsWith({ maxParallel: 5 }), ask);
  assert.deepEqual(codes(answer), ["unsupported-transition /item"]);
  assert.equal(second.h.starts.length, 1);
  // nobody supervises it, so the next runner may seal it at once
  assert.equal(attempts(await load(second)).at(-1)!.lease!.until, GIVEN_UP);
});

test("a lease that cannot be given up ends by the clock; the run goes on", async () => {
  const b = await atGate();
  let saves = 0;
  const save: MemoryStore["save"] = (state, revision) => {
    if (++saves > 1) throw new Error("no disk");
    return b.store.save(state, revision);
  };
  const a = value(
    await verifyAgain({ ...b.ports, store: { load: b.store.load, save } }, options, ask),
  );
  assert.notEqual(a.lease!.until, GIVEN_UP);
  assert.deepEqual(a, attempts(await load(b)).at(-1));
});
