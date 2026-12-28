import { test } from "node:test";
import assert from "node:assert/strict";
import type { AttemptRecord } from "../common/adlc/attempt.ts";
import { failsKind } from "../common/adlc/acceptance.ts";
import { RELEVANT_ITEM_FIELDS } from "../common/adlc/canonical.ts";
import {
  ARTIFACT,
  COMMIT,
  sampleAttempt,
  sampleDispatch,
  sampleReport,
} from "../common/adlc/fixtures.ts";
import type { Checked, DispatchEnvelope, ExecutionReport } from "../common/adlc/types.ts";
import { recordRepoChange } from "../common/context/repo-change.ts";
import { deepFreeze } from "../common/deep-freeze.ts";
import { sampleProfile } from "../common/profiles/fixtures.ts";
import { complete } from "../core/complete.ts";
import { decide, raisePending } from "../core/gates.ts";
import { freshEvidence } from "../core/items/evidence.ts";
import { moveItem } from "../core/items/move.ts";
import { addItem, editItem, getItem } from "../core/items/record.ts";
import { changeConfig, init } from "../core/methodology.ts";
import { next as dispatchNext } from "../core/brief.ts";
import { appendEvent, createState } from "../core/state.ts";
import type { ItemPatch, Methodology, Role, Stage, WorkflowState } from "../core/types.ts";
import { kanban } from "../methodologies/kanban/index.ts";
import { scrum } from "../methodologies/scrum/index.ts";
import { validate, workflowStateSchema } from "../schema/index.ts";
import {
  acceptExecution,
  EVIDENCE_KEY,
  recordDispatch,
  recordSubject,
  trustedEvidence,
} from "./evidence-state.ts";
import { readExt, writeExt } from "./ext.ts";
import { recordPlan } from "./profile-plan.ts";

type Loose = Record<string, any>;
const T0 = "2026-12-18T00:00:00.000Z";
const NOW = "2026-12-18T00:20:00.000Z";
const OTHER = "f".repeat(40);
const OTHER_ARTIFACT = `sha256:${"c".repeat(64)}`;
const HOSTS = ["host-1"];

// the rules of kanban are not under test; the events are the ones core and common really write
const { afterConfigChange: _hook, ...plain } = kanban();
const m: Methodology = { ...plain, rules: [] };
const role = (id: string, capabilities: Role["capabilities"]): Role => ({
  id,
  name: id,
  modelTier: "small",
  capabilities,
  canApprove: ["release"],
  inputs: [],
  outputs: [],
  do_not: [],
});
const stages: Stage[] = [
  { id: "build", name: "Build", entryPolicy: [], exitPolicy: [] },
  {
    id: "verify",
    name: "Verify",
    entryPolicy: [],
    exitPolicy: [],
    gate: { id: "release", requires: ["human"], evidence: [], onFail: { action: "block" } },
  },
  { id: "done", name: "Done", entryPolicy: [], exitPolicy: [] },
];
const base = (): WorkflowState => {
  let s = createState({
    methodology: "kanban",
    config: m.validateConfig({}),
    stages,
    roles: [role("dev", ["deliver"]), role("qa", ["review", "approve-gate"])],
    now: T0,
  });
  for (const id of ["T-1", "T-2"]) {
    s = addItem(s, { id, title: id, role: "dev" }, "human", T0);
    s = moveItem(s, id, { status: "in_progress" }, "dev", T0);
  }
  return s;
};
const last = (s: WorkflowState) => s.events.at(-1)!.seq;
const problems = (c: Checked<unknown>) =>
  c.ok ? [] : c.rejections.map((r) => `${r.code} ${r.path}`);
const value = <T>(c: Checked<T>): T => {
  assert.ok(c.ok, problems(c).join(", "));
  return c.value;
};
const subject = (s: WorkflowState, over: Loose = {}) =>
  recordSubject(
    s,
    {
      item: "T-1",
      commit: COMMIT,
      artifactDigest: ARTIFACT,
      stage: "delivered",
      hostId: "host-1",
      by: { actor: "agent-7", role: "dev" },
      ...over,
    },
    HOSTS,
    NOW,
  );
