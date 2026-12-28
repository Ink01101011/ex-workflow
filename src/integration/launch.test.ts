// `planLaunch` (C3-spec section 6; cases X1, X2, X26 to X28, X38, X43, X47, X48) on the real engine and
// the real functions of C5.
import { test } from "node:test";
import assert from "node:assert/strict";
import { canonicalJson } from "../common/adlc/canonical.ts";
import { ARTIFACT, COMMIT, sampleReport } from "../common/adlc/fixtures.ts";
import type { Checked } from "../common/adlc/types.ts";
import { decide, raisePending } from "../core/gates.ts";
import { clearBlocker } from "../core/items/blockers.ts";
import { moveItem } from "../core/items/move.ts";
import { addItem, editItem } from "../core/items/record.ts";
import { releaseItem } from "../core/items/release.ts";
import { runOf } from "../core/items/requeue.ts";
import { init } from "../core/methodology.ts";
import { appendEvent } from "../core/state.ts";
import type { Methodology, WorkflowState } from "../core/types.ts";
import { writeExt } from "../interface/ext.ts";
import { authorizationsOf } from "../interface/authorization-current.ts";
import { issueAuthorization, revokeAuthorization } from "../interface/authorization.ts";
import {
  acceptExecution,
  EVIDENCE_KEY,
  recordSubject,
  trustedEvidence,
} from "../interface/evidence-state.ts";
import { openJob } from "../methodologies/drive/fixtures.ts";
import { drive } from "../methodologies/drive/index.ts";
import { kanban } from "../methodologies/kanban/index.ts";
import { scrum } from "../methodologies/scrum/index.ts";
import { actorProblem, heldTokens } from "./admission.ts";
import { endAttempt } from "./attempts.ts";
import { currentOf, setupOf, workersOfItem } from "./current.ts";
import { driveFacts } from "./facts.ts";
import { at, lostUsage, optionsFixture } from "./fixtures.ts";
import { planLaunch, type LaunchPlan, type PlanInput } from "./launch.ts";
import { nodeDigest } from "./node-ports.ts";
import type { EvidenceGuard, IntegratedOptions } from "./options.ts";
import type { CapabilityFacts } from "./ports.ts";
import {
  readRecord,
  writeRecord,
  type Attempt,
  type Decision,
  type IntegratedRecord,
} from "./record.ts";

type State = WorkflowState<string>;
type Method = Methodology<unknown, string>;
const { sha256 } = nodeDigest();
const SRM = "service-request-manager";

const facts: CapabilityFacts = {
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
};
const need = { action: "run.start", resource: "repo:o/r" };
const granted = (over: Partial<IntegratedOptions> = {}) =>
  optionsFixture({
    startGrant: () => need,
    policy: { actions: { "run.start": { issuer: "human", use: "once", maxTtlMs: 3_600_000 } } },
    ...over,
  });

function kanbanBoard(ids = ["T-1", "T-2"]): State {
  const m = kanban() as unknown as Method;
  let s = init({ methodology: m, config: {}, now: at(0) }).state;
  for (const id of ids) s = addItem(s, { id, title: `card ${id}`, acceptance: ["A"] }, SRM, at(0));
  return m.ceremonies["replenishment"]!(s, { by: SRM, now: at(0), items: ids }).state;
}
function scrumBoard(tokens: number, ids = ["T-1", "T-2", "T-3"]): State {
  const m = scrum() as unknown as Method;
  const config = {
    sprintBudget: { tokens },
    productGoal: "ship v1",
    definitionOfDone: [{ kind: "evidence", evidenceKind: "test-output" }],
    fallbackTokensPerWeight: 700,
  };
  let s = init({ methodology: m, config, now: at(0) }).state;
  for (const id of ids)
    s = addItem(s, { id, title: id, weight: 1, acceptance: ["A"] }, "product-owner", at(0));
  return m.ceremonies["plan"]!(s, { by: "scrum-master", now: at(0), goal: "g", items: ids }).state;
}
const scrumOptions = (over: Partial<IntegratedOptions> = {}) =>
  optionsFixture({ methodologyAt: () => scrum(), ...over });
const driveBoard = () =>
  openJob(
    ["T-1", "T-2", "T-3"].map((id, i) => ({
      item: { id, title: id, weight: 1, priority: 9 - i, acceptance: ["ok"] },
      unit: { touches: [`src/${i}`] },
    })),
  ) as unknown as State;
const driveOptions = (over: Partial<IntegratedOptions> = {}) =>
  granted({ methodologyAt: () => drive(), facts: driveFacts, ...over });

let ids = 0;
const planned = (
  state: State,
  options: IntegratedOptions,
  seconds: number,
  over: Partial<PlanInput<string>> = {},
): Decision<LaunchPlan> =>
  planLaunch(state, {
    options,
    facts,
    holder: "h-1",
    places: 1,
    capacity: 8,
    now: at(seconds),
    newId: (kind) => `${kind}-${++ids}`,
    sha256,
    ...over,
  });
