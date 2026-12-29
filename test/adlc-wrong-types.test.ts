// ADLC E5 (ex-workflow #67, docs/adlc/specs/E5-spec.md, NE8): a list of one text is the same key as the
// text in JavaScript. So every text that an entry function takes is given as a list, a number and an
// object with `toString`. The answer is a refusal, or exactly what the text itself gives.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import {
  COMMIT,
  sampleAttempt,
  sampleDispatch,
  sampleReport,
} from "../src/common/adlc/fixtures.ts";
import type { Digest } from "../src/common/adlc/types.ts";
import { candidateText, readCandidate, versionText } from "../src/common/profiles/candidate.ts";
import { WorkflowError } from "../src/core/errors.ts";
import { addItem } from "../src/core/items/record.ts";
import { init } from "../src/core/methodology.ts";
import type { Methodology, WorkflowState } from "../src/core/types.ts";
import { fakeHost, memoryStore } from "../src/integration/fake-host.ts";
import { at, optionsFixture } from "../src/integration/fixtures.ts";
import * as runtime from "../src/integration/index.ts";
import { planLaunch } from "../src/integration/launch.ts";
import { nodeDigest } from "../src/integration/node-ports.ts";
import type { HostPorts, StateStorePort } from "../src/integration/ports.ts";
import { readRecord } from "../src/integration/record.ts";
import { authorizationsOf } from "../src/interface/authorization-current.ts";
import * as evidence from "../src/interface/evidence-state.ts";
import { promotionBook } from "../src/interface/profile-candidate.ts";
import {
  baselineInput,
  candidateOf,
  nextOf,
  PromotionRun,
} from "../src/interface/profile-promotion.fixtures.ts";
import { bindingOf, HARNESS, HOSTS, must, NOW, site } from "../src/interface/profiles.fixtures.ts";
import { drive } from "../src/methodologies/drive/index.ts";
import { kanban as plainKanban } from "../src/methodologies/kanban/index.ts";
import * as entry from "../src/profiles/index.ts";
import { methodologyFactory } from "../src/registry.ts";

type State = WorkflowState<any>;
type Loose = Record<string, any>;
const { flowOf, example } = site(methodologyFactory, drive, readFileSync);
const sha = (text: string): Digest => `sha256:${createHash("sha256").update(text).digest("hex")}`;
const kanban = flowOf("kanban");
const BUG = example("bug-fix");
const LINE = { kind: "constraint" as const, text: "Say what broke." };
const ROW = "constraint:Say what broke.";
const V2 = candidateOf(nextOf(BUG, [LINE]));
const binding = bindingOf(kanban);

/** Every book of a state reads, and the state is plain data. */
function reads(state: State): string[] {
  const out: string[] = [];
  const book = (name: string, read: { ok: boolean }) => {
    if (!read.ok) out.push(`${name}: ${JSON.stringify(read)}`);
  };
  book("promotion", promotionBook(state));
  book("evidence", evidence.trustedEvidence(state, state.items["T-1"]!, state.items["T-1"]!.stage));
  book("plans", entry.planOf(state, "T-1"));
  book("grants", authorizationsOf(state));
  book("record", readRecord(state));
  try {
    assert.deepEqual(JSON.parse(JSON.stringify(state)), state);
  } catch {
    out.push("not plain data");
  }
  return out;
}

/** The value at a path such as `attempt.itemId` or `rows.0`. */
const at1 = (input: unknown, path: string): unknown =>
  path.split(".").reduce((v, key) => (v as Loose)[key], input);
/** A copy of the input with another value there; objects with functions stay as they are. */
function put(input: unknown, path: string, value: unknown): unknown {
  const [key, ...rest] = path.split(".") as [string, ...string[]];
  const copy: Loose = Array.isArray(input) ? [...input] : { ...(input as Loose) };
  copy[key] = rest.length ? put(copy[key], rest.join("."), value) : value;
  return copy;
}
const wrong = (good: unknown): [string, unknown][] => [
  ["a list of one", [good]],
  typeof good === "number" ? ["a text", String(good)] : ["a number", 7],
  ["an object", { toString: () => String(good), valueOf: () => good }],
];

