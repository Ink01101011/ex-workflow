/**
 * Synthetic, in-memory example of verification first (issue #32, docs/research/verification-first.md).
 * No model, agent, clock, network or random number is used, and no data is migrated: the "workers" are
 * the fixed functions in CANDIDATES. The task is a data migration that splits a name in two.
 * The numbers printed are of planted faults. They say nothing about how often real work is wrong.
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { addEvidence, addItem, complete, init, next } from "../src/index.ts";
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

const sha = (algorithm: "sha1" | "sha256", text: string) =>
  createHash(algorithm).update(text).digest("hex");
const digestOf = (data: unknown): Digest => `sha256:${sha("sha256", JSON.stringify(data))}`;
function must<T>(read: Checked<T>): T {
  if (!read.ok) throw new Error(read.rejections.map((r) => `${r.path} ${r.message}`).join("; "));
  return read.value;
}

// ---- the work: programs that turn old rows into new ones ------------------------------------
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
type Program = (rows: readonly OldRow[]) => unknown[];

const split = ({ id, name, cents }: OldRow): NewRow => {
  const [given = "", ...rest] = name.split(" ");
  return { id, given, family: rest.join(" "), cents };
};
/** The code as it is before the work: rows are copied as they are. */
const BASE: Program = (rows) => rows.map((r) => ({ ...r }));
const CANDIDATES: Record<string, { right: boolean; run: Program }> = {
  right: { right: true, run: (rows) => rows.map(split) },
  "drops-single-names": {
    right: false,
    run: (rows) => rows.filter((r) => r.name.includes(" ")).map(split),
  },
  "loses-third-name": {
    right: false,
    run: (rows) => rows.map((r) => ({ ...split(r), family: r.name.split(" ")[1] ?? "" })),
  },
  "rounds-money": {
    right: false,
    run: (rows) => rows.map((r) => ({ ...split(r), cents: Math.round(r.cents / 100) * 100 })),
  },
};

// ---- the verifier: data, so that its digest is the digest of everything it asks --------------
interface Case {
  id: string;
  rows: OldRow[];
  expect: NewRow[];
}
const ordinary: Case = {
  id: "ordinary",
  rows: [{ id: 1, name: "Ada Lovelace", cents: 1200 }],
  expect: [{ id: 1, given: "Ada", family: "Lovelace", cents: 1200 }],
};
const empty: Case = { id: "empty-table", rows: [], expect: [] };
const VERIFIERS = {
  /** Written from the acceptance criteria. */
  full: [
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
  ],
  /** Red on the base, and still too weak. */
  weak: [ordinary],
  /** Green on everything, the base too. */
  vacuous: [empty],
} satisfies Record<string, Case[]>;

const failing = (cases: readonly Case[], program: Program): string[] =>
  cases
    .filter((c) => JSON.stringify(program(c.rows)) !== JSON.stringify(c.expect))
    .map((c) => c.id);

type Result = "succeeded" | "failed" | "inconclusive";
/** What the harness reports: a verifier that the base passes has shown nothing about the subject. */
function harness(cases: readonly Case[], base: Program, subject: Program): Result {
  if (failing(cases, base).length === 0) return "inconclusive";
  return failing(cases, subject).length === 0 ? "succeeded" : "failed";
}
/** The usual check, for comparison: it asks the subject only. */
const greenOnly = (cases: readonly Case[], subject: Program): Result =>
  failing(cases, subject).length === 0 ? "succeeded" : "failed";