const ok = <T>(r: Checked<T>): T => {
  if (!r.ok) throw new Error(JSON.stringify(r.rejections));
  return r.value;
};
/** The plan of a decision that wrote, with the state it wrote. */
function made(d: Decision<LaunchPlan>): { state: State; plan: LaunchPlan } {
  assert.ok(d.answer.ok, JSON.stringify(d.answer));
  assert.ok(d.state, "nothing was written");
  // what is written is what a load reads
  const state = JSON.parse(JSON.stringify(d.state)) as State;
  assert.ok(readRecord(state).ok);
  return { state, plan: d.answer.value };
}
const go = (
  state: State,
  options: IntegratedOptions,
  seconds: number,
  over?: Partial<PlanInput<string>>,
) => made(planned(state, options, seconds, over));
const recordIn = (state: State): IntegratedRecord => {
  const read = readRecord(state);
  assert.ok(read.ok && read.value);
  return read.value;
};
const attempts = (state: State): Attempt[] => Object.values(recordIn(state).attempts);
const lives = (state: State) =>
  attempts(state).map((a) => `${a.ref.itemId} ${a.outcome ?? a.state}`);
const statuses = (state: State) => Object.values(state.items).map((i) => i.status);
const grantsOf = (state: State) => ok(authorizationsOf(state)).map((r) => r.status);
const codes = (refusals: { code: string; path: string }[]) =>
  refusals.map((r) => `${r.code} ${r.path}`);
const refusalsOf = (d: Decision<LaunchPlan>) => (d.answer.ok ? [] : codes(d.answer.refusals));
const count = (state: State, type: string) => state.events.filter((e) => e.type === type).length;

function answer(
  state: State,
  options: IntegratedOptions,
  seconds: number,
  decision: "approve" | "reject" = "approve",
  attempt: Attempt = attempts(state).at(-1)!,
  note = "",
): State {
  const setup = setupOf(options, at(seconds));
  const input = {
    grantId: attempt.startGrant!,
    decision,
    by: "human",
    note,
    ...(decision === "approve" ? { expiresAt: at(seconds + 900) } : {}),
    workers: workersOfItem(recordIn(state), attempt.ref.itemId),
  };
  const current = ok(currentOf(state, setup, attempt, at(seconds), sha256));
  return ok(issueAuthorization(state, setup, input, current));
}

test("without a grant the dispatch and the launch are one write, and the order repeats the attempt", () => {
  const options = optionsFixture({ kindsFor: () => ["test-run"], attemptMs: 60_000 });
  const before = kanbanBoard();
  const { state, plan } = go(before, options, 1);
  const [attempt] = attempts(state);
  assert.deepEqual(lives(state), ["T-1 running"]);
  assert.deepEqual(statuses(state), ["in_progress", "todo"]);
  assert.equal(attempt!.workflowRevision, `seq:${before.events.at(-1)!.seq}`);
  assert.deepEqual(
    [attempt!.lease, attempt!.deadlineAt, attempt!.run, attempt!.lane, attempt!.tableId],
    [{ holder: "h-1", token: 1, until: at(121) }, at(61), 1, "enforced", "table-1"],
  );
  const { attemptId } = attempt!.ref;
  assert.deepEqual(plan.holds, [{ attemptId, holder: "h-1", token: 1 }]);
  assert.equal(plan.orders.length, 1);
  const { envelope, ...order } = plan.orders[0]!;
  assert.deepEqual(order, {
    key: envelope.reservation.key,
    fence: 1,
    model: "model-x",
    lane: "enforced",
    tableId: "table-1",
  });
  assert.deepEqual(envelope.identity, { ...attempt!.ref, role: attempt!.role, actor: "agent-7" });
  assert.equal(envelope.revisions.inputDigest, attempt!.inputDigest);
  assert.equal(heldTokens(recordIn(state)), envelope.reservation.tokens);
  // recordDispatch of C5 is in the same write, with the kinds of the operator
  const book = state.ext![EVIDENCE_KEY] as {
    items: Record<string, { dispatches: Array<{ worker: unknown; kinds: string[] }> }>;
  };
  assert.deepEqual(
    book.items["T-1"]!.dispatches.map(({ worker, kinds }) => ({ worker, kinds })),
    [{ worker: { actor: "agent-7", role: attempt!.role }, kinds: ["test-run"] }],
  );
  assert.deepEqual([plan.asked, plan.denied, plan.refused], [[], [], []]);
});

test("without kindsFor the dispatch names no kinds", () => {
  const { state } = go(kanbanBoard(), optionsFixture(), 1);
  const dispatched = state.events.find((e) => e.type === "evidence.dispatched")!;
  assert.equal("kinds" in (dispatched.payload as object), false);
});

test("X2: a queued attempt waits for its answer, then is launched once after a fresh consume", () => {
  const options = granted();
  const asked = go(kanbanBoard(), options, 1);
  const [attempt] = attempts(asked.state);
  const { attemptId } = attempt!.ref;
  assert.deepEqual(asked.plan.orders, []);
  assert.deepEqual(asked.plan.asked, [
    { item: "T-1", attemptId, grantId: attempt!.startGrant!, pending: asked.state.pending[0]!.id },
  ]);
  assert.deepEqual(lives(asked.state), ["T-1 issued"]);
  assert.equal(asked.state.pending[0]!.item, undefined);
  assert.equal(count(asked.state, "evidence.dispatched"), 1);
  // open: nothing to write, however often it is planned
  assert.equal(planned(asked.state, options, 2, { places: 0 }).state, undefined);

  const approved = answer(asked.state, options, 3);
  // it needs no free place, only a host that takes a start
  assert.equal(planned(approved, options, 4, { places: 0, capacity: 0 }).state, undefined);
  const { state, plan } = go(approved, options, 4, { places: 0 });
  assert.deepEqual(
    plan.orders.map((o) => o.envelope.identity.attemptId),
    [attemptId],
  );
  assert.deepEqual([lives(state), grantsOf(state)], [["T-1 running"], ["consumed"]]);
  assert.equal(count(state, "evidence.dispatched"), 1);
  assert.equal(planned(state, options, 5, { places: 0 }).state, undefined);
});