/** The documents of one attempt that was dispatched at the position `since`. */
interface Run {
  report: ExecutionReport;
  ctx: { dispatch: DispatchEnvelope; attempt: AttemptRecord; trustedHosts: string[]; scope?: any };
}
const run = (since: number, id: Loose = {}, change: (r: Loose) => void = () => {}): Run => {
  const dispatch = sampleDispatch();
  const attempt = sampleAttempt();
  const report = sampleReport();
  Object.assign(dispatch.identity, id);
  Object.assign(report.identity, id);
  const { runId, dispatchId, itemId, attemptId } = dispatch.identity;
  attempt.ref = { runId, dispatchId, itemId, attemptId };
  dispatch.reservation.key = `${runId}/${dispatchId}/${attemptId}`;
  dispatch.revisions.workflowRevision = `seq:${since}`;
  for (const e of report.evidence) {
    e.attemptId = attemptId;
    delete e.verifier;
  }
  change(report as unknown as Loose);
  return { report, ctx: { dispatch, attempt, trustedHosts: HOSTS } };
};
/** The host's record that it is about to start the attempt of `r`. */
const send = (s: WorkflowState, r: Run, over: Loose = {}) => {
  const { runId, dispatchId, itemId, attemptId, actor, role } = r.ctx.dispatch.identity;
  const attempt = { runId, dispatchId, itemId, attemptId };
  return recordDispatch(s, { attempt, worker: { actor, role }, ...over }, NOW);
};
const accept = (s: WorkflowState, r: Run) => acceptExecution(s, r.report, r.ctx, NOW);
/** Records the dispatch where that is possible, then offers the report. */
const take = (s: WorkflowState, r: Run) => {
  const sent = send(s, r);
  return accept(sent.ok ? sent.value : s, r);
};
const added = (s: WorkflowState, r: Run) => {
  const got = value(take(s, r));
  assert.equal(got.added, true);
  return got.state;
};
/** T-1 delivered and its test run accepted; `since` is the position of its dispatch. */
const accepted = (scope?: string[]) => {
  const s = base();
  const r = run(last(s));
  if (scope) r.ctx.scope = scope;
  return added(value(subject(s)), r);
};
const judged = (s: WorkflowState, item = "T-1", stage = "verify") =>
  value(trustedEvidence(s, getItem(s, item), stage));
const stale = (s: WorkflowState, item = "T-1") => judged(s, item).items.map((x) => x.stale);
/** T-1 waits in the gated stage: a run from now on is no run of an author. */
const verifying = (s: WorkflowState) =>
  moveItem(s, "T-1", { stage: "verify", status: "todo" }, "dev", NOW);
const book = (s: WorkflowState) => readExt<Loose>(s, EVIDENCE_KEY)!;

test("an accepted report is stored in the book, on the item and in one event; the state stays valid", () => {
  const s0 = value(subject(base()));
  const r = run(last(s0));
  const s1 = value(send(deepFreeze(s0), r));
  const s = added(deepFreeze(s1), deepFreeze(r));
  const [report] = book(s).items["T-1"].reports;
  assert.equal(report.id, "run-1/d-1/a-1");
  const events = s.events.slice(s1.events.length);
  assert.deepEqual(
    events.map((e) => e.type),
    ["evidence.accepted", "item.evidence"],
  );
  assert.equal(report.seq, events[0]!.seq);
  assert.deepEqual(events[0]!.payload, {
    item: "T-1",
    ...report,
  });
  assert.deepEqual(getItem(s, "T-1").evidence, [
    { kind: "test-run", ref: "ci/run/1", by: "dev", at: NOW, data: { accepted: report.id } },
  ]);
  assert.deepEqual(validate(workflowStateSchema, s), []);
  assert.deepEqual(stale(s), [[]]);
});

test("recordSubject: the same again changes nothing, another one is appended", () => {
  const s1 = value(subject(deepFreeze(base())));
  assert.equal(s1.events.at(-1)!.type, "evidence.subject");
  assert.equal(value(subject(deepFreeze(s1))), s1);
  const s2 = value(subject(s1, { artifactDigest: OTHER_ARTIFACT }));
  const { subjects } = book(s2).items["T-1"];
  assert.deepEqual(
    subjects.map((x: Loose) => [x.artifactDigest, x.seq, x.at]),
    [
      [ARTIFACT, last(s1), NOW],
      [OTHER_ARTIFACT, last(s2), NOW],
    ],
  );
});

test("an integrated commit goes back to delivered only as another commit", () => {
  const s = value(subject(value(subject(base())), { stage: "integrated" }));
  assert.deepEqual(problems(subject(deepFreeze(s))), ["unsupported-transition /stage"]);
  assert.deepEqual(problems(subject(s, { artifactDigest: OTHER_ARTIFACT })), [
    "unsupported-transition /stage",
  ]);
  assert.equal(value(subject(s, { stage: "integrated" })), s);
  assert.equal(judged(value(subject(s, { commit: OTHER }))).subject!.stage, "delivered");
});

test("recordSubject refuses a wrong shape, an unknown item and a host that is not trusted", () => {
  const s = deepFreeze(base());
  const cases: [Loose, string][] = [
    [{ item: "T-9" }, "unknown-key /item"],
    [{ item: "__proto__" }, "unknown-key /item"],
    [{ item: undefined }, "unknown-key /item"],
    [{ commit: "abc" }, "invalid-shape /commit"],
    [{ artifactDigest: "abc" }, "invalid-shape /artifactDigest"],
    [{ stage: "merged" }, "invalid-shape /stage"],
    ...[
      undefined,
      null,
      "agent-7",
      { actor: "a" },
      { actor: "", role: "dev" },
      { actor: "agent-7\u3164", role: "dev" },
      { actor: "a", role: "a/b" },
    ].map((x): [Loose, string] => [{ by: x }, "invalid-shape /by"]),
    [{ hostId: "host-2" }, "forged-attestation /hostId"],
    [{ hostId: "" }, "forged-attestation /hostId"],
  ];
  for (const [over, problem] of cases) assert.deepEqual(problems(subject(s, over)), [problem]);
  const by = { actor: "agent-7", role: "dev" };
  const good = { item: "T-1", commit: COMMIT, artifactDigest: ARTIFACT, hostId: "host-1", by };
  const input = { ...good, stage: "delivered" as const };
  const at = (x: unknown, hosts: unknown, now: unknown) =>
    problems(recordSubject(s, x as typeof input, hosts as string[], now as string));
  assert.deepEqual(at(input, undefined, NOW), ["invalid-shape /trustedHosts"]);
  assert.deepEqual(at(input, "host-1", NOW), ["invalid-shape /trustedHosts"]);
  assert.deepEqual(at(input, [""], NOW), ["invalid-shape /trustedHosts"]);
  assert.deepEqual(at(input, HOSTS, undefined), ["invalid-shape /now"]);
  assert.deepEqual(at(null, HOSTS, NOW), ["invalid-shape /"]);
  assert.deepEqual(at({ ...input, note: () => 1 }, HOSTS, NOW), ["invalid-shape /"]);
});

