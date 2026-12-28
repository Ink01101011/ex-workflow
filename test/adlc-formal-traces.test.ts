// ADLC (ex-workflow #66): each broken model of docs/adlc/formal gives a counterexample, and here its steps
// are played on the real code with the fake host. Up to one step the code is where the model is, after
// every step; at that one the broken model goes on, and the code does not. No Java is needed: the steps are
// fixtures that `scripts/check-formal.mjs --broken all --record` writes.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
// @ts-expect-error: a script without types
import { BROKEN } from "../docs/adlc/formal/broken.mjs";
// @ts-expect-error: a script without types
import { stepsOf } from "../docs/adlc/formal/traces.mjs";
import { readEvidenceBook } from "../src/common/adlc/evidence-book.ts";
import { sampleReport } from "../src/common/adlc/fixtures.ts";
import { addItem, editItem } from "../src/core/items/record.ts";
import { init } from "../src/core/methodology.ts";
import type { Role, WorkflowState } from "../src/core/types.ts";
import { answerPending } from "../src/integration/answer.ts";
import { recordArtifact } from "../src/integration/artifact.ts";
import { cancelAttempt, revokeGrant } from "../src/integration/cancel.ts";
import { dispatchReady } from "../src/integration/dispatch.ts";
import { authorizeEffect, requestEffect } from "../src/integration/effect.ts";
import { fakeHost, memoryStore } from "../src/integration/fake-host.ts";
import { at, D, optionsFixture } from "../src/integration/fixtures.ts";
import { ingestReceipt } from "../src/integration/ingest.ts";
import { takeOver } from "../src/integration/lease.ts";
import { askCancel, observeAttempt } from "../src/integration/observe.ts";
import type { HostPorts, Receipt, StartOrder } from "../src/integration/ports.ts";
import {
  readRecord,
  writeRecord,
  type Answer,
  type Attempt,
  type Hold,
  type Refusal,
} from "../src/integration/record.ts";
import { recoverIntegrated } from "../src/integration/recover.ts";
import { updateState } from "../src/integration/update.ts";
import { authorizationsOf } from "../src/interface/authorization-current.ts";
import { EVIDENCE_KEY } from "../src/interface/evidence-state.ts";
import { readExt } from "../src/interface/ext.ts";
import { scrum } from "../src/methodologies/scrum/index.ts";

type State = WorkflowState<string>;
type ItemView = {
  status: string;
  stage: string;
  /** how many commits or artifacts were recorded for it */
  subject: number;
};
type AttemptView = {
  state: string;
  outcome: string;
  start: string;
  effect: string;
  receipt: boolean;
  charges: number;
  begun: number;
  effects: number;
  acked: boolean;
};
interface View {
  items: Record<string, ItemView>;
  attempts: AttemptView[];
}
interface Given {
  r: string;
  i: string;
  a: number;
  who: string;
  grant: "start" | "effect";
  word: string;
  end: string;
  trusted: boolean;
}
type Step = { action: string; with: Given; after: View };
interface Product {
  step: string;
  spec: string;
  says: string[];
  leaves: { items?: Record<string, Partial<ItemView>>; attempts?: Partial<AttemptView>[] };
}
interface Trace {
  off: string;
  /** the step that the code does not take, from 1 */
  at: number;
  product: Product;
  steps: Step[];
}

const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures/adlc/formal");

// ---- the job of the model: work, then a review by another role, then a gate for a person

const PO = "product-owner";
const START = { action: "run.start", resource: "repo:o/r" };
const PUSH = { action: "git.push", resource: "git:o/r#main" };
const ACTION = { start: START.action, effect: PUSH.action };
const [C1, C2] = ["1".repeat(40), "2".repeat(40)] as const;
const ARTIFACT = `sha256:${"d".repeat(64)}`;
const EVIDENCE = {
  gates: ["release"],
  checks: [{ kind: "test-run", harness: [D] }],
  review: { kind: "review" },
};
const QA: Role = {
  id: "qa",
  name: "qa",
  modelTier: "small",
  capabilities: ["review"],
  canApprove: [],
  inputs: [],
  outputs: [],
  do_not: [],
};