// ---- the policy: one profile, one binding, one stage policy ---------------------------------
const profile: Profile = {
  id: "verification-first",
  version: 1,
  title: "Name the check before the work, and show that it can fail",
  applies: { classes: ["refactor"] },
  practices: [
    { kind: "acceptance" },
    { kind: "check", evidence: CHECK },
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
const pinned = (cases: readonly Case[]) => bindingWith({ [CHECK]: [digestOf(cases)] });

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
class Job {
  state: WorkflowState;
  binding: ProfileBinding;
  /** What next() gave out last. */
  private brief: Brief | undefined;
  private attempts = 0;

  constructor(binding: ProfileBinding) {
    this.binding = binding;
    const plain = kanban();
    const config = plain.validateConfig(board);
    const roles = [
      ...plain.defaultRoles(config),
      extra("assessor", ["verify"]),
      extra("auditor", ["escalate"]),
    ];
    const manager = "service-request-manager";
    this.state = init({ methodology: this.methodology, config: board, roles, now: NOW }).state;
    this.state = addItem(
      this.state,
      {
        id: ITEM,
        title: "Split the name of each account",
        tags: ["class:refactor"],
        weight: 1,
        acceptance: ["no row is lost", "no part of a name is lost", "no amount changes"],
      },
      manager,
      NOW,
    );
    this.state = this.methodology.ceremonies["replenishment"]!(this.state, {
      by: manager,
      now: NOW,
      items: [ITEM],
    }).state;
  }
  get methodology() {
    return withProfiles(kanban(), this.binding);
  }
  get item() {
    return this.state.items[ITEM]!;
  }
  plan(): this {
    this.state = must(recordPlan(this.state, { item: ITEM, by: "human" }, this.binding, NOW)).state;
    return this;
  }
  /** Runs the verifier on the base. Only a red one is written down. */
  showRed(cases: readonly Case[]): string[] {
    const red = failing(cases, BASE);
    if (red.length) {
      const ref = `base:${red.join(",")}`;
      this.state = addEvidence(this.state, ITEM, { kind: RED, ref, by: "auditor" }, NOW);
    }
    return red;
  }
  /** Did next() give out the item? */
  start(): boolean {
    const planned = next(this.state, this.methodology, { now: NOW });
    this.state = planned.state;
    this.brief = planned.briefs.find((b) => b.item.id === ITEM);
    return this.brief !== undefined;
  }
  complete(over: Partial<Handoff> = {}): void {
    const role = this.item.role!;
    const usage = { tokensIn: 0, tokensOut: 0, durationMs: 0, startedAt: NOW, endedAt: NOW };
    this.state = complete(
      this.state,
      this.methodology,
      {
        item: ITEM,
        role,
        produced: [],
        notes: "synthetic",
        do_not: [],
        open_questions: [],
        ...over,
      },
      { item: ITEM, role, model: "none", estimate: true, ...usage },
      NOW,
    ).state;
  }
  /** The worker hands in a candidate; the item waits in review with a known artifact and risk. */
  deliver(name: string): void {
    this.dispatch();
    this.complete({ produced: [{ kind: "diff", ref: name }] });
    assert.ok(this.start(), "the review starts");
    const by = { role: this.item.role!, actor: "worker" };
    const subject = { item: ITEM, ...this.artifact(name), stage: "delivered" as const };
    this.state = must(recordSubject(this.state, { ...subject, hostId: HOST, by }, [HOST], NOW));
    const data = { level: "low", factors: [] };
    const risk = { kind: "risk-assessment", ref: "risk", by: "assessor", data };
    this.state = addEvidence(this.state, ITEM, risk, NOW);
  }
  /** The host runs the verifier and stores what it reports. */
  verify(cases: readonly Case[], name: string): Result {
    const result = harness(cases, BASE, CANDIDATES[name]!.run);
    const { ref, identity } = this.dispatch();
    const inputDigest = digestOf("input");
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
          kind: CHECK,
          ref: `run/${ref.attemptId}`,
          by: HOST,
          at: NOW,
          attemptId: ref.attemptId,
          ...this.artifact(name),
          harnessDigest: digestOf(cases),
          result,
          provenance: { source: "host", hostId: HOST },
        },
      ],
    };
    const attempt = { ref, state: "running" as const, at: NOW };
    const context = { dispatch, attempt, trustedHosts: [HOST] };
    this.state = must(acceptExecution(this.state, report, context, NOW)).state;
    return result;
  }
  /** Why the gate refuses the item now; undefined when it let it pass. */
  gate(): string | undefined {
    try {
      this.complete();
    } catch (error) {
      return (error as Error).message;
    }
    assert.equal(this.item.status, "done");
    return undefined;
  }
  private artifact(name: string) {
    return { commit: sha("sha1", name), artifactDigest: digestOf(name) };
  }
  private dispatch(): { ref: AttemptRef; identity: AttemptIdentity } {
    const attemptId = `a-${++this.attempts}`;
    const ref = { runId: "run-1", dispatchId: "d-1", itemId: ITEM, attemptId };
    const worker = { role: this.item.role!, actor: "worker" };
    this.state = must(recordDispatch(this.state, { attempt: ref, worker }, NOW));
    return { ref, identity: { ...ref, ...worker } };
  }
}