test("N36, D30: the subject comes from the book; one given by the caller is not read", () => {
  const s = base();
  const r = run(last(s));
  Object.assign(r.ctx, {
    subject: { commit: COMMIT, artifactDigest: ARTIFACT, stage: "delivered", seq: 1 },
    expected: { commit: COMMIT, artifactDigest: ARTIFACT },
  });
  assert.deepEqual(problems(take(deepFreeze(s), r)), ["invalid-shape /subject"]);
  const other = value(subject(s, { commit: OTHER, artifactDigest: OTHER_ARTIFACT }));
  assert.deepEqual(problems(take(deepFreeze(other), r)), [
    "stale-evidence /evidence/0/commit",
    "wrong-artifact /evidence/0/artifactDigest",
  ]);
});

test("the steps run in the order of the spec", () => {
  const s = value(subject(base()));
  const bad = run(last(s), {}, (r) => {
    r.evidence[0].commit = OTHER;
    r.evidence[0].kind = "policy:x";
  });
  bad.ctx.dispatch.revisions.workflowRevision = "seq:999999";
  bad.ctx.scope = ["../x"];
  const broken = writeExt(s, EVIDENCE_KEY, null);
  const unknown = run(last(s), { itemId: "T-9" });
  assert.deepEqual(problems(take(broken, unknown)), ["invalid-shape /book"]);
  assert.deepEqual(problems(take(s, unknown)), ["unknown-key /dispatch/identity/itemId"]);
  const closed = moveItem(base(), "T-1", { stage: "done", status: "done" }, "dev", T0);
  assert.deepEqual(problems(take(closed, bad)), ["unsupported-transition /item/status"]);
  assert.deepEqual(problems(take(base(), bad)), ["invalid-shape /subject"]);
  assert.deepEqual(problems(take(accepted(), bad)), ["unsupported-transition /identity/attemptId"]);
  assert.deepEqual(problems(take(s, bad)), ["stale-evidence /evidence/0/commit"]);
  bad.report.evidence[0]!.commit = COMMIT;
  assert.deepEqual(problems(take(s, bad)), [
    "invalid-shape /evidence/0/kind",
    "invalid-shape /dispatch/revisions/workflowRevision",
  ]);
  bad.report.evidence[0]!.kind = "test-run";
  bad.ctx.dispatch.revisions.workflowRevision = `seq:${last(s)}`;
  assert.deepEqual(problems(take(s, bad)), ["invalid-shape /scope"]);
});

test("a dispatch position after the record of the dispatch is refused", () => {
  const s = deepFreeze(value(subject(base())));
  assert.deepEqual(problems(take(s, run(last(s)))), []);
  // its own dispatch record is the event after the last one
  assert.deepEqual(problems(take(s, run(last(s) + 2))), [
    "invalid-shape /dispatch/revisions/workflowRevision",
  ]);
});

test("a malformed context, time or report is refused, never thrown", () => {
  const s = deepFreeze(value(subject(base())));
  const good = run(last(s));
  const at = (report: unknown, ctx: unknown, now: unknown) =>
    problems(acceptExecution(s, report as ExecutionReport, ctx as Run["ctx"], now as string));
  assert.deepEqual(at(good.report, null, NOW), ["invalid-shape /dispatch"]);
  assert.deepEqual(at(good.report, { ...good.ctx, dispatch: {} }, NOW), [
    "invalid-shape /dispatch",
  ]);
  assert.deepEqual(at(good.report, good.ctx, undefined), ["invalid-shape /now"]);
  assert.deepEqual(at(null, good.ctx, NOW), ["invalid-shape /"]);
  assert.deepEqual(
    at(() => 1, good.ctx, NOW),
    ["invalid-shape /"],
  );
  assert.deepEqual(at({ ...good.report, identity: null }, good.ctx, NOW), [
    "invalid-shape /identity",
  ]);
  assert.deepEqual(at(good.report, { ...good.ctx, trustedHosts: undefined }, NOW), [
    "invalid-shape /trustedHosts",
  ]);
});

