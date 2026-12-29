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

/** Right, and written apart from the reference, so that a full count of it can fail. */
const rewritten: Step = (s, [name, k]) => {
  const room = name === "reserve" ? LIMIT - s.held - s.used : s.held;
  if (k > room) return { s, ok: false };
  const held = s.held + (name === "reserve" ? k : -k);
  return { s: { held, used: s.used + (name === "commit" ? k : 0) }, ok: true };
};
/** The coders, in the order they hand in. */
const CANDIDATES: Record<string, Step> = {
  c1: quota("over-release", "stale-limit"),
  c2: quota("stale-limit"),
  c3: quota("over-release"),
  c4: rewritten,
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
  /** the fault of a known bad program; the generator has to find it before it searches */
  planted: Fault;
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
      planted: "over-release",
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
      planted: "over-release",
    },
    {
      id: "used-not-negative",
      reached: (x) => x.op[0] === "commit",
      broken: (x) => x.after.used < 0,
      planted: "commit-takes-used",
    },
    {
      id: "within-limit",
      reached: (x) => x.op[0] === "reserve",
      broken: (x) => x.after.held + x.after.used > LIMIT,
      planted: "no-limit",
    },
    {
      id: "refused-changes-nothing",
      reached: (x) => !x.ok,
      broken: (x) => !x.ok && !same(x.before, x.after),
      planted: "dirty-refusal",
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
      ).some((traces) => traces.some((t) => judge(quota(rule.planted), t, [rule])));
    })
    .map((rule) => rule.id);
}

interface Kept {
  trace: Trace;
  rule: string;
  foundOn: string;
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
  /** Commits that ended without a verdict: a person answers, or a new commit does. */
  private readonly undecided = new Set<string>();
  private candidates = 0;
  /** The kept tests that were red on the last candidate that had a find, counted from 1. */
  private last: { candidate: number; red: Kept[] } = { candidate: 0, red: [] };
  readonly spent = { batches: 0 };

  constructor(oracle: Oracle, setting: Setting = MAIN) {
    this.oracle = oracle;
    this.setting = setting;
  }

