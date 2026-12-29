/**
 * Synthetic, in-memory example of the challenge loop shared by generative tests (issue #31,
 * docs/research/generative-tests.md) and counterexample search (issue #33,
 * docs/research/counterexample-search.md). The same candidates meet two oracles: a reference, and
 * invariants without one. No model, agent, clock or network is used, every seed is fixed, and the
 * "coders" are the faulty programs in CANDIDATES. The loop, its limits and its records belong to the
 * host; ex-workflow only judges the evidence the host brings to the gate.
 * The numbers printed are of planted faults. They say nothing about how often real work is wrong.
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { addEvidence, addItem, complete, init, next } from "../src/index.ts";
import type { Brief, Handoff, Role, WorkflowState } from "../src/index.ts";
import { kanban, type KanbanConfig } from "../src/methodologies/kanban/index.ts";
import {
  acceptExecution,
  recordDispatch,
  recordPlan,
  recordSubject,
  withProfiles,
  type AttemptIdentity,
  type AttemptRef,
  type Checked,
  type Digest,
  type DispatchEnvelope,
  type ExecutionReport,
  type Practice,
  type Profile,
  type ProfileBinding,
} from "../src/profiles/index.ts";

const sha = (algorithm: "sha1" | "sha256", text: string) =>
  createHash(algorithm).update(text).digest("hex");
const digestOf = (data: unknown): Digest => `sha256:${sha("sha256", JSON.stringify(data))}`;
const commitOf = (name: string) => sha("sha1", name);
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

// ---- the domain: a quota with limit 3; a trace has 5 operations -----------------------------------
type Name = "reserve" | "commit" | "release";
type Op = readonly [Name, 1 | 2];
type Trace = readonly Op[];
interface Quota {
  held: number;
  used: number;
}
type Step = (s: Quota, op: Op) => { s: Quota; ok: boolean };
type Fault =
  | "over-release"
  | "stale-limit"
  | "shy-release"
  | "no-limit"
  | "commit-takes-used"
  | "dirty-refusal";

const LIMIT = 3;
const LENGTH = 5;
const OPS: Op[] = (["reserve", "commit", "release"] as const).flatMap((n): Op[] => [
  [n, 1],
  [n, 2],
]);
const POPULATION = OPS.length ** LENGTH;

/** Without a fault it is the reference. */
const quota =
  (...faults: Fault[]): Step =>
  ({ held, used }, [name, k]) => {
    const no = { s: { held: faults.includes("dirty-refusal") ? 0 : held, used }, ok: false };
    if (name === "reserve") {
      const taken = faults.includes("stale-limit") && used >= 2 ? used : used + held;
      const fits = faults.includes("no-limit") || taken + k <= LIMIT;
      return fits ? { s: { held: held + k, used }, ok: true } : no;
    }
    if (name === "commit") {
      const after = faults.includes("commit-takes-used") ? used - k : used + k;
      return k <= held ? { s: { held: held - k, used: after }, ok: true } : no;
    }
    if (faults.includes("shy-release") && k === 2 && held === 2) return no;
    return k <= held || faults.includes("over-release")
      ? { s: { held: held - k, used }, ok: true }
      : no;
  };
const reference = quota();

/** The coders, in the order they hand in. */
const CANDIDATES: Record<string, Step> = {
  c1: quota("over-release", "stale-limit"),
  c2: quota("stale-limit"),
  c3: quota("over-release"),
  c4: reference,
};

// ---- the oracles: written from the contract, never from a candidate -------------------------------
interface Seen {
  op: Op;
  before: Quota;
  after: Quota;
  ok: boolean;
  /** what the reference answers at the same step */
  want: { s: Quota; ok: boolean };
}
interface Rule {
  id: string;
  /** did this step put the rule to the test? */
  reached: (x: Seen) => boolean;
  broken: (x: Seen) => boolean;
  /** a known bad program that breaks the rule; the generator has to find it before it searches */
  planted: Step;
}
interface Oracle {
  /** the evidence kind of the `check` */
  kind: "generated-tests" | "counterexample-search";
  rules: Rule[];
}