test("P8, N52: one report is stored once; another one for the attempt is refused", () => {
  const s0 = base();
  const r = run(last(s0));
  const s = deepFreeze(added(value(subject(s0)), r));
  // the host's attempt is over by now, and the item stands for something else
  r.ctx.attempt = { ...r.ctx.attempt, state: "completed", result: "succeeded" };
  assert.deepEqual(take(s, r), { ok: true, value: { state: s, added: false } });
  assert.equal(value(take(s, r)).state, s);
  const moved = value(subject(s, { commit: OTHER }));
  assert.equal(value(take(moved, r)).state, moved);
  const other = run(last(s0), {}, (x) => (x.evidence[0].ref = "ci/run/2"));
  assert.deepEqual(problems(take(s, other)), ["unsupported-transition /identity/attemptId"]);
});

test("an attempt stored for one item is not accepted for another one", () => {
  const early = accepted();
  assert.deepEqual(problems(take(early, run(last(early), { itemId: "T-2" }))), [
    "invalid-shape /subject",
  ]);
  const s = value(subject(accepted(), { item: "T-2" }));
  const r = run(last(s), { itemId: "T-2" });
  assert.deepEqual(problems(take(s, r)), ["unsupported-transition /identity/attemptId"]);
  // the dispatch of T-2 with the stored report of T-1
  const mixed = { report: run(last(s)).report, ctx: r.ctx };
  assert.deepEqual(problems(take(s, mixed)), ["unsupported-transition /identity/attemptId"]);
});

test("N50, D37: only a succeeded report gives an item entry; each outcome stays what it is", () => {
  const s = value(subject(base()));
  const outcomes: [string, (r: Loose) => void][] = [
    ["failed", (r) => (r.result = "failed")],
    ["inconclusive", (r) => (r.result = "inconclusive")],
    ...["timed-out", "cancelled", "crashed"].map((state): [string, (r: Loose) => void] => [
      state,
      (r) => {
        r.state = state;
        delete r.result;
      },
    ]),
  ];
  for (const [outcome, change] of outcomes) {
    // the evidence itself succeeded: the report's outcome decides
    const next = added(s, run(last(s), {}, change));
    assert.equal(judged(next).items[0]!.report.outcome, outcome);
    assert.deepEqual(getItem(next, "T-1").evidence, [], outcome);
    assert.equal(next.events.length, s.events.length + 2);
  }
});

test("what is checked is what is stored when a report has getters", () => {
  const s = value(subject(base()));
  const r = run(last(s), {}, (x) => {
    let reads = 0;
    Object.defineProperty(x.evidence[0], "kind", {
      enumerable: true,
      get: () => (reads++ < 1 ? "test-run" : "risk-assessment"),
    });
  });
  const next = added(s, r);
  assert.equal(getItem(next, "T-1").evidence[0]!.kind, "test-run");
  assert.equal(judged(next).items[0]!.evidence.kind, "test-run");
});

test("N54: a scope path that is not repository-relative is refused", () => {
  const s = deepFreeze(value(subject(base())));
  for (const path of ["../x", "/x", "a//b", "./a", "a\\b", "C:/a", " a", "a/"]) {
    const r = run(last(s));
    r.ctx.scope = ["src/a.ts", path];
    assert.deepEqual(problems(take(s, r)), ["invalid-shape /scope"], path);
  }
  const empty = run(last(s));
  empty.ctx.scope = [];
  assert.deepEqual(problems(take(s, empty)), ["invalid-shape /scope"]);
});

test("N42, P5, P7: rework makes the evidence of this item stale and no other; it stays readable", () => {
  let s = value(subject(accepted(), { item: "T-2" }));
  s = added(s, run(last(s), { itemId: "T-2", dispatchId: "d-2" }));
  const reworked = complete(
    s,
    m,
    {
      item: "T-1",
      role: "dev",
      verdict: "rework",
      produced: [],
      notes: "again",
      do_not: [],
      open_questions: [],
    },
    {
      item: "T-1",
      role: "dev",
      model: "x",
      tokensIn: 1,
      tokensOut: 1,
      durationMs: 1,
      startedAt: T0,
      endedAt: T0,
    },
    NOW,
  ).state;
  assert.deepEqual(stale(reworked), [["reworked"]]);
  assert.deepEqual(stale(reworked, "T-2"), [[]]);
  const integrated = value(subject(reworked, { commit: OTHER, stage: "integrated" }));
  const [first] = judged(integrated).items;
  assert.deepEqual(first!.stale, ["reworked", "other-subject", "integrated"]);
  assert.equal(first!.report.commit, COMMIT);
  assert.equal(first!.evidence.verifier.actor, "agent-7");
  assert.equal(book(integrated).items["T-1"].subjects[0].commit, COMMIT);
});

test("N43: a person's rejection makes evidence stale although no item.rework is written", () => {
  let s = moveItem(accepted(), "T-1", { stage: "verify", status: "review" }, "dev", NOW);
  s = raisePending(s, { kind: "gate", item: "T-1", gate: "release", question: "ok?" }, NOW);
  const id = s.pending[0]!.id;
  const s2 = decide(s, id, "reject", "human", "not good", NOW, m);
  assert.equal(
    s2.events.some((e) => e.type === "item.rework"),
    false,
  );
  assert.equal(freshEvidence(s2, getItem(s2, "T-1")).length, 1, "core alone still counts it");
  assert.deepEqual(stale(s2), [["reworked"]]);
  assert.deepEqual(stale(decide(s, id, "approve", "human", "good", NOW, m)), [[]]);
});