function sprint(ids: string[]): State {
  const m = scrum();
  const config = {
    sprintBudget: { tokens: 100_000 },
    productGoal: "v1",
    definitionOfDone: [{ kind: "evidence" as const, evidenceKind: "test-output" }],
    fallbackTokensPerWeight: 700,
  };
  let s = init({ methodology: m, config, now: at(0) }).state;
  for (const id of ids) s = addItem(s, { id, title: id, weight: 1, acceptance: ["A"] }, PO, at(0));
  const plan = { by: "scrum-master", now: at(0), goal: "g", items: ids };
  const state = m.ceremonies["plan"]!(s, plan).state as State;
  const onFail = { action: "block" as const };
  const gate = { id: "release", requires: ["human" as const], evidence: [], onFail };
  return {
    ...state,
    stages: state.stages.map((x) => (x.id === "review" ? { ...x, gate } : x)),
    roles: { ...state.roles, qa: QA },
  };
}

function receiptOf(order: StartOrder, now: string, trusted: boolean): Receipt {
  const { identity, revisions, issuedAt } = order.envelope;
  const { handoff: _h, ...base } = sampleReport();
  const [{ verifier: _v, ...sample }] = base.evidence as [(typeof base.evidence)[number]];
  const kinds = identity.role === "qa" ? ["test-run", "test-output", "review"] : ["test-output"];
  const evidence = kinds.map((kind) => ({
    ...sample,
    kind,
    ref: `ci/${identity.attemptId}/${kind}`,
    attemptId: identity.attemptId,
    commit: C1,
    artifactDigest: ARTIFACT,
    harnessDigest: D,
    at: now,
    ...(trusted ? {} : { verifier: { actor: "agent-9", role: "qa", hostId: "host-unknown" } }),
  }));
  const report = {
    ...base,
    identity,
    inputDigest: revisions.inputDigest,
    startedAt: issuedAt,
    endedAt: now,
    observedAt: now,
    evidence,
    usage: { ...base.usage, tokensIn: 300, tokensOut: 200, durationMs: 1000 },
    handoff: {
      item: identity.itemId,
      role: identity.role,
      produced: [{ kind: "test-output", ref: "ci/1" }],
      notes: "finished",
      do_not: [],
      open_questions: [],
    },
  };
  return { report, artifact: { hostId: "host-1", commit: C1, artifactDigest: ARTIFACT } };
}

// ---- the player: one function of the product, or act of the host, for each action of the model

const holderOf = (r: string) => `runner-${r}`;
const tick = () => new Promise((done) => setImmediate(done));

