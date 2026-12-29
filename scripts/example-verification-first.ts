/**
 * Synthetic, in-memory example of verification first (issue #32, docs/research/verification-first.md).
 * No model, agent, clock, network or random number is used, and no data is migrated: the "workers" are
 * fixed functions. The task is a data migration that splits a name in two: parts 1 to 4 do it as one
 * item at low risk, part 5 cuts it into four items at high risk.
 * The numbers printed are of planted faults. They say nothing about how often real work is wrong.
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { addEvidence, addItem, complete, decide, init, next } from "../src/index.ts";
import type { Brief, Handoff, Role, WorkflowState } from "../src/index.ts";
import { kanban, type KanbanConfig } from "../src/methodologies/kanban/index.ts";
import {
  acceptExecution,
  profilePasses,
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
  type Profile,
  type ProfileBinding,
} from "../src/profiles/index.ts";

const NOW = "2026-01-05T09:00:00.000Z";
const HOST = "example-host";
const ITEM = "MIGRATE";
const CHECK = "outcome-check";
const RED = "verifier-red";
const REVIEWS = ["code-review", "security-review"];

const sha = (algorithm: "sha1" | "sha256", text: string) =>
  createHash(algorithm).update(text).digest("hex");
const digestOf = (data: unknown): Digest => `sha256:${sha("sha256", JSON.stringify(data))}`;
function must<T>(read: Checked<T>): T {
  if (!read.ok) throw new Error(read.rejections.map((r) => `${r.path} ${r.message}`).join("; "));
  return read.value;
}

// ---- the work: programs that turn rows into rows ---------------------------------------------
interface OldRow {
  id: number;
  name: string;
  cents: number;
}
interface NewRow {
  id: number;
  given: string;
  family: string;
  cents: number;
}
type WideRow = OldRow & NewRow;
type Program = (rows: readonly unknown[]) => unknown[];
const each =
  <T>(change: (row: T) => unknown): Program =>
  (rows) =>
    rows.map((row) => change(row as T));
/** `program` on a table that has lost the rows without a second name. */
const dropsSingle =
  <T>(program: Program, single: (row: T) => boolean): Program =>
  (rows) =>
    program(rows.filter((row) => !single(row as T)));

interface Unit {
  id: string;
  title: string;
  acceptance: string[];
  dependsOn?: string[];
  /** The code before the work. */
  base: Program;
  candidates: Record<string, { right: boolean; run: Program }>;
}
const copy: Program = (rows) => rows.map((row) => ({ ...(row as object) }));
const split = ({ id, name, cents }: OldRow): NewRow => {
  const [given = "", ...rest] = name.split(" ");
  return { id, given, family: rest.join(" "), cents };
};
const isSingle = (row: OldRow) => !row.name.includes(" ");
const MIGRATE: Unit = {
  id: ITEM,
  title: "Split the name of each account",
  acceptance: ["no row is lost", "no part of a name is lost", "no amount changes"],
  base: copy,
  candidates: {
    right: { right: true, run: each(split) },
    "drops-single-names": { right: false, run: dropsSingle(each(split), isSingle) },
    "loses-third-name": {
      right: false,
      run: each((r: OldRow) => ({ ...split(r), family: r.name.split(" ")[1] ?? "" })),
    },
    "rounds-money": {
      right: false,
      run: each((r: OldRow) => ({ ...split(r), cents: Math.round(r.cents / 100) * 100 })),
    },
  },
};

// ---- the verifier -------------------------------------------------------------------------------
interface Case {
  id: string;
  rows: unknown[];
  expect: unknown[];
}
const failing = (cases: readonly Case[], program: Program): string[] =>
  cases
    .filter((c) => JSON.stringify(program(c.rows)) !== JSON.stringify(c.expect))
    .map((c) => c.id);

type Result = "succeeded" | "failed" | "inconclusive";
/** What the harness reports: a verifier that the base passes has shown nothing about the subject. */
function redThenGreen(cases: readonly Case[], base: Program, subject: Program): Result {
  if (failing(cases, base).length === 0) return "inconclusive";
  return failing(cases, subject).length === 0 ? "succeeded" : "failed";
}
/** The usual check, for comparison: it asks the subject only. */
const greenOnly = (cases: readonly Case[], _base: Program, subject: Program): Result =>
  failing(cases, subject).length === 0 ? "succeeded" : "failed";

