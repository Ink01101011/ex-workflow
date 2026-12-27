// ADLC C5 (ex-workflow #61, spec C5 section 8): approvals and evidence end to end on kanban and on
// scrum, with a fake clock and a real SHA-256. A fake host: this does not show that a real one
// enforces anything.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import {
  ARTIFACT,
  COMMIT,
  sampleAttempt,
  sampleDispatch,
  sampleReport,
} from "../src/common/adlc/fixtures.ts";
import type { Checked } from "../src/common/adlc/types.ts";
import { deepFreeze } from "../src/common/deep-freeze.ts";
import { next } from "../src/core/brief.ts";
import { complete } from "../src/core/complete.ts";
import { WorkflowError } from "../src/core/errors.ts";
import { decide } from "../src/core/gates.ts";
import { clearBlocker } from "../src/core/items/blockers.ts";
import { addEvidence } from "../src/core/items/evidence.ts";
import { moveItem } from "../src/core/items/move.ts";
import { addItem, editItem, getItem } from "../src/core/items/record.ts";
import { init } from "../src/core/methodology.ts";
import type { Methodology, MethodologyName, Role, WorkflowState } from "../src/core/types.ts";
import {
  authorizationsOf,
  currentTexts,
  type AuthorizationSetup,
  type Current,
} from "../src/interface/authorization-current.ts";
import {
  consumeAuthorization,
  issueAuthorization,
  requestAuthorization,
  supersedeStale,
} from "../src/interface/authorization.ts";
import {
  acceptExecution,
  recordDispatch,
  recordSubject,
  trustedEvidence,
} from "../src/interface/evidence-state.ts";
import {
  withTrustedEvidence,
  type TrustedEvidenceOptions,
} from "../src/interface/trusted-evidence.ts";
import { kanban } from "../src/methodologies/kanban/index.ts";
import { scrum } from "../src/methodologies/scrum/index.ts";
import { runCase, type Base, type Case } from "./support/adlc-case-runner.ts";

type Loose = Record<string, any>;
type State = WorkflowState;

const at = (minute: number): string => new Date(Date.UTC(2026, 11, 27, 9, minute)).toISOString();
const sha256 = (text: string) => `sha256:${createHash("sha256").update(text).digest("hex")}`;
const value = <T>(r: Checked<T>): T => {
  assert.ok(r.ok, r.ok ? "" : JSON.stringify(r.rejections));
  return r.value;
};
const refused = (r: Checked<unknown>): string[] => {
  assert.equal(r.ok, false, "not refused");
  return r.ok ? [] : r.rejections.map((x) => `${x.code} ${x.path}`);
};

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
const EXTRA = [
  role("lead", ["approve-gate", "control-change"]),
  role("qa", ["review", "approve-gate"], ["release"]),
  role("assessor", ["verify"]),
];

const HARNESS = `sha256:${"d".repeat(64)}`;
const HOSTS = ["host-1", "host-2"];
const OPTIONS: TrustedEvidenceOptions = {
  gates: ["release"],
  checks: [{ kind: "test-run", harness: [HARNESS] }],
  review: { kind: "review" },
  trustedHosts: HOSTS,
};

interface Flow {
  name: string;
  m: Methodology;
  config: object;
  owner: string;
  doer: string;
  take: (s: State) => State;
}
const flows: Flow[] = [
  {
    name: "kanban",
    m: kanban(),
    config: {},
    owner: "service-request-manager",
    doer: "worker",
    take: (s) =>
      kanban().ceremonies["replenishment"]!(s, {
        by: "service-request-manager",
        now: at(0),
        items: ["T-1", "T-2"],
      }).state,
  },
  {
    name: "scrum",
    m: scrum(),
    config: {
      sprintBudget: { tokens: 300_000 },
      productGoal: "ship",
      definitionOfDone: [{ kind: "no-open-blockers" }],
    },
    owner: "product-owner",
    doer: "developer",
    take: (s) =>
      scrum().ceremonies["plan"]!(s, {
        by: "scrum-master",
        now: at(0),
        goal: "g",
        items: "auto",
      }).state,
  },
];

/** Refused by the policy, so the call returns no state. */
function unmet(act: () => unknown, re: RegExp, code = "rule-violation"): void {
  assert.throws(
    act,
    (e) =>
      e instanceof WorkflowError &&
      e.code === code &&
      e.rule === "trusted-evidence" &&
      re.test(e.message),
    `expected ${re}`,
  );
}