interface Row {
  name: string;
  /** All arguments by name, so that a path names each text. */
  input: Loose;
  call: (input: any) => unknown;
  paths: string[];
  /** Takes the options of the operator and throws `invalid-input` for bad ones. */
  throws?: true;
  /** Writes nothing, or not under this text: it only may not throw, and the state still reads. */
  reader?: true;
}

/** The state in an answer, when it has one. */
function stateIn(answer: unknown): State | undefined {
  const value = (answer as { value?: Loose } | undefined)?.value;
  return (value?.events ? value : value?.state) as State | undefined;
}
/** What got through: undefined when it was refused, or is what the good input gives. */
function verdict(row: Row, answer: unknown, good: unknown): string | undefined {
  if (row.reader || (answer as { ok?: boolean } | undefined)?.ok === false) return undefined;
  const state = stateIn(answer);
  const broken = state ? reads(state) : [];
  if (broken.length) return `accepted, and then ${broken.join("; ")}`;
  return state && isDeepStrictEqual(state, stateIn(good)) ? undefined : "accepted";
}

const states = () => {
  const empty = new PromotionRun(kanban, sha);
  const based = new PromotionRun(kanban, sha).baseline();
  const passed = new PromotionRun(kanban, sha).baseline().toPass(V2);
  const approved = Object.assign(Object.create(PromotionRun.prototype), passed) as PromotionRun;
  approved.approve();
  const active = must(
    entry.activateCandidate(approved.s, { item: "T-1", binding }, approved.site, NOW),
  ).state;
  return { empty, based, passed, approved, active, site: passed.site };
};
const S = states();
const act = must(promotionBook(S.active)).acts.at(-1)!;
const back = {
  id: "bug-fix",
  from: "bug-fix@2",
  since: act.seq,
  to: "bug-fix@1",
  by: "kk",
  reason: "it was wrong",
  rows: [ROW],
  withdraw: false,
};
const left = must(entry.rollBack(S.active, back as never, [], NOW)).state;

/** An open item with a subject and one run that is out. */
const working = () => {
  const r = new PromotionRun(kanban, sha).baseline().candidate(V2).toGate().candidateSubject();
  return r.sent(r.worker, "b-1", ["held-out"]);
};
function execution(r: PromotionRun) {
  const d = sampleDispatch() as unknown as Loose;
  const a = sampleAttempt() as unknown as Loose;
  const report = sampleReport() as unknown as Loose;
  for (const x of [d.identity, report.identity])
    Object.assign(x, r.worker, { attemptId: "b-1", itemId: "T-1" });
  Object.assign(a.ref, { attemptId: "b-1", itemId: "T-1" });
  d.brief.item.id = "T-1";
  d.reservation.key = "run-1/d-1/b-1";
  d.revisions.workflowRevision = `seq:${r.s.events.at(-1)!.seq}`;
  const [e] = report.evidence;
  const own = { kind: "held-out", attemptId: "b-1", artifactDigest: sha(r.text) };
  Object.assign(e, own, { harnessDigest: HARNESS });
  delete e.verifier;
  return { report, ctx: { dispatch: d, attempt: a, trustedHosts: HOSTS } };
}
const OUT = working();
const LOOSER = new PromotionRun(kanban, sha)
  .baseline()
  .toPass(candidateOf({ ...nextOf(BUG), practices: BUG.practices.slice(0, -1) }));
const looser = must(
  entry.dryRun(LOOSER.s, { item: "T-1", digest: sha(LOOSER.text) }, [], LOOSER.site),
).loosened;