/** The cases for each item, and one digest of everything that decides. */
interface Verifier {
  digest: Digest;
  cases: Record<string, readonly Case[]>;
}
/**
 * The digest covers the cases, what the base answers to them and the text of the functions that
 * judge. That is enough for an example; a real host hashes the files and the base commit.
 */
function verifier(
  cases: Verifier["cases"],
  units: readonly Unit[] = [MIGRATE],
  judge: typeof redThenGreen = redThenGreen,
): Verifier {
  const base = units.map((u) => cases[u.id]!.map((c) => u.base(c.rows)));
  return { digest: digestOf([cases, base, judge.toString(), failing.toString()]), cases };
}
const ordinary: Case = {
  id: "ordinary",
  rows: [{ id: 1, name: "Ada Lovelace", cents: 1200 }],
  expect: [{ id: 1, given: "Ada", family: "Lovelace", cents: 1200 }],
};
const empty: Case = { id: "empty-table", rows: [], expect: [] };
const fullCases: Case[] = [
  ordinary,
  {
    id: "single-name",
    rows: [{ id: 2, name: "Plato", cents: 5 }],
    expect: [{ id: 2, given: "Plato", family: "", cents: 5 }],
  },
  {
    id: "three-names",
    rows: [{ id: 3, name: "Mary Ann Evans", cents: 1999 }],
    expect: [{ id: 3, given: "Mary", family: "Ann Evans", cents: 1999 }],
  },
  empty,
];
const VERIFIERS = {
  /** Written from the acceptance criteria. */
  full: verifier({ [ITEM]: fullCases }),
  /** Red on the base, and still too weak. */
  weak: verifier({ [ITEM]: [ordinary] }),
  /** Green on everything, the base too. */
  vacuous: verifier({ [ITEM]: [empty] }),
};
const lax = verifier({ [ITEM]: fullCases }, [MIGRATE], greenOnly);
assert.notEqual(lax.digest, VERIFIERS.full.digest, "a harness without the red run is another one");

// ---- the policy: one profile, one binding, one stage policy ---------------------------------
const profile: Profile = {
  id: "verification-first",
  version: 1,
  title: "Name the check before the work, and show that it can fail",
  applies: { classes: ["refactor"] },
  practices: [
    { kind: "acceptance" },
    { kind: "check", evidence: CHECK },
    { kind: "review", evidence: "code-review", from: "medium" },
    { kind: "choice", topic: "test-order", value: "test-first" },
    { kind: "constraint", text: "The verifier is fixed before the work. Do not change it." },
  ],
};
const bindingWith = (harnesses: ProfileBinding["harness"]): ProfileBinding => ({
  profiles: [profile],
  active: ["verification-first@1"],
  start: ["dev"],
  gates: [{ id: "release", stage: "review" }],
  harness: harnesses,
  reviewers: ["auditor"],
  trustedHosts: [HOST],
});
const pinned = (...verifiers: Verifier[]) =>
  bindingWith({ [CHECK]: verifiers.map((v) => v.digest) });