test("X27: the spec changed while queued: denied, not charged, and B is asked as a new attempt", () => {
  const options = granted();
  const approved = answer(go(kanbanBoard(["T-1"]), options, 1).state, options, 2);
  const edited = editItem(approved, "T-1", { acceptance: ["B"] }, SRM, at(3));
  const { state, plan } = go(edited, options, 4);
  assert.deepEqual(plan.orders, []);
  assert.deepEqual(
    plan.denied.map((d) => [d.item, codes(d.refusals)]),
    [["T-1", ["grant-denied /status"]]],
  );
  assert.deepEqual(lives(state), ["T-1 denied", "T-1 issued"]);
  assert.deepEqual(grantsOf(state), ["superseded", "requested"]);
  assert.deepEqual(state.accounting, []);
  assert.deepEqual(
    Object.values(recordIn(state).ledger.lines).map((l) => [l.status, l.charged]),
    [
      ["released", 0],
      ["reserved", 0],
    ],
  );
  assert.equal(count(state, "authorization.denied"), 1);
  const run = go(answer(state, options, 5), options, 6);
  assert.deepEqual(
    run.plan.orders.map((o) => o.envelope.brief.acceptance),
    [["B"]],
  );
  assert.deepEqual(lives(run.state), ["T-1 denied", "T-1 running"]);
});

test("X27: an edit that was taken back still denies", () => {
  const options = granted();
  let s = answer(go(kanbanBoard(["T-1"]), options, 1).state, options, 2);
  s = editItem(s, "T-1", { acceptance: ["B"] }, SRM, at(3));
  s = editItem(s, "T-1", { acceptance: ["A"] }, SRM, at(3));
  const { plan } = go(s, options, 4, { places: 0 });
  assert.deepEqual([plan.orders, plan.denied.length], [[], 1]);
});

test("X27: the spec changed while the question is open: the question goes with it", () => {
  const options = granted();
  const asked = go(kanbanBoard(["T-1"]), options, 1).state;
  const edited = editItem(asked, "T-1", { acceptance: ["B"] }, SRM, at(3));
  const { state } = go(edited, options, 4, { places: 0 });
  assert.deepEqual([lives(state), state.pending, statuses(state)], [["T-1 denied"], [], ["todo"]]);
});

test("X28: revoked while queued: denied, not charged, asked again by the next plan", () => {
  const options = granted();
  const approved = answer(go(kanbanBoard(["T-1"]), options, 1).state, options, 2);
  const { startGrant } = attempts(approved)[0]!;
  const revoked = ok(
    revokeAuthorization(approved, { grantId: startGrant!, by: "human", reason: "no" }, at(3)),
  );
  const { state, plan } = go(revoked.state, options, 4, { places: 0 });
  assert.deepEqual([plan.orders, lives(state), statuses(state)], [[], ["T-1 denied"], ["todo"]]);
  assert.deepEqual([heldTokens(recordIn(state)), state.accounting], [0, []]);
  const again = go(state, options, 5);
  assert.deepEqual([again.plan.orders, again.plan.asked.length], [[], 1]);
});

test("a run that was denied before its launch leaves its worker, so a later review is independent", () => {
  const first = granted();
  const approved = answer(go(kanbanBoard(["T-1"]), first, 1).state, first, 2);
  const { startGrant } = attempts(approved)[0]!;
  const revoke = { grantId: startGrant!, by: "human", reason: "no" };
  const revoked = ok(revokeAuthorization(approved, revoke, at(3))).state;
  const denied = go(revoked, first, 4, { places: 0 }).state;
  assert.deepEqual([lives(denied), statuses(denied)], [["T-1 denied"], ["todo"]]);

  const second = optionsFixture({ actorFor: () => "agent-8", kindsFor: () => ["test-run"] });
  const { state, plan } = go(denied, second, 5);
  const [order] = plan.orders;
  const { identity, inputDigest } = {
    identity: order!.envelope.identity,
    inputDigest: order!.envelope.revisions.inputDigest,
  };
  const { ref, role } = attempts(state).at(-1)!;
  assert.equal(identity.actor, "agent-8");
  // whoever gave no report yet may not come back under another role; after the report it may
  const again = (s: State) =>
    codes(actorProblem(s, recordIn(s), "T-1", { actor: "agent-8", role: SRM }));
  assert.deepEqual(again(state), ["actor-conflict /actor"]);

  const subject = {
    item: "T-1",
    commit: COMMIT,
    artifactDigest: ARTIFACT,
    stage: "delivered" as const,
    hostId: "host-1",
    by: { actor: "agent-8", role },
  };
  const delivered = ok(recordSubject(state, subject, ["host-1"], at(9)));
  const sample = sampleReport();
  const verifier = { actor: "agent-9", role: SRM, hostId: "host-1" };
  const report = {
    ...sample,
    identity,
    inputDigest,
    startedAt: at(5),
    endedAt: at(8),
    observedAt: at(8),
    evidence: sample.evidence.map((e) => ({
      ...e,
      at: at(8),
      attemptId: ref.attemptId,
      verifier,
    })),
  };
  const context = {
    dispatch: order!.envelope,
    attempt: { ref, state: "running" as const, at: at(5) },
    trustedHosts: ["host-1"],
  };
  const reviewed = ok(acceptExecution(delivered, report, context, at(9))).state;
  assert.deepEqual(again(reviewed), []);
  const moved = moveItem(reviewed, "T-1", { stage: "review", status: "todo" }, "human", at(10));
  const judged = ok(trustedEvidence(moved, moved.items["T-1"]!, "review"));
  assert.deepEqual(
    judged.items.map((i) => [i.independent, i.stale]),
    [[true, []]],
  );
  assert.deepEqual(judged.failed, []);
});