const ROWS: Row[] = [
  {
    name: "recordBaseline",
    input: baselineInput(binding, sha) as never,
    call: (x) => entry.recordBaseline(S.empty.s, x, NOW),
    paths: ["by", "reason", "texts.bug-fix@1.text", "texts.bug-fix@1.digest"],
  },
  {
    name: "recordCandidate",
    input: { item: "T-1", candidate: V2, by: "kk" },
    call: (x) => entry.recordCandidate(S.based.s, x, NOW),
    paths: [
      "item",
      "by",
      "candidate.author",
      "candidate.origin.kind",
      "candidate.origin.ref",
      "candidate.profile.id",
      "candidate.profile.version",
      "candidate.profile.title",
      "candidate.profile.applies.classes.0",
    ],
  },
  {
    name: "approveCandidate",
    input: LOOSER.word({ rows: looser }) as never,
    call: (x) => entry.approveCandidate(LOOSER.s, x, LOOSER.site, NOW),
    paths: [
      "item",
      "by",
      "reason",
      "given.text",
      "given.digest",
      ...(looser.length ? ["rows.0"] : []),
    ],
  },
  {
    name: "revokeApproval",
    input: {
      item: "T-1",
      approval: must(promotionBook(S.approved.s)).approvals["T-1"]![0]!.seq,
      by: "ann",
      reason: "one case was missed",
    },
    call: (x) => entry.revokeApproval(S.approved.s, x, NOW),
    paths: ["item", "approval", "by", "reason"],
  },
  {
    name: "activateCandidate",
    input: { item: "T-1", binding },
    call: (x) => entry.activateCandidate(S.approved.s, x, S.site, NOW),
    paths: ["item", "binding.active.0", "binding.profiles.0.id", "binding.trustedHosts.0"],
  },
  {
    name: "rollBack",
    input: back,
    call: (x) => entry.rollBack(S.active, x, [], NOW),
    paths: ["id", "from", "since", "to", "by", "reason", "rows.0"],
  },
  ...(["withdrawVersion", "removeVersion"] as const).map((name) => ({
    name,
    input: { ref: "bug-fix@2", by: "kk", reason: "a hole" },
    call: (x: any) => entry[name](left, x, [], NOW),
    paths: ["ref", "by", "reason"],
  })),
  {
    name: "bindingFor",
    input: binding as never,
    call: (x) => entry.bindingFor(S.active, x),
    paths: [
      "gates.0.id",
      "gates.0.stage",
      "start.0",
      "reviewers.0",
      "trustedHosts.0",
      "harness.test-run.0",
    ],
  },
  {
    name: "dryRun of an item",
    input: { item: "T-1", digest: sha(S.passed.text) },
    call: (x) => entry.dryRun(S.passed.s, x, [], S.site),
    reader: true,
    paths: ["item"],
  },
  {
    name: "dryRun of a rollback",
    input: { id: "bug-fix", to: "bug-fix@1" },
    call: (x) => entry.dryRun(S.active, x, [], S.site),
    paths: ["id", "to"],
  },
  {
    name: "candidateView",
    input: { item: "T-1" },
    call: (x) => entry.candidateView(S.passed.s, x.item, S.site),
    paths: ["item"],
  },
  {
    name: "planOf",
    input: { item: "T-1" },
    call: (x) => {
      const plan = entry.planOf(planned, x.item);
      return plan.ok && plan.value === undefined ? { ok: false } : plan;
    },
    reader: true,
    paths: ["item"],
  },
  {
    name: "recordPlan",
    input: {
      item: "T-1",
      by: "human",
      operator: { by: "human", reason: "it touches the payment", atLeast: "high" },
    },
    call: (x) => entry.recordPlan(S.based.s, x, binding, NOW),
    paths: ["item", "by", "operator.by", "operator.reason", "operator.atLeast"],
  },
  {
    name: "resolvePlan",
    input: { item: S.based.item, offered: [example("feature")] },
    call: (x) => entry.resolvePlan(x),
    paths: ["item.id", "item.tags.0", "offered.0.id"],
  },
  {
    name: "readCandidate",
    input: V2 as never,
    call: (x) => readCandidate(x),
    paths: ["author", "origin.ref", "profile.id"],
  },
  {
    name: "candidateText",
    input: { candidate: V2, base: { ref: "bug-fix@1", digest: sha("x"), since: 1 } },
    call: (x) => candidateText(x),
    reader: true,
    paths: ["candidate.author", "candidate.profile.id"],
  },
  {
    name: "versionText",
    input: { profile: BUG, checks: {}, instructions: [] },
    call: (x) => versionText(x),
    reader: true,
    paths: ["profile.id"],
  },
  {
    name: "readProfile",
    input: BUG as never,
    call: (x) => entry.readProfile(x),
    paths: ["id", "version", "title", "applies.classes.0"],
  },
  {
    name: "recordDispatch",
    input: {
      attempt: { runId: "run-1", dispatchId: "d-1", itemId: "T-1", attemptId: "n-1" },
      worker: { role: "auditor", actor: "agent-audit" },
      kinds: ["held-out"],
    },
    call: (x) => evidence.recordDispatch(OUT.s, x, NOW),
    paths: [
      "attempt.runId",
      "attempt.dispatchId",
      "attempt.itemId",
      "attempt.attemptId",
      "worker.role",
      "worker.actor",
      "kinds.0",
    ],
  },
  {
    name: "recordSubject",
    input: {
      subject: {
        item: "T-1",
        commit: "2".repeat(40),
        artifactDigest: sha("other"),
        stage: "delivered",
        hostId: HOSTS[0],
        by: { role: "dev", actor: "agent-dev" },
      },
      hosts: HOSTS,
    },
    call: (x) => evidence.recordSubject(OUT.s, x.subject, x.hosts, NOW),
    paths: [
      ...["item", "commit", "artifactDigest", "stage", "hostId", "by.role", "by.actor"].map(
        (p) => `subject.${p}`,
      ),
      "hosts.0",
    ],
  },
  {
    name: "acceptExecution",
    input: execution(OUT),
    call: (x) => evidence.acceptExecution(OUT.s, x.report, x.ctx, NOW),
    paths: [
      ...["runId", "dispatchId", "itemId", "attemptId", "role", "actor"].flatMap((p) => [
        `report.identity.${p}`,
        `ctx.dispatch.identity.${p}`,
      ]),
      ...["runId", "dispatchId", "itemId", "attemptId"].map((p) => `ctx.attempt.ref.${p}`),
      ...["kind", "ref", "attemptId", "artifactDigest", "harnessDigest", "commit", "result"].map(
        (p) => `report.evidence.0.${p}`,
      ),
      "report.reportedBy.hostId",
      "report.state",
      "report.result",
      "ctx.trustedHosts.0",
    ],
  },
  {
    name: "trustedEvidence",
    input: { id: "T-1", stage: OUT.item.stage, kind: "candidate-review" },
    call: (x) => evidence.trustedEvidence(OUT.s, { ...OUT.item, id: x.id }, x.stage, x.kind),
    reader: true,
    paths: ["id", "stage", "kind"],
  },
  {
    name: "profilePasses",
    input: binding as never,
    call: (x: any) => entry.profilePasses(S.passed.s, x),
    paths: ["gates.0.id", "gates.0.stage", "trustedHosts.0"],
    throws: true,
  },
  {
    name: "tightenPolicy",
    input: { profiles: [example("release")] },
    call: (x) => entry.tightenPolicy({ actions: {} }, x.profiles),
    paths: [
      "profiles.0.id",
      "profiles.0.version",
      ...["kind", "action", "issuer", "use", "maxTtlMs"].map(
        (key) =>
          `profiles.0.practices.${example("release").practices.findIndex((p) => p.kind === "action")}.${key}`,
      ),
    ],
    throws: true,
  },
  ...(["profileGuard", "withProfiles"] as const).map((name) => ({
    name,
    input: binding as never,
    call: (x: any) =>
      name === "profileGuard" ? entry.profileGuard(x) : entry.withProfiles(kanban.plain(), x),
    paths: [
      "gates.0.id",
      "gates.0.stage",
      "start.0",
      "active.0",
      "reviewers.0",
      "trustedHosts.0",
      "harness.test-run.0",
    ],
    throws: true as const,
  })),
  ...(["promotionOptions", "withPromotion"] as const).map((name) => ({
    name,
    input: S.site as never,
    call: (x: any) =>
      name === "promotionOptions"
        ? entry.promotionOptions(x)
        : entry.withPromotion(kanban.plain(), x),
    paths: ["gates.0.id", "gates.0.stage", "harness.heldOut.0", "trustedHosts.0"],
    throws: true as const,
  })),
];
const planned = must(entry.recordPlan(S.based.s, { item: "T-1", by: "human" }, binding, NOW)).state;