const BY_REFERENCE: Oracle = {
  kind: "generated-tests",
  rules: [
    {
      id: "answers-as-the-reference",
      reached: () => true,
      broken: (x) => !same([x.after, x.ok], [x.want.s, x.want.ok]),
      planted: quota("over-release"),
    },
  ],
};
const BY_INVARIANT: Oracle = {
  kind: "counterexample-search",
  rules: [
    {
      id: "held-not-negative",
      reached: (x) => x.op[0] !== "reserve",
      broken: (x) => x.after.held < 0,
      planted: quota("over-release"),
    },
    {
      id: "used-not-negative",
      reached: (x) => x.op[0] === "commit",
      broken: (x) => x.after.used < 0,
      planted: quota("commit-takes-used"),
    },
    {
      id: "within-limit",
      reached: (x) => x.op[0] === "reserve",
      broken: (x) => x.after.held + x.after.used > LIMIT,
      planted: quota("no-limit"),
    },
    {
      id: "refused-changes-nothing",
      reached: (x) => !x.ok,
      broken: (x) => !x.ok && !same(x.before, x.after),
      planted: quota("dirty-refusal"),
    },
  ],
};

function steps(candidate: Step, trace: Trace): Seen[] {
  let s: Quota = { held: 0, used: 0 };
  let ref = s;
  return trace.map((op) => {
    const got = candidate(s, op);
    const want = reference(ref, op);
    const seen = { op, before: s, after: got.s, ok: got.ok, want };
    s = got.s;
    ref = want.s;
    return seen;
  });
}
/** The first broken rule and the step that broke it. */
function judge(candidate: Step, trace: Trace, rules: readonly Rule[]) {
  for (const [at, seen] of steps(candidate, trace).entries()) {
    const rule = rules.find((r) => r.broken(seen));
    if (rule) return { rule, at };
  }
  return undefined;
}
/** The shortest part of the trace that still breaks the same rule at the same, last, operation. */
function shorten(candidate: Step, trace: Trace, rule: Rule): Trace {
  const at = judge(candidate, trace, [rule])!.at;
  // a trace is short: every choice of the earlier operations can be tried
  let best = trace.slice(0, at + 1);
  for (let mask = 0; mask < 2 ** at; mask++) {
    const part = [...trace.slice(0, at).filter((_, i) => mask & (1 << i)), trace[at]!];
    if (part.length < best.length && judge(candidate, part, [rule])?.at === part.length - 1)
      best = part;
  }
  return best;
}
const show = (trace: Trace) => trace.map(([n, k]) => `${n} ${k}`).join(", ");

// ---- the generator: seeded; it proposes inputs, never expected answers ----------------------------
const random = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const traceOf = (n: number, ops: readonly Op[] = OPS): Trace =>
  Array.from({ length: LENGTH }, (_, i) => ops[Math.floor(n / ops.length ** i) % ops.length]!);
/** Up to `n` traces that are not in `seen`. A generator that repeats itself gives fewer. */
function draw(seed: number, n: number, ops: readonly Op[], seen: Set<number>): Trace[] {
  const r = random(seed);
  const out: Trace[] = [];
  for (let tries = 0; out.length < n && tries < 20 * n; tries++) {
    const at = Math.floor(r() * ops.length ** LENGTH);
    if (seen.has(at)) continue;
    seen.add(at);
    out.push(traceOf(at, ops));
  }
  return out;
}

// ---- the audit: a uniform sample of the whole population, drawn after the commit ------------------
/** Chance that `n` draws without replacement miss every one of `bad` traces. */
function missed(bad: number, n: number, population = POPULATION): number {
  let p = 1;
  for (let i = 0; i < n; i++) p *= Math.max(0, population - bad - i) / (population - i);
  return p;
}
/** Clean cases that bound a failure rate above `rate` at this risk. */
function auditSize(rate: number, risk: number, population = POPULATION): number {
  let n = 1;
  while (missed(Math.floor(rate * population) + 1, n, population) > risk) n++;
  return n;
}
// the two figures the reports take from the paper (sections 4.5 and 6.3)
assert.equal(auditSize(0.05, 0.05, 500), 54);
assert.equal(auditSize(0.05, 0.05 / 4, 2000), 83);