  judge(name: string, candidate: Step): Verdict {
    const commit = commitOf(name);
    const say = (state: Verdict["state"], stage: Verdict["stage"], why: string): Verdict => {
      if (state === "returned") this.red.add(commit);
      if (state === "stopped") this.undecided.add(commit);
      return { state, stage, why };
    };
    // a find ends the search on its commit for good: no second seed
    if (this.red.has(commit))
      return say("refused", "admission", "the commit is red; only a new one can answer");
    // and after any end without a verdict nothing runs again by itself
    if (this.undecided.has(commit))
      return say("refused", "admission", "no verdict on this commit: ask a person, or a new one");
    if (++this.candidates > this.setting.limits.candidates)
      return say("stopped", "admission", "candidate limit");
    try {
      const blind = blindTo(this.oracle.rules, this.setting);
      if (blind.length)
        return say("stopped", "proving", `planted break missed: ${blind.join(", ")}`);
      const lost = this.safe.filter((k) => !this.kept.some((x) => JSON.stringify(x) === k));
      if (lost.length)
        return say("stopped", "regression", `${lost.length} kept test is missing from the list`);
      const red = this.kept.filter((k) => judge(candidate, k.trace, this.oracle.rules));
      const back = red[0];
      if (back) {
        // the same find on two candidates in a row, wherever in the run they are
        const again =
          this.last.candidate === this.candidates - 1 && red.some((k) => this.last.red.includes(k));
        this.last = { candidate: this.candidates, red };
        if (again)
          return say("stopped", "regression", "the same find twice in a row: ask a person");
        return say("returned", "regression", `${back.rule}: ${show(back.trace)}`);
      }
      const found = search(candidate, this.oracle.rules, this.setting, this.spent);
      if (found.end === "stopped") return say("stopped", "search", found.why);
      if (found.end === "found") {
        const { rule, trace } = found;
        const kept = { trace, rule: rule.id, foundOn: commit };
        this.keep(kept);
        this.last = { candidate: this.candidates, red: [kept] };
        return say("returned", "search", `${rule.id}: ${show(trace)}`);
      }
      // the coder is told only that it failed; the seed is fixed here, see the last LIMIT lines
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

/** What a program answers on the whole population, from the empty quota. */
const answersOf = (program: Step): string =>
  Array.from({ length: POPULATION }, (_, n) => {
    let s: Quota = { held: 0, used: 0 };
    return traceOf(n).map((op) => {
      const got = program(s, op);
      s = got.s;
      return `${s.held}${s.used}${got.ok ? "+" : "-"}`;
    });
  }).join();
/** What decides, apart from the rules and the setting. Kept tests are its input, not a part of it. */
const CODE = {
  domain: [LIMIT, LENGTH, OPS, AUDIT],
  reference: [quota, same],
  generator: [random, traceOf, draw],
  shortening: [shorten],
  runner: [steps, judge, search, blindTo, Host],
  audit: [missed, auditSize],
  answers: [answersOf],
};
const textOf = (part: unknown) => (typeof part === "function" ? String(part) : part);
/**
 * A digest over the text of the functions, which is good enough for an example. The reference comes
 * out of a factory, and every program of that factory has the same text: so its answers on the whole
 * population are in the digest too. It does not see another value that a function reads from outside
 * itself unless that value is listed here, nor the runtime.
 */
function harnessOf(
  oracle: Oracle,
  { seed, ops, limits }: Setting,
  code = CODE,
  answering: Step = reference,
): Digest {
  return digestOf({
    oracle: oracle.kind,
    rules: oracle.rules.map((r) => [r.id, textOf(r.reached), textOf(r.broken), r.planted]),
    code: Object.entries(code).map(([name, parts]) => [name, parts.map(textOf)]),
    answers: answersOf(answering),
    setting: { seed, ops, limits },
  });
}

function bindingOf(oracle: Oracle, pinned: Setting): ProfileBinding {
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
    harness: {
      [oracle.kind]: [harnessOf(oracle, pinned)],
      [REGRESSION]: [harnessOf(oracle, pinned)],
    },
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
const CODER_NOTES = "why the coder thinks that it is right";
type Result = "succeeded" | "failed" | "inconclusive";
interface Run {
  ref: AttemptRef;
  identity: AttemptIdentity;
  /** the last event before the run was started */
  seq: number;
}

/** One item in a wrapped Kanban flow. */
class Job {
  state: WorkflowState;
  readonly oracle: Oracle;
  private readonly binding: ProfileBinding;
  private brief: Brief | undefined;
  private attempts = 0;
  private candidate = "";
  private readonly pinned: Digest;
  /** The last dispatch envelope: what the worker of that run was handed. */
  handed: DispatchEnvelope | undefined;
  author: Worker = { role: "", actor: "agent-coder" };

  /** `pinned`: the setting whose harness the binding of this site names. */
  constructor(oracle: Oracle, pinned: Setting = MAIN) {
    this.oracle = oracle;
    this.binding = bindingOf(oracle, pinned);
    this.pinned = harnessOf(oracle, pinned);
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
  /**
   * The coder hands in; the host records the commit, and the item waits at the gate. `early` names
   * runs that are dispatched before the commit is recorded.
   */
  deliver(name: string, early: string[] = []): Run[] {
    this.candidate = name;
    this.start();
    this.author = { role: this.item.role!, actor: "agent-coder" };
    this.dispatch(this.author);
    this.handOff({ produced: [{ kind: "diff", ref: name }], notes: CODER_NOTES });
    this.start();
    const runs = early.map((kind) => this.dispatch(TESTER, [kind]));
    const by = { role: this.item.role!, actor: "agent-host" };
    const subject = { item: ITEM, ...this.artifact(), stage: "delivered" as const };
    this.state = must(recordSubject(this.state, { ...subject, hostId: HOST, by }, [HOST], NOW));
    const data = { level: "low", factors: [] };
    const risk = { kind: "risk-assessment", ref: "risk", by: "assessor", data };
    this.state = addEvidence(this.state, ITEM, risk, NOW);
    return runs;
  }
  /** Accepted evidence of one kind from a run of its own. A check carries the harness digest. */
  report(
    kind: string,
    result: Result,
    {
      who = TESTER,
      digest = this.pinned,
      run,
    }: { who?: Worker; digest?: Digest; run?: Run | undefined } = {},
  ): void {
    const { ref, identity, seq } = run ?? this.dispatch(who, [kind]);
    // the input of the run is the contract and the commit, nothing that the coder wrote
    const inputDigest = digestOf([this.item.acceptance, this.artifact().commit]);
    const contractVersion = 1;
    const dispatch: DispatchEnvelope = {
      contractVersion,
      kind: "dispatch",
      identity,
      revisions: {
        workflowRevision: `seq:${seq}`,
        profileRevision: "example",
        inputDigest,
      },
      // the brief of the item holds what the coder wrote; another worker gets it without that
      brief:
        identity.role === this.author.role
          ? this.brief!
          : { ...this.brief!, priorHandoffs: [], upstream: [] },
      reservation: {
        key: `${ref.runId}/${ref.dispatchId}/${ref.attemptId}`,
        tokens: 0,
        wallclockMs: 0,
      },
      grants: [],
      issuedAt: NOW,
    };
    const harness = kind === INDEPENDENCE ? {} : { harnessDigest: digest };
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
    this.handed = dispatch;
  }
  /** What the host brings for one verdict of its loop, with the digest of what it ran. */
  bring({ state, stage }: Verdict, host: Host): void {
    if (state === "refused") return;
    const digest = harnessOf(host.oracle, host.setting);
    const check = (kind: string, result: Result) => this.report(kind, result, { digest });
    if (state === "stopped") return check(this.oracle.kind, "inconclusive");
    if (stage === "regression") return check(REGRESSION, "failed");
    check(REGRESSION, "succeeded");
    check(this.oracle.kind, state === "passed" ? "succeeded" : "failed");
    if (state === "passed" && this.oracle === BY_REFERENCE) check(INDEPENDENCE, "succeeded");
  }
  /** What the brief of the item holds, the notes of the coder among it. */
  get briefOfItem(): Brief {
    return this.brief!;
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
  private dispatch(worker: Worker, kinds?: string[]): Run {
    const attemptId = `a-${++this.attempts}`;
    const ref: AttemptRef = { runId: "run-1", dispatchId: "d-1", itemId: ITEM, attemptId };
    const input = { attempt: ref, worker, ...(kinds ? { kinds } : {}) };
    const seq = this.state.events.at(-1)!.seq;
    this.state = must(recordDispatch(this.state, input, NOW));
    const identity: AttemptIdentity = { ...ref, ...worker };
    return { ref, identity, seq };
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
    job.bring(verdict, host);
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
  job.bring(verdict, host);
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

// a find that does not happen again, and a run that breaks: each misbehaves once
let calls = 0;
const flaky: Step = (s, op) =>
  ++calls === 1 ? { s: { held: -1, used: 0 }, ok: true } : reference(s, op);
let runs = 0;
const crashes: Step = (s, op) => {
  if (++runs === 1) throw new Error("boom");
  return reference(s, op);
};
for (const [what, candidate, oracle, why] of [
  ["a flaky candidate", flaky, BY_INVARIANT, /does not happen again/],
  ["a candidate that crashes", crashes, BY_REFERENCE, /broke/],
] as const) {
  const run = once(what, candidate, oracle);
  stopped(what, run, why);
  const retry = run.host.judge(what, candidate);
  assert.deepEqual([retry.state, retry.stage], ["refused", "admission"]);
  assert.match(retry.why, /ask a person/);
  run.job.bring(retry, run.host);
  assert.match(run.job.gate()!, /says inconclusive/);
  console.log("    judged again, it is refused; the gate still refuses");
  // a host that forgot would run it again, and the gate takes the later run
  run.job.bring(new Host(oracle).judge(what, candidate), new Host(oracle));
  assert.equal(run.job.gate(), undefined);
  console.log(
    "    LIMIT: the gate takes a later good run on it; only the host's memory refuses it",
  );
}

// the same find on the next candidate
const twice = once("c1", c1, BY_REFERENCE);
twice.job.rework("fix it");
twice.job.deliver("c3");
const again = twice.host.judge("c3", CANDIDATES["c3"]!);
assert.deepEqual([again.state, again.stage], ["stopped", "regression"]);
assert.match(again.why, /ask a person/);
twice.job.bring(again, twice.host);
assert.match(twice.job.gate()!, /says inconclusive/);
console.log(`  c3 right after c1: ${again.why}; the gate refuses`);

// and on two candidates in a row later on: c3 and then c3b are red on the kept test of c1
const later = new Host(BY_REFERENCE);
const laterJob = new Job(BY_REFERENCE);
for (const name of ["c1", "c2", "c3"]) {
  laterJob.deliver(name);
  const verdict = later.judge(name, CANDIDATES[name]!);
  assert.equal(verdict.state, "returned");
  laterJob.bring(verdict, later);
  assert.match(laterJob.gate()!, /says failed/);
  laterJob.rework(verdict.why);
}
laterJob.deliver("c3b");
const fourth = later.judge("c3b", CANDIDATES["c3"]!);
assert.deepEqual([fourth.state, fourth.stage], ["stopped", "regression"]);
assert.match(fourth.why, /ask a person/);
laterJob.bring(fourth, later);
assert.match(laterJob.gate()!, /says inconclusive/);
console.log(`  c3b red on the kept test that c3 was red on: ${fourth.why}; the gate refuses`);
// and it stays so for the next one, where more candidates are allowed
const six = new Host(BY_REFERENCE, { ...MAIN, limits: { ...LIMITS, candidates: 6 } });
const sixEnds = ["c1", "c2", "c3", "c3b", "c3c"].map((name) => {
  const { state, stage } = six.judge(name, CANDIDATES[name] ?? CANDIDATES["c3"]!);
  return `${state} at ${stage}`;
});
assert.deepEqual(sixEnds.slice(2), [
  "returned at regression",
  "stopped at regression",
  "stopped at regression",
]);

// not in a row: a candidate without a find lies between, so the coder is sent back
const apart = new Host(BY_REFERENCE);
assert.equal(apart.judge("c1", c1).state, "returned");
assert.equal(apart.judge("crashes-again", () => assert.fail("boom")).state, "stopped");
assert.equal(apart.judge("c3", CANDIDATES["c3"]!).state, "returned");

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
/** A later place in the batches of seed 7, where 3 batches miss the fault of c2. */
const SECOND = 5;
const red = new Host(BY_REFERENCE);
const redJob = new Job(BY_REFERENCE);
redJob.deliver("c2");
const first = red.judge("c2", c2);
assert.deepEqual([first.state, first.stage], ["returned", "search"]);
redJob.bring(first, red);
assert.match(redJob.gate()!, /says failed/);
const second = red.judge("c2", c2);
assert.deepEqual([second.state, second.stage], ["refused", "admission"]);
console.log(`  a second seed on a red commit: the host refuses (${second.why})`);

// the same pinned harness draws other batches the second time, and can be dry then
const forgot = new Host(BY_REFERENCE);
forgot.spent.batches = SECOND;
const lucky = forgot.judge("c2", c2);
assert.deepEqual([lucky.state, lucky.stage], ["passed", "audit"]);
redJob.bring(lucky, forgot);
assert.equal(redJob.gate(), undefined);
console.log("  LIMIT: the gate accepts that second run; only the host's rule refuses it");

// a site that pins seed 1: c2 is dry and its audit is clean too. Dry is not correct
const one: Setting = { ...MAIN, seed: 1 };
const seedOne = new Host(BY_REFERENCE, one);
const oneJob = new Job(BY_REFERENCE, one);
oneJob.deliver("c1");
oneJob.bring(seedOne.judge("c1", c1), seedOne);
assert.match(oneJob.gate()!, /says failed/);
oneJob.rework("fix it");
oneJob.deliver("c2");
const falseDry = seedOne.judge("c2", c2);
assert.deepEqual([falseDry.state, falseDry.stage], ["passed", "audit"]);
assert.equal(seedOne.spent.batches, 1 + LIMITS.dry);
assert.equal(wrong(c2, BY_REFERENCE), 60);
oneJob.bring(falseDry, seedOne);
assert.equal(oneJob.gate(), undefined);
console.log("  LIMIT: seed 1 passes c2 at the gate, a FALSE dry: 60 of its traces are wrong");

// how often: seeds 1 to 500, c1 then c2
for (const oracle of [BY_REFERENCE, BY_INVARIANT]) {
  const ends: Record<string, number> = {};
  for (let seed = 1; seed <= 500; seed++) {
    const host = new Host(oracle, { ...MAIN, seed });
    host.judge("c1", c1);
    const { state, stage } = host.judge("c2", c2);
    ends[`${state} at ${stage}`] = (ends[`${state} at ${stage}`] ?? 0) + 1;
  }
  assert.deepEqual(ends, {
    "passed at audit": 105,
    "returned at search": 311,
    "returned at audit": 77,
    // seeds whose find on c1 is red on c2 as well
    "stopped at regression": 7,
  });
}
// 120 searched and 85 audited inputs, each draw without replacement, all miss the 60 wrong traces
const chance = missed(60, LIMITS.batch * LIMITS.dry) * missed(60, AUDIT);
assert.equal(chance.toFixed(3), "0.202");
console.log(
  "  LIMIT: of seeds 1 to 500, 105 pass c2 through search and audit, with either oracle;",
);
console.log(`  the exact chance that both miss its 60 wrong traces is ${chance.toFixed(3)}`);

// a switched-off check makes another harness, and the gate pins the good one
assert.notEqual(harnessOf(limitOff, MAIN), harnessOf(BY_INVARIANT, MAIN));
const off = new Job(BY_INVARIANT);
off.deliver("c2");
for (const kind of [REGRESSION, limitOff.kind])
  off.report(kind, "succeeded", { digest: harnessOf(limitOff, MAIN) });
assert.match(off.gate()!, /"counterexample-search" ran on a harness that is not pinned/);
console.log("  evidence of the harness with the limit rule off: the gate refuses it (not pinned)");
// a wrong reference reads like the right one: it is its answers that make another harness
const wrongRef = quota("stale-limit");
assert.equal(String(wrongRef), String(reference), "one text");
const wrongDigest = harnessOf(BY_REFERENCE, MAIN, CODE, wrongRef);
assert.notEqual(wrongDigest, harnessOf(BY_REFERENCE, MAIN));
const misled = new Job(BY_REFERENCE);
misled.deliver("c2");
for (const kind of [REGRESSION, BY_REFERENCE.kind])
  misled.report(kind, "succeeded", { digest: wrongDigest });
misled.report(INDEPENDENCE, "succeeded");
assert.match(misled.gate()!, /"generated-tests" ran on a harness that is not pinned/);
console.log("  evidence of a harness with a wrong reference: the gate refuses it (not pinned)");
// and so does every other part that decides
const pinned = harnessOf(BY_INVARIANT, MAIN);
const [firstRule, ...otherRules] = BY_INVARIANT.rules;
const changed: Digest[] = [
  { reached: () => false },
  { broken: () => false },
  { planted: "shy-release" as const },
].map((part) =>
  harnessOf({ ...BY_INVARIANT, rules: [{ ...firstRule!, ...part }, ...otherRules] }, MAIN),
);
for (const part of Object.keys(CODE))
  changed.push(harnessOf(BY_INVARIANT, MAIN, { ...CODE, [part]: [() => part] }));
for (const setting of [
  { ...MAIN, seed: 8 },
  { ...MAIN, ops: OPS.slice(1) },
  { ...MAIN, limits: { ...LIMITS, dry: 1 } },
])
  changed.push(harnessOf(BY_INVARIANT, setting));
assert.equal(new Set([pinned, ...changed]).size, changed.length + 1);
console.log(
  `  ${changed.length} changes of a rule, the code or the setting: ${changed.length} other digests`,
);

// the gate does not ask who ran a check, nor whether the run started after the commit
const own = new Job(BY_INVARIANT);
own.deliver("c2");
for (const kind of [REGRESSION, BY_INVARIANT.kind])
  own.report(kind, "succeeded", { who: own.author });
assert.equal(own.gate(), undefined);
console.log("  LIMIT: checks brought by the author pass the gate; the host must dispatch them");
console.log("    to a worker that is not the author");
const early = new Job(BY_INVARIANT);
const sent = early.deliver("c2", [REGRESSION, BY_INVARIANT.kind]);
early.report(REGRESSION, "succeeded", { run: sent[0] });
early.report(BY_INVARIANT.kind, "succeeded", { run: sent[1] });
assert.equal(early.gate(), undefined);
console.log("  LIMIT: runs dispatched before the commit was recorded pass the gate; the host");
console.log("    must record the commit first and dispatch after it");

// the tester is handed the brief without what the coder wrote
const told = new Job(BY_REFERENCE);
told.deliver("c1");
assert.ok(JSON.stringify(told.briefOfItem).includes(CODER_NOTES), "the brief of the item has it");
told.report(REGRESSION, "succeeded");
assert.ok(!JSON.stringify(told.handed).includes(CODER_NOTES), "the tester is not handed it");
// and the host tells the engine what each run was sent for
const book = told.state.ext?.["adlc-evidence"] as {
  items: Record<string, { dispatches: { worker: Worker; kinds?: string[] }[] }>;
};
assert.deepEqual(
  book.items[ITEM]!.dispatches.filter((d) => d.worker.role === TESTER.role).map((d) => d.kinds),
  [[REGRESSION]],
);
console.log("  the tester's brief holds no notes of the coder; its run names its evidence kind");

// inputs: none twice, and a generator that runs out is not dry
const seen = new Set<number>();
const drawn = draw(1, LIMITS.batch, onlyReserves.ops, seen);
assert.equal(new Set(drawn.map(show)).size, drawn.length, "no input twice");
assert.ok(drawn.length < LIMITS.batch, "only 32 traces of reserves exist");
assert.deepEqual(search(reference, BY_REFERENCE.rules, onlyReserves, { batches: 0 }), {
  end: "stopped",
  why: "the generator has too few new inputs",
});
console.log("  a generator with too few new inputs is stopped, not dry");
// a rule about reserves, and one about refusals, on inputs that never put it to the test
const noReserve: Setting = { ...MAIN, ops: OPS.filter(([n]) => n !== "reserve") };
const yesMan: Step = (s) => ({ s, ok: true });
for (const [candidate, setting, rule] of [
  [reference, noReserve, "within-limit"],
  [yesMan, MAIN, "refused-changes-nothing"],
] as const) {
  assert.deepEqual(search(candidate, BY_INVARIANT.rules, setting, { batches: 0 }), {
    end: "stopped",
    why: `batch limit; not dry: ${rule}`,
  });
  console.log(`  ${rule} is not reached, so it is not dry`);
}

// the worker brings the evidence of the review row
const self = new Job(BY_REFERENCE);
self.deliver("c4");
self.report(REGRESSION, "succeeded");
self.report("generated-tests", "succeeded");
self.report(INDEPENDENCE, "succeeded", { who: self.author });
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
cut.job.bring(without, cut.host);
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
console.log("LIMIT: the gate trusts the host to compute the digest of what it ran, to keep the");
console.log("  order of the runs and to count the rounds");
console.log(
  "LIMIT: the digest is over the text of the functions and the answers of the reference:",
);
console.log("  enough for an example, not for another value read from outside, or for the runtime");
console.log(
  "LIMIT: the seed is pinned, so whoever reads the binding knows the audit before the commit.",
);
console.log(
  "  A real host draws it after the commit is recorded, by a rule that it cannot choose from",
);
console.log("LIMIT: no model ran, so no limit on tokens or time is shown");