for (const row of ROWS)
  test(`${row.name}: a text of another type is refused`, () => {
    const good = row.call(row.input) as { ok?: boolean };
    assert.notEqual(good?.ok, false, `the good input is refused: ${JSON.stringify(good)}`);
    const got: string[] = [];
    for (const path of row.paths)
      for (const [what, value] of wrong(at1(row.input, path))) {
        const x = put(row.input, path, value);
        let why: string | undefined;
        try {
          why = verdict(row, row.call(x), good);
        } catch (e) {
          const said = e instanceof WorkflowError && e.code === "invalid-input";
          if (!row.throws || !said) why = `threw ${String(e)}`;
        }
        if (why !== undefined) got.push(`${path} as ${what}: ${why}`);
      }
    assert.deepEqual(got, []);
  });

// ---- the runtime: what a refused call left in the store reads

const PUSH = { action: "git.push", resource: "git:o/r#main" };
const options = optionsFixture({
  policy: { actions: { "git.push": { issuer: "human", use: "once", maxTtlMs: 3_600_000 } } },
});
const { sha256 } = nodeDigest();
const portsOn = (store: StateStorePort): HostPorts => ({ ...fakeHost({ now: at(5) }), store });
const value = <T>(r: { ok: true; value: T } | { ok: false }): T => {
  if (!r.ok) throw new Error(JSON.stringify(r));
  return r.value;
};