test("N44, N45: integration needs a new validation, also with the same bytes", () => {
  const s = value(subject(accepted(), { stage: "integrated" }));
  assert.deepEqual(stale(s), [["integrated"]]);
  const again = added(s, run(last(s), { dispatchId: "d-2" }));
  assert.deepEqual(stale(again), [["integrated"], []]);
});

test("N69: evidence stays stale when the first commit is delivered again after another one", () => {
  const b = value(subject(accepted(), { commit: OTHER }));
  assert.deepEqual(stale(b), [["other-subject"]]);
  const a = value(subject(b));
  assert.equal(judged(a).subject!.commit, COMMIT);
  assert.deepEqual(stale(a), [["other-subject"]]);
  // a new validation of the commit that came back is current
  assert.deepEqual(stale(added(a, run(last(a), { dispatchId: "d-2" }))), [["other-subject"], []]);
});

test("N70: an integration is not undone by later deliveries", () => {
  const integrated = value(subject(accepted(), { stage: "integrated" }));
  const a = value(subject(value(subject(integrated, { commit: OTHER }))));
  assert.equal(judged(a).subject!.stage, "delivered");
  assert.deepEqual(stale(a), [["other-subject", "integrated"]]);
});

test("the delivery of the attempt itself keeps its evidence current, also after older subjects", () => {
  const s = value(subject(base(), { commit: OTHER, stage: "integrated" }));
  const r = run(last(s));
  assert.deepEqual(stale(added(value(subject(s)), r)), [[]]);
});

test("N46, N47, P6: repository changes count by scope and revision", () => {
  const change = (s: WorkflowState, paths: string[], revision = "r2") =>
    recordRepoChange(s, m, { revision, paths, by: "ci", now: NOW }).state;
  const scoped = accepted(["src/a.ts", "src/B.ts"]);
  assert.deepEqual(stale(change(scoped, ["src/a.ts"])), [["repo-changed"]]);
  assert.deepEqual(stale(change(scoped, ["src/c.ts", "src/b.ts"])), [[]]);
  assert.deepEqual(stale(change(scoped, ["src/a.ts"], COMMIT)), [[]]);
  assert.deepEqual(stale(change(accepted(), ["docs/x.md"])), [["repo-changed"]]);
});

test("N48: a change between dispatch and report counts; equal times do not matter", () => {
  let s = base();
  const r = run(last(s));
  s = editItem(s, "T-1", { acceptance: ["new"] }, "human", NOW);
  s = value(subject(s));
  assert.deepEqual(stale(added(s, r)), [["edited"]]);
  assert.deepEqual(stale(added(s, run(last(s)))), [[]]);
});

test("N49: an edit counts when its field is relevant, for this item only", () => {
  const values: Required<ItemPatch> = {
    acceptance: ["x"],
    affects: ["T-2"],
    dependsOn: ["T-2"],
    description: "x",
    impactAnalysis: { summary: "x", reopen: [], weight: 1 },
    parent: "T-2",
    title: "x",
    traces: ["x"],
    type: "bug",
    role: "qa",
    priority: 3,
    weight: 3,
    deadline: NOW,
    classOfService: "expedite",
    tags: ["x"],
    iteration: "i",
    phase: "p",
  };
  const s = accepted();
  const relevant: string[] = [];
  for (const [field, v] of Object.entries(values)) {
    const edited = editItem(s, "T-1", { [field]: v }, "human", NOW);
    if (stale(edited)[0]!.length) relevant.push(field);
  }
  assert.deepEqual(relevant, [
    "acceptance",
    "affects",
    "dependsOn",
    "description",
    "impactAnalysis",
    "parent",
    "title",
    "traces",
    "type",
  ]);
  assert.deepEqual(
    RELEVANT_ITEM_FIELDS.filter((f) => f !== "role"),
    relevant,
  );
  assert.deepEqual(stale(editItem(s, "T-2", { title: "x" }, "human", NOW)), [[]]);
});

test("a config change makes evidence stale; lessons and other events do not", () => {
  const s = accepted();
  const next = changeConfig(s, m, { throughputWindowMs: 5000 }, "human", NOW).state;
  assert.equal(next.events.at(-1)!.type, "config.changed");
  assert.deepEqual(stale(next), [["config-changed"]]);
  for (const payload of [{}, null, "x"])
    assert.deepEqual(stale(appendEvent(s, "lesson.added", "human", payload, NOW)), [[]]);
});

test("N19: evidence from before another plan of the item is stale, that of a plan of another item is not", () => {
  const s = accepted();
  const plan = (from: WorkflowState, item: string, reason: string) => {
    const { status } = from.items[item]!;
    const to = (x: WorkflowState, now: typeof status): WorkflowState => ({
      ...x,
      items: { ...x.items, [item]: { ...x.items[item]!, status: now } },
    });
    const operator = { by: "human", reason, class: "bug-fix" as const };
    const source = { profiles: [sampleProfile()], active: ["sample@1"] };
    const input = { item, by: "human", operator };
    // only the plan is under test: no transition of the item is in the log
    return to(value(recordPlan(to(from, "review"), input, source, () => [], NOW)).state, status);
  };
  const a = plan(s, "T-1", "a");
  assert.deepEqual(stale(a), [["config-changed"]]);
  assert.equal(plan(a, "T-1", "a").events.length, a.events.length, "the same plan writes no event");
  assert.deepEqual(stale(plan(s, "T-2", "a")), [[]]);
});