// ---- the host loop --------------------------------------------------------------------------------
/** Fixed before the first candidate, and part of the harness. */
const LIMITS = { batch: 40, dry: 3, batches: 12, candidates: 4, rate: 0.05, risk: 0.05 };
const AUDIT = auditSize(LIMITS.rate, LIMITS.risk / LIMITS.candidates);
assert.equal(AUDIT, 85);

interface Setting {
  seed: number;
  /** what the generator can propose */
  ops: readonly Op[];
  limits: typeof LIMITS;
}
const MAIN: Setting = { seed: 7, ops: OPS, limits: LIMITS };

type Searched =
  | { end: "found"; rule: Rule; trace: Trace }
  | { end: "dry" }
  | { end: "stopped"; why: string };

/** Batches until every rule is dry, one is broken or a limit is reached. */
function search(
  candidate: Step,
  rules: readonly Rule[],
  { seed, ops, limits }: Setting,
  spent: { batches: number },
): Searched {
  const dry = new Map(rules.map((r) => [r.id, 0]));
  const seen = new Set<number>();
  const open = () => rules.filter((r) => dry.get(r.id)! < limits.dry).map((r) => r.id);
  while (open().length) {
    if (spent.batches >= limits.batches)
      return { end: "stopped", why: `batch limit; not dry: ${open().join(", ")}` };
    spent.batches++;
    const traces = draw(seed * 1000 + spent.batches, limits.batch, ops, seen);
    if (traces.length < limits.batch)
      return { end: "stopped", why: "the generator has too few new inputs" };
    for (const trace of traces) {
      const hit = judge(candidate, trace, rules);
      if (!hit) continue;
      // a find has to happen twice
      if (judge(candidate, trace, [hit.rule])?.at !== hit.at)
        return { end: "stopped", why: "a find that does not happen again" };
      return { end: "found", rule: hit.rule, trace: shorten(candidate, trace, hit.rule) };
    }
    for (const rule of rules)
      if (traces.some((t) => steps(candidate, t).some(rule.reached)))
        dry.set(rule.id, dry.get(rule.id)! + 1);
  }
  return { end: "dry" };
}

/** Rules whose planted break the generator does not find: the harness is blind to them. */
function blindTo(rules: readonly Rule[], { seed, ops, limits }: Setting): string[] {
  return rules
    .filter((rule) => {
      const seen = new Set<number>();
      return !Array.from({ length: limits.dry }, (_, b) =>
        draw(seed * 1000 + 900 + b, limits.batch, ops, seen),
      ).some((traces) => traces.some((t) => judge(rule.planted, t, [rule])));
    })
    .map((rule) => rule.id);
}

interface Kept {
  trace: Trace;
  rule: string;
  foundOn: string;
  /** which candidate, counted from 1 */
  at: number;
}
interface Verdict {
  state: "passed" | "returned" | "stopped" | "refused";
  stage: "admission" | "proving" | "regression" | "search" | "audit";
  why: string;
}

class Host {
  readonly oracle: Oracle;
  readonly setting: Setting;
  kept: Kept[] = [];
  /** A second copy, where the coder cannot write. */
  private readonly safe: string[] = [];
  private readonly red = new Set<string>();
  private candidates = 0;
  readonly spent = { batches: 0 };

  constructor(oracle: Oracle, setting: Setting = MAIN) {
    this.oracle = oracle;
    this.setting = setting;
  }

