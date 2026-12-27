import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  ARTIFACT,
  COMMIT,
  sampleAttempt,
  sampleDispatch,
  sampleReport,
} from "../common/adlc/fixtures.ts";
import type { Checked } from "../common/adlc/types.ts";
import { deepFreeze } from "../common/deep-freeze.ts";
import { sampleProfile, seeded } from "../common/profiles/fixtures.ts";
import { complete } from "../core/complete.ts";
import { WorkflowError } from "../core/errors.ts";
import { decide, raisePending } from "../core/gates.ts";
import { addEvidence } from "../core/items/evidence.ts";
import { moveItem } from "../core/items/move.ts";
import { addItem, editItem, getItem } from "../core/items/record.ts";
import { init, validateAction } from "../core/methodology.ts";
import { appendEvent, createState } from "../core/state.ts";
import type {
  Accounting,
  GateRequirement,
  Handoff,
  Methodology,
  Role,
  Stage,
  WorkflowState,
} from "../core/types.ts";
import { kanban } from "../methodologies/kanban/index.ts";
import { waterfall } from "../methodologies/waterfall/index.ts";
import {
  acceptExecution,
  EVIDENCE_KEY,
  recordDispatch,
  recordSubject,
  trustedEvidence,
} from "./evidence-state.ts";
import { readExt, writeExt } from "./ext.ts";
import { withContextGrounding, withRiskGate } from "./policies.ts";
import { withTrustedEvidence, type TrustedEvidenceOptions } from "./trusted-evidence.ts";
import { recordPlan } from "./profile-plan.ts";
import { untrustedPasses } from "./untrusted-passes.ts";

type Loose = Record<string, any>;
const NOW = "2026-12-18T00:20:00.000Z";
const HARNESS = `sha256:${"d".repeat(64)}`;
const HOSTS = ["host-1", "host-2"];
const LEVELS = ["low", "medium", "high", "critical"] as const;
const OPTIONS: TrustedEvidenceOptions = {
  gates: ["release"],
  checks: [{ kind: "test-run", harness: [HARNESS] }],
  review: { kind: "review" },
  trustedHosts: HOSTS,
};
// the rules of kanban are not under test
const plain: Methodology = { ...kanban(), rules: [] };
const m = withTrustedEvidence(plain, OPTIONS);
const using = (over: Partial<TrustedEvidenceOptions>) =>
  withTrustedEvidence(plain, { ...OPTIONS, ...over });

const role = (id: string, capabilities: Role["capabilities"], canApprove: string[] = []): Role => ({
  id,
  name: id,
  modelTier: "small",
  capabilities,
  canApprove,
  inputs: [],
  outputs: [],
  do_not: [],
});
const ROLES = [
  role("dev", ["deliver"], ["release"]),
  role("qa", ["review", "approve-gate"], ["release"]),
  role("lead", ["review", "approve-gate"], ["release"]),
  role("assessor", ["verify"]),
];
const REVIEW: GateRequirement[] = [{ capability: "review" }];
const stagesOf = (requires: GateRequirement[], evidence: string[] = []): Stage[] => [
  { id: "build", name: "Build", entryPolicy: [], exitPolicy: [] },
  {
    id: "verify",
    name: "Verify",
    entryPolicy: [],
    exitPolicy: [],
    gate: { id: "release", requires, evidence, onFail: { action: "block" } },
  },
  { id: "ship", name: "Ship", entryPolicy: [], exitPolicy: [] },
  { id: "done", name: "Done", entryPolicy: [], exitPolicy: [] },
];
const last = (s: WorkflowState) => s.events.at(-1)!.seq;
const value = <T>(c: Checked<T>): T => {
  assert.ok(c.ok, c.ok ? "" : JSON.stringify(c.rejections));
  return c.value;
};
const dispatch = (s: WorkflowState, by: string) =>
  moveItem(
    getItem(s, "T-1").role === by ? s : editItem(s, "T-1", { role: by }, "system", NOW),
    "T-1",
    { status: "in_progress" },
    by,
    NOW,
  );
const DEV = { role: "dev", actor: "agent-7" };
const QA = { role: "qa", actor: "agent-8" };
const subject = (s: WorkflowState, over: Loose = {}) =>
  value(
    recordSubject(
      s,
      {
        item: "T-1",
        commit: COMMIT,
        artifactDigest: ARTIFACT,
        stage: "delivered",
        hostId: "host-1",
        by: DEV,
        ...over,
      },
      HOSTS,
      NOW,
    ),
  );

let attempts = 0;
/** The host's record of a new attempt it is about to start. */
const send = (s: WorkflowState, worker = DEV, attemptId = `x-${++attempts}`, kinds?: string[]) => {
  const attempt = { runId: "run-1", dispatchId: "d-1", itemId: "T-1", attemptId };
  return value(recordDispatch(s, { attempt, worker, ...(kinds ? { kinds } : {}) }, NOW));
};
/** How a run was sent: what it was to bring, what it depends on, the position it was decided on. */
interface Sent {
  kinds?: string[];
  scope?: string[];
  since?: number;
  /** an attempt that has its dispatch record already */
  attemptId?: string;
}
/** Accepts the report of a new attempt that was dispatched now. */
function report(
  s: WorkflowState,
  kind: string,
  who: { role: string; actor: string },
  change: (r: Loose) => void = () => {},
  sent: Sent = {},
): WorkflowState {
  const attemptId = sent.attemptId ?? `x-${++attempts}`;
  const d = sampleDispatch();
  const a = sampleAttempt();
  const r = sampleReport() as unknown as Loose;
  Object.assign(d.identity, who, { attemptId });
  Object.assign(r.identity, who, { attemptId });
  a.ref.attemptId = attemptId;
  d.reservation.key = `run-1/d-1/${attemptId}`;
  d.revisions.workflowRevision = `seq:${sent.since ?? last(s)}`;
  const e = r.evidence[0];
  Object.assign(e, { kind, attemptId, ref: `ci/${attemptId}` });
  delete e.verifier;
  if (kind === "test-run") e.harnessDigest = HARNESS;
  change(r);
  const scope = sent.scope ? { scope: sent.scope } : {};
  const ctx = { dispatch: d, attempt: a, trustedHosts: HOSTS, ...scope };
  const started = sent.attemptId ? s : send(s, who, attemptId, sent.kinds);
  return value(acceptExecution(started, r as never, ctx, NOW)).state;
}
const check = (s: WorkflowState, change?: (r: Loose) => void, sent?: Sent) =>
  report(s, "test-run", DEV, change, sent);
const review = (s: WorkflowState, who = QA, change?: (r: Loose) => void) =>
  report(s, "review", who, change, { kinds: ["review"] });
const failed = (r: Loose) => {
  r.result = "failed";
  r.evidence[0].result = "failed";
};
const assess = (
  s: WorkflowState,
  level: string,
  factors: string[] = [],
  by = "assessor",
  of: object = {},
) =>
  addEvidence(
    s,
    "T-1",
    { kind: "risk-assessment", ref: "risk.md", by, data: { level, factors, ...of } },
    NOW,
  );

/** T-1 built by dev and dispatched to qa in the guarded stage; nothing is accepted yet. */
function inVerify(requires = REVIEW, stages = stagesOf(requires)): WorkflowState {
  let s: WorkflowState = createState({
    methodology: "kanban",
    config: plain.validateConfig({}),
    stages,
    roles: ROLES,
    now: NOW,
  });
  s = addItem(s, { id: "T-1", title: "T-1" }, "human", NOW);
  s = send(dispatch(s, "dev"));
  s = moveItem(s, "T-1", { stage: stages[1]!.id, status: "todo" }, "dev", NOW);
  return dispatch(s, "qa");
}
/** The same with the subject, a low assessment, the check and the review. */
const ready = (requires = REVIEW) => review(check(assess(subject(inVerify(requires)), "low")));

const acc = (by: string): Accounting => ({
  item: "T-1",
  role: by,
  model: "x",
  tokensIn: 1,
  tokensOut: 1,
  durationMs: 1,
  startedAt: NOW,
  endedAt: NOW,
});
const finish = (s: WorkflowState, meth = m, over: Partial<Handoff> = {}) => {
  const by = getItem(s, "T-1").role ?? "qa";
  const handoff: Handoff = {
    item: "T-1",
    role: by,
    produced: [],
    notes: "n",
    do_not: [],
    open_questions: [],
  };
  return complete(s, meth, Object.assign(handoff, over), acc(by), NOW).state;
};
const approve = (s: WorkflowState, meth: Methodology | undefined = m, by = "human", id = "p1") =>
  decide(s, id, "approve", by, "ok", NOW, meth);
/** The call is refused with this code and message, and the state is as before. */
function refuses(s: WorkflowState, call: (s: WorkflowState) => unknown, re: RegExp, code = "") {
  const before = structuredClone(s);
  assert.throws(
    () => call(deepFreeze(s)),
    (e) =>
      e instanceof WorkflowError &&
      e.code === (code || "rule-violation") &&
      e.rule === "trusted-evidence" &&
      re.test(e.message),
    `expected ${re}`,
  );
  assert.deepEqual(s, before);
}
const trusted = (s: WorkflowState) =>
  s.events.filter((e) => e.type === "gate.trusted").map((e) => e.payload as Loose);
const stageNow = (s: WorkflowState) => getItem(s, "T-1").stage;
const reportsOf = (s: WorkflowState): Loose[] =>
  readExt<Loose>(s, EVIDENCE_KEY)!.items["T-1"].reports;

test("P9: with the check and a review complete() and decide() pass, and gate.trusted names both", () => {
  const s = ready();
  const passed = finish(deepFreeze(s));
  assert.equal(stageNow(passed), "ship");
  const expected = {
    item: "T-1",
    gate: "release",
    // at low risk nobody asked for the review
    reports: [reportsOf(s)[0]!.id],
    subject: readExt<Loose>(s, EVIDENCE_KEY)!.items["T-1"].subjects[0],
    settings: {
      checks: [{ kind: "test-run", harness: [HARNESS] }],
      review: "review",
      hosts: HOSTS,
      integrated: false,
      high: "high",
      requires: ["human"],
      factors: ["irreversible"],
    },
  };
  assert.deepEqual(trusted(passed), [expected]);
  assert.deepEqual(untrustedPasses(passed, OPTIONS), []);

  const high = assess(ready(), "high");
  const waiting = finish(high);
  assert.equal(getItem(waiting, "T-1").status, "awaiting_human");
  assert.deepEqual(trusted(waiting), []);
  const decided = approve(deepFreeze(waiting));
  assert.equal(stageNow(decided), "ship");
  assert.deepEqual(
    trusted(decided)[0]!.reports,
    reportsOf(high).map((r) => r.id),
  );
  assert.deepEqual(untrustedPasses(decided, OPTIONS), []);
});