const { full, weak, vacuous } = VERIFIERS;
const say = (what: string, found: string | undefined) =>
  console.log(`${what}: ${found ?? "passed"}`);

// ---- 1. before the work -------------------------------------------------------------------------
const noVerifier = new Job(bindingWith({ "another-check": [digestOf(full)] }));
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
console.log(`the verifier is red on the base (${failing(full, BASE).join(", ")}): the work starts`);

// ---- 2. at the gate -----------------------------------------------------------------------------
job.deliver("drops-single-names");
const unverified = job.gate();
assert.match(unverified!, /"outcome-check" is missing/);
say("no evidence", unverified);

assert.equal(job.verify(full, "drops-single-names"), "failed");
const wrong = job.gate();
assert.match(wrong!, /"outcome-check"/);
say("a wrong candidate", wrong);

// the weak verifier would let it pass, but it is not the one that was named before the work
assert.equal(job.verify(weak, "drops-single-names"), "succeeded");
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
say("the right candidate", right);

// ---- 3. limits: what the engine does not refuse ----------------------------------------------
// The plan names the kind of the check. Its program is in the binding, which the site can replace.
const moved = new Job(pinned(full)).plan();
moved.showRed(full);
assert.equal(moved.start(), true);
moved.deliver("drops-single-names");
moved.binding = pinned(weak);
assert.equal(moved.verify(weak, "drops-single-names"), "succeeded");
assert.equal(moved.gate(), undefined);
assert.deepEqual(profilePasses(moved.state, pinned(weak)), []);
assert.equal(profilePasses(moved.state, pinned(full)).length, 1);
console.log("LIMIT: a binding with a weaker verifier, put in after the start, lets the fault pass");
console.log("  profilePasses finds that pass when it is given the binding of the start");

// The entry policy reads a kind. Nobody has to have run anything.
const claimed = new Job(pinned(vacuous)).plan();
claimed.state = addEvidence(
  claimed.state,
  ITEM,
  { kind: RED, ref: "trust me", by: "auditor" },
  NOW,
);
assert.equal(claimed.start(), true);
claimed.deliver("drops-single-names");
assert.equal(claimed.verify(vacuous, "drops-single-names"), "inconclusive");
const caught = claimed.gate();
assert.match(caught!, /"outcome-check"/);
console.log(
  "LIMIT: a red run that is only claimed starts the work; the harness stops it at the gate",
);

// ---- 4. the measure: wrong candidates accepted ---------------------------------------------------
const accepted = (judge: (program: Program) => Result, isRight: boolean): number =>
  Object.values(CANDIDATES).filter((c) => c.right === isRight && judge(c.run) === "succeeded")
    .length;
const tally = Object.entries(VERIFIERS).map(([name, cases]) => {
  const withRed = (p: Program) => harness(cases, BASE, p);
  const green = (p: Program) => greenOnly(cases, p);
  return {
    verifier: name,
    "wrong, green only": accepted(green, false),
    "wrong, red and green": accepted(withRed, false),
    "right, red and green": accepted(withRed, true),
  };
});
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