  judge(name: string, candidate: Step): Verdict {
    const commit = commitOf(name);
    const say = (state: Verdict["state"], stage: Verdict["stage"], why: string): Verdict => {
      if (state === "returned") this.red.add(commit);
      return { state, stage, why };
    };
    // a find ends the search on its commit for good: no second seed
    if (this.red.has(commit))
      return say("refused", "admission", "the commit is red; only a new one can answer");
    if (++this.candidates > this.setting.limits.candidates)
      return say("stopped", "admission", "candidate limit");
    try {
      const blind = blindTo(this.oracle.rules, this.setting);
      if (blind.length)
        return say("stopped", "proving", `planted break missed: ${blind.join(", ")}`);
      const lost = this.safe.filter((k) => !this.kept.some((x) => JSON.stringify(x) === k));
      if (lost.length)
        return say("stopped", "regression", `${lost.length} kept test is missing from the list`);
      const back = this.kept.find((k) => judge(candidate, k.trace, this.oracle.rules));
      if (back) {
        if (back.at === this.candidates - 1)
          return say("stopped", "regression", "the same find twice in a row: ask a person");
        return say("returned", "regression", `${back.rule}: ${show(back.trace)}`);
      }
      const found = search(candidate, this.oracle.rules, this.setting, this.spent);
      if (found.end === "stopped") return say("stopped", "search", found.why);
      if (found.end === "found") {
        const { rule, trace } = found;
        this.keep({ trace, rule: rule.id, foundOn: commit, at: this.candidates });
        return say("returned", "search", `${rule.id}: ${show(trace)}`);
      }
      // the seed of the sample is private; the coder is told only that it failed
      const sample = draw(this.setting.seed + 500_000 + this.candidates, AUDIT, OPS, new Set());
      return sample.some((t) => judge(candidate, t, this.oracle.rules))
        ? say("returned", "audit", "the audit failed")
        : say("passed", "audit", `${AUDIT} audit cases without a failure`);
    } catch {
      return say("stopped", "search", "the run broke");
    }
  }
  private keep(found: Kept): void {
    this.kept.push(found);
    this.safe.push(JSON.stringify(found));
  }
}

// ---- the policy: rows of a profile, and one binding -----------------------------------------------
const NOW = "2026-01-05T09:00:00.000Z";
const HOST = "example-host";
const ITEM = "QUOTA";
const REGRESSION = "regression-test";
const INDEPENDENCE = "test-generation";

/** The digest of what the loop is made of. Kept tests are its input, not a part of it. */
const harnessOf = (oracle: Oracle): Digest =>
  digestOf({ oracle: oracle.kind, rules: oracle.rules.map((r) => r.id), limits: LIMITS, OPS });

function bindingOf(oracle: Oracle): ProfileBinding {
  const rows: Practice[] = [
    { kind: "check", evidence: oracle.kind },
    { kind: "check", evidence: REGRESSION },
  ];
  // the third row of generative tests: somebody else made the tests (#31)
  if (oracle === BY_REFERENCE) rows.push({ kind: "review", evidence: INDEPENDENCE, from: "low" });
  const profile: Profile = {
    id: "challenge-loop",
    version: 1,
    title: "Every candidate meets inputs that its author has not seen",
    applies: { classes: ["feature"] },
    practices: rows,
  };
  return {
    profiles: [profile],
    active: ["challenge-loop@1"],
    start: ["dev"],
    gates: [{ id: "release", stage: "review" }],
    harness: { [oracle.kind]: [harnessOf(oracle)], [REGRESSION]: [harnessOf(oracle)] },
    reviewers: ["tester"],
    trustedHosts: [HOST],
  };
}

function must<T>(read: Checked<T>): T {
  if (!read.ok) throw new Error(read.rejections.map((r) => `${r.path} ${r.message}`).join("; "));
  return read.value;
}
const board: Pick<KanbanConfig, "columns"> = {
  columns: [
    { id: "options", name: "Options", policies: [{ kind: "acceptance-written" }] },
    {
      id: "ready",
      name: "Ready",
      commitmentPoint: true,
      policies: [{ kind: "dependencies-done" }],
    },
    { id: "dev", name: "Development", policies: [{ kind: "evidence", evidenceKind: "diff" }] },
    { id: "review", name: "Review", review: true, policies: [{ kind: "no-open-blockers" }] },
    { id: "done", name: "Done", deliveryPoint: true, policies: [] },
  ],
};
const extra = (id: string, capabilities: Role["capabilities"]): Role => ({
  id,
  name: id,
  modelTier: "small",
  capabilities,
  canApprove: [],
  inputs: [],
  outputs: [],
  do_not: [],
});
interface Worker {
  role: string;
  actor: string;
}
const TESTER: Worker = { role: "tester", actor: "agent-tester" };
type Result = "succeeded" | "failed" | "inconclusive";

/** One item in a wrapped Kanban flow. */
class Job {
  state: WorkflowState;
  readonly oracle: Oracle;
  private readonly binding: ProfileBinding;
  private brief: Brief | undefined;
  private attempts = 0;
  private candidate = "";
  author: Worker = { role: "", actor: "agent-coder" };