test("N56, N57: what the worker writes on the item is never trusted", () => {
  const s = assess(subject(inVerify()), "low");
  const produced = [{ kind: "test-run", ref: "x" }];
  refuses(s, (x) => finish(x, m, { produced }), /"test-run" is missing/);
  const data = { accepted: "run-1/d-1/a-1" };
  const invented = addEvidence(s, "T-1", { kind: "test-run", ref: "x", by: "qa", data }, NOW);
  refuses(invented, (x) => finish(x), /"test-run" is missing/);
});

test("needs-review is judged as done is; the other verdicts pass no gate", () => {
  const s = subject(inVerify());
  refuses(s, (x) => finish(x, m, { verdict: "needs-review" }), /is missing/);
  for (const verdict of ["rework", "blocked", "partial"] as const)
    assert.equal(trusted(finish(s, m, { verdict })).length, 0);
  assert.equal(stageNow(finish(ready(), m, { verdict: "needs-review" })), "ship");
});

test("no subject, or an evidence book that was deleted, is a refusal", () => {
  refuses(inVerify(), (x) => finish(x), /no commit and artifact/);
  refuses(writeExt(ready(), EVIDENCE_KEY, undefined), (x) => finish(x), /cannot be read/);
  const { ext: _gone, ...bare } = ready();
  refuses(bare as WorkflowState, (x) => finish(x), /cannot be read/);
});

test("N55: a book or an event that cannot be read is a violation, not a pass", () => {
  for (const book of [null, [], { version: 2, items: {} }])
    refuses(writeExt(ready(), EVIDENCE_KEY, book), (x) => finish(x), /cannot be read/);
  const odd = appendEvent(ready(), "repo.changed", "system", { paths: 1 }, NOW);
  refuses(odd, (x) => finish(x), /cannot be read/);
  const waiting = writeExt(finish(ready(["human"])), EVIDENCE_KEY, null);
  refuses(waiting, (x) => approve(x), /cannot be read/, "gate-unmet");
});

test("N38: evidence of a host that is no longer trusted does not count", () => {
  refuses(ready(), (x) => finish(x, using({ trustedHosts: ["host-2"] })), /host "host-1"/);
  // the host of the evidence, of the report and of the verifier: each one alone
  const changes: ((r: Loose) => void)[] = [
    (r) => (r.evidence[0].provenance.hostId = "host-2"),
    (r) => {
      r.reportedBy.hostId = "host-2";
      r.usage.provenance.hostId = "host-2";
      r.evidence[0].verifier = { actor: "v", role: "qa", hostId: "host-1" };
    },
    (r) => (r.evidence[0].verifier = { actor: "v", role: "qa", hostId: "host-2" }),
  ];
  for (const change of changes) {
    const s = check(assess(subject(inVerify()), "low"), change);
    refuses(s, (x) => finish(x, using({ trustedHosts: ["host-1"] })), /host "host-2"/);
    assert.equal(stageNow(finish(s)), "ship");
  }
});

test("N39: a missing or another harness digest does not count", () => {
  const base = assess(subject(inVerify()), "low");
  const none = check(base, (r) => delete r.evidence[0].harnessDigest);
  refuses(none, (x) => finish(x), /harness that is not pinned/);
  const other = check(base, (r) => (r.evidence[0].harnessDigest = ARTIFACT));
  refuses(other, (x) => finish(x), /harness that is not pinned/);
});

test("N40, N41: at high risk a review by an author, under any role, is refused", () => {
  const base = check(assess(subject(inVerify()), "high"));
  refuses(review(base, DEV), (x) => finish(x), /not independent/);
  refuses(review(base, { role: "qa", actor: "agent-7" }), (x) => finish(x), /not independent/);
  assert.equal(getItem(finish(review(base)), "T-1").status, "awaiting_human");
});

test("N91: an author whose attempt was never accepted does not review their own work", () => {
  const base = assess(subject(inVerify()), "high");
  const alias = { role: "qa", actor: "agent-7" };
  // no report at all, only a dispatch; the check came from somebody else
  const silent = report(base, "test-run", QA);
  refuses(review(silent, alias), (x) => finish(x), /not independent/);
  // the attempt crashed, another agent of the same role finished
  const crashed = report(base, "test-run", { role: "dev", actor: "agent-12" });
  refuses(review(crashed, alias), (x) => finish(x), /not independent/);
  // the report was offered and refused
  assert.throws(() => check(base, (r) => (r.reportedBy.hostId = "evil")));
  assert.equal(getItem(finish(review(silent)), "T-1").status, "awaiting_human");
});

test("N93: who changed the artifact inside the guarded stage does not review it", () => {
  const LEAD = { role: "lead", actor: "agent-9" };
  const commit = "b".repeat(40);
  const onB = (r: Loose) => (r.evidence[0].commit = commit);
  let s = finish(review(check(assess(subject(inVerify()), "high"))));
  s = decide(s, "p1", "reject", "human", "fix", NOW, m);
  s = dispatch(moveItem(s, "T-1", { status: "todo" }, "human", NOW), "lead");
  s = check(subject(s, { commit, by: LEAD }), onB);
  refuses(review(s, LEAD, onB), (x) => finish(x), /not independent/);
  refuses(review(s, { ...LEAD, role: "qa" }, onB), (x) => finish(x), /not independent/);
  assert.equal(getItem(finish(review(s, QA, onB)), "T-1").status, "awaiting_human");
});

test("P17: an author from before a rework reviews what another one made after it", () => {
  const LEAD = { role: "lead", actor: "agent-9" };
  let s = finish(check(assess(subject(inVerify()), "high")), m, { verdict: "rework" });
  s = send(dispatch(s, "lead"), LEAD);
  s = dispatch(moveItem(s, "T-1", { stage: "verify", status: "todo" }, "lead", NOW), "qa");
  s = report(subject(s, { ...OTHER, by: LEAD }), "test-run", LEAD, onOther);
  assert.equal(getItem(finish(review(s, DEV, onOther)), "T-1").status, "awaiting_human");
  refuses(review(s, { ...LEAD, role: "qa" }, onOther), (x) => finish(x), /not independent/);
});

test("N98: a review by a role that the state does not know is refused", () => {
  const s = check(assess(subject(inVerify()), "high"));
  refuses(review(s, { role: "ghost", actor: "agent-66" }), (x) => finish(x), /not independent/);
});

test("N50: a run that did not succeed passes nothing, whatever its evidence says", () => {
  const base = assess(subject(inVerify()), "low");
  for (const result of ["failed", "inconclusive"]) {
    const s = check(base, (r) => (r.result = r.evidence[0].result = result));
    refuses(s, (x) => finish(x), new RegExp(`says ${result}`));
  }
  for (const state of ["timed-out", "crashed", "cancelled"]) {
    // the evidence itself says succeeded
    const s = check(base, (r) => {
      r.state = state;
      delete r.result;
    });
    assert.equal(reportsOf(s)[0]!.evidence[0].result, "succeeded");
    refuses(s, (x) => finish(x), new RegExp(`ended ${state}`));
  }
});

test("N51: a later failure is not hidden by an earlier pass; a later pass repairs it", () => {
  const s = check(ready(), failed);
  refuses(s, (x) => finish(x), /says failed/);
  assert.equal(stageNow(finish(check(s))), "ship");
  const high = review(assess(ready(), "high"), QA, failed);
  refuses(high, (x) => finish(x), /"review" says failed/);
});

test("stale evidence is refused with its reasons", () => {
  const s = editItem(ready(), "T-1", { acceptance: ["b"] }, "human", NOW);
  refuses(s, (x) => finish(x), /"test-run" is stale \(edited\)/);
});

test("integratedGates: the artifact must be integrated and verified again", () => {
  const meth = using({ integratedGates: ["release"] });
  refuses(ready(), (x) => finish(x, meth), /not integrated/);
  const s = subject(ready(), { stage: "integrated" });
  refuses(s, (x) => finish(x, meth), /stale \(integrated\)/);
  assert.equal(stageNow(finish(check(assess(s, "low")), meth)), "ship");
});

test("N62, N63: high, unknown or irreversible risk needs a review and a person", () => {
  const base = check(subject(inVerify()));
  const cases: [string, WorkflowState][] = [
    ["none", base],
    ["high", assess(base, "high")],
    ["critical", assess(base, "critical")],
    ["irreversible", assess(base, "low", ["irreversible"])],
    // an assessor whose level does not count is still heard when it names the danger
    ["by an author", assess(assess(base, "low"), "low", ["irreversible"], "dev")],
    ["earlier", assess(assess(base, "low", ["irreversible"]), "low")],
    ["not independent", assess(base, "low", [], "dev")],
  ];
  for (const [name, s] of cases) {
    refuses(s, (x) => finish(x), /"review" is missing/);
    const next = finish(review(s));
    assert.equal(getItem(next, "T-1").status, "awaiting_human", name);
  }
  for (const level of ["low", "medium"])
    assert.equal(stageNow(finish(assess(base, level))), "ship", level);
  // own levels and factors
  const strict = using({ highRisk: { levels: ["medium", "high", "critical"] } });
  refuses(assess(base, "medium"), (x) => finish(x, strict), /"review" is missing/);
  const factor = using({ highRisk: { irreversibleFactors: ["deploy"] } });
  refuses(assess(base, "low", ["deploy"]), (x) => finish(x, factor), /"review" is missing/);
});

test("N58: a person cannot approve on evidence that became stale; the entry stays open", () => {
  const waiting = finish(ready(["human"]));
  const stale = editItem(waiting, "T-1", { acceptance: ["b"] }, "human", NOW);
  refuses(stale, (x) => approve(x), /stale \(edited\)/, "gate-unmet");
  assert.equal(stale.pending.length, 1);
  // a rejection is never held up, and the evidence can be made again while the entry is open
  assert.equal(
    getItem(decide(stale, "p1", "reject", "human", "no", NOW, m), "T-1").status,
    "blocked",
  );
  assert.equal(stageNow(approve(check(assess(stale, "low")))), "ship");
});

test("a trusted host taken away between question and answer stops the approval", () => {
  const waiting = finish(ready(["human"]));
  refuses(
    waiting,
    (x) => approve(x, using({ trustedHosts: ["host-2"] })),
    /not trusted/,
    "gate-unmet",
  );
});

const ask = (s: WorkflowState, gate?: string) =>
  raisePending(
    s,
    { kind: "gate", item: "T-1", question: "?", ...(gate !== undefined ? { gate } : {}) },
    NOW,
  );