/** T-1 with its first attempt: running, or queued when the options ask for a start grant. */
async function launchState(given: typeof options): Promise<State> {
  const m = plainKanban() as unknown as Methodology<unknown, string>;
  const by = "service-request-manager";
  let s = init({ methodology: m, config: {}, now: at(0) }).state;
  s = addItem(s, { id: "T-1", title: "one", acceptance: ["A"] }, by, at(0));
  s = m.ceremonies["replenishment"]!(s, { by, now: at(0), items: ["T-1"] }).state;
  let n = 0;
  return planLaunch(s, {
    options: given,
    facts: await fakeHost().facts(),
    holder: "h-1",
    places: 1,
    capacity: 1,
    now: at(1),
    newId: (kind) => `${kind}-${++n}`,
    sha256,
  }).state!;
}
/** The running attempt asks for an effect grant, and the same with the grant issued. */
async function launched() {
  const running = await launchState(options);
  const [attempt] = Object.values(value(readRecord(running))!.attempts);
  const { ref, actor, inputDigest, profileRevision, lease } = attempt!;
  const store = memoryStore(running);
  const ask = { attemptId: ref.attemptId, ...PUSH, by: "host" };
  const { grantId, pending } = value(await runtime.requestEffect(portsOn(store), options, ask));
  const asked = (await store.load()).state;
  const word = {
    pendingId: pending,
    decision: "approve" as const,
    by: "human",
    actor: "kk",
    note: "ok",
    expiresAt: at(900),
  };
  value(await runtime.answerPending(portsOn(store), options, word));
  const issued = (await store.load()).state;
  const request = { ...PUSH, actor, attempt: ref, inputDigest, profileRevision };
  const effect = { grantId, request, effectKey: "push-1", fence: lease!.token };
  return { running, asked, issued, ask, word, effect, attemptId: ref.attemptId, grantId };
}
const L = await launched();

/** A candidate whose gate waits for a person, and the options of its job. */
const own = { ...S.site, trustedHosts: ["host-1", "fake-host"] };
const WAITING = new PromotionRun(kanban, sha, { site: own })
  .baseline()
  .candidate(V2)
  .toGate()
  .candidateSubject()
  .assess("low")
  .proven()
  .finish();