const board: Pick<KanbanConfig, "columns"> = {
  columns: [
    { id: "options", name: "Options", policies: [{ kind: "acceptance-written" }] },
    {
      id: "ready",
      name: "Ready",
      commitmentPoint: true,
      // what leaves this column has a verifier that was seen red on the base
      policies: [{ kind: "dependencies-done" }, { kind: "evidence", evidenceKind: RED }],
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

// ---- the host ---------------------------------------------------------------------------------
interface Worker {
  role: string;
  actor: string;
}
const VERIFIER: Worker = { role: "verifier", actor: "verifier-1" };
const AUDITOR: Worker = { role: "auditor", actor: "auditor-1" };
type Ended = Result | "crashed";

class Job {
  state: WorkflowState;
  binding: ProfileBinding;
  private readonly units: readonly Unit[];
  /** What next() gave out last for each item. */
  private briefs = new Map<string, Brief>();
  private attempts = 0;

  constructor(binding: ProfileBinding, units: readonly Unit[] = [MIGRATE]) {
    this.binding = binding;
    this.units = units;
    const plain = kanban();
    const roles = [
      ...plain.defaultRoles(plain.validateConfig(board)),
      extra("assessor", ["verify"]),
      extra(VERIFIER.role, ["verify"]),
      extra(AUDITOR.role, ["escalate"]),
    ];
    const by = "service-request-manager";
    this.state = init({ methodology: this.methodology, config: board, roles, now: NOW }).state;
    for (const { id, title, acceptance, dependsOn = [] } of units) {
      const item = { id, title, acceptance, dependsOn, tags: ["class:refactor"], weight: 1 };
      this.state = addItem(this.state, item, by, NOW);
    }
    const items = units.map((u) => u.id);
    const replenish = this.methodology.ceremonies["replenishment"]!;
    this.state = replenish(this.state, { by, now: NOW, items }).state;
  }
  get methodology() {
    return withProfiles(kanban(), this.binding);
  }
  item(id = ITEM) {
    return this.state.items[id]!;
  }
  author(id = ITEM): Worker {
    return { role: this.item(id).role!, actor: "worker-1" };
  }
  plan(id = ITEM): this {
    this.state = must(recordPlan(this.state, { item: id, by: "human" }, this.binding, NOW)).state;
    return this;
  }
  /** Runs the verifier on the base. Only a red one is written down. */
  showRed({ cases, digest }: Verifier, id = ITEM): string[] {
    const red = failing(cases[id]!, this.unit(id).base);
    if (red.length) {
      const ref = `${digest} on the base: ${red.join(",")}`;
      this.state = addEvidence(this.state, id, { kind: RED, ref, by: VERIFIER.role }, NOW);
    }
    return red;
  }
  /** Gives out what may start. Is the item at work now? */
  start(id = ITEM): boolean {
    const planned = next(this.state, this.methodology, { now: NOW });
    this.state = planned.state;
    for (const brief of planned.briefs) this.briefs.set(brief.item.id, brief);
    return this.item(id).status === "in_progress";
  }
  complete(over: Partial<Handoff> = {}, id = ITEM): void {
    const { role } = this.author(id);
    const usage = { tokensIn: 0, tokensOut: 0, durationMs: 0, startedAt: NOW, endedAt: NOW };
    const said = { produced: [], notes: "synthetic", do_not: [], open_questions: [], ...over };
    this.state = complete(
      this.state,
      this.methodology,
      { item: id, role, ...said },
      { item: id, role, model: "none", estimate: true, ...usage },
      NOW,
    ).state;
  }
  /** The worker hands in a candidate; the item waits in review with a known artifact and risk. */
  deliver(name: string, id = ITEM, level = "low"): void {
    this.dispatch(this.author(id), id);
    this.complete({ produced: [{ kind: "diff", ref: name }] }, id);
    this.start(id);
    assert.equal(this.item(id).stage, "review");
    const by = this.author(id);
    const subject = { item: id, ...this.artifact(name, id), stage: "delivered" as const };
    this.state = must(recordSubject(this.state, { ...subject, hostId: HOST, by }, [HOST], NOW));
    const data = { level, factors: [] };
    const risk = { kind: "risk-assessment", ref: "risk", by: "assessor", data };
    this.state = addEvidence(this.state, id, risk, NOW);
  }
  /**
   * The host runs the verifier and stores what it reports. The engine asks for none of the three
   * rules here (part 3), so the host keeps them. It reads the log, so they hold after a restart.
   */
  verify(
    pinnedOne: Verifier,
    name: string,
    {
      id = ITEM,
      who = VERIFIER,
      person = false,
    }: { id?: string; who?: Worker; person?: boolean } = {},
  ): Result {
    if (who.actor === this.author(id).actor || who.role === this.author(id).role)
      throw new Error("host: the author does not bring the check");
    const { commit } = this.artifact(name, id);
    const before = this.outcomes(commit, id);
    if (before.includes("failed"))
      throw new Error("host: the check failed on this commit; only a new commit is checked again");
    if (before.some((o) => o !== "succeeded") && !person)
      throw new Error("host: the check had no result on this commit; ask a person");
    const { base, candidates } = this.unit(id);
    const result = redThenGreen(pinnedOne.cases[id]!, base, candidates[name]!.run);
    this.report(CHECK, result, name, { id, who, digest: pinnedOne.digest });
    return result;
  }
  /** Stores a report as it is given, without the rules of `verify`. */
  report(
    kind: string,
    ended: Ended,
    name: string,
    { id = ITEM, who = VERIFIER, digest }: { id?: string; who?: Worker; digest?: Digest } = {},
  ): void {
    const { ref, identity } = this.dispatch(who, id, [kind]);
    const inputDigest = digestOf("input");
    const contractVersion = 1;
    const provenance = { source: "host" as const, hostId: HOST };
    const dispatch: DispatchEnvelope = {
      contractVersion,
      kind: "dispatch",
      identity,
      revisions: {
        workflowRevision: `seq:${this.state.events.at(-1)!.seq}`,
        profileRevision: "example",
        inputDigest,
      },
      brief: this.briefs.get(id)!,
      reservation: {
        key: `${ref.runId}/${ref.dispatchId}/${ref.attemptId}`,
        tokens: 0,
        wallclockMs: 0,
      },
      grants: [],
      issuedAt: NOW,
    };
    const common = {
      contractVersion,
      kind: "execution-report" as const,
      identity,
      inputDigest,
      reportedBy: { hostId: HOST },
      usage: { kind: "unknown" as const, reason: "a synthetic run", provenance },
      startedAt: NOW,
      endedAt: NOW,
      observedAt: NOW,
    };
    const error = { class: "crash" as const, retryable: false, message: "the program crashed" };
    const report: ExecutionReport =
      ended === "crashed"
        ? { ...common, state: "crashed", error, evidence: [] }
        : {
            ...common,
            state: "completed",
            result: ended,
            evidence: [
              {
                kind,
                ref: `run/${ref.attemptId}`,
                by: HOST,
                at: NOW,
                attemptId: ref.attemptId,
                ...this.artifact(name, id),
                ...(digest ? { harnessDigest: digest } : {}),
                result: ended,
                provenance,
              },
            ],
          };
    const attempt = { ref, state: "running" as const, at: NOW };
    const context = { dispatch, attempt, trustedHosts: [HOST] };
    this.state = must(acceptExecution(this.state, report, context, NOW)).state;
  }
  /** Why the gate refuses the item now; undefined when it let it pass or asks a person. */
  gate(id = ITEM): string | undefined {
    try {
      this.complete({}, id);
    } catch (error) {
      return (error as Error).message;
    }
    return undefined;
  }
  /** A person approves what waits for this item. */
  approve(id: string): void {
    const open = this.state.pending.find((p) => p.item === id)!;
    this.state = decide(this.state, open.id, "approve", "human", "read", NOW, this.methodology);
  }
  /** Who brought the accepted reports of the item, and how they ended. */
  accepted(id = ITEM) {
    return this.state.events
      .filter((e) => e.type === "evidence.accepted")
      .map((e) => e.payload as { item: string; commit: string; outcome: string; worker: Worker })
      .filter((p) => p.item === id);
  }
  private outcomes(commit: string, id: string): string[] {
    return this.accepted(id)
      .filter((p) => p.commit === commit && p.worker.role === VERIFIER.role)
      .map((p) => p.outcome);
  }
  private unit(id: string): Unit {
    return this.units.find((u) => u.id === id)!;
  }
  private artifact(name: string, id: string) {
    return { commit: sha("sha1", `${id}/${name}`), artifactDigest: digestOf([id, name]) };
  }
  private dispatch(
    worker: Worker,
    id: string,
    kinds?: string[],
  ): { ref: AttemptRef; identity: AttemptIdentity } {
    const attemptId = `a-${++this.attempts}`;
    const ref = { runId: "run-1", dispatchId: "d-1", itemId: id, attemptId };
    const input = { attempt: ref, worker, ...(kinds ? { kinds } : {}) };
    this.state = must(recordDispatch(this.state, input, NOW));
    return { ref, identity: { ...ref, ...worker } };
  }
}

const { full, weak, vacuous } = VERIFIERS;
const WRONG = "drops-single-names";
const say = (what: string, found: string | undefined) =>
  console.log(`${what}: ${found ?? "passed"}`);
/** A job whose item waits at the gate with this candidate. */
function atGate(binding: ProfileBinding, name: string): Job {
  const j = new Job(binding).plan();
  j.showRed(full);
  assert.equal(j.start(), true);
  j.deliver(name);
  return j;
}

// ---- 1. before the work -------------------------------------------------------------------------
const noVerifier = new Job(bindingWith({ "another-check": [full.digest] }));
assert.throws(() => noVerifier.plan(), /outcome-check/);
assert.equal(noVerifier.start(), false);
console.log("no verifier in the binding: no plan, no brief");

const job = new Job(pinned(full));
job.showRed(full);
assert.equal(job.start(), false, "red, and no plan");

const unproven = new Job(pinned(vacuous)).plan();
assert.deepEqual(unproven.showRed(vacuous), [], "the base passes it");
assert.equal(unproven.start(), false, "a verifier that was not red starts nothing");
console.log("a verifier that the base passes: no brief");

job.plan();
assert.equal(job.start(), true);
console.log(
  `the verifier is red on the base (${failing(fullCases, copy).join(", ")}): the work starts`,
);

// ---- 2. at the gate -----------------------------------------------------------------------------
job.deliver(WRONG);
const unverified = job.gate();
assert.match(unverified!, /"outcome-check" is missing/);
say("no evidence", unverified);

assert.equal(job.verify(full, WRONG), "failed");
const wrong = job.gate();
assert.match(wrong!, /"outcome-check"/);
say("a wrong candidate", wrong);

// the weak verifier would let it pass, but it is not the one that was named before the work
assert.equal(redThenGreen(weak.cases[ITEM]!, copy, MIGRATE.candidates[WRONG]!.run), "succeeded");
job.report(CHECK, "succeeded", WRONG, { digest: weak.digest });
const swapped = job.gate();
assert.match(swapped!, /harness that is not pinned/);
say("another verifier after the work", swapped);

job.complete({ verdict: "rework", notes: "Plato is lost" });
// the red run is evidence too, and a rework makes it old
assert.equal(job.start(), false);
console.log("after a rework: no brief until the verifier was red on the base again");
job.showRed(full);
assert.equal(job.start(), true);
job.deliver("right");
assert.equal(job.verify(full, "right"), "succeeded");
const right = job.gate();
assert.equal(right, undefined);
assert.equal(job.item().status, "done");
assert.deepEqual(job.accepted().at(-1)!.worker, VERIFIER, "the author did not bring the check");
say("the right candidate", right);

// ---- 3. limits: what the engine does not refuse, and the rule of the host -----------------------
// G1. The plan names the kind of the check. Its program is in the binding, which the site can replace.
const moved = atGate(pinned(full), WRONG);
moved.binding = pinned(weak);
assert.equal(moved.verify(weak, WRONG), "succeeded");
assert.equal(moved.gate(), undefined);
assert.equal(moved.item().status, "done");
assert.deepEqual(profilePasses(moved.state, pinned(weak)), []);
assert.equal(profilePasses(moved.state, pinned(full)).length, 1);
console.log("LIMIT G1: a weaker verifier, bound after the start, lets the fault pass");
console.log("  profilePasses finds that pass when it is given the binding of the start");

// G4. The entry policy reads a kind. Nobody has to have run anything, or it was another verifier.
const claimed = new Job(pinned(vacuous)).plan();
const word = { kind: RED, ref: "trust me", by: VERIFIER.role };
claimed.state = addEvidence(claimed.state, ITEM, word, NOW);
assert.equal(claimed.start(), true);
claimed.deliver(WRONG);
assert.equal(claimed.verify(vacuous, WRONG), "inconclusive");
assert.match(claimed.gate()!, /"outcome-check" says inconclusive/);
console.log("LIMIT G4: a red run that is only claimed starts the work; the harness stops it later");
const other = new Job(pinned(weak)).plan();
other.showRed(full);
assert.equal(other.start(), true);
console.log("LIMIT G4: a red run of one verifier starts the work although another one is pinned");

// G5. The run dispatched last decides, so a green one after a bad one on the same commit is enough.
for (const ended of ["failed", "inconclusive", "crashed"] as const) {
  const again = atGate(pinned(full), WRONG);
  again.report(CHECK, ended, WRONG, { digest: full.digest });
  assert.match(again.gate()!, /"outcome-check"/);
  const rule = ended === "failed" ? /only a new commit/ : /ask a person/;
  assert.throws(() => again.verify(full, WRONG), rule);
  const { state } = again;
  // a person may ask for another look at a run without a result, never at a failure
  if (ended === "failed") assert.throws(() => again.verify(full, WRONG, { person: true }), rule);
  else assert.equal(again.verify(full, WRONG, { person: true }), "failed");
  // back to the bad run: a host without the rule stores a flaky green one
  again.state = state;
  again.report(CHECK, "succeeded", WRONG, { digest: full.digest });
  assert.equal(again.gate(), undefined);
  assert.equal(again.item().status, "done");
  console.log(`LIMIT G5: ${ended}, then green on the same commit: passes; the host runs none`);
}

// G6. A check does not ask who brought it.
const own = atGate(pinned(full), "right");
assert.throws(() => own.verify(full, "right", { who: own.author() }), /the author does not bring/);
own.report(CHECK, "succeeded", "right", { who: own.author(), digest: full.digest });
assert.equal(own.gate(), undefined);
assert.equal(own.item().status, "done");
assert.equal(own.accepted().at(-1)!.worker.actor, "worker-1");
console.log("LIMIT G6: a check that the author brought passes; the host sends another worker");

// ---- 4. the measure: wrong candidates accepted ---------------------------------------------------
const passing = (cases: readonly Case[], judge: typeof redThenGreen, isRight: boolean): number =>
  Object.values(MIGRATE.candidates).filter(
    (c) => c.right === isRight && judge(cases, copy, c.run) === "succeeded",
  ).length;
const tally = Object.entries(VERIFIERS).map(([name, { cases }]) => ({
  verifier: name,
  "wrong, green only": passing(cases[ITEM]!, greenOnly, false),
  "wrong, red and green": passing(cases[ITEM]!, redThenGreen, false),
  "right, red and green": passing(cases[ITEM]!, redThenGreen, true),
}));
console.log("accepted, of 3 wrong candidates and 1 right one:");
console.table(tally);
assert.deepEqual(
  tally.map((row) => Object.values(row)),
  [
    ["full", 0, 0, 1],
    // red first does not find a verifier that asks too little
    ["weak", 3, 3, 1],
    ["vacuous", 3, 0, 0],
  ],
);

// ---- 5. the cut: the same migration at high risk, one outcome and one verifier for each item ----
const join = ({ given, family }: NewRow) => (family === "" ? given : `${given} ${family}`);
const unit = (
  id: string,
  outcome: string,
  dependsOn: string[],
  base: Program,
  good: Program,
  bad: Program,
): Unit => ({
  id,
  title: outcome,
  acceptance: [outcome],
  dependsOn,
  base,
  candidates: { right: { right: true, run: good }, wrong: { right: false, run: bad } },
});
const fill = each((r: OldRow) => {
  const { given, family, cents } = split(r);
  return { id: r.id, name: r.name, given, family, cents };
});
const read = each(join);
const rollback = each((r: NewRow) => ({ id: r.id, name: join(r), cents: r.cents }));
const drop = each(({ id, given, family, cents }: WideRow) => ({ id, given, family, cents }));
const CUT: Unit[] = [
  unit(
    "FILL",
    "each row has both new fields and keeps the old one",
    [],
    copy,
    fill,
    dropsSingle(fill, isSingle),
  ),
  unit(
    "READ",
    "the reader prints the full name from the new fields alone",
    ["FILL"],
    each((r: OldRow) => r.name),
    read,
    each((r: NewRow) => `${r.given} ${r.family}`),
  ),
  unit(
    "ROLLBACK",
    "the old row can be made from the new fields",
    ["FILL"],
    copy,
    rollback,
    each((r: NewRow) => ({ id: r.id, name: `${r.family} ${r.given}`, cents: r.cents })),
  ),
  unit(
    "DROP",
    "the old field is gone and nothing else is",
    ["READ", "ROLLBACK"],
    copy,
    drop,
    dropsSingle(drop, isSingle),
  ),
];
const old: OldRow[] = [
  { id: 1, name: "Ada Lovelace", cents: 1200 },
  { id: 2, name: "Plato", cents: 5 },
];
const wide: WideRow[] = [
  { id: 1, name: "Ada Lovelace", given: "Ada", family: "Lovelace", cents: 1200 },
  { id: 2, name: "Plato", given: "Plato", family: "", cents: 5 },
];
const narrow: NewRow[] = [
  { id: 1, given: "Ada", family: "Lovelace", cents: 1200 },
  { id: 2, given: "Plato", family: "", cents: 5 },
];
// The rows of each case are fixed, so no verifier needs the result of another item.
const both = (rows: unknown[], expect: unknown[]): Case[] => [{ id: "both-rows", rows, expect }];
const cutCases = {
  FILL: both(old, wide),
  // the old field is not in these rows: with it the present reader would be green
  READ: both(narrow, ["Ada Lovelace", "Plato"]),
  ROLLBACK: both(narrow, old),
  DROP: both(wide, narrow),
};
const cut = verifier(cutCases, CUT);
const high = new Job(pinned(cut), CUT);
for (const { id, base, candidates } of CUT) {
  high.plan(id);
  assert.equal(high.showRed(cut, id).length, 1, `${id} is red on its base`);
  assert.equal(redThenGreen(cut.cases[id]!, base, candidates["wrong"]!.run), "failed", id);
}
const working = () => CUT.map((u) => u.id).filter((id) => high.item(id).status === "in_progress");
const order: string[][] = [];
while (CUT.some(({ id }) => high.item(id).status !== "done")) {
  high.start("FILL");
  const now = working();
  assert.ok(now.length > 0, "something is at work");
  order.push(now);
  for (const id of now) {
    high.deliver("right", id, "high");
    assert.match(high.gate(id)!, /"outcome-check" is missing/);
    assert.equal(high.verify(cut, "right", { id }), "succeeded");
    // green is not enough at high risk
    for (const kind of REVIEWS) {
      assert.match(high.gate(id)!, new RegExp(`"${kind}" is missing`));
      high.report(kind, "succeeded", "right", { id, who: high.author(id) });
      assert.match(high.gate(id)!, /not independent of the authors/);
      high.report(kind, "succeeded", "right", { id, who: AUDITOR });
    }
    assert.equal(high.gate(id), undefined);
    assert.equal(high.item(id).status, "awaiting_human");
    high.approve(id);
    assert.equal(high.item(id).status, "done");
    const ready = ["READ", "ROLLBACK"].every((x) => high.item(x).status === "done");
    if (id !== "DROP") assert.equal(high.start("DROP"), ready, "DROP waits for both");
  }
}
assert.deepEqual(order, [["FILL"], ["READ", "ROLLBACK"], ["DROP"]]);
console.log(`the cut at high risk: ${order.map((ids) => ids.join(" + ")).join(", then ")}`);
console.log("  each: red on its base, green, two reviews by another worker, a person");

// G7. The binding pins harnesses for a kind, not for an item.
const single = (id: "FILL" | "READ") =>
  verifier(
    { [id]: cutCases[id] },
    CUT.filter((u) => u.id === id),
  );
const mixed = new Job(pinned(single("FILL"), single("READ")), CUT);
mixed.plan("FILL").showRed(single("FILL"), "FILL");
mixed.start("FILL");
mixed.deliver("wrong", "FILL");
mixed.report(CHECK, "succeeded", "wrong", { id: "FILL", digest: single("READ").digest });
assert.equal(mixed.gate("FILL"), undefined);
assert.equal(mixed.item("FILL").status, "done");
console.log("LIMIT G7: with a pinned verifier for each item, that of READ opens the gate of FILL");
console.log("  so the cut pins one harness that holds the cases of all items");

// Four green outcomes are not the outcome of the whole.
const thereAndBack: Program = (rows) => rollback(drop(fill(rows)));
assert.deepEqual(thereAndBack(old), old);
const spaced: OldRow[] = [{ id: 3, name: "Plato ", cents: 5 }];
assert.notDeepEqual(thereAndBack(spaced), spaced);
console.log('LIMIT: all four are green, and "Plato " with a space does not come back as it was');