test("N59: another gate name, or none, does not get an item past the guarded stage", () => {
  for (const gate of ["other", undefined]) {
    refuses(ask(inVerify(), gate), (x) => approve(x), /no commit and artifact/, "gate-unmet");
    const ok = approve(ask(ready(), gate));
    assert.equal(stageNow(ok), "ship");
    assert.equal(trusted(ok)[0]!.gate, "release");
    assert.deepEqual(untrustedPasses(ok, OPTIONS), []);
  }
});

test("the guarded gate named from an unguarded stage, or about no item, is judged too", () => {
  let s = inVerify();
  s = moveItem(s, "T-1", { stage: "build", status: "todo" }, "human", NOW);
  refuses(ask(s, "release"), (x) => approve(x), /no commit/, "gate-unmet");
  const loose = raisePending(s, { kind: "gate", gate: "release", question: "?" }, NOW);
  refuses(loose, (x) => approve(x), /about no item/, "gate-unmet");
  // a question that names no guarded gate is not touched
  assert.equal(approve(ask(s, "other")).pending.length, 0);
  assert.equal(
    approve(raisePending(s, { kind: "decision", question: "?" }, NOW)).pending.length,
    0,
  );
});

test("two open questions: the first answer is judged as well, and each pass is confirmed", () => {
  const two = (s: WorkflowState) => ask(ask(s));
  refuses(two(inVerify()), (x) => approve(x), /no commit/, "gate-unmet");
  const one = approve(two(ready()));
  assert.equal(stageNow(one), "verify");
  const both = approve(one, m, "human", "p2");
  assert.equal(stageNow(both), "ship");
  assert.equal(trusted(both).length, 2);
  assert.deepEqual(untrustedPasses(both, OPTIONS), []);
});

test("an item that moved while the entry was open: the recorded approval is judged too", () => {
  const go = (s: WorkflowState) =>
    moveItem(ask(s, "release"), "T-1", { stage: "ship", status: "todo" }, "human", NOW);
  refuses(go(inVerify()), (x) => approve(x), /no commit/, "gate-unmet");
  const after = approve(go(ready()));
  assert.equal(stageNow(after), "ship");
  // the move itself went past the gate, and the later answer does not hide it
  assert.deepEqual(
    untrustedPasses(after, OPTIONS).map((x) => [x.item, x.gate]),
    [["T-1", "release"]],
  );
});

test("authors are those of the stage the item left", () => {
  // qa reviews, then is dispatched in the guarded stage: that makes it no author there
  const s = finish(review(check(assess(subject(inVerify(["human"])), "high"))));
  assert.equal(stageNow(approve(s)), "ship");
});

test("complete() alone passes at high risk when a role may approve; the reviewer is no author", () => {
  const meth = using({ highRisk: { requires: REVIEW } });
  assert.equal(stageNow(finish(review(check(assess(subject(inVerify()), "high"))), meth)), "ship");
});

test("a role cannot answer a question raised by hand at high risk", () => {
  const s = ask(assess(ready(), "high"));
  refuses(s, (x) => approve(x, m, "lead"), /may not approve .* at high risk/, "gate-unmet");
  assert.equal(stageNow(approve(s)), "ship");
  assert.equal(stageNow(approve(ask(ready()), m, "lead")), "ship");
});

test("N60: stages of its own, or a stage that was renamed in the state, are guarded all the same", () => {
  const stages = stagesOf(REVIEW).map((st) => (st.id === "verify" ? { ...st, id: "check" } : st));
  const s = inVerify(REVIEW, stages);
  assert.equal(stageNow(s), "check");
  refuses(s, (x) => finish(x), /no commit/);
});

test("N61: a guarded gate that no stage has is refused at init and at each completion", () => {
  const gone = using({ gates: ["release", "gone"] });
  refuses(ready(), (x) => finish(x, gone), /no stage has the guarded gate "gone"/);
  refuses(finish(ready(["human"])), (x) => approve(x, gone), /"gone"/, "gate-unmet");
  // also when the item is in a stage without a gate, and for a question
  const early = moveItem(inVerify(), "T-1", { stage: "build", status: "in_progress" }, "qa", NOW);
  refuses(early, (x) => finish(x, gone), /"gone"/);
  const asked = { ...early.items["T-1"]!, type: "question" as const };
  refuses({ ...early, items: { "T-1": asked } }, (x) => finish(x, gone), /"gone"/);
  assert.equal(stageNow(finish(early)), "verify");

  const w = withTrustedEvidence(waterfall(), { ...OPTIONS, gates: ["requirements-gate"] });
  assert.throws(
    () => init({ methodology: w, config: {}, now: NOW }),
    (e) => e instanceof WorkflowError && e.rule === "trusted-evidence",
  );
  const input = { config: {}, stages: stagesOf(REVIEW), now: NOW };
  assert.equal(init({ ...input, methodology: m }).state.version, 1);
});

test("a question passes no gate; an item that was made one is stopped before its gates", () => {
  const s = inVerify();
  const born = { ...s, items: { "T-1": { ...getItem(s, "T-1"), type: "question" as const } } };
  const answered = finish(born);
  assert.equal(getItem(answered, "T-1").status, "done");
  assert.deepEqual(untrustedPasses(answered, OPTIONS), []);

  const made = editItem(ready(), "T-1", { type: "question" }, "qa", NOW);
  refuses(made, (x) => finish(x), /was made a question/);
  assert.deepEqual(
    untrustedPasses(finish(made, plain), OPTIONS).map((x) => x.gate),
    ["release"],
  );
  // from an earlier stage it would jump over the gate; after the gate there is nothing to guard
  const at = (stage: string) => moveItem(made, "T-1", { stage, status: "in_progress" }, "qa", NOW);
  refuses(at("build"), (x) => finish(x), /was made a question/);
  assert.equal(getItem(finish(at("ship")), "T-1").status, "done");
});

test("a completion the rule cannot read is a violation", () => {
  for (const payload of [
    undefined,
    {},
    { handoff: { item: "nope" } },
    { handoff: { item: "toString" } },
  ])
    assert.deepEqual(
      validateAction(ready(), m, { type: "item.complete", by: "qa", payload }).map((v) => v.rule),
      ["trusted-evidence"],
    );
});

test("a handoff that changes its verdict after the rules ran is stopped behind the gate", () => {
  let reads = 0;
  const handoff = {
    item: "T-1",
    role: "qa",
    produced: [],
    notes: "n",
    do_not: [],
    open_questions: [],
    // first validate(), then the rule
    get verdict() {
      return ++reads <= 2 ? ("partial" as const) : ("done" as const);
    },
  };
  const s = assess(subject(inVerify()), "low");
  refuses(s, (x) => complete(x, m, handoff, acc("qa"), NOW), /is missing/, "gate-unmet");
});

// oxlint-disable-next-line unicorn/no-array-sort -- no Array#toSorted: the tests run on Node 18
const sorted = (xs: Iterable<string>): string[] => Array.from(xs).sort();
const code = (call: () => unknown): string => {
  try {
    call();
    return "pass";
  } catch (e) {
    return (e as WorkflowError).code;
  }
};
const resolved = (s: WorkflowState) => {
  const p = s.events.filter((e) => e.type === "gate.resolved").at(-1)!.payload as Loose;
  const set = (xs: unknown[]) => sorted(xs.map((x) => JSON.stringify(x)));
  return { requires: set(p.requires), evidence: set(p.evidence), reason: p.reason };
};

test("P10, Q13: it only adds, in both orders with withRiskGate and applied twice, on every risk level", () => {
  const table = {
    low: { requires: [] },
    medium: { requires: REVIEW },
    high: { requires: ["human" as const, ...REVIEW], evidence: ["sbom"] },
    critical: { requires: ["human" as const, ...REVIEW], evidence: ["sbom", "threat-model"] },
  };
  const risk = (x: Methodology) => withRiskGate(x, { gates: ["release"], table });
  const mine = (x: Methodology) => withTrustedEvidence(x, OPTIONS);
  const sbom = (s: WorkflowState) =>
    addEvidence(s, "T-1", { kind: "sbom", ref: "x", by: "qa" }, NOW);
  const seen = new Set<string>();
  for (const level of [undefined, ...LEVELS])
    for (const requires of [[], REVIEW, ["human" as const]])
      for (const trust of [false, true])
        for (const bom of [false, true]) {
          let s = subject(inVerify(requires));
          if (level) s = assess(s, level);
          if (trust) s = review(check(s));
          if (bom) s = sbom(s);
          const name = JSON.stringify({ level, requires, trust, bom });
          const outcome = (x: Methodology) => {
            const c = code(() => finish(s, x));
            return c === "pass" ? getItem(finish(s, x), "T-1").status : c;
          };
          const [none, inner, a, b, own, twice] = [
            plain,
            risk(plain),
            risk(mine(plain)),
            mine(risk(plain)),
            mine(plain),
            mine(mine(plain)),
          ].map(outcome) as [string, string, string, string, string, string];
          seen.add(a);
          assert.equal(a, b, name);
          assert.equal(own, twice, name);
          // passed, waits for a person, refused: never one step easier
          const strict = (x: string) => (x === "todo" ? 0 : x === "awaiting_human" ? 1 : 2);
          assert.ok(strict(a) >= strict(inner), name);
          assert.ok(strict(own) >= strict(none), name);
          if (!trust) assert.equal(a, "rule-violation", name);
          if (strict(a) < 2)
            assert.deepEqual(
              resolved(finish(s, risk(mine(plain)))),
              resolved(finish(s, mine(risk(plain)))),
              name,
            );
        }
  assert.deepEqual(sorted(seen), ["awaiting_human", "gate-unmet", "rule-violation", "todo"]);
});

test("an inner escalateGate that returns less, nothing or nonsense opens nothing", () => {
  const s = review(check(assess(subject(inVerify()), "high")));
  for (const less of [
    undefined,
    {},
    { requires: [], evidence: [], reason: {} },
    { requires: null, evidence: null, reason: null },
    { requires: "none", evidence: 1 },
  ]) {
    const x = withTrustedEvidence({ ...plain, escalateGate: () => less as never }, OPTIONS);
    assert.equal(getItem(finish(s, x), "T-1").status, "awaiting_human");
  }
  const more = { requires: [], evidence: ["sbom"], reason: { why: "x" } };
  const inner = { ...plain, escalateGate: () => more };
  const x = withTrustedEvidence(inner, OPTIONS);
  assert.equal(
    code(() => finish(s, x)),
    "gate-unmet",
  );
  // a gate that is not guarded gets the inner answer as it is
  const gate = { id: "other", requires: [], evidence: [], onFail: { action: "block" as const } };
  assert.equal(x.escalateGate!(s, getItem(s, "T-1"), gate), more);
  assert.deepEqual(resolved(finish(s)).reason, { "trusted-level": "high", "trusted-factor": null });
});