test("an approval that expired while queued does not start", () => {
  const options = granted();
  const approved = answer(go(kanbanBoard(["T-1"]), options, 1).state, options, 2);
  const { plan } = go(approved, options, 902, { places: 0 });
  assert.deepEqual([plan.orders, plan.denied.length], [[], 1]);
});

test("an approval from a clock that is ahead waits, and is not thrown away", () => {
  const options = granted();
  const approved = answer(go(kanbanBoard(["T-1"]), options, 1).state, options, 9);
  assert.equal(planned(approved, options, 8, { places: 0 }).state, undefined);
  assert.equal(go(approved, options, 9, { places: 0 }).plan.orders.length, 1);
});

/** Options with a guard that says `why` to every start of T-1. */
const guarded = (why: string[], options: IntegratedOptions = optionsFixture()) => ({
  ...options,
  evidence: {
    guard: {
      text: "g",
      trustedHosts: options.trustedHosts,
      wrap: (m) => m,
      passes: () => [],
      startProblems: (_state, itemId) => (itemId === "T-1" ? why : []),
      reviewKinds: () => [],
      policy: (base) => base,
    } satisfies EvidenceGuard,
  },
});

test("X70: a start that the guard refuses keeps nothing, and the other items go on", () => {
  const board = kanbanBoard();
  const refused = go(board, guarded(["no plan"]), 1, { places: 2 });
  assert.deepEqual(lives(refused.state), ["T-2 running"]);
  assert.deepEqual(
    refused.plan.refused.map((x) => [x.item, codes(x.refusals), x.refusals[0]!.message]),
    [["T-1", ["engine-refused /plan"], "no plan"]],
  );
  assert.equal(statuses(refused.state)[0], "todo");
  // alone, it writes nothing, however often it is planned
  assert.equal(planned(kanbanBoard(["T-1"]), guarded(["no plan"]), 1).state, undefined);
  const { state } = go(refused.state, guarded([]), 2);
  assert.deepEqual(lives(state), ["T-2 running", "T-1 running"]);
});

test("X70: a start that waited is asked about again: its reservation and its grant are given back", () => {
  const options = granted();
  const asked = go(kanbanBoard(["T-1"]), guarded([], options), 1).state;
  // whether the person has answered or not
  for (const s of [asked, answer(asked, options, 2)]) {
    const { state, plan } = go(s, guarded(["no plan"], options), 3);
    assert.deepEqual([plan.orders, plan.asked, lives(state)], [[], [], ["T-1 denied"]]);
    assert.deepEqual(
      plan.denied.map((d) => codes(d.refusals)),
      [["engine-refused /plan"]],
    );
    assert.equal(heldTokens(recordIn(state)), 0);
    assert.ok(grantsOf(state).every((g) => g !== "requested" && g !== "issued"));
    assert.deepEqual([state.pending, state.accounting, statuses(state)], [[], [], ["todo"]]);
    assert.equal(planned(state, guarded(["no plan"], options), 4).state, undefined);
    // it goes on: asked for again, as every start is
    const next = go(state, guarded([], options), 5).state;
    const run = go(answer(next, options, 6), guarded([], options), 7);
    assert.deepEqual(
      [run.plan.orders.length, lives(run.state)],
      [1, ["T-1 denied", "T-1 running"]],
    );
  }
});

test("the grant is for the action the operator names now", () => {
  const options = granted();
  const approved = answer(go(kanbanBoard(["T-1"]), options, 1).state, options, 2);
  for (const startGrant of [() => ({ ...need, resource: "repo:o/other" }), () => undefined]) {
    const { plan } = go(approved, granted({ startGrant }), 3, { places: 0 });
    assert.deepEqual([plan.orders, plan.denied.length], [[], 1]);
  }
});

test("X43: a rejection blocks the item with its note and never starts", () => {
  const options = granted();
  const asked = go(kanbanBoard(["T-1"]), options, 1).state;
  const rejected = answer(asked, options, 2, "reject", undefined, "not this week");
  const { state, plan } = go(rejected, options, 3);
  assert.deepEqual([plan.orders, plan.asked, lives(state)], [[], [], ["T-1 denied"]]);
  const [blocker] = state.items["T-1"]!.blockers;
  assert.deepEqual([blocker!.reason, blocker!.owner], ["not this week", "human"]);
  assert.deepEqual([statuses(state), state.pending], [["blocked"], []]);
  // nobody tried to use it
  assert.equal(count(state, "authorization.denied"), 0);
  assert.equal(planned(state, options, 4).state, undefined);
  const freed = clearBlocker(state, "T-1", blocker!.id, "human", at(5));
  assert.equal(go(freed, options, 6).plan.asked.length, 1);
});