function player({ off, steps }: Trace) {
  // an item that no step names stays where it is
  const ids = [...new Set(steps.flatMap((x) => x.with.i ?? []))];
  // without the rule `seal` the host of the model does not seal
  const h = fakeHost({ now: at(1), facts: { seals: off !== "seal" } });
  const store = memoryStore(sprint(ids));
  let mayForget = false;
  const ports: HostPorts = {
    ...h,
    store,
    receipts: {
      ...h.receipts,
      // the model acknowledges in a step of its own: until then the message is lost
      acknowledge: async (ref, digest) => {
        if (!mayForget) throw new Error("the acknowledgement was lost");
        return h.receipts.acknowledge(ref, digest);
      },
    },
  };
  let actor = "";
  const human = { issuer: "human" as const, use: "once" as const, maxTtlMs: 3_600_000 };
  const options = optionsFixture({
    methodologyAt: () => scrum(),
    evidence: EVIDENCE,
    policy: { actions: { [START.action]: human, [PUSH.action]: human } },
    startGrant: ({ role }) => (role.id === "qa" ? undefined : START),
    actorFor: () => actor,
    kindsFor: (_item, r) => (r.id === "qa" ? EVIDENCE.checks.map((c) => c.kind) : undefined),
    unreachableMs: 10_000,
  });
  /** what each runner remembers, by attempt */
  const holds = new Map<string, Hold>();

  const load = async () => (await store.load()).state;
  const listOf = (s: State): Attempt[] => {
    const record = readRecord(s);
    assert.ok(record.ok, "the record is invalid");
    return Object.values(record.value?.attempts ?? {});
  };
  const attempt = async (a: number) => {
    const found = listOf(await load())[a - 1];
    assert.ok(found, `there is no attempt ${a}`);
    return found;
  };
  const grantOf = (s: State, { ref }: Attempt, grant: "start" | "effect") => {
    const book = authorizationsOf(s);
    assert.ok(book.ok);
    return book.value
      .filter((g) => g.attempt.attemptId === ref.attemptId && g.action === ACTION[grant])
      .at(-1);
  };
  let shown = (hold: Hold) => hold;
  const holdOf = (r: string, a: number) => {
    const hold = holds.get(`${r} ${a}`);
    assert.ok(hold, `${r} never held attempt ${a}`);
    return shown(hold);
  };
  const remember = async (r: string, a: number) => {
    const { ref, lease } = await attempt(a);
    if (lease?.holder !== holderOf(r)) return;
    const { holder, token } = lease;
    holds.set(`${r} ${a}`, { attemptId: ref.attemptId, holder, token });
  };
  const change = (make: (s: State) => State) =>
    updateState(store, (s) => ({ state: make(s), answer: { ok: true, value: undefined } }));
  const say = (pendingId: string, by: string, word = "approve", expiresAt?: string) =>
    answerPending(ports, options, {
      pendingId,
      decision: word === "approve" ? "approve" : "reject",
      by,
      note: "",
      ...(expiresAt ? { expiresAt } : {}),
    });
  const questionOn = async (i: string) => (await load()).pending.find((p) => p.item === i)!.id;

  /** One plan; its orders stay on their way. `room` for new attempts. */
  async function plan(r: string, room: number) {
    const open = listOf(await load()).filter((x) => !x.outcome).length;
    h.holdStart();
    let answer: Answer<unknown> | undefined;
    void dispatchReady(ports, { ...options, maxParallel: open + room }, holderOf(r)).then(
      (x) => void (answer = x),
    );
    const sent = () => h.calls.filter((c) => c.method === "start").length;
    const before = sent();
    // it does not return while a start is on its way
    for (let n = 0; n < 50 && !answer && sent() === before; n++) await tick();
    return answer ?? { ok: true as const, value: undefined };
  }
  const permit = async (a: number) => {
    const s = await load();
    const { ref, actor: who, inputDigest, profileRevision, lease } = await attempt(a);
    const request = { ...PUSH, actor: who, attempt: ref, inputDigest, profileRevision };
    const { grantId } = grantOf(s, await attempt(a), "effect")!;
    const use = { grantId, request, effectKey: "push-1", fence: lease!.token };
    return authorizeEffect(ports, options, use);
  };
  const ingest = async (a: number, hold?: Hold) =>
    ingestReceipt(ports, options, hold, (await attempt(a)).ref);

  const actions: Record<string, (given: Given) => Promise<Answer<unknown> | void>> = {
    async Dispatch({ r, a, who }) {
      actor = `agent-${who}`;
      const answer = await plan(r, 1);
      if (listOf(await load()).length >= a) await remember(r, a);
      return answer;
    },
    async Launch({ r, a }) {
      const answer = await plan(r, 0);
      await remember(r, a);
      return answer;
    },
    // sent, and on its way: in the fake host the order arrives and starts its run in one act
    async Send() {},
    async HostStart() {
      h.releaseStart();
      await tick();
    },
    async HostEnd({ a, end, trusted }) {
      assert.equal(end, "completed", "only runs that complete are played");
      const { ref } = await attempt(a);
      h.finish(ref.attemptId, (order) => receiptOf(order, h.clock.now(), trusted));
    },
    async Decide({ a, grant, word }) {
      const { pendingId } = grantOf(await load(), await attempt(a), grant)!;
      const until = new Date(Date.parse(h.clock.now()) + 900_000).toISOString();
      return say(pendingId, "human", word === "issued" ? "approve" : "reject", until);
    },
    async Revoke({ a, grant }) {
      const { grantId } = grantOf(await load(), await attempt(a), grant)!;
      return revokeGrant(ports, options, grantId, { by: "human", reason: "taken back" });
    },
    async Cancel({ a }) {
      const { ref } = await attempt(a);
      return cancelAttempt(ports, options, ref.attemptId, { by: "human", reason: "stop" });
    },
    async TakeOver({ r, a }) {
      h.clock.advance(151_000);
      const answer = await updateState(store, (s) => {
        const record = readRecord(s);
        if (!record.ok) return { answer: record };
        const times = { leaseMs: 120_000, skewMs: 30_000 };
        const own = { attemptMs: 3_600_000 };
        const taken = takeOver(record.value!, holderOf(r), h.clock.now(), times, own);
        return { state: writeRecord(s, taken.record), answer: { ok: true, value: taken.holds } };
      });
      await remember(r, a);
      return answer;
    },
    async Seal({ r, a }) {
      const { answer } = await askCancel(ports, await attempt(a), holdOf(r, a).token, "not known");
      assert.equal(answer.kind, "never-started");
    },
    async EndUnstarted({ r, a }) {
      // whether it never started is decided from what the host says
      return observeAttempt(ports, options, holdOf(r, a));
    },
    async EndUnknown({ r, a }) {
      for (const wait of [10_000, 0]) {
        h.failNext("status", "before");
        const answer = await observeAttempt(ports, options, holdOf(r, a));
        if (answer.ok && answer.value === "let-go") return answer;
        assert.deepEqual(answer, { ok: true, value: wait ? "waiting" : "ended" });
        h.clock.advance(wait);
      }
    },
    SealLate: async () => recoverIntegrated(ports, options, holderOf("r1")),
    Commit: async ({ r, a }) => ingest(a, holdOf(r, a)),
    BookLate: async ({ a }) => ingest(a),
    // a runner that holds nothing reads the receipt: it may only forget what is in the state
    async Acknowledge({ a }) {
      mayForget = true;
      return ingest(a);
    },
    async AskEffect({ a }) {
      const { ref } = await attempt(a);
      return requestEffect(ports, options, { attemptId: ref.attemptId, ...PUSH, by: "host" });
    },
    PermitEffect: async ({ a }) => permit(a),
    // the host acts once on a permit: to act again it has to ask again, with the same key
    async DoEffect({ a }) {
      const { ref } = await attempt(a);
      if (h.effects.length) {
        const again = await permit(a);
        if (!again.ok) return again;
      }
      h.effect(ref.attemptId, h.effects.length ? "push-again" : "push-1");
    },
    AnswerRetry: async ({ i, word }) => say(await questionOn(i), "human", word),
    AnswerOfNobody: async ({ i }) => say(await questionOn(i), "developer"),
    ApproveGate: async ({ i }) => say(await questionOn(i), "human"),
    EditSpec: ({ i }) => change((s) => editItem(s, i, { acceptance: ["B"] }, PO, h.clock.now())),
    NewSubject: ({ i }) =>
      recordArtifact(ports, options, {
        item: i,
        commit: C2,
        artifactDigest: ARTIFACT,
        stage: "delivered",
        hostId: "host-1",
        by: { actor: "agent-x", role: "developer" },
      }),
  };

  /** The state of the code in the words of the mapping. */
  async function view(): Promise<View> {
    const s = await load();
    const list = listOf(s);
    const record = readRecord(s);
    const lines = record.ok ? (record.value?.ledger.lines ?? {}) : {};
    const charged = Object.values(lines).reduce((n, l) => n + l.charged, 0);
    const paid = s.accounting.map((x) => x.tokensIn + x.tokensOut).filter((n) => n > 0);
    assert.equal(
      paid.reduce((n, x) => n + x, 0),
      charged,
      "the ledger and the lines differ",
    );
    const book = readEvidenceBook(readExt(s, EVIDENCE_KEY), s.events);
    assert.ok(book.ok, "the evidence book is invalid");
    const isWorkedOn = (id: string) => list.some((x) => x.ref.itemId === id && !x.outcome);
    const items = ids.map((id) => {
      const { status, stage } = s.items[id]!;
      // the question about a run that this gate refused (C3 D18) is one about the run in the model
      const ofRun = (p: { id: string }) => list.some((x) => x.pending === p.id);
      const asked = s.pending.some((p) => p.item === id && p.gate === "release" && !ofRun(p));
      const said = status === "review" ? (isWorkedOn(id) ? "in_progress" : "todo") : status;
      const subject = book.value.items[id]?.subjects.length ?? 0;
      const place = stage !== "review" ? "work" : asked ? "gate" : "review";
      return [id, { status: said, stage: place, subject }];
    });
    const attempts = list.map((x): AttemptView => {
      const { ref, state, outcome = "none" } = x;
      const line = Object.values(lines).find((l) => l.key.endsWith(`/${ref.attemptId}`));
      const ofThis = (c: { attemptId?: string }) => c.attemptId === ref.attemptId;
      return {
        state: outcome === "none" ? state : "ended",
        outcome,
        start: grantOf(s, x, "start")?.status ?? "none",
        effect: grantOf(s, x, "effect")?.status ?? "none",
        receipt: (x.receipt ?? x.late) !== undefined,
        charges: line?.charged ? 1 : 0,
        begun: h.starts.filter((o) => ofThis(o.envelope.identity)).length,
        effects: h.effects.filter(ofThis).length,
        acked: h.calls.some((c) => c.method === "acknowledge" && ofThis(c)),
      };
    });
    assert.equal(
      paid.length,
      attempts.reduce((n, x) => n + x.charges, 0),
      "charged twice",
    );
    return { items: Object.fromEntries(items), attempts };
  }

  /** What the step says: the refusals of its answer or in the log, and why an attempt ended. */
  async function said(answer: Answer<unknown> | void, from: State): Promise<string[]> {
    const s = await load();
    if (answer && !answer.ok)
      return answer.refusals.map((x) => `${x.code} ${x.path}: ${x.message}`);
    // the runner does not hold the attempt any more, and leaves it alone
    if (answer?.value === "let-go") return ["let-go"];
    // a plan goes on with the other items, and names what it did not send out
    const { refused = [] } = (answer?.value ?? {}) as { refused?: { refusals: Refusal[] }[] };
    const left = refused.flatMap((x) => x.refusals.map((y) => `${y.code} ${y.path}: ${y.message}`));
    const old = listOf(from);
    const why = listOf(s).flatMap((x, k) => (x.why && x.why !== old[k]?.why ? [x.why] : []));
    const denied = s.events
      .slice(from.events.length)
      .filter((e) => e.type === "authorization.denied")
      .flatMap((e) => (e.payload as { codes: string[] }).codes);
    return [...left, ...denied, ...why];
  }
  return {
    view,
    holdOf,
    /** From now on each hold is shown as `change` makes it. */
    show(change: (hold: Hold) => Hold) {
      shown = change;
    },
    async step({ action, with: given }: Step) {
      const play = actions[action];
      assert.ok(play, `the action ${action} is not played`);
      h.clock.advance(1000);
      const from = await load();
      return said(await play(given), from);
    },
  };
}