test("every hook of the wrapped methodology keeps running, with its own this", () => {
  const calls: string[] = [];
  const hook = (name: string, at = -1) =>
    // oxlint-disable-next-line func-names
    function (this: unknown, ...args: any[]) {
      assert.equal(this, inner, name);
      calls.push(name);
      return at < 0 ? undefined : args[at];
    };
  const inner = {
    ...plain,
    escalateGate: hook("escalateGate"),
    afterComplete: hook("afterComplete", 0),
    afterDecide: hook("afterDecide", 0),
  } as unknown as Methodology;
  const ruled: Methodology = {
    ...inner,
    rules: [
      {
        id: "mine",
        severity: "error",
        check: () => [{ rule: "mine", severity: "error", message: "no", fix: "no" }],
      },
    ],
  };
  const w = withTrustedEvidence(inner, OPTIONS);
  approve(finish(ready(["human"]), w), w);
  decide(finish(ready(["human"]), w), "p1", "reject", "human", "no", NOW, w);
  assert.deepEqual(calls, [
    "escalateGate",
    "afterComplete",
    "afterDecide",
    "escalateGate",
    "afterComplete",
    "afterDecide",
  ]);
  assert.throws(
    () => finish(ready(), withTrustedEvidence(ruled, OPTIONS)),
    (e) => e instanceof WorkflowError && e.rule === "mine",
  );
  // all other members, also the ones a later wrapper adds, are the same
  const full = { ...withContextGrounding(kanban(), { entry: ["dev"] }), later: () => 1 };
  const kept = withTrustedEvidence(full, OPTIONS) as unknown as Loose;
  const changed = ["rules", "escalateGate", "afterComplete", "afterDecide"];
  for (const [k, v] of Object.entries(full)) if (!changed.includes(k)) assert.equal(kept[k], v, k);
  assert.deepEqual(kept.rules.slice(0, -1), full.rules);
});

test("the event is written before the inner hook runs, and a refused approval never reaches it", () => {
  let seen: string[] = [];
  const spy = (s: WorkflowState) => {
    seen = s.events.slice(-1).map((e) => e.type);
    return s;
  };
  const w = withTrustedEvidence({ ...plain, afterComplete: spy, afterDecide: spy }, OPTIONS);
  finish(ready(), w);
  assert.deepEqual(seen, ["gate.trusted"]);
  const waiting = finish(ready(["human"]), w);
  seen = [];
  approve(waiting, w);
  assert.deepEqual(seen, ["gate.trusted"]);
  seen = [];
  const stale = editItem(waiting, "T-1", { title: "b" }, "human", NOW);
  refuses(stale, (x) => approve(x, w), /stale/, "gate-unmet");
  assert.deepEqual(seen, []);
});

test("options changed after wrapping change nothing", () => {
  const mine = structuredClone(OPTIONS);
  const w = withTrustedEvidence(plain, mine);
  mine.gates.length = 0;
  mine.checks.length = 0;
  mine.trustedHosts.length = 0;
  refuses(subject(inVerify()), (x) => finish(x, w), /is missing/);
  assert.equal(stageNow(finish(ready(), w)), "ship");
});

test("P11: without the wrapper nothing changes, also with the books in the state", () => {
  const s = finish(inVerify(), plain);
  assert.equal(stageNow(s), "ship");
  assert.equal(
    s.events.some((e) => e.type === "gate.trusted" || e.type === "gate.resolved"),
    false,
  );
  assert.equal(stageNow(finish(ready(), plain)), "ship");
});

const found = (s: WorkflowState, since?: number, o = OPTIONS) =>
  untrustedPasses(s, o, since).map((x) => x.gate);

test("N65: decide() or complete() without the wrapper passes, and untrustedPasses names the item", () => {
  const waiting = finish(ready(["human"]));
  for (const meth of [undefined, plain]) {
    const s = decide(waiting, "p1", "approve", "human", "ok", NOW, meth);
    const [x, ...rest] = untrustedPasses(s, OPTIONS);
    assert.deepEqual(rest, []);
    assert.deepEqual([x!.item, x!.gate], ["T-1", "release"]);
    assert.equal(s.events[x!.seq - 1]!.type, "item.transition");
    assert.deepEqual(found(s, x!.seq - 1), ["release"]);
    assert.deepEqual(found(s, last(s)), []);
  }
  assert.deepEqual(found(finish(ready(), plain)), ["release"]);
  // approved, but another question holds the item: the recorded pass alone is found
  assert.deepEqual(found(decide(ask(ask(ready())), "p1", "approve", "human", "", NOW)), [
    "release",
  ]);
});

test("N66: moveItem out of the guarded stage or over it is found; back and dropped are not", () => {
  const s = ready();
  const to = (stage: string, status: any, from = s) =>
    moveItem(from, "T-1", { stage, status }, "human", NOW);
  assert.deepEqual(found(to("ship", "todo")), ["release"]);
  assert.deepEqual(found(to("done", "done")), ["release"]);
  assert.deepEqual(found(to("verify", "done")), ["release"]);
  assert.deepEqual(found(to("build", "todo")), []);
  assert.deepEqual(found(to("done", "done", to("build", "todo"))), ["release"]);
  assert.deepEqual(found(to("ship", "dropped")), []);
  // a later pass that is trusted does not confirm the earlier one
  let again = to("verify", "todo", to("ship", "todo"));
  again = finish(check(dispatch(again, "qa")));
  assert.equal(trusted(again).length, 1);
  assert.deepEqual(found(again), ["release"]);
});

test("untrustedPasses: what it cannot read is listed, not left out", () => {
  const moved = moveItem(ready(), "T-1", { stage: "ship", status: "todo" }, "human", NOW);
  const renamed = {
    ...moved,
    stages: moved.stages.map((st) => (st.id === "verify" ? { ...st, id: "check" } : st)),
  };
  assert.deepEqual(found(renamed), ["?"]);
  // the stage it went to was renamed
  const target = moved.stages.map((st) => (st.id === "ship" ? { ...st, id: "send" } : st));
  assert.deepEqual(found({ ...moved, stages: target }), ["release"]);
  // a confirmed pass stays confirmed after the rename
  const passed = finish(ready());
  assert.deepEqual(found({ ...passed, stages: renamed.stages }), []);
  assert.deepEqual(found(appendEvent(ready(), "item.transition", "x", { id: "T-1" }, NOW)), ["?"]);
  for (const since of [-1, 1.5, Number.NaN, "0"])
    assert.throws(
      () => untrustedPasses(moved, OPTIONS, since as number),
      (e) => e instanceof WorkflowError && e.code === "invalid-input",
    );
  assert.throws(
    () => untrustedPasses(moved, { ...OPTIONS, gates: [] }),
    (e) => e instanceof WorkflowError && e.code === "invalid-input",
  );
});

const OTHER = { commit: "b".repeat(40), artifactDigest: `sha256:${"b".repeat(64)}` };
const onOther = (r: Loose) => Object.assign(r.evidence[0], OTHER);
const changed = (s: WorkflowState, paths: string[], revision = "c".repeat(40)) =>
  appendEvent(s, "repo.changed", "system", { revision, paths }, NOW);

test("N100: a low assessment from before a change no longer lowers the level", () => {
  const before = assess(subject(inVerify()), "low");
  const cases: [string, WorkflowState][] = [
    ["another subject", check(subject(before, OTHER), onOther)],
    ["integrated", check(subject(before, { stage: "integrated" }))],
    ["edited", check(editItem(before, "T-1", { acceptance: ["b"] }, "human", NOW))],
    ["config", check(appendEvent(before, "config.changed", "human", {}, NOW))],
    ["repository", check(changed(before, ["docs/x.md"]))],
    ["no subject yet", check(subject(assess(inVerify(), "low")))],
  ];
  let rejected = decide(finish(ready(["human"])), "p1", "reject", "human", "no", NOW, m);
  rejected = dispatch(moveItem(rejected, "T-1", { status: "todo" }, "human", NOW), "qa");
  cases.push(["a person rejected", check(rejected)]);
  // the same subject after a rework: other evidence follows, the assessment is still the old one
  let reworked = send(dispatch(finish(before, m, { verdict: "rework" }), "dev"));
  reworked = dispatch(
    moveItem(reworked, "T-1", { stage: "verify", status: "todo" }, "dev", NOW),
    "qa",
  );
  cases.push(["reworked", check(check(reworked))]);
  for (const [name, s] of cases) {
    refuses(s, (x) => finish(x), /"review" is (missing|stale)/);
    // P20: assessed again after the change, it counts
    assert.equal(
      stageNow(finish(assess(s, "low"))),
      name === "a person rejected" ? "verify" : "ship",
    );
  }
});

test("P20: what changes nothing for the evidence leaves the assessment as it is", () => {
  const before = check(assess(subject(inVerify()), "low"));
  for (const s of [
    editItem(before, "T-1", { priority: 3 }, "human", NOW),
    changed(before, ["src/a.ts"], COMMIT),
    editItem(
      addItem(before, { id: "T-2", title: "x" }, "human", NOW),
      "T-2",
      { title: "y" },
      "human",
      NOW,
    ),
  ])
    assert.equal(stageNow(finish(s)), "ship");
});

test("N19: another plan of the item makes its check stale and its low assessment out of date", () => {
  const plan = (s: WorkflowState) => {
    const { status } = getItem(s, "T-1");
    const to = (x: WorkflowState, now: typeof status): WorkflowState => ({
      ...x,
      items: { ...x.items, "T-1": { ...getItem(x, "T-1"), status: now } },
    });
    const input = {
      item: "T-1",
      by: "human",
      operator: { by: "human", reason: "a bug", class: "bug-fix" as const },
    };
    const source = { profiles: [sampleProfile()], active: ["sample@1"] };
    // only the plan is under test: the move that comes before a plan is not in the log
    return to(value(recordPlan(to(s, "review"), input, source, () => [], NOW)).state, status);
  };
  const level = (s: WorkflowState) =>
    m.escalateGate!(s, getItem(s, "T-1"), s.stages[1]!.gate!)!.reason["trusted-level"];
  const s = plan(ready());
  assert.deepEqual([level(ready()), level(s)], ["low", "critical"]);
  refuses(s, (x) => finish(x), /"test-run" is stale \(config-changed\)/);
  // a new run is not enough: what the assessment was made of is another task now
  refuses(check(s), (x) => finish(x), /"review" is stale/);
  assert.equal(level(assess(s, "low")), "low");
  assert.equal(stageNow(finish(assess(check(s), "low"))), "ship");
});