const { trustedHosts, ...settings } = entry.promotionOptions(own);
const promoting = optionsFixture({
  methodologyAt: () => entry.withPromotion(kanban.plain(), own),
  trustedHosts,
  evidence: settings,
  actorFor: () => "agent-second",
});

type RuntimeRow = Omit<Row, "call" | "throws"> & {
  from: State;
  call: (ports: HostPorts, input: any) => Promise<unknown>;
};
const RUNTIME: RuntimeRow[] = [
  {
    name: "requestEffect",
    from: L.running,
    input: L.ask,
    call: (p, x) => runtime.requestEffect(p, options, x),
    paths: ["attemptId", "action", "resource", "by"],
  },
  {
    name: "answerPending",
    from: L.asked,
    input: L.word,
    call: (p, x) => runtime.answerPending(p, options, x),
    paths: ["pendingId", "decision", "by", "actor", "note", "expiresAt"],
  },
  {
    name: "authorizeEffect",
    from: L.issued,
    input: L.effect,
    call: (p, x) => runtime.authorizeEffect(p, options, x),
    paths: [
      "grantId",
      "effectKey",
      "fence",
      "request.action",
      "request.resource",
      "request.actor",
      "request.inputDigest",
      "request.profileRevision",
      ...["runId", "dispatchId", "itemId", "attemptId"].map((p) => `request.attempt.${p}`),
    ],
  },
  {
    name: "cancelAttempt",
    from: L.running,
    input: { id: L.attemptId, ask: { by: "kk", reason: "stop" } },
    call: (p, x) => runtime.cancelAttempt(p, options, x.id, x.ask),
    paths: ["id", "ask.by", "ask.reason"],
  },
  {
    name: "revokeGrant",
    from: L.issued,
    input: { id: L.grantId, ask: { by: "kk", reason: "stop" } },
    call: (p, x) => runtime.revokeGrant(p, options, x.id, x.ask),
    paths: ["id", "ask.by", "ask.reason"],
  },
  {
    name: "recordArtifact",
    from: L.running,
    input: {
      item: "T-1",
      commit: COMMIT,
      artifactDigest: sha("x"),
      stage: "delivered",
      hostId: "host-1",
      by: { role: "worker", actor: "agent-7" },
    },
    call: (p, x) => runtime.recordArtifact(p, options, x),
    paths: ["item", "commit", "artifactDigest", "stage", "hostId", "by.role", "by.actor"],
  },
  {
    name: "recoverIntegrated",
    from: L.running,
    input: { holder: "h-2" },
    call: (p, x) => {
      (p as unknown as { clock: { advance(ms: number): void } }).clock.advance(3_600_000);
      return runtime.recoverIntegrated(p, options, x.holder);
    },
    paths: ["holder"],
  },
  {
    name: "verifyAgain",
    from: WAITING.s,
    input: { item: "T-1", role: "auditor", by: "human" },
    call: (p, x) => runtime.verifyAgain(p, promoting, x),
    paths: ["item", "role", "by"],
  },
];
for (const row of RUNTIME)
  test(`${row.name}: a text of another type is refused, and the store still reads`, async () => {
    const kept = memoryStore(row.from);
    const good = (await row.call(portsOn(kept), row.input)) as { ok: boolean };
    assert.ok(good.ok, JSON.stringify(good));
    const got: string[] = [];
    for (const path of row.paths)
      for (const [what, bad] of wrong(at1(row.input, path))) {
        const store = memoryStore(row.from);
        const say = (why: string) => got.push(`${path} as ${what}: ${why}`);
        try {
          const answer = (await row.call(portsOn(store), put(row.input, path, bad))) as Loose;
          const same = async () =>
            isDeepStrictEqual((await store.load()).state, (await kept.load()).state);
          if (answer.ok && !row.reader && !(await same())) say("accepted");
        } catch (e) {
          say(`threw ${String(e)}`);
        }
        const broken = reads((await store.load()).state);
        if (broken.length) say(broken.join("; "));
      }
    assert.deepEqual(got, []);
  });