/** A grant that is closed with its attempt is `superseded` in the model, and `revoked` by "system" here. */
const closed = (v: View, ids = Object.keys(v.items)): View => ({
  items: Object.fromEntries(ids.map((id) => [id, v.items[id]!])),
  attempts: v.attempts.map((x) => {
    const word = (g: string) => (g === "superseded" || g === "revoked" ? "closed" : g);
    return { ...x, start: word(x.start), effect: word(x.effect) };
  }),
});

/** `before` with what the step may leave behind; everything else has to be as it was. */
const leaving = (before: View, { items = {}, attempts = [] }: Product["leaves"]) => ({
  items: Object.fromEntries(
    Object.entries(before.items).map(([id, x]) => [id, { ...x, ...items[id] }]),
  ),
  attempts: before.attempts.map((x, k) => ({ ...x, ...attempts[k] })),
});

function traceOf(name: string): Trace {
  const fixture = JSON.parse(readFileSync(path.join(FIXTURES, `${name}.json`), "utf8"));
  const { off, product } = BROKEN[name];
  return { off, product, at: fixture.at, steps: stepsOf(fixture) };
}

/** Plays the steps that the code takes, and compares after each. Answers the state before the last one. */
async function playUpTo({ at: last, steps }: Trace, p: ReturnType<typeof player>): Promise<View> {
  let before = await p.view();
  for (const [k, step] of steps.slice(0, last - 1).entries()) {
    const label = `step ${k + 1}, ${step.action}`;
    const says = await p.step(step);
    before = closed(await p.view());
    assert.deepEqual(before, closed(step.after, Object.keys(before.items)), label);
    const mayEnd = ["Cancel", "EndUnknown", "EndUnstarted"].includes(step.action);
    assert.ok(mayEnd || !says.length, `${label}: ${says.join("; ")}`);
  }
  return before;
}