test("X43: a plain decide() that rejects blocks too, also when the spec changed after it", () => {
  const options = granted();
  const asked = go(kanbanBoard(["T-1"]), options, 1).state;
  const said = decide(asked, asked.pending[0]!.id, "reject", "human", "", at(2));
  const edited = editItem(said, "T-1", { acceptance: ["B"] }, SRM, at(3));
  for (const s of [said, edited]) {
    const { state, plan } = go(s, options, 4);
    assert.deepEqual([plan.orders, plan.asked, statuses(state)], [[], [], ["blocked"]]);
    assert.match(state.items["T-1"]!.blockers[0]!.reason, /^the start of attempt .* was rejected$/);
  }
});

test("X43: a plain decide() that approves gives no grant: the same attempt is asked for again", () => {
  const options = granted();
  const asked = go(kanbanBoard(["T-1"]), options, 1).state;
  const [first] = attempts(asked);
  const said = decide(asked, asked.pending[0]!.id, "approve", "human", "", at(2));
  // nobody is asked while the host takes no start
  assert.equal(planned(said, options, 3, { places: 0, capacity: 0 }).state, undefined);
  const { state, plan } = go(said, options, 3, { places: 0 });
  assert.deepEqual([plan.orders, lives(state)], [[], ["T-1 issued"]]);
  const [again] = attempts(state);
  assert.equal(again!.ref.attemptId, first!.ref.attemptId);
  assert.notEqual(again!.startGrant, first!.startGrant);
  assert.deepEqual(
    plan.asked.map((a) => a.grantId),
    [again!.startGrant],
  );
  assert.deepEqual(grantsOf(state), ["superseded", "requested"]);
  const run = go(answer(state, options, 4), options, 5, { places: 0 });
  assert.equal(run.plan.orders.length, 1);
});

test("X26: launches one by one stay within the budget, whatever runs or waits", () => {
  for (const options of [scrumOptions(), granted(scrumOptions({ startGrant: () => need }))]) {
    let s = scrumBoard(1200);
    s = go(s, options, 1).state;
    assert.equal(heldTokens(recordIn(s)), 700);
    const second = planned(s, options, 2);
    assert.ok(second.answer.ok);
    assert.equal(second.answer.value.reason, "budget-exhausted");
    assert.equal(second.state, undefined);
    assert.equal(attempts(s).length, 1);
  }
});

test("the places and the capacity bound a plan; no number is none", () => {
  const s = kanbanBoard();
  for (const bad of [0, -1, NaN, 0.5, undefined as never]) {
    assert.equal(planned(s, optionsFixture(), 1, { places: bad }).state, undefined);
    assert.equal(planned(s, optionsFixture(), 1, { capacity: bad }).state, undefined);
  }
  assert.deepEqual(lives(go(s, optionsFixture(), 1, { places: 1.9 }).state), ["T-1 running"]);
  const both = go(s, optionsFixture(), 1, { places: 2 });
  assert.deepEqual(lives(both.state), ["T-1 running", "T-2 running"]);
  assert.deepEqual(
    both.plan.orders.map((o) => o.fence),
    [1, 2],
  );
  // a queued attempt that is launched takes one of the starts
  const queued = answer(go(s, granted(), 1).state, granted(), 2);
  assert.deepEqual(lives(go(queued, granted(), 3, { places: 5, capacity: 1 }).state), [
    "T-1 running",
  ]);
});

test("X38: a host without a required fact launches nothing", () => {
  const s = kanbanBoard();
  const cases: Array<[Partial<CapabilityFacts>, string]> = [
    [{ idempotentStart: false }, "/facts/idempotentStart"],
    [{ fencing: "yes" as never }, "/facts/fencing"],
    [{ durableReceipts: undefined as never }, "/facts/durableReceipts"],
    [{ tableId: undefined as never }, "/facts/tableId"],
    [{ tableId: "" }, "/facts/tableId"],
    [{ contractVersions: [2] }, "/facts/contractVersions"],
    [{ contractVersions: undefined as never }, "/facts/contractVersions"],
  ];
  for (const [over, path] of cases) {
    const d = planned(s, optionsFixture(), 1, { facts: { ...facts, ...over } });
    assert.deepEqual([refusalsOf(d), d.state], [[`unsupported-host ${path}`], undefined]);
  }
  const none = planned(s, optionsFixture(), 1, { facts: undefined as never });
  assert.deepEqual(refusalsOf(none), ["unsupported-host /facts"]);
});

test("X38: grants that are not enforced: refused, or lane advisory when the operator allows it", () => {
  const s = kanbanBoard(["T-1"]);
  const weak = { facts: { ...facts, grants: "advisory" as const } };
  const listed = planned(s, granted(), 1, weak);
  assert.deepEqual(
    [refusalsOf(listed), listed.state],
    [["unsupported-host /facts/grants"], undefined],
  );
  // no action is listed, but this start needs a grant
  const unlisted = planned(s, granted({ policy: { actions: {} } }), 1, weak);
  assert.ok(unlisted.answer.ok);
  assert.deepEqual(
    unlisted.answer.value.refused.map((r) => [r.item, codes(r.refusals)]),
    [["T-1", ["unsupported-host /facts/grants"]]],
  );
  assert.equal(unlisted.state, undefined);
  const { state } = go(s, granted({ advisory: true }), 1, weak);
  assert.equal(attempts(state)[0]!.lane, "advisory");
  const run = go(
    answer(state, granted({ advisory: true }), 2),
    granted({ advisory: true }),
    3,
    weak,
  );
  assert.equal(run.plan.orders[0]!.lane, "advisory");
  assert.equal(attempts(go(s, optionsFixture(), 1, weak).state)[0]!.lane, "advisory");
});