test("a malformed event that could hide a change refuses the judgement", () => {
  const s = accepted();
  const events: [string, unknown][] = [
    ["item.rework", null],
    ["gate.failed", "T-1"],
    ["item.edited", { id: "T-1" }],
    ["repo.changed", { revision: "", paths: ["a"] }],
    ["repo.changed", { revision: "r", paths: "a" }],
    ["repo.changed", { revision: "r", paths: [1] }],
  ];
  for (const [type, payload] of events) {
    const bad = appendEvent(s, type, "human", payload, NOW);
    assert.deepEqual(problems(trustedEvidence(bad, getItem(bad, "T-1"), "verify")), [
      `invalid-shape /events/${last(bad)}`,
    ]);
  }
});

test("N40, N41, D34: independent means another role and another actor than every author", () => {
  const verdict = (id: Loose, change?: (r: Loose) => void) => {
    const s = verifying(accepted());
    const next = added(s, run(last(s), { dispatchId: "d-2", ...id }, change));
    return judged(next).items.at(-1)!.independent;
  };
  assert.equal(verdict({ role: "qa", actor: "agent-9" }), true);
  assert.equal(verdict({ role: "qa", actor: "agent-7" }), false, "role alias");
  assert.equal(verdict({ role: "dev", actor: "agent-9" }), false, "another actor, author's role");
  assert.equal(verdict({ role: "dev", actor: "agent-7" }), false);
  // the same with a verifier the report names
  const named = (actor: string, by: string) =>
    verdict(
      { role: "qa", actor: "agent-9" },
      (r) => (r.evidence[0].verifier = { actor, role: by, hostId: "host-1" }),
    );
  assert.equal(named("agent-10", "qa"), true);
  assert.equal(named("agent-7", "qa"), false);
  assert.equal(named("agent-10", "dev"), false);
});

test("D34: independence is computed for the gated stage, again at each call", () => {
  let s = verifying(accepted());
  s = added(s, run(last(s), { dispatchId: "d-2", role: "qa", actor: "agent-9" }));
  assert.equal(judged(s).items[1]!.independent, true);
  // qa works on the item before the gate from now on
  const back = moveItem(s, "T-1", { stage: "build", status: "todo" }, "human", NOW);
  const again = moveItem(back, "T-1", { status: "in_progress" }, "qa", NOW);
  const id = { dispatchId: "d-3", role: "qa", actor: "agent-9" };
  const worked = value(send(again, run(last(again), id)));
  assert.equal(judged(worked).items[1]!.independent, false);
  assert.equal(judged(worked).items[0]!.independent, false);
  // at the first stage nobody worked in an earlier one, so the last dispatch is the author
  assert.equal(judged(worked, "T-1", "build").items[1]!.independent, false);
  assert.equal(judged(worked, "T-1", "build").items[0]!.independent, false, "it delivered");
});

test("N55: a malformed book refuses everywhere and is never written", () => {
  const s = accepted();
  const future = structuredClone(book(s));
  future.items["T-1"].reports[0].seq = 999;
  const aSubject = structuredClone(book(s));
  aSubject.items["T-1"].subjects[0].seq = 999;
  const books = [null, [], "x", { version: 2, items: {} }, { version: 1 }, future, aSubject];
  for (const x of books) {
    const bad = deepFreeze(writeExt(structuredClone(s), EVIDENCE_KEY, x));
    for (const got of [
      subject(bad),
      take(bad, run(1)),
      trustedEvidence(bad, getItem(bad, "T-1"), "verify"),
    ])
      assert.ok(
        problems(got).some((p) => p.startsWith("invalid-shape /book")),
        JSON.stringify(x),
      );
  }
});

test("a state without a book has no evidence and no subject; an unknown item neither", () => {
  const s = base();
  assert.deepEqual(judged(s), { items: [], failed: [] });
  const ghost = { ...getItem(s, "T-1"), id: "__proto__" };
  assert.deepEqual(value(trustedEvidence(accepted(), ghost, "verify")), {
    items: [],
    failed: [],
  });
  assert.deepEqual(problems(take(s, run(1, { itemId: "__proto__" }))), [
    "unknown-key /dispatch/identity/itemId",
  ]);
  const own = value(subject(addItem(s, { id: "own", title: "x" }, "human", T0), { item: "own" }));
  assert.deepEqual(Object.keys(book(own).items), ["own"]);
});

// ---- the dispatch record -------------------------------------------------

const d1 = { runId: "run-1", dispatchId: "d-1", itemId: "T-1", attemptId: "a-1" };
const dev = { actor: "agent-7", role: "dev" };