for (const flow of flows) {
  const { name, m, owner, doer } = flow;

  const setup: AuthorizationSetup<MethodologyName> = {
    methodology: m,
    policy: {
      actions: {
        "git.push": { issuer: { capability: "control-change" }, use: "once", maxTtlMs: 3_600_000 },
      },
    },
    facts: () => ({}),
  };
  const attempt = { runId: "run-1", dispatchId: "d-1", itemId: "T-1", attemptId: "a-1" };
  const identity = { ...attempt, role: doer, actor: "agent-7" };
  const workers = [{ actor: "agent-7", role: doer }];
  const target = { action: "git.push", resource: "git:o/r#main" };

  /** T-1 and T-2 taken on; T-1 is dispatched to the doer. */
  const start = (): State => {
    const config = m.validateConfig(flow.config);
    const roles = [...m.defaultRoles(config), ...EXTRA];
    let s: State = init({ methodology: m, config: flow.config, roles, now: at(0) }).state;
    for (const id of ["T-1", "T-2"])
      s = addItem(s, { id, title: `card ${id}`, acceptance: ["A"], weight: 1 }, owner, at(0));
    s = next(flow.take(s), m, { now: at(1), fallbackTokensPerWeight: 100 }).state;
    assert.equal(getItem(s, "T-1").status, "in_progress");
    assert.equal(getItem(s, "T-1").role, doer);
    return deepFreeze(s);
  };

  // ---- approvals ---------------------------------------------------------

  const currentOf = (s: State, minute: number): Current => {
    const texts = value(currentTexts(s, setup, "T-1"));
    return {
      attempt: { ref: attempt, state: "issued", at: at(1) },
      brief: { text: texts.brief, digest: sha256(texts.brief) },
      profile: { text: texts.profile, digest: sha256(texts.profile) },
      now: at(minute),
    };
  };
  const ask = (s: State, grantId = "g-1"): State => {
    const workflowRevision = `seq:${s.events.at(-1)!.seq}`;
    const input = { grantId, ...target, identity, workflowRevision, by: "host" };
    return deepFreeze(value(requestAuthorization(s, setup, input, currentOf(s, 2))).state);
  };
  const answer = (s: State, over: object = {}, grantId = "g-1") =>
    issueAuthorization(
      s,
      setup,
      {
        grantId,
        decision: "approve",
        by: "human",
        note: "",
        expiresAt: at(13),
        workers,
        ...over,
      },
      currentOf(s, 3),
    );
  const granted = (s: State, grantId = "g-1") =>
    deepFreeze(value(answer(ask(s, grantId), {}, grantId)));
  /** The request a host builds from the real call and from `current`. */
  const call = (current: Current, over: object = {}) => ({
    ...target,
    actor: "agent-7",
    attempt,
    inputDigest: current.brief.digest,
    profileRevision: current.profile.digest,
    ...over,
  });
  const consume = (s: State, current = currentOf(s, 5), over: object = {}, grantId = "g-1") =>
    consumeAuthorization(
      s,
      setup,
      { grantId, request: call(current), purpose: "start", workers, ...over },
      current,
    );
  const edit = (s: State, patch: Parameters<typeof editItem>[2], id = "T-1"): State =>
    deepFreeze(editItem(s, id, patch, owner, at(4)));
  const statuses = (s: State) => value(authorizationsOf(s)).map((r) => `${r.grantId} ${r.status}`);
  const approved = granted(start());

  test(`N13 ${name}: A is approved, the spec is changed to B, the grant of A is refused`, () => {
    const b = edit(approved, { acceptance: ["B"] });
    assert.deepEqual(refused(consume(b)), ["grant-denied /inputDigest"]);
  });

  test(`N14 ${name}: B with the old matching digest and revision of A in the request`, () => {
    const b = edit(approved, { acceptance: ["B"] });
    const request = call(currentOf(approved, 5));
    assert.deepEqual(refused(consume(b, currentOf(b, 5), { request })), [
      "grant-denied /inputDigest",
    ]);
  });

  test(`N15 ${name}: B with the text and digest of A given as current`, () => {
    const b = edit(approved, { acceptance: ["B"] });
    assert.deepEqual(refused(consume(b, currentOf(approved, 5))), ["grant-denied /current/brief"]);
  });

  test(`N20 ${name}: the worker's actor approves under another role (role alias)`, () => {
    const asked = ask(start());
    assert.deepEqual(refused(answer(asked, { by: "lead", actor: "agent-7" })), [
      "grant-denied /issuedBy/actor",
    ]);
    assert.ok(answer(asked, { by: "lead", actor: "agent-9" }).ok, "positive control");
  });

  test(`N19 ${name}: the worker's role approves its own action (self-approval)`, () => {
    // the role holds the right to approve, so only its work on the item refuses it
    const s = start();
    const own = s.roles[doer]!;
    const capabilities: Role["capabilities"] = [
      ...own.capabilities,
      "approve-gate",
      "control-change",
    ];
    const able = { ...s, roles: { ...s.roles, [doer]: { ...own, capabilities } } };
    const asked = ask(deepFreeze(able));
    assert.deepEqual(refused(answer(asked, { by: doer, actor: "agent-9" })), [
      "grant-denied /issuedBy",
    ]);
  });

  test(`N2 ${name}: a grant used for another resource (wrong scope)`, () => {
    const current = currentOf(approved, 5);
    const request = call(current, { resource: "git:o/other#main" });
    assert.deepEqual(refused(consume(approved, current, { request })), ["grant-denied /resource"]);
  });

  test(`N8 ${name}: an expired grant`, () => {
    assert.deepEqual(refused(consume(approved, currentOf(approved, 13))), [
      "grant-denied /expiresAt",
    ]);
    assert.ok(consume(approved, currentOf(approved, 12)).ok, "positive control");
  });

  test(`N10 ${name}: the same once grant again (replay)`, () => {
    const used = deepFreeze(value(consume(approved)).state);
    assert.deepEqual(refused(consume(used)), ["grant-denied /status"]);
  });

  test(`P2 ${name}: fifty events that change nothing relevant do not deny`, () => {
    let s: State = approved;
    for (let i = 0; i < 25; i++) {
      s = editItem(s, "T-2", { title: `other ${i}`, acceptance: [`B${i}`] }, owner, at(4));
      s = editItem(s, "T-1", { priority: i, weight: i + 1, tags: [`t${i}`] }, owner, at(4));
    }
    // T-2 is worked on and charged
    if (getItem(s, "T-2").status !== "in_progress")
      s = moveItem(
        editItem(s, "T-2", { role: doer }, owner, at(4)),
        "T-2",
        { stage: getItem(s, "T-1").stage, status: "in_progress" },
        doer,
        at(4),
      );
    s = finish(s, m, "T-2", doer, { verdict: "partial" });
    assert.equal(s.accounting.length, 1);
    assert.ok(s.events.length - approved.events.length >= 50);
    assert.ok(consume(deepFreeze(s)).ok);
  });

  test(`P4 ${name}: after A became B, a new approval of B works and the record of A stays`, () => {
    const b = edit(approved, { acceptance: ["B"] });
    const swept = value(supersedeStale(b, setup, "T-1", currentOf(b, 5)));
    assert.deepEqual(swept.superseded, [{ grantId: "g-1", started: false }]);
    const again = granted(deepFreeze(swept.state), "g-2");
    assert.ok(consume(again, currentOf(again, 5), {}, "g-2").ok);
    assert.deepEqual(statuses(again), ["g-1 superseded", "g-2 issued"]);
  });

  // ---- evidence ----------------------------------------------------------

  const wrapped = (over: Partial<TrustedEvidenceOptions> = {}) =>
    withTrustedEvidence(m, { ...OPTIONS, ...over });
  const guarded = wrapped();

  /** T-1 built by the doer and dispatched to qa at the review stage, which has the guarded gate. */
  const inReview = (): State => {
    let s: State = send(start());
    s = finish(s, m, "T-1", doer, { produced: [{ kind: "test-output", ref: "ci/dev" }] });
    const gate = {
      id: "release",
      requires: [],
      evidence: [],
      onFail: { action: "block" as const },
    };
    s = { ...s, stages: s.stages.map((x) => (x.id === "review" ? { ...x, gate } : x)) };
    assert.equal(getItem(s, "T-1").stage, "review");
    return deepFreeze(dispatch(s, "qa"));
  };
  const dispatch = (s: State, to: string) =>
    moveItem(
      editItem(s, "T-1", { role: to }, "system", at(4)),
      "T-1",
      { status: "in_progress" },
      to,
      at(4),
    );
  const subject = (s: State, commit = COMMIT) => {
    const input = {
      item: "T-1",
      commit,
      artifactDigest: ARTIFACT,
      stage: "delivered" as const,
      hostId: "host-1",
      by: DOER,
    };
    return value(recordSubject(s, input, HOSTS, at(4)));
  };
  const DOER = { role: doer, actor: "agent-7" };
  const QA = { role: "qa", actor: "agent-8" };
  let attempts = 0;
  /** The host's record of a new attempt it is about to start. */
  const send = (s: State, worker = DOER, attemptId = `x-${++attempts}`) => {
    const ref = { runId: "run-1", dispatchId: "d-1", itemId: "T-1", attemptId };
    return value(recordDispatch(s, { attempt: ref, worker }, at(4)));
  };
  /** The report of a new attempt dispatched now; `change` spoils it. */
  const report = (
    s: State,
    kind: string,
    who: { role: string; actor: string },
    change: (r: Loose) => void = () => {},
  ) => {
    const attemptId = `x-${++attempts}`;
    const d = sampleDispatch();
    const a = sampleAttempt();
    const r = sampleReport() as unknown as Loose;
    Object.assign(d.identity, who, { attemptId });
    Object.assign(r.identity, who, { attemptId });
    a.ref.attemptId = attemptId;
    d.reservation.key = `run-1/d-1/${attemptId}`;
    d.revisions.workflowRevision = `seq:${s.events.at(-1)!.seq}`;
    const e = r.evidence[0];
    Object.assign(e, { kind, attemptId, ref: `ci/${attemptId}` });
    delete e.verifier;
    if (kind === "test-run") e.harnessDigest = HARNESS;
    change(r);
    const ctx = { dispatch: d, attempt: a, trustedHosts: HOSTS };
    return acceptExecution(send(s, who, attemptId), r as never, ctx, at(4));
  };
  const check = (s: State, change?: (r: Loose) => void) =>
    value(report(s, "test-run", DOER, change)).state;
  const review = (s: State, who = QA) => value(report(s, "review", who)).state;
  const assess = (s: State, level: string) =>
    addEvidence(
      s,
      "T-1",
      { kind: "risk-assessment", ref: "risk.md", by: "assessor", data: { level, factors: [] } },
      at(4),
    );
  const low = () => check(assess(subject(inReview()), "low"));
  const high = () => check(assess(subject(inReview()), "high"));
  const pass = (s: State, using = guarded) => finish(s, using, "T-1", "qa", {});
  const passedOn = (s: State) => getItem(s, "T-1").stage !== "review";

  test(`N34 ${name}: a report on another commit than the recorded one is not accepted`, () => {
    const s = subject(inReview(), "f".repeat(40));
    assert.deepEqual(refused(report(s, "test-run", DOER)), ["stale-evidence /evidence/0/commit"]);
  });

  test(`N35 ${name}: a report on another artifact is not accepted`, () => {
    const s = subject(inReview());
    const other = `sha256:${"f".repeat(64)}`;
    const r = report(s, "test-run", DOER, (x) => (x.evidence[0].artifactDigest = other));
    assert.deepEqual(refused(r), ["wrong-artifact /evidence/0/artifactDigest"]);
  });

  test(`N37 ${name}: a report of a host that is not trusted (forged) is not accepted`, () => {
    const s = subject(inReview());
    const r = report(s, "test-run", DOER, (x) => {
      x.reportedBy.hostId = "host-x";
      x.usage.provenance.hostId = "host-x";
      x.evidence[0].provenance.hostId = "host-x";
    });
    const problems = refused(r);
    assert.ok(
      problems.every((p) => p.startsWith("forged-attestation ")),
      problems.join(),
    );
  });

  test(`N38 ${name}: a host removed from the trusted list no longer opens the gate`, () => {
    const s = low();
    unmet(() => pass(s, wrapped({ trustedHosts: ["host-2"] })), /host "host-1"/);
    assert.ok(passedOn(pass(s)), "positive control");
  });

  test(`N39 ${name}: a check on a missing or another harness does not open the gate`, () => {
    const base = assess(subject(inReview()), "low");
    for (const harness of [undefined, ARTIFACT]) {
      const s = check(base, (r) => (r.evidence[0].harnessDigest = harness));
      unmet(() => pass(s), /harness that is not pinned/);
    }
  });

  test(`N41 ${name}: a review under another role by the worker's actor is not independent`, () => {
    unmet(() => pass(review(high(), { role: "qa", actor: "agent-7" })), /not independent/);
    const waiting = pass(review(high()));
    assert.equal(getItem(waiting, "T-1").status, "awaiting_human", "positive control");
  });

  test(`N43 ${name}: after a person rejected the gate the same evidence is reworked`, () => {
    const waiting = pass(review(high()));
    const id = waiting.pending[0]!.id;
    let s = decide(waiting, id, "reject", "human", "no", at(4), guarded);
    const blocker = getItem(s, "T-1").blockers[0]!.id;
    s = clearBlocker(s, "T-1", blocker, owner, at(4));
    s = moveItem(s, "T-1", { stage: "review", status: "todo" }, "system", at(4));
    s = dispatch(s, "qa");
    const stale = value(trustedEvidence(s, getItem(s, "T-1"), "review")).items;
    assert.deepEqual(
      stale.map((x) => x.stale),
      [["reworked"], ["reworked"]],
    );
    unmet(() => pass(s), /is stale \(reworked\)/);
  });

  test(`N56 ${name}: what the worker writes as produced is never trusted`, () => {
    const s = assess(subject(inReview()), "low");
    const produced = [{ kind: "test-run", ref: "x" }];
    unmet(() => finish(s, guarded, "T-1", "qa", { produced }), /"test-run" is missing/);
  });

  test(`N58 ${name}: a person approves after the evidence became stale: the question stays open`, () => {
    const waiting = pass(review(high()));
    const id = waiting.pending[0]!.id;
    const stale = deepFreeze(subject(waiting, "f".repeat(40)));
    unmet(
      () => decide(stale, id, "approve", "human", "ok", at(4), guarded),
      /is stale \(other-subject\)/,
      "gate-unmet",
    );
    assert.equal(stale.pending[0]!.id, id);
    assert.ok(
      passedOn(decide(waiting, id, "approve", "human", "ok", at(4), guarded)),
      "positive control",
    );
  });
}

