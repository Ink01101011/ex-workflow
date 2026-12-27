// ADLC (ex-workflow #66): each broken model of docs/adlc/formal gives a counterexample, and here its steps
// are played on the real code with the fake host. Up to one step the code is where the model is, after
// every step; at that one the broken model goes on, and the code does not. No Java is needed: the steps are
// fixtures that `scripts/check-formal.mjs --broken all --record` writes.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
// @ts-expect-error: a script without types
import { BROKEN, configOf, fixtureOf, textOf } from "../docs/adlc/formal/broken.mjs";
// @ts-expect-error: a script without types
import { checkBroken } from "../scripts/check-formal.mjs";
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
} from "../src/integration/record.ts";
import { recoverIntegrated } from "../src/integration/recover.ts";
import { endUnstarted } from "../src/integration/unstarted.ts";
import { updateState } from "../src/integration/update.ts";
import { authorizationsOf } from "../src/interface/authorization-current.ts";
import { scrum } from "../src/methodologies/scrum/index.ts";

type State = WorkflowState<string>;
type ItemView = { status: string; stage: string };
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
interface Fixture {
  name: string;
  off: string;
  models: Record<string, string>;
  product: {
    at: number;
    spec: string;
    says: string[];
    leaves: { items?: Record<string, Partial<ItemView>>; attempts?: Partial<AttemptView>[] };
  };
  steps: { action: string; with: Given; after: View }[];
}

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const FORMAL = path.join(ROOT, "docs/adlc/formal");
const FIXTURES = path.join(ROOT, "test/fixtures/adlc/formal");
const read = (...file: string[]) => readFileSync(path.join(...file), "utf8");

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