test("X38: a host that stops enforcing while an attempt is queued does not start it as enforced", () => {
  const options = granted({ advisory: true });
  const approved = answer(go(kanbanBoard(["T-1"]), options, 1).state, options, 2);
  const weak = { facts: { ...facts, grants: "advisory" as const }, places: 0 };
  const { plan } = go(approved, options, 3, weak);
  assert.deepEqual(plan.orders, []);
  assert.deepEqual(codes(plan.denied[0]!.refusals), ["unsupported-host /facts/grants"]);
});

test("X47: a gate passed without trusted evidence stops the plan until a person moves trustSince", () => {
  const evidence = {
    gates: ["release"],
    checks: [{ kind: "test-run", harness: [`sha256:${"c".repeat(64)}`] }],
    review: { kind: "review" },
  };
  const s = kanbanBoard();
  const guarded = s.stages.map((stage) =>
    stage.id === s.items["T-1"]!.stage
      ? {
          ...stage,
          gate: { id: "release", evidence: [], requires: [], onFail: { action: "block" } },
        }
      : stage,
  );
  const after = s.stages[s.stages.findIndex((x) => x.id === s.items["T-1"]!.stage) + 1]!.id;
  const passed = moveItem(
    { ...s, stages: guarded } as State,
    "T-1",
    { stage: after, status: "todo" },
    "exwf",
    at(1),
  );
  const seq = passed.events.at(-1)!.seq;
  const d = planned(passed, optionsFixture({ evidence }), 2);
  assert.deepEqual([refusalsOf(d), d.state], [[`untrusted-pass /events/${seq}`], undefined]);
  assert.ok(planned(passed, optionsFixture({ evidence, trustSince: seq }), 2).answer.ok);
  assert.ok(planned(passed, optionsFixture(), 2).answer.ok);
  // the position that the last clean commit stored counts too, for the guard it was made with
  const { trustedHosts } = optionsFixture();
  const guard = canonicalJson({ evidence, trustedHosts });
  assert.ok(guard.ok);
  const stored = (text: string) =>
    writeExt(passed, "integrated-trust", { upTo: seq, guard: sha256(text) });
  assert.ok(planned(stored(guard.value), optionsFixture({ evidence }), 2).answer.ok);
  assert.ok(!planned(stored("another guard"), optionsFixture({ evidence }), 2).answer.ok);
});

test("X37: a run that another hand ended is settled before the plan, and is not started again", () => {
  const options = optionsFixture();
  const running = go(kanbanBoard(["T-1"]), options, 1).state;
  const m = kanban() as unknown as Method;
  const by = { item: "T-1", by: "human", reason: "stop" };
  const released = releaseItem(running, m, by, at(5)).state;
  const { state, plan } = go(released, options, 6);
  assert.deepEqual([lives(state), plan.orders, plan.refused], [["T-1 left"], [], []]);
  const [attempt] = attempts(state);
  assert.deepEqual(
    state.pending.map((p) => [p.id, p.item]),
    [[attempt!.pending, "T-1"]],
  );
  assert.equal(state.accounting.length, 1);
  // nothing changes while the question is open
  assert.equal(planned(state, options, 7).state, undefined);
});

/** T-1 with an attempt of `agent-7` under the role `gone` that ended as unknown, and T-1 free again. */
function lost(over: Partial<Attempt> = {}): State {
  const { state } = go(kanbanBoard(), optionsFixture(), 1);
  const [a] = attempts(state);
  const ended = endAttempt(recordIn(state), a!.ref.attemptId, {
    hold: { attemptId: a!.ref.attemptId, holder: "h-1", token: 1 },
    state: "crashed",
    outcome: "unknown",
    usage: lostUsage,
    now: at(2),
  });
  assert.ok(ended.ok);
  const old = { ...ended.value.attempts[a!.ref.attemptId]!, role: "gone", ...over };
  const attemptsNow = { [a!.ref.attemptId]: old };
  const s = writeRecord(state, { ...ended.value, attempts: attemptsNow });
  return moveItem(s, "T-1", { status: "todo" }, "human", at(3));
}

test("X48: an actor of a lost attempt under another role is not dispatched, and others are", () => {
  const { state, plan } = go(lost(), optionsFixture(), 4, { places: 2 });
  assert.deepEqual(
    plan.refused.map((r) => [r.item, codes(r.refusals)]),
    [["T-1", ["actor-conflict /actor"]]],
  );
  // T-1 was not touched
  assert.deepEqual([runOf(state.items["T-1"]!), statuses(state)], [1, ["todo", "in_progress"]]);
  assert.deepEqual(
    plan.orders.map((o) => o.envelope.identity.itemId),
    ["T-2"],
  );
  const other = go(lost(), optionsFixture({ actorFor: () => "agent-8" }), 4, { places: 2 });
  assert.deepEqual(
    other.plan.orders.map((o) => o.envelope.identity.itemId),
    ["T-2", "T-1"],
  );
  const role = kanbanBoard().roles;
  const same = Object.keys(role).find((r) => r === other.plan.orders[0]!.envelope.identity.role)!;
  assert.deepEqual(go(lost({ role: same }), optionsFixture(), 4, { places: 2 }).plan.refused, []);
});