function finish(s: State, m: Methodology, item: string, by: string, over: object): State {
  const handoff = {
    item,
    role: by,
    produced: [],
    notes: "n",
    do_not: [],
    open_questions: [],
    ...over,
  };
  const accounting = {
    item,
    role: by,
    model: "x",
    tokensIn: 1,
    tokensOut: 1,
    durationMs: 1,
    startedAt: at(4),
    endedAt: at(4),
  };
  return complete(s, m, handoff, accounting, at(4)).state;
}

// ---- the shared cases (spec C5 section 9) --------------------------------

const shared = JSON.parse(
  readFileSync(new URL("./fixtures/adlc/cases.json", import.meta.url), "utf8"),
) as { base: Base; cases: Case[] };
const textOf = (name: string) => {
  const found = shared.cases.find((c) => c.name === name);
  assert.ok(found, name);
  return (found.expect as Loose).totals as string;
};

test("shared cases: a left-out field gives the same text, a relevant one another", () => {
  const brief = textOf("brief: non-ASCII text, fractions and a key outside the BMP");
  assert.equal(textOf("brief: left-out fields give the same text"), brief);
  assert.notEqual(textOf("brief: a relevant field gives another text"), brief);
  const profile = textOf("profile: the rules of a board");
  assert.equal(textOf("profile: a wipLimit and a name give the same text"), profile);
  assert.notEqual(textOf("profile: another config gives another text"), profile);
});

test("shared cases: the runner gives each case of the new kinds its stored value", () => {
  const kinds = [
    "brief-text",
    "profile-text",
    "authorization",
    "acceptance",
    "standing",
    "fails-kind",
    "evidence-book",
  ];
  const own = shared.cases.filter((c) => kinds.includes(c.check));
  assert.deepEqual([...new Set(own.map((c) => c.check))], kinds);
  for (const c of own)
    assert.deepEqual(runCase(c, shared.base).extra.totals, (c.expect as Loose).totals, c.name);
});

test("shared cases: an unknown authorization op is an error, never a pass", () => {
  const c = { name: "broken", check: "authorization", ops: [{ op: "no-such-op" }] };
  assert.throws(() => runCase(c as unknown as Case, shared.base), /unknown authorization op/);
});