test("N101: after each event an assessment is out of date exactly when evidence is stale", () => {
  const kinds: string[] = JSON.parse(
    readFileSync(new URL("../../test/api-surface.json", import.meta.url), "utf8"),
  ).eventKinds;
  assert.ok(kinds.length > 50);
  const base = check(assess(subject(inVerify()), "low"));
  const seen = { stale: 0, fresh: 0 };
  // an `item.evidence` event always comes with its entry; alone it is refused, see N102
  for (const kind of kinds.filter((k) => k !== "item.evidence"))
    for (const over of [
      {},
      { id: "T-2", item: "T-2" },
      { changed: ["priority"] },
      { changed: ["role"] },
      { revision: COMMIT },
      { dodChanged: false },
    ]) {
      const payload = {
        id: "T-1",
        item: "T-1",
        changed: ["title"],
        revision: "c",
        paths: ["q"],
        ...over,
      };
      const s = appendEvent(base, kind, "x", payload, NOW);
      const read = trustedEvidence(s, getItem(s, "T-1"), "verify");
      // an event of the book without its record cannot be read at all
      if (!read.ok) continue;
      const stale = read.value.items[0]!.stale.length > 0;
      const gate = s.stages[1]!.gate!;
      const { reason } = m.escalateGate!(s, getItem(s, "T-1"), gate)!;
      assert.equal(
        reason["trusted-level"],
        stale ? "critical" : "low",
        `${kind} ${JSON.stringify(over)}`,
      );
      seen[stale ? "stale" : "fresh"]++;
    }
  assert.ok(seen.stale > 20 && seen.fresh > 100, JSON.stringify(seen));
});

test("N101: a book that cannot be read means critical", () => {
  const base = check(assess(subject(inVerify()), "low"));
  const level = (s: WorkflowState) =>
    m.escalateGate!(s, getItem(s, "T-1"), s.stages[1]!.gate!)!.reason["trusted-level"];
  assert.equal(level(base), "low");
  assert.equal(level(writeExt(base, EVIDENCE_KEY, null)), "critical");
});

test("N102: an assessment whose event is missing or of another entry does not lower the level", () => {
  const base = check(subject(inVerify()));
  const entry = getItem(assess(base, "low"), "T-1").evidence.at(-1)!;
  const put = (s: WorkflowState, evidence: (typeof entry)[]) => ({
    ...s,
    items: { "T-1": { ...getItem(s, "T-1"), evidence } },
  });
  const old = getItem(base, "T-1").evidence;
  refuses(put(base, [...old, entry]), (x) => finish(x), /"review" is missing/);
  // the entry takes the place of another one that was recorded in time
  const note = addEvidence(base, "T-1", { kind: "note", ref: "n", by: "qa" }, NOW);
  refuses(put(note, [...old, entry]), (x) => finish(x), /"review" is missing/);
  const kind = addEvidence(base, "T-1", { ...entry, kind: "note" }, NOW);
  refuses(put(kind, [...old, entry]), (x) => finish(x), /"review" is missing/);
  const other = addEvidence(base, "T-1", { ...entry, ref: "other.md" }, NOW);
  refuses(put(other, [...old, entry]), (x) => finish(x), /"review" is missing/);
});

test("P20: entries from before there were events do not hide a current assessment", () => {
  const s = check(assess(subject(inVerify()), "low"));
  const item = getItem(s, "T-1");
  const evidence = [{ kind: "note", ref: "old", by: "qa", at: NOW }, ...item.evidence];
  assert.equal(stageNow(finish({ ...s, items: { "T-1": { ...item, evidence } } })), "ship");
});

test("N103: a danger or a higher level counts, however old and whoever named it", () => {
  const first = subject(inVerify());
  const after = (s: WorkflowState) => check(assess(subject(s, OTHER), "low"), onOther);
  assert.equal(stageNow(finish(after(assess(first, "low")))), "ship");
  for (const old of [
    assess(first, "high"),
    assess(first, "critical", [], "dev"),
    assess(first, "low", ["irreversible"]),
  ])
    refuses(after(old), (x) => finish(x), /"review" is missing/);
  // also from before a rework
  let s = finish(assess(first, "high"), m, { verdict: "rework" });
  s = send(dispatch(s, "dev"));
  s = dispatch(moveItem(s, "T-1", { stage: "verify", status: "todo" }, "dev", NOW), "qa");
  refuses(after(s), (x) => finish(x), /"review" is missing/);
});

test("N104: of two runs decided on one position the one dispatched last decides", () => {
  const base = assess(subject(inVerify()), "low");
  const since = last(base);
  const bad = check(check(base, undefined, { since }), failed, { since });
  refuses(bad, (x) => finish(x), /"test-run" says failed/);
  const good = check(check(base, failed, { since }), undefined, { since });
  assert.deepEqual(trusted(finish(good))[0]!.reports, [reportsOf(good)[1]!.id]);
});

/** Two attempts, `a` dispatched before `b`; `b` reports first. */
const crossed = (a?: (r: Loose) => void, b?: (r: Loose) => void) => {
  let s = assess(subject(inVerify()), "low");
  for (const id of ["early", "late"]) s = send(s, DEV, id, ["test-run"]);
  const since = last(s) - 2;
  return check(check(s, b, { attemptId: "late", since }), a, { attemptId: "early", since });
};

test("N105: a pass that was dispatched first and arrives last does not hide a newer failure", () => {
  const empty = (r: Loose) => Object.assign(r, { result: "failed", evidence: [] });
  refuses(crossed(undefined, failed), (x) => finish(x), /"test-run" says failed/);
  refuses(crossed(undefined, empty), (x) => finish(x), /"test-run" is missing: the last run/);
  // and the other way round the late report of an old failure hides no newer pass
  assert.equal(stageNow(finish(crossed(failed))), "ship");
  assert.equal(stageNow(finish(crossed(empty))), "ship");
});

test("N117: a run decided early and dispatched last decides", () => {
  const base = assess(subject(inVerify()), "low");
  const since = last(base);
  const later = appendEvent(base, "daily", "x", {}, NOW);
  refuses(check(check(later), failed, { since }), (x) => finish(x), /"test-run" says failed/);
  assert.equal(stageNow(finish(check(check(later, failed), undefined, { since }))), "ship");
});

test("N106, P21: when the newest run is stale no older one decides", () => {
  const scoped = { scope: ["src"] };
  const base = check(assess(subject(inVerify()), "low"), undefined, scoped);
  const empty = (r: Loose) => {
    r.result = "failed";
    r.evidence = [];
  };
  for (const change of [undefined, failed, empty]) {
    // the assessment is made again, so only the check is in question
    const s = assess(changed(check(base, change), ["docs/x.md"]), "low");
    refuses(s, (x) => finish(x), /"test-run" is stale \(repo-changed\)/);
    assert.equal(stageNow(finish(check(s))), "ship");
  }
  // P21: a stale failure from before the deciding pass is over
  const old = changed(check(assess(subject(inVerify()), "low"), empty), ["docs/x.md"]);
  assert.equal(stageNow(finish(check(assess(old, "low")))), "ship");
});

test("N107: a newer run that ended badly without evidence speaks against its kinds", () => {
  const ends: [string, (r: Loose) => void][] = [
    ...["failed", "inconclusive"].map((x): [string, (r: Loose) => void] => [
      x,
      (r) => (r.result = x),
    ]),
    ...["timed-out", "crashed", "cancelled"].map((x): [string, (r: Loose) => void] => [
      x,
      (r) => {
        r.state = x;
        delete r.result;
      },
    ]),
  ];
  for (const [name, end] of ends) {
    const empty = (r: Loose) => {
      end(r);
      r.evidence = [];
    };
    for (const kinds of [undefined, ["test-run"]])
      refuses(
        check(ready(), empty, kinds ? { kinds } : {}),
        (x) => finish(x),
        new RegExp(`"test-run" is missing: the last run ended ${name}`),
      );
    // it was sent for something else, or for nothing
    for (const kinds of [["lint"], []])
      assert.equal(stageNow(finish(check(ready(), empty, { kinds }))), "ship", name);
    const high = check(assess(ready(), "high"), empty, { kinds: ["review"] });
    refuses(high, (x) => finish(x), /"review" is missing: the last run ended/);
  }
});

test("N112: a pass under other settings than those asked for is listed", () => {
  const weak = using({ checks: [{ kind: "test-run", harness: [ARTIFACT] }] });
  const s = check(
    assess(subject(inVerify()), "low"),
    (r) => (r.evidence[0].harnessDigest = ARTIFACT),
  );
  const passed = finish(s, weak);
  assert.equal(stageNow(passed), "ship");
  assert.deepEqual(found(passed), ["release"]);
  const good = finish(ready());
  assert.deepEqual(found(good), []);
  for (const over of [
    { trustedHosts: ["host-1"] },
    { review: { kind: "audit" } },
    { integratedGates: ["release"] },
    { highRisk: { levels: ["critical" as const] } },
    { highRisk: { irreversibleFactors: ["deploy"] } },
    { highRisk: { requires: REVIEW } },
  ])
    assert.deepEqual(found(good, 0, { ...OPTIONS, ...over }), ["release"], JSON.stringify(over));
  // twice wrapped: one of the two is what is asked for
  assert.deepEqual(
    found(finish(ready(), withTrustedEvidence(using({ trustedHosts: ["host-1"] }), OPTIONS))),
    [],
  );
});

test("the rule speaks for completions only, and a gate that is not guarded is not judged", () => {
  const s = ready();
  const rule = m.rules.find((r) => r.id === "trusted-evidence")!;
  assert.deepEqual(rule.check(s, { type: "ceremony.plan", by: "x", payload: {} } as never), []);
  const stages = s.stages.map((x) =>
    x.id === "ship"
      ? {
          ...x,
          gate: { id: "deploy", requires: [], evidence: [], onFail: { action: "block" as const } },
        }
      : x,
  );
  const shipped = dispatch(finish({ ...s, stages }), "qa");
  const done = finish(editItem(shipped, "T-1", { title: "all is stale" }, "human", NOW));
  assert.equal(stageNow(done), "done");
  assert.equal(trusted(done).length, 1);
});

test("N114, P27: an assessment that names another artifact does not lower the level", () => {
  const first = check(subject(inVerify()));
  const of = (name: string, level = "low") =>
    assess(first, level, [], "assessor", { subject: name });
  for (const name of [OTHER.commit, OTHER.artifactDigest, "", "HEAD", COMMIT.slice(0, 12)])
    refuses(of(name), (x) => finish(x), /"review" is missing/);
  for (const name of [COMMIT, ARTIFACT]) assert.equal(stageNow(finish(of(name))), "ship");
  // it still raises the level
  refuses(assess(of(OTHER.commit, "high"), "low"), (x) => finish(x), /"review" is missing/);
});