test("X48: an evidence book that cannot be read clears nobody", () => {
  const s = lost();
  const broken = { ...s, ext: { ...s.ext, [EVIDENCE_KEY]: { version: 9 } } };
  const d = planned(broken, optionsFixture(), 4, { places: 2 });
  assert.ok(d.answer.ok);
  assert.deepEqual([d.state, d.answer.value.orders], [undefined, []]);
  assert.deepEqual(
    d.answer.value.refused.map((r) => r.item),
    ["T-2", "T-1"],
  );
});

test("the place of an item that is refused goes to the next one", () => {
  const startGrant: IntegratedOptions["startGrant"] = (b) =>
    b.item.id === "T-1" ? need : undefined;
  const weak = { facts: { ...facts, grants: "unsupported" as const } };
  const { state, plan } = go(kanbanBoard(), optionsFixture({ startGrant }), 1, weak);
  assert.deepEqual(
    plan.refused.map((r) => r.item),
    ["T-1"],
  );
  assert.deepEqual([lives(state), runOf(state.items["T-1"]!)], [["T-2 running"], 0]);
  assert.equal(count(state, "planner.resolved"), 1);
});

test("drive: an open grant question does not stop the other units, and is kept as it was", () => {
  const options = driveOptions();
  const first = go(driveBoard(), options, 1);
  const question = first.state.pending[0]!;
  const second = go(first.state, options, 2);
  assert.deepEqual(
    second.plan.asked.map((a) => a.item),
    ["T-2"],
  );
  assert.deepEqual(lives(second.state), ["T-1 issued", "T-2 issued"]);
  assert.deepEqual(second.state.pending[0], question);
  assert.deepEqual(second.state.pending.length, 2);
  // approved out of order: each answer starts its own attempt
  const run = go(answer(second.state, options, 3), options, 4, { places: 0 });
  assert.deepEqual(
    run.plan.orders.map((o) => o.envelope.identity.itemId),
    ["T-2"],
  );
  assert.deepEqual(run.state.pending, [question]);
});

test("drive: of two approved attempts the older one takes the only start", () => {
  const options = driveOptions();
  let s = go(driveBoard(), options, 1).state;
  s = go(s, options, 2).state;
  for (const attempt of attempts(s)) s = answer(s, options, 3, "approve", attempt);
  const { state, plan } = go(s, options, 4, { places: 0, capacity: 1 });
  assert.deepEqual(
    plan.orders.map((o) => o.envelope.identity.itemId),
    ["T-1"],
  );
  assert.deepEqual(lives(state), ["T-1 running", "T-2 issued"]);
});

test("drive: any other question without an item still stops the job", () => {
  const options = driveOptions();
  const first = go(driveBoard(), options, 1).state;
  const asked = raisePending(first, { kind: "decision", question: "Go on? Grant x" }, at(2));
  const d = planned(asked, options, 3);
  assert.ok(d.answer.ok);
  assert.deepEqual([d.state, d.answer.value.reason], [undefined, "no-candidates"]);
  // also when it took the id of a grant question
  const [grantQuestion] = first.pending;
  for (const over of [{ question: "Stop?" }, { kind: "gate" as const }, { gate: "g" }]) {
    const other = { ...first, pending: [{ ...grantQuestion!, ...over }] };
    assert.equal(planned(other, options, 3).state, undefined);
  }
});

test("a used grant that became stale asks for the cancel of its running attempt, in the same write", () => {
  const rule = { issuer: "human" as const, use: "attempt" as const, maxTtlMs: 3_600_000 };
  const options = granted({ policy: { actions: { "run.start": rule } } });
  const running = go(answer(go(kanbanBoard(["T-1"]), options, 1).state, options, 2), options, 3);
  assert.equal(attempts(running.state)[0]!.cancel, undefined);
  const edited = editItem(running.state, "T-1", { acceptance: ["B"] }, SRM, at(4));
  const { state } = go(edited, options, 5, { places: 0 });
  const [a] = attempts(state);
  assert.deepEqual([a!.state, a!.cancel!.by, a!.cancel!.at], ["running", "system", at(5)]);
  assert.deepEqual(grantsOf(state), ["superseded"]);
  // asked once
  assert.equal(planned(state, options, 6, { places: 0 }).state, undefined);
});

test("a malformed clock, record or authorization book: a refusal, nothing written", () => {
  const s = kanbanBoard();
  const broken = (key: string) => ({ ...s, ext: { [key]: { v: 2 } } });
  const cases: Array<[State, string, RegExp]> = [
    [s, "yesterday", /^invalid-shape \/now$/],
    [broken("integrated"), at(1), /^invalid-record /],
    [broken("adlc-authorization"), at(1), /^invalid-shape \/book/],
  ];
  for (const [state, now, expected] of cases) {
    const d = planned(state, optionsFixture(), 0, { now });
    assert.equal(d.state, undefined);
    assert.match(refusalsOf(d)[0]!, expected);
  }
});