test("recordDispatch: one record and one event; the same again changes nothing", () => {
  const s0 = deepFreeze(base());
  const kinds = ["test-run", "lint", "test-run"];
  const s = deepFreeze(value(recordDispatch(s0, { attempt: d1, worker: dev, kinds }, NOW)));
  const { seq, type, payload } = s.events.at(-1)!;
  const stored = { id: "run-1/d-1/a-1", attempt: d1, worker: dev, kinds: ["test-run", "lint"] };
  assert.equal(s.events.length, s0.events.length + 1);
  assert.equal(type, "evidence.dispatched");
  assert.deepEqual(book(s).items["T-1"].dispatches, [{ ...stored, seq, at: NOW }]);
  assert.deepEqual(payload, { item: "T-1", ...stored, seq, at: NOW });
  assert.deepEqual(validate(workflowStateSchema, s), []);
  assert.equal(value(recordDispatch(s, { attempt: d1, worker: dev, kinds }, T0)), s);
  // a run that is to bring no evidence says so; that is not "unknown"
  const none = value(recordDispatch(s0, { attempt: d1, worker: dev, kinds: [] }, NOW));
  assert.deepEqual(book(none).items["T-1"].dispatches[0].kinds, []);
});

test("N99: another dispatch record for a recorded attempt is refused", () => {
  const input = { attempt: d1, worker: dev, kinds: ["test-run"] };
  const s = deepFreeze(value(recordDispatch(base(), input, NOW)));
  for (const over of [
    { worker: { ...dev, actor: "agent-8" } },
    { worker: { ...dev, role: "qa" } },
    { kinds: ["lint"] },
    { kinds: undefined },
    { attempt: { ...d1, itemId: "T-2" } },
  ])
    assert.deepEqual(problems(recordDispatch(s, { ...input, ...over } as typeof input, NOW)), [
      "unsupported-transition /attempt/attemptId",
    ]);
});

test("recordDispatch refuses a wrong shape, an unknown and a closed item", () => {
  const s = deepFreeze(base());
  const at = (over: unknown, state: WorkflowState = s, now: unknown = NOW) =>
    problems(recordDispatch(state, over as Parameters<typeof recordDispatch>[1], now as string));
  const good = { attempt: d1, worker: dev };
  const cases: [Loose | null, string][] = [
    [null, "invalid-shape /attempt"],
    [{ ...good, attempt: null }, "invalid-shape /attempt"],
    ...["runId", "dispatchId", "attemptId"].map((k): [Loose, string] => [
      { ...good, attempt: { ...d1, [k]: "a/b" } },
      "invalid-shape /attempt",
    ]),
    [{ ...good, attempt: { ...d1, itemId: "T-9" } }, "unknown-key /attempt/itemId"],
    [{ ...good, attempt: { ...d1, itemId: "__proto__" } }, "unknown-key /attempt/itemId"],
    [{ ...good, worker: undefined }, "invalid-shape /worker"],
    [{ ...good, worker: { actor: "", role: "dev" } }, "invalid-shape /worker"],
    [{ ...good, worker: { actor: "a", role: "" } }, "invalid-shape /worker"],
    [{ ...good, kinds: "test-run" }, "invalid-shape /kinds"],
    [{ ...good, kinds: [""] }, "invalid-shape /kinds"],
    [{ ...good, kinds: ["risk-assessment"] }, "invalid-shape /kinds"],
    [{ ...good, kinds: [() => 1] }, "invalid-shape /"],
  ];
  for (const [input, problem] of cases) assert.deepEqual(at(input), [problem], problem);
  assert.deepEqual(at(good, s, "now"), ["invalid-shape /now"]);
  const closed = moveItem(s, "T-1", { stage: "done", status: "done" }, "dev", T0);
  assert.deepEqual(at(good, closed), ["unsupported-transition /item/status"]);
  assert.deepEqual(at(good, writeExt(s, EVIDENCE_KEY, null)), ["invalid-shape /book"]);
});

test("N89, N90: a report without its dispatch record, or of another worker, is not accepted", () => {
  const s = deepFreeze(value(subject(base())));
  const r = run(last(s));
  assert.deepEqual(problems(accept(s, r)), ["unknown-key /identity/attemptId"]);
  const other = value(send(s, r, { worker: { ...dev, actor: "agent-8" } }));
  assert.deepEqual(problems(accept(other, r)), ["wrong-dispatch /identity/actor"]);
  const forT2 = value(send(s, r, { attempt: { ...d1, itemId: "T-2" } }));
  assert.deepEqual(problems(accept(forT2, r)), ["unknown-key /identity/attemptId"]);
});