test("P26: a review inside the author's run opens the gate on the stage of the work", () => {
  const [build, verify, ...rest] = stagesOf([]);
  const { gate, ...plainVerify } = verify!;
  const stages = [{ ...plainVerify, id: "ready" }, { ...build!, gate: gate! }, ...rest];
  let s: WorkflowState = createState({
    methodology: "kanban",
    config: plain.validateConfig({}),
    stages,
    roles: ROLES,
    now: NOW,
  });
  s = addItem(s, { id: "T-1", title: "T-1" }, "human", NOW);
  s = moveItem(
    editItem(s, "T-1", { role: "dev" }, "system", NOW),
    "T-1",
    { stage: "build", status: "in_progress" },
    "dev",
    NOW,
  );
  s = check(subject(send(s)));
  assert.equal(getItem(finish(review(s)), "T-1").status, "awaiting_human");
  // N113: sent for more than the review, or for nobody knows what
  for (const sent of [{}, { kinds: ["review", "test-run"] }])
    refuses(report(s, "review", QA, undefined, sent), (x) => finish(x), /not independent/);
});

test("D35: of two results of one run for one kind the one listed last is taken", () => {
  const base = assess(subject(inVerify()), "low");
  const two = (first: string, second: string) =>
    check(base, (r) => {
      const [e] = r.evidence;
      r.evidence = [
        { ...e, ref: "ci/1", harnessDigest: first },
        { ...e, ref: "ci/2", harnessDigest: second },
      ];
    });
  const loose = `sha256:${"9".repeat(64)}`;
  assert.equal(stageNow(finish(two(loose, HARNESS))), "ship");
  refuses(two(HARNESS, loose), (x) => finish(x), /harness that is not pinned/);
});

// ---- levels and further reviews (#63) ----------------------------------

const LINT = { kind: "lint", harness: [HARNESS] };
const lint = (s: WorkflowState, change: (r: Loose) => void = () => {}) =>
  report(s, "lint", DEV, (r) => {
    r.evidence[0].harnessDigest = HARNESS;
    change(r);
  });
/** An independent review of another kind. */
const audit = (s: WorkflowState, who = QA, change?: (r: Loose) => void, kind = "audit") =>
  report(s, kind, who, change, { kinds: [kind] });
/** Passes the gate, by a person where one is asked for. */
const through = (s: WorkflowState, meth: Methodology) => {
  const next = finish(s, meth);
  return getItem(next, "T-1").status === "awaiting_human" ? approve(next, meth) : next;
};
const at = (level: string, factors: string[] = []) =>
  review(check(assess(subject(inVerify()), level, factors)));

test("N24: a check is asked from its level on, and with an irreversible factor up to high", () => {
  const from = (level: (typeof LEVELS)[number]) =>
    using({ checks: [...OPTIONS.checks, { ...LINT, from: level }] });
  const missing = /"lint" is missing/;
  const asked = (level: string, meth: Methodology, factors?: string[]) => {
    refuses(at(level, factors), (x) => finish(x, meth), missing);
    assert.equal(stageNow(through(lint(at(level, factors)), meth)), "ship", level);
    refuses(lint(at(level, factors), failed), (x) => finish(x, meth), /"lint" says failed/);
  };
  LEVELS.forEach((of, i) =>
    LEVELS.forEach((level, k) => {
      if (k >= i) asked(level, from(of));
      else if (level !== "high") assert.equal(stageNow(through(at(level), from(of))), "ship");
    }),
  );
  assert.equal(stageNow(through(at("high"), from("critical"))), "ship");
  for (const of of ["medium", "high"] as const) asked("low", from(of), ["irreversible"]);
  // the factor makes it high risk, not critical
  assert.equal(stageNow(through(at("low", ["irreversible"]), from("critical"))), "ship");
});

test("N24: a harness that is not pinned does not count for a check with a level either", () => {
  const meth = using({ checks: [...OPTIONS.checks, { ...LINT, from: "medium" }] });
  const other = lint(at("medium"), (r) => (r.evidence[0].harnessDigest = ARTIFACT));
  refuses(other, (x) => finish(x, meth), /"lint" ran on a harness that is not pinned/);
});

test("N24: a level that nobody knows asks for everything", () => {
  const meth = using({
    checks: [...OPTIONS.checks, { ...LINT, from: "critical" }],
    reviews: [{ kind: "audit", from: "critical" }],
  });
  const s = review(check(subject(inVerify())));
  const all = /"lint" is missing.*"audit" is missing/;
  refuses(s, (x) => finish(x, meth), all);
  for (const level of ["none", "LOW", "constructor"])
    refuses(assess(s, level), (x) => finish(x, meth), all);
  // the word of an author and that of an assessment of another artifact do not lower it
  refuses(assess(s, "low", [], "dev"), (x) => finish(x, meth), all);
  const of = { subject: "b".repeat(40) };
  refuses(assess(s, "low", [], "assessor", of), (x) => finish(x, meth), all);
  assert.equal(stageNow(finish(assess(s, "low"), meth)), "ship");
});

test("N25: a further review is asked from its level on and is independent of every author", () => {
  const meth = using({ reviews: [{ kind: "audit", from: "medium" }] });
  assert.equal(stageNow(finish(at("low"), meth)), "ship");
  const s = at("medium");
  refuses(s, (x) => finish(x, meth), /"audit" is missing/);
  const dependent = /the review by ".*" is not independent/;
  refuses(audit(s, DEV), (x) => finish(x, meth), dependent);
  refuses(audit(s, { role: "lead", actor: DEV.actor }), (x) => finish(x, meth), dependent);
  refuses(audit(s, { role: "ghost", actor: "x" }), (x) => finish(x, meth), dependent);
  refuses(audit(s, QA, failed), (x) => finish(x, meth), /"audit" says failed/);
  const done = finish(deepFreeze(audit(s)), meth);
  // below high risk no person is asked
  assert.equal(stageNow(done), "ship");
  // the main review is there, but nobody asked for it
  const [tests, , further] = reportsOf(done);
  assert.deepEqual(trusted(done)[0]!.reports, [tests!.id, further!.id]);
});

test("N25: one author among the reviewers is one too many", () => {
  const meth = using({ reviews: [{ kind: "audit", from: "low" }] });
  const s = check(assess(subject(inVerify()), "high"));
  const dependent = /not independent/;
  refuses(audit(review(s), DEV), (x) => finish(x, meth), dependent);
  refuses(audit(review(s, DEV)), (x) => finish(x, meth), dependent);
  // the kind of one review does not stand for the other
  refuses(audit(s), (x) => finish(x, meth), /"review" is missing/);
  assert.equal(stageNow(through(audit(review(s)), meth)), "ship");
});

test("N26: the main review is asked at high risk whatever its level, and earlier when it says so", () => {
  const from = (level: "low" | "medium" | "high" | "critical") =>
    using({ review: { kind: "review", from: level } });
  const s = (level: string, factors: string[] = []) =>
    check(assess(subject(inVerify()), level, factors));
  const missing = /"review" is missing/;
  refuses(s("high"), (x) => finish(x, from("critical")), missing);
  refuses(s("low", ["irreversible"]), (x) => finish(x, from("critical")), missing);
  assert.equal(stageNow(finish(s("medium"), from("critical"))), "ship");
  assert.equal(stageNow(finish(s("low"), from("medium"))), "ship");
  refuses(s("medium"), (x) => finish(x, from("medium")), missing);
  refuses(s("low"), (x) => finish(x, from("low")), missing);
  refuses(review(s("medium"), DEV), (x) => finish(x, from("medium")), /not independent/);
  assert.equal(stageNow(finish(review(s("medium")), from("medium"))), "ship");
});

test("the levels of the rows change nothing about when a person is asked", () => {
  const meth = using({
    checks: [...OPTIONS.checks, { ...LINT, from: "medium" }],
    review: { kind: "review", from: "low" },
    reviews: [{ kind: "audit", from: "low" }],
  });
  for (const level of LEVELS)
    for (const factors of [[], ["irreversible"]]) {
      const s = assess(subject(inVerify()), level, factors);
      const ask = (x: Methodology) => x.escalateGate!(s, getItem(s, "T-1"), s.stages[1]!.gate!);
      assert.deepEqual(ask(meth), ask(m));
    }
});

test("an assessment that is lowered between two reviews does not take the second one away", () => {
  const meth = using({ reviews: [{ kind: "audit", from: "high" }] });
  const first = review(check(assess(subject(inVerify()), "high")));
  refuses(assess(first, "low"), (x) => finish(x, meth), /"audit" is missing/);
  refuses(assess(first, "low", [], "qa"), (x) => finish(x, meth), /"audit" is missing/);
  assert.equal(stageNow(through(audit(assess(first, "low")), meth)), "ship");
});

test("a run sent for a review and a check at once makes its worker an author of both reviews", () => {
  // the gate is on the stage of the work, so the reviewers are sent into the run of the author
  const [build, verify, ...rest] = stagesOf([]);
  const { gate, ...open } = verify!;
  const stages: Stage[] = [{ ...build!, gate: gate! }, open, ...rest];
  const start = () => {
    let s: WorkflowState = createState({
      methodology: "kanban",
      config: plain.validateConfig({}),
      stages,
      roles: ROLES,
      now: NOW,
    });
    s = addItem(s, { id: "T-1", title: "T-1" }, "human", NOW);
    return check(assess(subject(dispatch(s, "dev")), "low"));
  };
  const both: Partial<TrustedEvidenceOptions> = {
    review: { kind: "review", from: "low" },
    reviews: [{ kind: "audit", from: "low" }],
  };
  const LEAD = { role: "lead", actor: "agent-9" };
  const sent = (kinds: string[] | undefined) =>
    report(audit(start(), LEAD), "review", QA, undefined, kinds ? { kinds } : {});
  assert.equal(stageNow(finish(sent(["review"]), using(both))), "verify");
  // sent for a further review too: without that one in the settings it was more than the review
  for (const kinds of [
    undefined,
    ["review", "test-run"],
    ["review", "audit"],
    ["review", "audit", "lint"],
  ])
    refuses(sent(kinds), (x) => finish(x, using(both)), /review by "qa" is not independent/);
  // a kind that is no review of these options frees nobody
  const one = using({ review: { kind: "review", from: "low" } });
  assert.equal(stageNow(finish(sent(["review"]), one)), "verify");
  refuses(sent(["review", "audit"]), (x) => finish(x, one), /not independent/);
});