/** Plays the step that only the broken model takes. */
async function playTheLast(trace: Trace, p: ReturnType<typeof player>, before: View) {
  const { product, steps } = trace;
  const last = steps[trace.at - 1]!;
  const says = await p.step(last);
  const now = closed(await p.view());
  assert.deepEqual(now, closed(leaving(before, product.leaves)), product.spec);
  assert.equal(says.length, product.says.length, says.join("; "));
  for (const [k, part] of product.says.entries())
    assert.ok(says[k]!.includes(part), `"${says[k]}" does not say "${part}"`);
  const model = closed(last.after, Object.keys(now.items));
  assert.notDeepEqual(now, model, "the broken model does the same");
}

for (const name of Object.keys(BROKEN))
  test(`${name}: the code goes with the model, and stops where the broken one goes on`, async () => {
    const trace = traceOf(name);
    const p = player(trace);
    await playTheLast(trace, p, await playUpTo(trace, p));
  });

// In the model a hold is its token alone, for no token is given twice. The code compares the name too, so
// the trace of `fence` is played with a hold of which one half is right.
for (const [half, change] of [
  ["token", (old: Hold, present: Hold) => ({ ...present, token: old.token })],
  ["holder", (old: Hold, present: Hold) => ({ ...present, holder: old.holder })],
] as const)
  test(`fence: an old ${half} alone is enough to be refused`, async () => {
    const trace = traceOf("fence");
    const p = player(trace);
    const before = await playUpTo(trace, p);
    const present = p.holdOf("r2", 1);
    p.show((old) => change(old, present));
    await playTheLast(trace, p, before);
  });