function player({ off, steps }: Fixture) {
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
  const holdOf = (r: string, a: number) => {
    const hold = holds.get(`${r} ${a}`);
    assert.ok(hold, `${r} never held attempt ${a}`);
    return hold;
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
      const hold = holdOf(r, a);
      // whether it never started is decided from what the host says
      if (off === "seal") return observeAttempt(ports, options, hold);
      const end = { outcome: "never-started" as const, why: "never started", ask: false };
      return updateState(store, (s) => endUnstarted(s, hold.attemptId, hold, end, h.clock.now()));
    },
    async EndUnknown({ r, a }) {
      for (const wait of [10_000, 0]) {
        h.failNext("status", "before");
        const answer = await observeAttempt(ports, options, holdOf(r, a));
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
    const isWorkedOn = (id: string) => list.some((x) => x.ref.itemId === id && !x.outcome);
    const items = ids.map((id) => {
      const { status, stage } = s.items[id]!;
      const asked = s.pending.some((p) => p.item === id && p.gate === "release");
      const said = status === "review" ? (isWorkedOn(id) ? "in_progress" : "todo") : status;
      return [id, { status: said, stage: stage !== "review" ? "work" : asked ? "gate" : "review" }];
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
    const old = listOf(from);
    const why = listOf(s).flatMap((x, k) => (x.why && x.why !== old[k]?.why ? [x.why] : []));
    const denied = s.events
      .slice(from.events.length)
      .filter((e) => e.type === "authorization.denied")
      .flatMap((e) => (e.payload as { codes: string[] }).codes);
    return [...denied, ...why];
  }
  return {
    view,
    async step({ action, with: given }: Fixture["steps"][number]) {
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
const leaving = (before: View, { items = {}, attempts = [] }: Fixture["product"]["leaves"]) => ({
  items: Object.fromEntries(
    Object.entries(before.items).map(([id, x]) => [id, { ...x, ...items[id] }]),
  ),
  attempts: before.attempts.map((x, k) => ({ ...x, ...attempts[k] })),
});

const NAMES = Object.keys(BROKEN);
const fixtureAt = (name: string) => JSON.parse(read(FIXTURES, `${name}.json`)) as Fixture;

for (const name of NAMES)
  test(`${name}: the code goes with the model, and stops where the broken one goes on`, async () => {
    const fixture = fixtureAt(name);
    const { steps, product } = fixture;
    const p = player(fixture);
    let before = await p.view();
    for (const [k, step] of steps.slice(0, product.at - 1).entries()) {
      const label = `step ${k + 1}, ${step.action}`;
      const says = await p.step(step);
      before = closed(await p.view());
      assert.deepEqual(before, closed(step.after, Object.keys(before.items)), label);
      const mayEnd = ["Cancel", "EndUnknown"].includes(step.action);
      assert.ok(mayEnd || !says.length, `${label}: ${says.join("; ")}`);
    }
    const last = steps[product.at - 1]!;
    const says = await p.step(last);
    const now = closed(await p.view());
    assert.deepEqual(now, leaving(before, product.leaves), product.spec);
    assert.equal(says.length, product.says.length, says.join("; "));
    for (const [k, part] of product.says.entries())
      assert.ok(says[k]!.includes(part), `"${says[k]}" does not say "${part}"`);
    assert.notDeepEqual(
      now,
      closed(last.after, Object.keys(now.items)),
      "the broken model does the same",
    );
  });

// ---- the files

const sha = (text: string) => createHash("sha256").update(text).digest("hex");

test("the fixtures and counterexamples are those of the models that are there", () => {
  const files = (dir: string) => readdirSync(dir).map((f) => path.parse(f).name);
  assert.deepEqual(files(FIXTURES).sort(), [...NAMES].sort());
  assert.deepEqual(files(path.join(FORMAL, "counterexamples")).sort(), [...NAMES].sort());
  const cfg = read(FORMAL, "Lifecycle.cfg");
  for (const name of NAMES) {
    const { step, ...expected } = BROKEN[name].product;
    const fixture = fixtureAt(name);
    const { models, off, product, steps } = fixture;
    const hint = `run scripts/check-formal.mjs --broken ${name} --record`;
    for (const [file, hash] of Object.entries(models))
      assert.equal(hash, sha(read(FORMAL, file)), hint);
    assert.deepEqual(Object.keys(models), ["Lifecycle.tla", "Broken.tla", "Lifecycle.cfg"]);
    const { at: n, ...rest } = product;
    assert.deepEqual([off, rest, steps[n - 1]!.action], [BROKEN[name].off, expected, step], hint);
    assert.equal(read(FIXTURES, `${name}.json`), `${textOf(fixture)}\n`, hint);
    const text = read(FORMAL, "counterexamples", `${name}.txt`);
    assert.ok(text.includes(configOf(BROKEN[name], cfg).trim()), hint);
    assert.ok(text.includes(`${BROKEN[name].breaks} is violated`), hint);
  }
});

test("each rule of the model has a broken model", () => {
  const { rules } = JSON.parse(read(FORMAL, "mapping.json"));
  assert.deepEqual(new Set(NAMES.map((n) => BROKEN[n].off)), new Set(Object.keys(rules)));
});

test("a configuration without Off, and a trace without the step of the code, are refused", () => {
  assert.throws(() => configOf(BROKEN["fence"], "CONSTANTS"));
  const { counterexample } = TRACE;
  assert.throws(() => fixtureOf("trusted", {}, { counterexample }), /trusted has no step Commit/);
});

// ---- the runner of the broken models, with a program that stands for Java

const VERSION = "2026.01.01.000001";
interface Checked {
  ok: boolean;
  results: { name: string; ok: boolean; status: string; steps?: string[] }[];
}
/** `says`: what the tool prints for a configuration, and its exit code; it writes the given trace. */
async function check(says: string, code: number, more: object = {}): Promise<Checked> {
  const dir = mkdtempSync(path.join(os.tmpdir(), "adlc-broken-"));
  try {
    const [jar, fake] = [path.join(dir, "fake.jar"), path.join(dir, "fake.mjs")];
    writeFileSync(jar, "a jar");
    writeFileSync(
      fake,
      `import { readFileSync, writeFileSync } from "node:fs";
       const after = (name, n = 1) => process.argv[process.argv.indexOf(name) + n];
       const off = readFileSync(after("-config"), "utf8").match(/Off = \\{"(.*)"\\}/)[1];
       if (after("-workers") !== "1" || process.argv.at(-1) !== "Broken.tla") throw new Error("args");
       writeFileSync(after("-dumpTrace", 2), ${JSON.stringify(JSON.stringify(TRACE))});
       process.stdout.write("TLC2 Version ${VERSION}\\n" + ${JSON.stringify(says)}.replace("OFF", off));
       process.exitCode = ${code};`,
    );
    const tool = { name: "fake", release: "v0", version: VERSION, sha256: sha("a jar") };
    const java = [process.execPath, fake];
    return await checkBroken({ jar, java, tool, drift: () => [], names: ["fence"], ...more });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
const state = {
  item: { i1: { status: "todo", stage: "work" } },
  att: [{ state: "none" }],
  host: [{ begun: 0 }],
};
const TRACE = {
  counterexample: {
    action: [[[1, state], { name: "EndUnstarted", context: { r: "r1", a: 1 } }, [2, state]]],
  },
};
const violated = (what: string) =>
  `Error: ${what} is violated.\nState 1: <Initial predicate>\nState 2: <EndUnstarted(r1,1) line 1, col 1>\n"CounterExample written: x.json"\n9 states generated, 5 distinct states found, 1 states left on queue.\n`;
const HOLDS =
  "Model checking completed. No error has been found.\n9 states generated, 5 distinct states found, 0 states left on queue.\nThe depth of the complete state graph search is 3.\n";

test("--broken: ok only when each model is violated by the property of its rule", async () => {
  const good = await check(violated("Invariant NothingAgainstARule"), 12);
  assert.equal(good.ok, true);
  assert.deepEqual(good.results[0]!.steps, ["EndUnstarted(r1,1)"]);
  for (const [says, code, status] of [
    [violated("Invariant OneStart"), 12, "violated"],
    [HOLDS, 0, "holds-within-bounds"],
    ["", 1, "tool-failure"],
  ] as const) {
    const bad = await check(says, code);
    assert.deepEqual([bad.ok, bad.results[0]!.status], [false, status]);
  }
  // one that is not violated is enough, and none at all is no answer
  const both = await check(violated("Invariant NothingAgainstARule"), 12, {
    names: ["fence", "seal"],
  });
  assert.deepEqual([both.ok, both.results.map((r) => r.ok)], [false, [true, false]]);
  assert.equal((await check("", 0, { names: [] })).ok, false);
});

test("--record: writes the counterexample with its command, and the fixture; not of a bad run", async () => {
  const record = mkdtempSync(path.join(os.tmpdir(), "adlc-record-"));
  try {
    const dirs = ["docs/adlc/formal/counterexamples", "test/fixtures/adlc/formal"];
    for (const dir of dirs) mkdirSync(path.join(record, dir), { recursive: true });
    await check(violated("Invariant OneStart"), 12, { record });
    assert.deepEqual(
      dirs.map((d) => readdirSync(path.join(record, d))),
      [[], []],
    );
    await check(violated("Invariant NothingAgainstARule"), 12, { record });
    const text = read(record, dirs[0]!, "fence.txt");
    assert.match(text, /^\$ node scripts\/check-formal\.mjs --broken fence\n/);
    assert.match(text, /Off = \{"fence"\}[^]*Error: Invariant[^]*EndUnstarted/);
    assert.doesNotMatch(text, /states generated|written/);
    const fixture = JSON.parse(read(record, dirs[1]!, "fence.json")) as Fixture;
    assert.deepEqual([fixture.name, fixture.product.at, fixture.steps.length], ["fence", 1, 1]);
  } finally {
    rmSync(record, { recursive: true, force: true });
  }
});

test("the command: exit 1 when not every model is violated; --broken and --record have their place", () => {
  const run = (...args: string[]) => {
    const script = path.join(ROOT, "scripts/check-formal.mjs");
    const env = { ...process.env, EXWF_TLA_JAR: "" };
    const done = spawnSync(process.execPath, [script, ...args], { encoding: "utf8", env });
    return [done.status, JSON.parse(done.stdout)] as const;
  };
  const [status, { ok, results }] = run("--broken", "all");
  assert.deepEqual([status, ok, results.length], [1, false, NAMES.length]);
  assert.match(results[0].reason, /no jar/);
  assert.match(run("--broken", "luck")[1].reason, /--broken is "all" or one of start-grant/);
  for (const args of [["--record"], ["--broken", "all", "--config", "x.cfg"]])
    assert.match(run(...args)[1].reason, /--record goes with --broken/);
});