  constructor(oracle: Oracle) {
    this.oracle = oracle;
    this.binding = bindingOf(oracle);
    const plain = kanban();
    const roles = [
      ...plain.defaultRoles(plain.validateConfig(board)),
      extra("tester", ["verify"]),
      extra("assessor", ["verify"]),
    ];
    const manager = "service-request-manager";
    this.state = init({ methodology: this.methodology, config: board, roles, now: NOW }).state;
    const item = {
      id: ITEM,
      title: "A quota that holds, commits and releases",
      tags: ["class:feature"],
      weight: 1,
      acceptance: ["held and used stay within 3", "a refused operation changes nothing"],
    };
    this.state = addItem(this.state, item, manager, NOW);
    this.state = this.methodology.ceremonies["replenishment"]!(this.state, {
      by: manager,
      now: NOW,
      items: [ITEM],
    }).state;
    this.state = must(recordPlan(this.state, { item: ITEM, by: "human" }, this.binding, NOW)).state;
  }
  private get methodology() {
    return withProfiles(kanban(), this.binding);
  }
  get item() {
    return this.state.items[ITEM]!;
  }
  private start(): void {
    const planned = next(this.state, this.methodology, { now: NOW });
    this.state = planned.state;
    this.brief = planned.briefs.find((b) => b.item.id === ITEM);
    assert.ok(this.brief, "next() gives out the item");
  }
  private handOff(over: Partial<Handoff>): void {
    const role = this.item.role!;
    const usage = { tokensIn: 0, tokensOut: 0, durationMs: 0, startedAt: NOW, endedAt: NOW };
    const handoff = {
      item: ITEM,
      role,
      produced: [],
      notes: "synthetic",
      do_not: [],
      open_questions: [],
      ...over,
    };
    this.state = complete(
      this.state,
      this.methodology,
      handoff,
      { item: ITEM, role, model: "none", estimate: true, ...usage },
      NOW,
    ).state;
  }
  /** The coder hands in; the host records the commit, and the item waits at the gate. */
  deliver(name: string): void {
    this.candidate = name;
    this.start();
    this.author = { role: this.item.role!, actor: "agent-coder" };
    this.dispatch(this.author);
    this.handOff({ produced: [{ kind: "diff", ref: name }] });
    this.start();
    const by = { role: this.item.role!, actor: "agent-host" };
    const subject = { item: ITEM, ...this.artifact(), stage: "delivered" as const };
    this.state = must(recordSubject(this.state, { ...subject, hostId: HOST, by }, [HOST], NOW));
    const data = { level: "low", factors: [] };
    const risk = { kind: "risk-assessment", ref: "risk", by: "assessor", data };
    this.state = addEvidence(this.state, ITEM, risk, NOW);
  }
  /** Accepted evidence of one kind from a run of its own. A check carries the harness digest. */
  report(kind: string, result: Result, who: Worker = TESTER): void {
    const { ref, identity } = this.dispatch(who, [kind]);
    // the input of the run is the contract and the commit, nothing that the coder wrote
    const inputDigest = digestOf([this.item.acceptance, this.artifact().commit]);
    const contractVersion = 1;
    const dispatch: DispatchEnvelope = {
      contractVersion,
      kind: "dispatch",
      identity,
      revisions: {
        workflowRevision: `seq:${this.state.events.at(-1)!.seq}`,
        profileRevision: "example",
        inputDigest,
      },
      brief: this.brief!,
      reservation: {
        key: `${ref.runId}/${ref.dispatchId}/${ref.attemptId}`,
        tokens: 0,
        wallclockMs: 0,
      },
      grants: [],
      issuedAt: NOW,
    };
    const harness = kind === INDEPENDENCE ? {} : { harnessDigest: harnessOf(this.oracle) };
    const report: ExecutionReport = {
      contractVersion,
      kind: "execution-report",
      identity,
      inputDigest,
      reportedBy: { hostId: HOST },
      state: "completed",
      result,
      usage: {
        kind: "unknown",
        reason: "a synthetic run",
        provenance: { source: "host", hostId: HOST },
      },
      startedAt: NOW,
      endedAt: NOW,
      observedAt: NOW,
      evidence: [
        {
          kind,
          ref: `run/${ref.attemptId}`,
          by: HOST,
          at: NOW,
          attemptId: ref.attemptId,
          ...this.artifact(),
          ...harness,
          result,
          provenance: { source: "host", hostId: HOST },
        },
      ],
    };
    const attempt = { ref, state: "running" as const, at: NOW };
    const context = { dispatch, attempt, trustedHosts: [HOST] };
    this.state = must(acceptExecution(this.state, report, context, NOW)).state;
  }
  /** What the host brings for one verdict of its loop. */
  bring({ state, stage }: Verdict): void {
    if (state === "refused") return;
    if (state === "stopped") return this.report(this.oracle.kind, "inconclusive");
    if (stage === "regression") return this.report(REGRESSION, "failed");
    this.report(REGRESSION, "succeeded");
    this.report(this.oracle.kind, state === "passed" ? "succeeded" : "failed");
    if (state === "passed" && this.oracle === BY_REFERENCE) this.report(INDEPENDENCE, "succeeded");
  }
  /** Why the gate refuses the item now; undefined when it let it pass. */
  gate(): string | undefined {
    try {
      this.handOff({});
    } catch (error) {
      return (error as Error).message;
    }
    assert.equal(this.item.status, "done");
    return undefined;
  }
  rework(notes: string): void {
    this.handOff({ verdict: "rework", notes });
  }
  private artifact() {
    return { commit: commitOf(this.candidate), artifactDigest: digestOf(this.candidate) };
  }
  private dispatch(worker: Worker, kinds?: string[]) {
    const attemptId = `a-${++this.attempts}`;
    const ref: AttemptRef = { runId: "run-1", dispatchId: "d-1", itemId: ITEM, attemptId };
    const input = { attempt: ref, worker, ...(kinds ? { kinds } : {}) };
    this.state = must(recordDispatch(this.state, input, NOW));
    const identity: AttemptIdentity = { ...ref, ...worker };
    return { ref, identity };
  }
}