test("N27: settings with and without the new fields do not confirm each other", () => {
  const variants: Partial<TrustedEvidenceOptions>[] = [
    {},
    { checks: [{ ...OPTIONS.checks[0]!, from: "low" }] },
    { checks: [...OPTIONS.checks, { ...LINT, from: "high" }] },
    { checks: [...OPTIONS.checks, { ...LINT, from: "critical" }] },
    { review: { kind: "review", from: "medium" } },
    { review: { kind: "review", from: "high" } },
    { reviews: [{ kind: "audit", from: "medium" }] },
    { reviews: [{ kind: "audit", from: "high" }] },
    { reviews: [{ kind: "design", from: "high" }] },
  ];
  for (const [i, given] of variants.entries()) {
    const passed = finish(at("low"), using(given));
    assert.equal(stageNow(passed), "ship");
    for (const [k, asked] of variants.entries())
      assert.deepEqual(found(passed, 0, { ...OPTIONS, ...asked }), i === k ? [] : ["release"]);
  }
});

test("a person cannot approve when a further review became stale or went missing", () => {
  const meth = using({ reviews: [{ kind: "audit", from: "medium" }] });
  const waiting = finish(audit(at("high")), meth);
  assert.equal(getItem(waiting, "T-1").status, "awaiting_human");
  refuses(changed(waiting, ["src"]), (x) => approve(x, meth), /"audit" is stale/, "gate-unmet");
  assert.equal(stageNow(approve(waiting, meth)), "ship");
});

// ---- a failed look, and the risk of one's own work (#61, D35b and D41a) ----

const LEAD = { role: "lead", actor: "agent-9" };
const ASSESSOR = { role: "assessor", actor: "agent-20" };
/** The check passed; nobody has assessed the item, so the level is critical. */
const checked = () => check(subject(inVerify()));
const LEVELLED = using({
  checks: [...OPTIONS.checks, { ...LINT, from: "medium" }],
  reviews: [{ kind: "audit", from: "medium" }],
});
const lintOnly = (s: WorkflowState, change: (r: Loose) => void = () => {}) =>
  report(
    s,
    "lint",
    DEV,
    (r) => {
      r.evidence[0].harnessDigest = HARNESS;
      change(r);
    },
    { kinds: ["lint"] },
  );
type Look = (s: WorkflowState, change?: (r: Loose) => void) => WorkflowState;
/** Kinds that a low level does not ask for. */
const LOOKS: [string, Look][] = [
  ["review", (s, change) => review(s, LEAD, change)],
  ["audit", (s, change) => audit(s, LEAD, change)],
  ["lint", lintOnly],
];
const says = (kind: string, result = "failed") =>
  new RegExp(
    `"${kind}" says ${result} in run "run-1/d-1/x-\\d+", which ended ${result}, and no newer`,
  );

test("N123: a failed look counts at the gate, also when the level found does not ask for it", () => {
  assert.equal(stageNow(finish(assess(checked(), "low"), LEVELLED)), "ship");
  for (const [kind, look] of LOOKS) {
    for (const by of ["assessor", "human"])
      refuses(
        assess(look(checked(), failed), "low", [], by),
        (x) => finish(x, LEVELLED),
        says(kind),
      );
    refuses(look(assess(checked(), "low"), failed), (x) => finish(x, LEVELLED), says(kind));
    const unsure = look(checked(), (r) => {
      r.result = "inconclusive";
      r.evidence[0].result = "inconclusive";
    });
    refuses(assess(unsure, "low"), (x) => finish(x, LEVELLED), says(kind, "inconclusive"));
  }
});

test("N123: a failed look stops the approval of a person, whatever the level is by then", () => {
  for (const [kind, look] of LOOKS) {
    const waiting = finish(audit(lintOnly(review(checked()))), LEVELLED);
    assert.equal(getItem(waiting, "T-1").status, "awaiting_human");
    const s = assess(look(waiting, failed), "low");
    refuses(s, (x) => approve(x, LEVELLED), says(kind), "gate-unmet");
    // the question stays open, and a newer run leads out
    assert.equal(stageNow(approve(look(s), LEVELLED)), "ship", kind);
  }
});

test("N124: a failed look that is stale by another plan, a rework or a config still counts", () => {
  const events: [string, object][] = [
    ["profile.resolved", { item: "T-1" }],
    ["item.rework", { id: "T-1" }],
    ["config.changed", {}],
    ["repo.changed", { revision: "c".repeat(40), paths: ["src"] }],
  ];
  for (const [kind, look] of LOOKS)
    for (const [type, payload] of events) {
      const s = appendEvent(look(checked(), failed), type, "x", payload, NOW);
      refuses(assess(check(s), "low"), (x) => finish(x, LEVELLED), says(kind));
    }
  const same = subject(review(checked(), LEAD, failed), { stage: "integrated" });
  refuses(assess(check(same), "low"), (x) => finish(x, LEVELLED), says("review"));
});

const PRESENT = { commit: COMMIT, artifactDigest: ARTIFACT };
/** The check of the subject that is recorded now, and a low assessment of it. */
const lowOn = (s: WorkflowState, of: typeof OTHER) =>
  assess(
    check(s, (r) => Object.assign(r.evidence[0], of)),
    "low",
  );

test("N128: another subject in between does not take a failed look away", () => {
  for (const [kind, look] of LOOKS) {
    const onB = subject(look(checked(), failed), OTHER);
    // a good look at B says nothing of A
    const good = look(onB, onOther);
    assert.equal(stageNow(finish(lowOn(good, OTHER), LEVELLED)), "ship", kind);
    for (const s of [onB, good]) {
      const back = subject(s);
      refuses(lowOn(back, PRESENT), (x) => finish(x, LEVELLED), says(kind));
      assert.equal(stageNow(finish(lowOn(look(back), PRESENT), LEVELLED)), "ship", kind);
    }
    // a failure that was answered on A stays answered
    const answered = subject(subject(look(look(checked(), failed)), OTHER));
    assert.equal(stageNow(finish(lowOn(answered, PRESENT), LEVELLED)), "ship", kind);
  }
});

test("N134: a failed look counts on every later artifact until a new look at that one", () => {
  for (const [kind, look] of LOOKS) {
    const s = look(checked(), failed);
    const built = [
      subject(s, OTHER),
      subject(appendEvent(s, "item.rework", "x", { id: "T-1" }, NOW), OTHER),
      subject(subject(s, { ...OTHER, commit: "c".repeat(40) }), OTHER),
      // answered on the old artifact, which is not the present one
      subject(look(s), OTHER),
    ];
    for (const next of built) {
      refuses(lowOn(next, OTHER), (x) => finish(x, LEVELLED), says(kind));
      assert.equal(stageNow(finish(lowOn(look(next, onOther), OTHER), LEVELLED)), "ship", kind);
    }
  }
  // no failed look, so another artifact asks for nothing
  const none = lowOn(subject(review(checked(), LEAD), OTHER), OTHER);
  assert.equal(stageNow(finish(none, LEVELLED)), "ship");
  // a run that ended badly and whose evidence is good counts too
  const ended = subject(
    review(checked(), LEAD, (x) => (x.result = "failed")),
    OTHER,
  );
  refuses(lowOn(ended, OTHER), (x) => finish(x, LEVELLED), /"review" says succeeded in run/);
});

test("N129: the same artifact under another commit, or the same commit with another artifact", () => {
  for (const part of [{ commit: OTHER.commit }, { artifactDigest: OTHER.artifactDigest }]) {
    const near = { ...PRESENT, ...part };
    const onNear = (r: Loose) => Object.assign(r.evidence[0], near);
    for (const [kind, look] of LOOKS) {
      const s = subject(look(checked(), failed), near);
      refuses(lowOn(s, near), (x) => finish(x, LEVELLED), says(kind));
      assert.equal(stageNow(finish(lowOn(look(s, onNear), near), LEVELLED)), "ship", kind);
      // a pass of the near one is no pass of the present one
      const passed = subject(look(s, onNear));
      refuses(lowOn(passed, PRESENT), (x) => finish(x, LEVELLED), says(kind));
    }
  }
});

test("N130: what a level asks for does not come back to life with an old subject", () => {
  const asks = using({
    checks: [...OPTIONS.checks, { ...LINT, from: "low" }],
    review: { kind: "review", from: "low" },
    reviews: [{ kind: "audit", from: "low" }],
  });
  const all = () => audit(lintOnly(review(checked(), LEAD)), LEAD);
  assert.equal(stageNow(finish(assess(all(), "low"), asks)), "ship");
  for (const [kind, look] of LOOKS)
    for (const before of [all(), look(all(), failed)]) {
      let s = subject(subject(before, OTHER));
      for (const [other, again] of LOOKS) if (other !== kind) s = again(s);
      const stale = new RegExp(`"${kind}" is stale \\(other-subject\\)`);
      refuses(lowOn(s, PRESENT), (x) => finish(x, asks), stale);
      assert.equal(stageNow(finish(lowOn(look(s), PRESENT), asks)), "ship", kind);
    }
});

test("N125: only a newer run that is good answers a failed look", () => {
  const no = (s: WorkflowState, kind: string, meth = LEVELLED) =>
    refuses(assess(s, "low"), (x) => finish(x, meth), says(kind));
  // the author of the item answers no review of it
  no(review(review(checked(), LEAD, failed), DEV), "review");
  no(audit(audit(checked(), LEAD, failed), DEV), "audit");
  no(
    lintOnly(lintOnly(checked(), failed), (r) => (r.evidence[0].harnessDigest = ARTIFACT)),
    "lint",
  );
  // the run says failed and its evidence says succeeded
  const ended = review(review(checked(), LEAD, failed), LEAD, (r) => (r.result = "failed"));
  refuses(assess(ended, "low"), (x) => finish(x, LEVELLED), /"review" says succeeded in run/);
  const other = review(
    review(checked(), LEAD, failed),
    LEAD,
    (r) => (r.evidence[0].provenance.hostId = "host-2"),
  );
  no(other, "review", using({ trustedHosts: ["host-1"] }));
  // a pass that was sent first and reports last is not newer
  const before = checked();
  const since = last(before);
  const early = send(before, LEAD, "early", ["review"]);
  no(
    report(review(early, LEAD, failed), "review", LEAD, undefined, { attemptId: "early", since }),
    "review",
  );
});

const failedOn = (r: Loose) => {
  failed(r);
  onOther(r);
};