// ---- every call that takes an id, in every state in which it takes another path

const START = { action: "agent.start", resource: "agent:x" };
const starting = optionsFixture({
  policy: { actions: { "agent.start": { issuer: "human", use: "once", maxTtlMs: 3_600_000 } } },
  startGrant: () => START,
});
const after = async (from: State, call: (ports: HostPorts) => Promise<unknown>) => {
  const store = memoryStore(from);
  const answer = (await call(portsOn(store))) as { ok: boolean };
  assert.ok(answer.ok, JSON.stringify(answer));
  return (await store.load()).state;
};
const stop = { by: "kk", reason: "stop" };
const queued = await launchState(starting);
const [first] = Object.values(value(readRecord(queued))!.attempts);
const yes = { decision: "approve" as const, by: "human", note: "ok" };
const start = { ...yes, pendingId: queued.pending[0]!.id, actor: "kk", expiresAt: at(900) };
const cancelled = await after(L.issued, (p) => {
  const { attemptId } = L;
  return runtime.cancelAttempt(p, options, attemptId, stop);
});
const asking = await after(queued, (p) =>
  runtime.cancelAttempt(p, starting, first!.ref.attemptId, stop),
);
const STATES: Record<string, { from: State; options: any }> = {
  "the start waits for its grant": { from: queued, options: starting },
  "the start is approved": {
    from: await after(queued, (p) => runtime.answerPending(p, starting, start)),
    options: starting,
  },
  "the run works": { from: L.running, options },
  "the run waits for an effect grant": { from: L.asked, options },
  "the run has its effect grant": { from: L.issued, options },
  "the run is asked to stop": { from: cancelled, options },
  "the run has ended, and a person is asked": { from: asking, options: starting },
  "the run has ended, and the person has answered": {
    from: await after(asking, (p) =>
      runtime.answerPending(p, starting, { ...yes, pendingId: asking.pending[0]!.id }),
    ),
    options: starting,
  },
  "the item waits at its gate": { from: WAITING.s, options: promoting },
};
/** Each call with a good input for the state, and the path of the refusal for each id. */
function callsOn({ from, options: o }: { from: State; options: any }) {
  const [attempt] = Object.values(value(readRecord(from))?.attempts ?? {});
  const ref = attempt?.ref ?? L.effect.request.attempt;
  const grantId = value(authorizationsOf(from)).at(-1)?.grantId ?? "g-1";
  const pendingId = from.pending[0]?.id ?? "p1";
  const word = { ...yes, pendingId, ...(from === WAITING.s ? {} : { actor: "kk" }) };
  const effect = { ...L.effect, grantId, request: { ...L.effect.request, attempt: ref } };
  const made = { commit: COMMIT, artifactDigest: sha("x"), stage: "delivered", hostId: "host-1" };
  const by = { role: "worker", actor: "agent-7" };
  const list: [string, (p: HostPorts, x: any) => Promise<unknown>, Loose, Loose][] = [
    [
      "cancelAttempt",
      (p, x) => runtime.cancelAttempt(p, o, x.id, stop),
      { id: ref.attemptId },
      { id: "/attemptId" },
    ],
    [
      "revokeGrant",
      (p, x) => runtime.revokeGrant(p, o, x.id, stop),
      { id: grantId },
      { id: "/grantId" },
    ],
    [
      "requestEffect",
      (p, x) => runtime.requestEffect(p, o, x),
      { attemptId: ref.attemptId, ...PUSH, by: "host" },
      { attemptId: "/attemptId" },
    ],
    [
      "authorizeEffect",
      (p, x) => runtime.authorizeEffect(p, o, x),
      effect,
      { grantId: "/grantId", "request.attempt.attemptId": "/request/attempt/attemptId" },
    ],
    ...(["approve", "reject"] as const).map((decision): (typeof list)[number] => [
      `answerPending, ${decision}`,
      (p, x) => runtime.answerPending(p, o, x),
      { ...word, decision, ...(decision === "approve" ? { expiresAt: at(900) } : {}) },
      { pendingId: "/pendingId" },
    ]),
    [
      "verifyAgain",
      (p, x) => runtime.verifyAgain(p, o, x),
      { item: "T-1", role: "auditor", by: "human" },
      { item: "/item" },
    ],
    [
      "recordArtifact",
      (p, x) => runtime.recordArtifact(p, o, x),
      { item: "T-1", ...made, by },
      { item: "/item" },
    ],
    [
      "recoverIntegrated",
      (p, x) => {
        (p as unknown as { clock: { advance(ms: number): void } }).clock.advance(3_600_000);
        return runtime.recoverIntegrated(p, o, x.holder);
      },
      { holder: "h-2" },
      { holder: "/holder" },
    ],
  ];
  return list;
}
const WHOLE = new Set([
  "authorizeEffect",
  "answerPending, approve",
  "answerPending, reject",
  "recordArtifact",
]);
const taken: Record<string, Set<string>> = {};
for (const [when, on] of Object.entries(STATES))
  test(`X85: ${when}: an id of another type is refused at its path, and writes nothing`, async () => {
    const got: string[] = [];
    for (const [name, call, input, ids] of callsOn(on)) {
      const good = (await call(portsOn(memoryStore(on.from)), input)) as { ok: boolean };
      if (good.ok) (taken[name] ??= new Set()).add(when);
      for (const [path, expected] of Object.entries(ids))
        for (const [what, bad] of wrong(at1(input, path))) {
          const store = memoryStore(on.from);
          const say = (why: string) => got.push(`${name}, ${path} as ${what}: ${why}`);
          try {
            const answer = (await call(portsOn(store), put(input, path, bad))) as Loose;
            const at = answer.ok ? "accepted" : answer.refusals.map((x: Loose) => x.path).join();
            // in one input of plain data, an object that is none refuses the whole of it
            const whole = typeof bad === "object" && !Array.isArray(bad) && WHOLE.has(name);
            if (at !== (whole ? "/" : expected)) say(at);
          } catch (e) {
            say(`threw ${String(e)}`);
          }
          if (!isDeepStrictEqual((await store.load()).state, on.from)) say("wrote");
        }
    }
    assert.deepEqual(got, []);
  });