// ---- 0. the truth, by full count: possible only because the domain is small -----------------------
const all = Array.from({ length: POPULATION }, (_, n) => traceOf(n));
const wrong = (candidate: Step, oracle: Oracle) =>
  all.filter((t) => judge(candidate, t, oracle.rules)).length;
const truth = (["over-release", "stale-limit", "shy-release"] as const).map((fault) => ({
  fault,
  reference: wrong(quota(fault), BY_REFERENCE),
  invariants: wrong(quota(fault), BY_INVARIANT),
}));
assert.equal(POPULATION, 7776);
assert.deepEqual(truth.map(Object.values), [
  ["over-release", 5482, 5482],
  ["stale-limit", 60, 60],
  ["shy-release", 858, 0],
]);
assert.equal(missed(60, LIMITS.batch).toFixed(2), "0.73");
assert.equal(missed(60, LIMITS.batch * LIMITS.dry).toFixed(2), "0.39");
console.log(`wrong traces of ${POPULATION}, one planted fault at a time:`);
console.table(truth);

// ---- 1. the loop, once with each oracle -----------------------------------------------------------
const STALE = "reserve 1, reserve 2, commit 2, reserve 1";
const expected = (rules: [string, string]) => [
  ["c1", "returned", "search", `${rules[0]}: release 2`, 1],
  ["c2", "returned", "search", `${rules[1]}: ${STALE}`, 3],
  // the old fault comes back: the kept test stops it, and no new input is made
  ["c3", "returned", "regression", `${rules[0]}: release 2`, 3],
  ["c4", "passed", "audit", `${AUDIT} audit cases without a failure`, 6],
];
for (const [oracle, rules] of [
  [BY_REFERENCE, ["answers-as-the-reference", "answers-as-the-reference"]],
  [BY_INVARIANT, ["held-not-negative", "within-limit"]],
] as const) {
  const host = new Host(oracle);
  const job = new Job(oracle);
  const log: (string | number)[][] = [];
  console.log(`\n${oracle.kind}, seed ${MAIN.seed}:`);
  for (const [name, candidate] of Object.entries(CANDIDATES)) {
    job.deliver(name);
    const verdict = host.judge(name, candidate);
    log.push([name, verdict.state, verdict.stage, verdict.why, host.spent.batches]);
    console.log(`  ${name}: ${verdict.state} at ${verdict.stage}: ${verdict.why}`);
    job.bring(verdict);
    const refused = job.gate();
    if (verdict.state === "passed") assert.equal(refused, undefined);
    else {
      const kind = verdict.stage === "regression" ? REGRESSION : oracle.kind;
      assert.ok(refused?.includes(`"${kind}" says failed`), refused);
      job.rework(verdict.why);
    }
  }
  assert.deepEqual(log, expected([...rules]));
  assert.equal(job.item.status, "done");
  // every find is kept, red where it was found and green on the accepted candidate
  assert.equal(host.kept.length, 2);
  for (const k of host.kept) {
    const found = Object.entries(CANDIDATES).find(([n]) => commitOf(n) === k.foundOn)![1];
    assert.equal(judge(found, k.trace, oracle.rules)?.rule.id, k.rule);
    assert.equal(judge(CANDIDATES["c4"]!, k.trace, oracle.rules), undefined);
  }
  assert.equal(wrong(CANDIDATES["c4"]!, oracle), 0);
  console.log("  the gate passed c4; 0 wrong traces of it by full count");
}