test("P31: one newer good run of the kind leads out of a failed look", () => {
  for (const [kind, look] of LOOKS) {
    const s = look(checked(), failed);
    assert.equal(stageNow(finish(assess(look(s), "low"), LEVELLED)), "ship", kind);
    // answered is answered, also when a later change makes both runs stale
    const later = appendEvent(look(s), "config.changed", "x", {}, NOW);
    assert.equal(stageNow(finish(assess(check(later), "low"), LEVELLED)), "ship", kind);
    // on the repaired artifact, and after a second failure
    const next = look(look(subject(s, OTHER), failedOn), onOther);
    assert.equal(stageNow(finish(lowOn(next, OTHER), LEVELLED)), "ship", kind);
  }
});

test("P31: a run that crashed without evidence is no failed look", () => {
  for (const state of ["crashed", "timed-out", "cancelled"]) {
    const s = review(checked(), LEAD, (r) => {
      r.state = state;
      delete r.result;
      r.evidence = [];
    });
    assert.equal(stageNow(finish(assess(s, "low"), LEVELLED)), "ship", state);
  }
});

test("N133: a run sent for a review that ended failed is a failed look, whatever its evidence says", () => {
  for (const [kind, look] of LOOKS.filter(([k]) => k !== "lint"))
    for (const result of ["failed", "inconclusive"]) {
      const ended = (evidence?: Loose[]) =>
        look(checked(), (r) => {
          r.result = result;
          if (evidence) r.evidence = evidence;
        });
      const again = `in run "run-1/d-1/x-\\d+", which ended ${result}, and no newer`;
      for (const [s, word] of [
        [ended(), "succeeded"],
        [ended([]), "nothing"],
      ] as const) {
        refuses(
          assess(s, "low"),
          (x) => finish(x, LEVELLED),
          new RegExp(`"${kind}" says ${word} ${again}`),
        );
        assert.equal(stageNow(finish(assess(look(s), "low"), LEVELLED)), "ship", "one new look");
      }
      // it answers no failure either, and is one after a good look
      const late = look(look(checked()), (r) => (r.result = result));
      refuses(assess(late, "low"), (x) => finish(x, LEVELLED), new RegExp(again));
    }
});

test("N133: a failed run that nobody sent for the review, with evidence of it or without", () => {
  const run = (kinds: string[] | undefined, kind: string) =>
    assess(
      // the check again, for a run with an unknown purpose speaks against it too
      check(report(checked(), kind, LEAD, (r) => (r.result = "failed"), kinds ? { kinds } : {})),
      "low",
    );
  // what it was sent for is not known, and it brought a review
  refuses(run(undefined, "review"), (x) => finish(x, LEVELLED), /"review" says succeeded in run/);
  refuses(run(["review", "audit"], "review"), (x) => finish(x, LEVELLED), /"audit" says nothing/);
  assert.equal(stageNow(finish(run(undefined, "notes"), LEVELLED)), "ship");
  assert.equal(stageNow(finish(run(["notes"], "review"), LEVELLED)), "ship");
});

const levelOf = (s: WorkflowState, meth = m) =>
  meth.escalateGate!(s, getItem(s, "T-1"), s.stages.find((x) => x.gate)!.gate!)!.reason[
    "trusted-level"
  ];
/** The gate is on the stage of the work, so everyone who is sent there is sent into the author's run. */
const inWork = () => {
  const [build, verify, ...rest] = stagesOf([]);
  const { gate, ...open } = verify!;
  const s: WorkflowState = createState({
    methodology: "kanban",
    config: plain.validateConfig({}),
    stages: [{ ...build!, gate: gate! }, open, ...rest],
    roles: ROLES,
    now: NOW,
  });
  return check(subject(dispatch(addItem(s, { id: "T-1", title: "T-1" }, "human", NOW), "dev")));
};
const unreviewed = /"review" is missing/;
/** A second registered role that may assess. */
const withSecond = (s: WorkflowState) => {
  const second = { ...s.roles["assessor"]!, id: "second" };
  return { ...s, roles: { ...s.roles, second } } as WorkflowState;
};

test("N126: who delivered the artifact does not lower its risk, under any actor", () => {
  // nobody delivered anything yet, so there is nothing to assess
  assert.equal(levelOf(assess(inVerify(), "low")), "critical");
  for (const actor of [ASSESSOR.actor, "agent-21"]) {
    const by = { ...ASSESSOR, actor };
    const s = assess(check(subject(inVerify(), { by })), "low");
    assert.equal(levelOf(s), "critical");
    refuses(s, (x) => finish(x), unreviewed);
    // also one who delivered the same commit earlier, and another one integrated it
    const merged = subject(subject(inVerify(), { by }), { stage: "integrated", by: LEAD });
    refuses(assess(check(merged), "low"), (x) => finish(x), unreviewed);
  }
});

test("N126: who was sent into the run of the author does not lower the risk", () => {
  assert.equal(stageNow(finish(assess(inWork(), "low"))), "verify");
  for (const kinds of [undefined, [], ["test-run"], ["review", "test-run"], ["audit"]]) {
    const s = assess(send(inWork(), ASSESSOR, undefined, kinds), "low");
    assert.equal(levelOf(s), "critical", String(kinds));
    refuses(s, (x) => finish(x), unreviewed);
  }
  // sent for the main review and nothing else: that is no work on the item
  assert.equal(levelOf(assess(send(inWork(), ASSESSOR, undefined, ["review"]), "low")), "low");
});

const AUDITED = using({ reviews: [{ kind: "audit", from: "medium" }] });

test("N131: a further review in the settings makes nobody independent who was sent for it", () => {
  for (const kinds of [["audit"], ["review", "audit"]]) {
    const helped = send(inWork(), QA, undefined, kinds);
    // the helper brings the main review afterwards
    const s = audit(review(assess(helped, "high")), LEAD);
    refuses(s, (x) => finish(x, AUDITED), /review by "qa" is not independent/);
    refuses(s, (x) => finish(x), /review by "qa" is not independent/);
    const low = assess(send(inWork(), ASSESSOR, undefined, kinds), "low");
    assert.equal(levelOf(low, AUDITED), "critical", String(kinds));
  }
  // nor does one further review free the worker of another one
  const two = using({
    reviews: [
      { kind: "audit", from: "medium" },
      { kind: "design", from: "critical" },
    ],
  });
  // and who was sent for the main one is a maker for a further one too
  for (const kind of ["design", "review"]) {
    const s = audit(send(assess(inWork(), "medium"), QA, undefined, [kind]), QA);
    refuses(s, (x) => finish(x, two), /review by "qa" is not independent/);
  }
});

test("P33: a further review inside the author's run counts, and another role brings the main one", () => {
  const medium = audit(assess(inWork(), "medium"), QA);
  assert.equal(stageNow(finish(medium, AUDITED)), "verify");
  const high = audit(assess(inWork(), "high"), QA);
  refuses(review(high), (x) => finish(x, AUDITED), /review by "qa" is not independent/);
  const waiting = finish(review(high, LEAD), AUDITED);
  assert.equal(getItem(waiting, "T-1").status, "awaiting_human");
  assert.equal(stageNow(approve(waiting, AUDITED)), "verify");
});

test("N131: property: one review more never opens a gate and never lowers a level", () => {
  const pick = seeded(61);
  const one = <T>(xs: readonly T[]): T => xs[pick(xs.length)]!;
  const KINDS = ["review", "audit", "design", "lint"];
  const seen = { refused: 0, passed: 0, stricter: 0 };
  for (let i = 0; i < 1500; i++) {
    const rest = ["review", "audit", "design"];
    const kinds = [3, 2, 1].flatMap((n) => rest.splice(pick(n), 1));
    const row = (kind: string) => ({ kind, from: one(LEVELS) });
    const further = kinds.slice(2, 2 + pick(2)).map(row);
    const given = {
      review: pick(2) ? row(kinds[0]!) : { kind: kinds[0]! },
      ...(further.length ? { reviews: further } : {}),
    };
    const small = using(given);
    const large = using({ ...given, reviews: [...further, row(kinds[1]!)] });
    let s = pick(2) ? inWork() : checked();
    for (let n = pick(6); n > 0; n--) {
      const who = { role: one(["qa", "lead", "assessor"]), actor: one(["a-1", "a-2", "agent-7"]) };
      const sent = one([undefined, [one(KINDS)], [one(KINDS)], [one(KINDS), one(KINDS)]]);
      if (pick(3) === 0) s = send(s, who, undefined, sent && [...new Set(sent)]);
      else {
        const kind = one(kinds);
        const change = pick(5) ? undefined : failed;
        s = report(s, kind, who, change, sent ? { kinds: [kind] } : {});
      }
    }
    s = assess(s, one(LEVELS), [], one(["qa", "lead", "assessor", "human"]));
    const opens = (meth: Methodology) => {
      try {
        finish(s, meth);
        return true;
      } catch (e) {
        assert.ok(e instanceof WorkflowError);
        return false;
      }
    };
    const [before, after] = [opens(small), opens(large)];
    assert.ok(before || !after, `case ${i}: the larger settings open what the smaller refuse`);
    assert.equal(levelOf(s, large), levelOf(s, small), `case ${i}`);
    seen[after ? "passed" : before ? "stricter" : "refused"]++;
  }
  for (const [name, n] of Object.entries(seen)) assert.ok(n > 50, `${name}: ${n}`);
});

test("P32: an independent assessor or a person lowers what a maker could not", () => {
  const s = assess(check(subject(inVerify(), { by: ASSESSOR })), "low");
  refuses(s, (x) => finish(x), unreviewed);
  assert.equal(stageNow(finish(assess(s, "low", [], "human"))), "ship");
  assert.equal(stageNow(finish(assess(withSecond(s), "low", [], "second"))), "ship");
  // or the review and the person that the level asks for
  assert.equal(stageNow(through(review(s), m)), "ship");
  // sent into the guarded stage behind the work: the same role may review there too
  assert.equal(levelOf(assess(send(checked(), ASSESSOR), "low")), "low");
});

test("N132: the author's actor does not lower the risk under a second role", () => {
  const s = withSecond(send(checked(), { ...ASSESSOR, actor: DEV.actor }));
  const low = assess(s, "low");
  assert.equal(levelOf(low), "critical");
  refuses(low, (x) => finish(x), unreviewed);
  // the role still raises it, and a person or a third role leads out
  assert.equal(levelOf(assess(assess(s, "high"), "low", [], "human")), "high");
  for (const by of ["human", "second"])
    assert.equal(stageNow(finish(assess(low, "low", [], by))), "ship", by);
});

test("P32: a maker still raises the level", () => {
  const made = check(subject(inVerify(), { by: ASSESSOR }));
  for (const level of ["high", "critical"]) {
    const s = assess(assess(made, level), "low", [], "human");
    assert.equal(levelOf(s), level);
    refuses(s, (x) => finish(x), unreviewed);
  }
});