test("X85: each of these calls is taken in the states where it does something", () => {
  const count = Object.fromEntries(Object.entries(taken).map(([name, on]) => [name, on.size]));
  assert.deepEqual(count, {
    cancelAttempt: 8,
    revokeGrant: 7,
    requestEffect: 3,
    authorizeEffect: 1,
    "answerPending, approve": 4,
    "answerPending, reject": 4,
    verifyAgain: 1,
    recordArtifact: 9,
    recoverIntegrated: 9,
  });
});

test("NE8, NE27: the refusal names the field", () => {
  const paths = (x: { ok: boolean; rejections?: { path: string }[] }) =>
    x.ok ? [] : x.rejections!.map((r) => r.path);
  const row = (name: string) => ROWS.find((r) => r.name === name)!;
  for (const [name, path, expected] of [
    ["revokeApproval", "item", "/item"],
    ["recordBaseline", "texts.bug-fix@1.digest", "/texts"],
  ] as const) {
    const { input, call } = row(name);
    const answer = call(put(input, path, [at1(input, path)])) as { ok: boolean };
    assert.deepEqual(paths(answer), [expected], name);
  }
});

test("every function of the entries and of the evidence module is in the tables, or takes no text", () => {
  const none: Record<string, string> = {
    planView: "takes a plan that planOf has read",
    impactView: "takes the impact of dryRun",
    runIntegrated: "takes ports and options only",
    fileStore: "takes a folder",
    nodeClock: "takes nothing",
    nodeIds: "takes nothing",
    nodeDigest: "takes nothing",
  };
  const named = [...ROWS, ...RUNTIME].map((row) => row.name.split(" ")[0]!);
  for (const [name, value] of Object.entries({ ...entry, ...runtime, ...evidence }))
    if (typeof value === "function")
      assert.ok(named.includes(name) !== name in none, `${name}: give it a row`);
});