// ---- 2. it must also show failure -----------------------------------------------------------------
console.log("\nwhat must not pass:");
/** One candidate through a new host and a new job, up to the gate. */
function once(name: string, candidate: Step, oracle: Oracle, setting: Setting = MAIN) {
  const host = new Host(oracle, setting);
  const job = new Job(oracle);
  job.deliver(name);
  const verdict = host.judge(name, candidate);
  job.bring(verdict);
  return { host, job, verdict, refused: job.gate() };
}
function stopped(what: string, run: ReturnType<typeof once>, why: RegExp) {
  assert.equal(run.verdict.state, "stopped", what);
  assert.match(run.verdict.why, why);
  assert.match(run.refused!, /says inconclusive/);
  console.log(`  ${what}: inconclusive (${run.verdict.why}); the gate refuses`);
}

// a generator that only reserves
const onlyReserves: Setting = { ...MAIN, ops: OPS.filter(([n]) => n === "reserve") };
const c1 = CANDIDATES["c1"]!;
const c2 = CANDIDATES["c2"]!;
for (const oracle of [BY_REFERENCE, BY_INVARIANT]) {
  const blind = once("c1", c1, oracle, onlyReserves);
  assert.equal(blind.verdict.stage, "proving");
  assert.equal(blind.host.spent.batches, 0, "no search starts");
  stopped(`a blind generator (${oracle.kind})`, blind, /planted break missed/);
}

// the check of one rule is switched off
const limitOff: Oracle = {
  ...BY_INVARIANT,
  rules: BY_INVARIANT.rules.map((r) =>
    r.id === "within-limit" ? { ...r, broken: () => false } : r,
  ),
};
stopped("the limit rule switched off", once("c4", reference, limitOff), /missed: within-limit$/);

// a rule that the inputs do not reach is not dry
const noCommit: Setting = { ...MAIN, ops: OPS.filter(([n]) => n !== "commit") };
const unreached = search(reference, BY_INVARIANT.rules, noCommit, { batches: 0 });
assert.deepEqual(unreached, {
  end: "stopped",
  why: "batch limit; not dry: used-not-negative",
});
console.log("  no commit in any input: used-not-negative is not reached, so it is not dry");

// the batch limit
const short: Setting = { ...MAIN, limits: { ...LIMITS, batches: LIMITS.dry - 1 } };
stopped("the batch limit", once("c4", reference, BY_REFERENCE, short), /batch limit/);

// a find that does not happen again, and a run that breaks
let calls = 0;
const flaky: Step = (s, op) =>
  ++calls === 1 ? { s: { held: -1, used: 0 }, ok: true } : reference(s, op);
stopped("a flaky candidate", once("flaky", flaky, BY_INVARIANT), /does not happen again/);
const crashes: Step = () => {
  throw new Error("boom");
};
stopped("a candidate that crashes", once("crashes", crashes, BY_REFERENCE), /broke/);

// the same find on the next candidate
const twice = once("c1", c1, BY_REFERENCE);
twice.job.rework("fix it");
twice.job.deliver("c3");
const again = twice.host.judge("c3", CANDIDATES["c3"]!);
assert.deepEqual([again.state, again.stage], ["stopped", "regression"]);
assert.match(again.why, /ask a person/);
twice.job.bring(again);
assert.match(twice.job.gate()!, /says inconclusive/);
console.log(`  c3 right after c1: ${again.why}; the gate refuses`);