test("what the operator or a port gives wrong refuses the item and leaves it in its queue", () => {
  const s = kanbanBoard(["T-1"]);
  const cases: Array<[IntegratedOptions, Partial<PlanInput<string>>]> = [
    [optionsFixture({ actorFor: () => "" }), {}],
    [optionsFixture({ modelFor: () => undefined as never }), {}],
    [optionsFixture({ attemptMs: 0 }), {}],
    [optionsFixture({ kindsFor: () => [""] }), {}],
    [granted({ startGrant: () => ({ action: "", resource: "r" }) }), {}],
    [optionsFixture(), { newId: () => "not an id" }],
    [optionsFixture(), { holder: "" }],
    [optionsFixture(), { sha256: () => "short" }],
  ];
  for (const [options, over] of cases) {
    const d = planned(s, options, 1, over);
    assert.ok(d.answer.ok);
    assert.deepEqual([d.state, d.answer.value.orders], [undefined, []]);
    assert.deepEqual(
      d.answer.value.refused.map((r) => r.item),
      ["T-1"],
    );
  }
});

test("a queued attempt whose launch is refused for another reason stays queued with its grant", () => {
  const options = granted();
  const approved = answer(go(kanbanBoard(["T-1"]), options, 1).state, options, 2);
  const d = planned(approved, options, 3, { holder: "" });
  assert.ok(d.answer.ok);
  assert.deepEqual([d.state, d.answer.value.refused.length], [undefined, 1]);
});

test("a text that cannot be made any more denies the queued attempt", () => {
  const options = granted();
  const approved = answer(go(kanbanBoard(["T-1"]), options, 1).state, options, 2);
  const broken = granted({ facts: () => (() => {}) as never });
  const { plan } = go(approved, broken, 3, { places: 0 });
  assert.deepEqual(codes(plan.denied[0]!.refusals), ["invalid-shape /current/brief/facts"]);
});

const throwing = (): never => {
  throw new Error("directory is down");
};
test("X65: a callback that throws leaves an approved attempt queued with its grant", () => {
  const options = granted();
  const approved = answer(go(kanbanBoard(["T-1"]), options, 1).state, options, 2);
  for (const name of ["facts", "startGrant"] as const) {
    const made = planned(approved, granted({ [name]: throwing }), 3, { places: 0 });
    assert.ok(made.answer.ok);
    const [{ item, refusals }] = made.answer.value.refused as [{ item: string; refusals: never[] }];
    assert.deepEqual([item, codes(refusals), made.state], ["T-1", ["engine-refused "], undefined]);
    // and it starts when the callback works again
    assert.equal(go(approved, options, 4).plan.orders.length, 1, name);
  }
});

test("X65: a callback that throws is about its item only, whichever it is", () => {
  const board = kanbanBoard(["T-1", "T-2", "T-3"]);
  const bad = (id: string) => (id === "T-2" ? throwing() : undefined);
  const callbacks: Record<string, Partial<IntegratedOptions>> = {
    actorFor: { actorFor: (i) => bad(i.id) ?? "agent-7" },
    modelFor: { modelFor: (i) => bad(i.id) ?? "model-x" },
    startGrant: { startGrant: (b) => bad(b.item.id) },
    kindsFor: { kindsFor: (i) => bad(i.id) },
    facts: { facts: (_s, i) => bad(i.id) ?? {} },
  };
  for (const [name, over] of Object.entries(callbacks)) {
    const { plan, state } = go(board, optionsFixture(over), 1, { places: 3, capacity: 3 });
    assert.deepEqual(
      plan.orders.map((o) => o.envelope.identity.itemId),
      ["T-1", "T-3"],
      name,
    );
    assert.deepEqual(
      plan.refused.map((r) => [r.item, codes(r.refusals), r.refusals[0]!.message]),
      [["T-2", ["engine-refused "], "directory is down"]],
      name,
    );
    assert.equal(state.items["T-2"]!.status, "todo", name);
  }
});

test("what throws and is no callback goes to the caller as it is", () => {
  const newId = (kind: string) => {
    if (kind === "attempt") throw new Error("no id");
    return `${kind}-1`;
  };
  assert.throws(() => go(kanbanBoard(["T-1"]), optionsFixture(), 1, { newId }), /no id/);
});

test("X66: an actor may have no name of a person, of the engine or of a role", () => {
  const board = kanbanBoard(["T-1", "T-2"]);
  for (const name of ["human", "system", "worker", "service-request-manager"]) {
    const actorFor = (i: { id: string }) => (i.id === "T-1" ? name : "agent-7");
    const { plan } = go(board, optionsFixture({ actorFor }), 1, { places: 2 });
    assert.deepEqual(codes(plan.refused[0]!.refusals), ["actor-conflict /actor"], name);
    assert.deepEqual(
      plan.orders.map((o) => o.envelope.identity.itemId),
      ["T-2"],
    );
  }
});

test("the answers of persons are settled before anything is planned", () => {
  // T-1 ended as unknown and its question is gone without an answer: it is asked again, not started
  const s = lost({ role: "gone", pending: "p-gone" });
  const { state, plan } = go(s, optionsFixture({ actorFor: () => "agent-8" }), 4, { places: 2 });
  assert.deepEqual(
    plan.orders.map((o) => o.envelope.identity.itemId),
    ["T-2"],
  );
  assert.equal(state.items["T-1"]!.status, "awaiting_human");
});

test("an item in progress that the runtime did not start is left alone", () => {
  const s = moveItem(kanbanBoard(["T-1"]), "T-1", { status: "in_progress" }, "exwf", at(1));
  assert.equal(
    planned(appendEvent(s, "probe", "exwf", {}, at(1)), optionsFixture(), 2).state,
    undefined,
  );
});
