import { test } from "node:test";
import assert from "node:assert/strict";
import {
  ARTIFACT,
  COMMIT,
  sampleAttempt,
  sampleDispatch,
  sampleReport,
} from "../common/adlc/fixtures.ts";
import type { Checked } from "../common/adlc/types.ts";
import { deepFreeze } from "../common/deep-freeze.ts";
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
import { acceptExecution, EVIDENCE_KEY, recordDispatch, recordSubject } from "./evidence-state.ts";
import { readExt, writeExt } from "./ext.ts";
import { withContextGrounding, withRiskGate } from "./policies.ts";
import { withTrustedEvidence, type TrustedEvidenceOptions } from "./trusted-evidence.ts";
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
const send = (s: WorkflowState, worker = DEV, attemptId = `x-${++attempts}`) => {
  const attempt = { runId: "run-1", dispatchId: "d-1", itemId: "T-1", attemptId };
  return value(recordDispatch(s, { attempt, worker }, NOW));
};
/** Accepts the report of a new attempt that was dispatched now. */
function report(
  s: WorkflowState,
  kind: string,
  who: { role: string; actor: string },
  change: (r: Loose) => void = () => {},
): WorkflowState {
  const attemptId = `x-${++attempts}`;
  const d = sampleDispatch();
  const a = sampleAttempt();
  const r = sampleReport() as unknown as Loose;
  Object.assign(d.identity, who, { attemptId });
  Object.assign(r.identity, who, { attemptId });
  a.ref.attemptId = attemptId;
  d.reservation.key = `run-1/d-1/${attemptId}`;
  d.revisions.workflowRevision = `seq:${last(s)}`;
  const e = r.evidence[0];
  Object.assign(e, { kind, attemptId, ref: `ci/${attemptId}` });
  delete e.verifier;
  if (kind === "test-run") e.harnessDigest = HARNESS;
  change(r);
  const ctx = { dispatch: d, attempt: a, trustedHosts: HOSTS };
  return value(acceptExecution(send(s, who, attemptId), r as never, ctx, NOW)).state;
}
const check = (s: WorkflowState, change?: (r: Loose) => void) => report(s, "test-run", DEV, change);
const review = (s: WorkflowState, who = QA, change?: (r: Loose) => void) =>
  report(s, "review", who, change);
const failed = (r: Loose) => {
  r.result = "failed";
  r.evidence[0].result = "failed";
};
const assess = (s: WorkflowState, level: string, factors: string[] = [], by = "assessor") =>
  addEvidence(
    s,
    "T-1",
    { kind: "risk-assessment", ref: "risk.md", by, data: { level, factors } },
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
  const commit = "b".repeat(40);
  const onB = (r: Loose) => (r.evidence[0].commit = commit);
  let s = finish(check(assess(subject(inVerify()), "high")), m, { verdict: "rework" });
  s = send(dispatch(s, "lead"), LEAD);
  s = dispatch(moveItem(s, "T-1", { stage: "verify", status: "todo" }, "lead", NOW), "qa");
  s = report(subject(s, { commit, by: LEAD }), "test-run", LEAD, onB);
  assert.equal(getItem(finish(review(s, DEV, onB)), "T-1").status, "awaiting_human");
  refuses(review(s, { ...LEAD, role: "qa" }, onB), (x) => finish(x), /not independent/);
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
  assert.equal(stageNow(finish(check(s), meth)), "ship");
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
  assert.equal(stageNow(approve(check(stale))), "ship");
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

test("an approved change request that jumps to the end is no delivery; leaving the gate still is", () => {
  const as = (s: WorkflowState, stage: string) => {
    const item = { ...getItem(s, "T-1"), type: "change-request" as const };
    const from = moveItem(
      { ...s, items: { "T-1": item } },
      "T-1",
      { stage, status: "todo" },
      "human",
      NOW,
    );
    return moveItem(from, "T-1", { stage: "done", status: "done" }, "human", NOW);
  };
  assert.deepEqual(found(as(ready(), "build")), []);
  assert.deepEqual(found(as(ready(), "verify")), ["release"]);
});

test("a move past two guarded gates needs a confirmation of each", () => {
  const stages = stagesOf(REVIEW);
  stages[2]!.gate = { ...stages[1]!.gate!, id: "deploy" };
  const both = { ...OPTIONS, gates: ["release", "deploy"] };
  const s = moveItem(inVerify(REVIEW, stages), "T-1", { stage: "done", status: "done" }, "x", NOW);
  assert.deepEqual(found(s, 0, both), ["release", "deploy"]);
  const one = appendEvent(s, "gate.trusted", "system", { item: "T-1", gate: "deploy" }, NOW);
  assert.deepEqual(found(one, 0, both), ["release"]);
});