// a fifth candidate
const many = new Host(BY_REFERENCE);
for (const name of ["a", "b", "c", "d"]) assert.equal(many.judge(name, reference).state, "passed");
assert.deepEqual(many.judge("e", reference), {
  state: "stopped",
  stage: "admission",
  why: "candidate limit",
});
console.log("  a fifth candidate: the candidate limit, not a fifth audit");

// the audit: a generator that never releases 2 cannot see shy-release
const noRelease2: Setting = { ...MAIN, ops: OPS.filter(([n, k]) => n !== "release" || k !== 2) };
const audited = once("shy", quota("shy-release"), BY_REFERENCE, noRelease2);
assert.deepEqual(audited.verdict, { state: "returned", stage: "audit", why: "the audit failed" });
assert.match(audited.refused!, /"generated-tests" says failed/);
console.log("  dry, then a failed audit: returned; the coder is told only that it failed");

// a second seed on a red commit
const red = new Host(BY_REFERENCE);
const redJob = new Job(BY_REFERENCE);
redJob.deliver("c2");
const first = red.judge("c2", c2);
assert.deepEqual([first.state, first.stage], ["returned", "search"]);
redJob.bring(first);
assert.match(redJob.gate()!, /says failed/);
const second = red.judge("c2", c2);
assert.deepEqual([second.state, second.stage], ["refused", "admission"]);
console.log(`  a second seed on a red commit: the host refuses (${second.why})`);

// seed 1 calls the same commit dry, and its audit misses the fault too: dry is not correct
const lucky = new Host(BY_REFERENCE, { ...MAIN, seed: 1 });
assert.equal(lucky.judge("c1", c1).state, "returned");
const falseDry = lucky.judge("c2", c2);
assert.deepEqual([falseDry.state, falseDry.stage], ["passed", "audit"]);
assert.equal(lucky.spent.batches, 1 + LIMITS.dry);
assert.equal(wrong(c2, BY_REFERENCE), 60);
console.log("  LIMIT: seed 1 calls c2 dry and audits it clean, a FALSE dry: 60 traces are wrong");

// only the host stands between that run and the gate
redJob.bring(falseDry);
assert.equal(redJob.gate(), undefined);
console.log("  LIMIT: the gate accepts that second run; only the host's rule refuses it");

// the worker brings the evidence of the review row
const self = new Job(BY_REFERENCE);
self.deliver("c4");
self.report(REGRESSION, "succeeded");
self.report("generated-tests", "succeeded");
self.report(INDEPENDENCE, "succeeded", self.author);
assert.match(self.gate()!, /is not independent of the authors/);
console.log("  the coder vouches for the tests: the gate refuses (not independent)");

// a kept test is deleted
const cut = once("c1", c1, BY_REFERENCE);
cut.host.kept = [];
cut.job.rework("fix it");
cut.job.deliver("c2");
const without = cut.host.judge("c2", c2);
assert.deepEqual([without.state, without.stage], ["stopped", "regression"]);
assert.match(without.why, /missing from the list/);
cut.job.bring(without);
assert.match(cut.job.gate()!, /says inconclusive/);
console.log(`  a kept test is deleted: the harness refuses the list (${without.why})`);

// ---- 3. what invariants cannot see ----------------------------------------------------------------
const shy = quota("shy-release");
const blindSpot = once("shy", shy, BY_INVARIANT);
assert.equal(blindSpot.verdict.state, "passed");
assert.equal(blindSpot.refused, undefined);
assert.equal(wrong(shy, BY_REFERENCE), 858);
console.log(`\nLIMIT: invariants are dry on shy-release and the gate passes it,`);
console.log(`  although 858 of ${POPULATION} traces answer wrongly`);
const seenByReference = once("shy", shy, BY_REFERENCE);
assert.deepEqual(
  [seenByReference.verdict.state, seenByReference.verdict.stage],
  ["returned", "search"],
);
console.log(`  the reference finds it: ${seenByReference.verdict.why}`);
console.log("LIMIT: the gate trusts the host for the digest, the seed, the order and the rounds");
console.log("LIMIT: no model ran, so no limit on tokens or time is shown");