test("N94, P18: a run that ended badly without evidence is named with what it was started for", () => {
  const crash = (r: Loose) => {
    r.state = "crashed";
    delete r.result;
    r.evidence = [];
  };
  const s = accepted();
  assert.deepEqual(judged(s).failed, []);
  const again = run(last(s), { dispatchId: "d-2" }, crash);
  const open = value(send(s, again, { kinds: ["test-run"] }));
  assert.deepEqual(judged(open).failed, [], "dispatched and not reported is no failure");
  const got = judged(value(accept(open, again)).state);
  assert.equal(got.items.length, 1);
  const [run2] = got.failed;
  assert.deepEqual(
    [run2!.report.id, run2!.report.outcome, run2!.report.since, run2!.kinds, run2!.stale],
    ["run-1/d-2/a-1", "crashed", last(s), ["test-run"], []],
  );
  assert.equal(failsKind(run2!.report, run2!.kinds, "test-run"), true);
  // without kinds the answer says that nobody knows
  const [unknown] = judged(added(s, again)).failed;
  assert.equal(Object.hasOwn(unknown!, "kinds"), false);
  assert.equal(failsKind(unknown!.report, unknown!.kinds, "test-run"), true);
  // a failure goes stale as a success does
  const edited = editItem(added(s, again), "T-1", { title: "x" }, "human", NOW);
  assert.deepEqual(judged(edited).failed[0]!.stale, ["edited"]);
});

test("N95: a repository change under a folder of the scope counts", () => {
  const change = (path: string) =>
    stale(
      recordRepoChange(accepted(["src"]), m, { revision: "r2", paths: [path], by: "ci", now: NOW })
        .state,
    );
  assert.deepEqual(change("src/a.ts"), [["repo-changed"]]);
  assert.deepEqual(change("src2/a.ts"), [[]]);
});

test("N96, N97: a book that disagrees with the log refuses everywhere", () => {
  const s = accepted();
  const edits: ((t: Loose) => void)[] = [
    (t) => t.reports.pop(),
    (t) => (t.subjects[0].stage = "integrated"),
    (t) => (t.dispatches[0].kinds = []),
    (t) => (t.reports[0].evidence[0].harnessDigest = OTHER_ARTIFACT),
  ];
  for (const change of edits) {
    const b = structuredClone(book(s));
    change(b.items["T-1"]);
    const bad = deepFreeze(writeExt(s, EVIDENCE_KEY, b));
    for (const got of [
      subject(bad, { commit: OTHER }),
      send(bad, run(1, { attemptId: "a-2" })),
      accept(bad, run(1)),
      trustedEvidence(bad, getItem(bad, "T-1"), "verify"),
    ])
      assert.match(problems(got)[0]!, /^invalid-shape \/(book\/items\/T-1|events)\//, `${change}`);
  }
  const gone = writeExt(s, EVIDENCE_KEY, undefined);
  assert.match(problems(subject(gone))[0]!, /^invalid-shape \/events\//);
});

test("changing an answer does not change the state", () => {
  const s = accepted();
  const before = JSON.stringify(s);
  const got = judged(s);
  got.items[0]!.report.outcome = "failed";
  got.items[0]!.evidence.kind = "x";
  got.subject!.commit = OTHER;
  assert.equal(JSON.stringify(s), before);
});

// ---- a config change made by a ceremony (N72, P13) ---------------------

/** A scrum sprint that was run and cancelled, with T-1's evidence accepted while it was open. */
const sprinted = () => {
  const sm = scrum();
  const dod = [{ kind: "acceptance-written" as const }];
  const config = { productGoal: "p", sprintBudget: { tokens: 100000 }, definitionOfDone: dod };
  let s = init({ methodology: sm, config, now: T0 }).state;
  const item = { id: "T-1", title: "t", weight: 1, acceptance: ["ok"] };
  s = addItem(s, item, "product-owner", T0);
  s = sm.ceremonies["plan"]!(s, { by: "scrum-master", now: T0, goal: "g", items: ["T-1"] }).state;
  s = dispatchNext(s, sm, { now: T0 }).state;
  s = added(value(subject(s)), run(last(s)));
  s = sm.ceremonies["cancel"]!(s, { by: "product-owner", now: T0, reason: "r" }).state;
  const retro = (over: Loose = {}) =>
    sm.ceremonies["retro"]!(s, { by: "scrum-master", now: T0, ...over }).state;
  return { s, dod, retro };
};

test("N72: a scrum Definition of Done change makes evidence stale", () => {
  const { s, dod, retro } = sprinted();
  assert.deepEqual(stale(s), [[]]);
  const changed = retro({ dodChanges: [...dod, { kind: "no-open-blockers" }] });
  assert.equal(changed.events.at(-1)!.type, "retro");
  assert.deepEqual(stale(changed), [["config-changed"]]);
});

test("P13: a retrospective without a change keeps the evidence", () => {
  const { retro } = sprinted();
  assert.deepEqual(stale(retro()), [[]]);
});

test("N118: a worker or a deliverer whose name hides a character is not recorded", () => {
  const s = deepFreeze(base());
  const attempt = { runId: "run-1", dispatchId: "d-1", itemId: "T-1", attemptId: "a-9" };
  for (const actor of ["agent-7\u200b", "agent-7\ufe0f", "agent-7\u3164", "agent-7 ", "\u00a0a"]) {
    const by = { actor, role: "dev" };
    assert.deepEqual(problems(recordDispatch(s, { attempt, worker: by }, NOW)), [
      "invalid-shape /worker",
    ]);
    assert.deepEqual(problems(subject(s, { by })), ["invalid-shape /by"]);
  }
  assert.ok(recordDispatch(s, { attempt, worker: { actor: "agent 7", role: "dev" } }, NOW).ok);
});
