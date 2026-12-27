// The one place that prepares the calls of #61 (C3-spec sections 6, 12 and 15; cases X27, X48), on the
// real engine and the real functions of C5.
import { test } from "node:test";
import assert from "node:assert/strict";
import { accountingKey } from "../common/adlc/ledger.ts";
import { sampleReport } from "../common/adlc/fixtures.ts";
import type { Checked } from "../common/adlc/types.ts";
import { next, synthesizeBrief } from "../core/brief.ts";
import { addItem, editItem } from "../core/items/record.ts";
import { init } from "../core/methodology.ts";
import type { Methodology, WorkflowState } from "../core/types.ts";
import { checkCurrent, currentTexts } from "../interface/authorization-current.ts";
import {
  consumeAuthorization,
  issueAuthorization,
  requestAuthorization,
} from "../interface/authorization.ts";
import { acceptExecution, recordDispatch, recordSubject } from "../interface/evidence-state.ts";
import { kanban } from "../methodologies/kanban/index.ts";
import { currentOf, envelopeOf, setupOf, workersOfItem } from "./current.ts";
import { at, attemptFixture, optionsFixture, recordFixture } from "./fixtures.ts";
import { nodeDigest } from "./node-ports.ts";
import { writeRecord, type Attempt } from "./record.ts";

type State = WorkflowState<string>;
const { sha256 } = nodeDigest();
const HARNESS = `sha256:${"c".repeat(64)}`;
const evidence = {
  gates: ["release"],
  checks: [{ kind: "test-run", harness: [HARNESS] }],
  review: { kind: "review" },
};

/** A kanban board with T-1 in progress and T-2 waiting. */
function board(): State {
  const m = kanban() as unknown as Methodology<unknown, string>;
  let s = init({ methodology: m, config: {}, now: at(0) }).state;
  const by = "service-request-manager";
  for (const id of ["T-1", "T-2"])
    s = addItem(s, { id, title: `card ${id}`, acceptance: ["A"] }, by, at(0));
  s = m.ceremonies["replenishment"]!(s, { by, now: at(0), items: ["T-1"] }).state;
  return next(s, m, { now: at(1) }).state;
}
const launched: Partial<Attempt> = {
  state: "running",
  startedAt: at(2),
  tableId: "table-1",
  deadlineAt: at(3602),
  lease: { holder: "h-1", token: 1, until: at(120) },
};
const setup = setupOf(optionsFixture(), at(1));
const roleOfT1 = (s: State) => s.items["T-1"]!.role!;
const attemptOn = (s: State, over: Partial<Attempt> = {}) =>
  attemptFixture("a", { role: roleOfT1(s), ...over });
const value = <T>(r: Checked<T>): T => {
  if (!r.ok) throw new Error(JSON.stringify(r.rejections));
  return r.value;
};
const refused = (r: Checked<unknown>) =>
  r.ok ? [] : r.rejections.map((x) => `${x.code} ${x.path}`);

test("setupOf wraps the methodology of this moment, unless the operator wrote none (D17)", () => {
  const seen: string[] = [];
  const options = optionsFixture({
    methodologyAt: (now) => {
      seen.push(now);
      return kanban() as unknown as Methodology<unknown, string>;
    },
    policy: { actions: { x: { issuer: "human", use: "once", maxTtlMs: 1 } } },
  });
  const guarded = (o: typeof options) =>
    setupOf(o, at(5)).methodology.rules.some((r) => r.id === "trusted-evidence");
  assert.equal(guarded(options), false);
  assert.equal(guarded({ ...options, evidence }), true);
  assert.deepEqual(seen, [at(5), at(5)]);
  assert.equal(setupOf(options, at(5)).policy, options.policy);
  assert.equal(setupOf(options, at(5)).facts, options.facts);
  // the hosts are the operator's, and missing options stop instead of passing
  assert.throws(() => setupOf({ ...options, evidence, trustedHosts: [] }, at(5)), /trustedHosts/);
  assert.throws(() => setupOf({ ...options, evidence: undefined as never }, at(5)), /gates/);
});

const hook = () => false;

test("setupOf passes the hook for changed facts on, and only when there is one", () => {
  assert.equal(setupOf({ ...optionsFixture(), factsChanged: hook }, at(1)).factsChanged, hook);
  assert.equal("factsChanged" in setupOf(optionsFixture(), at(1)), false);
});

test("currentOf gives the texts of this state, their digests and the stored attempt only", () => {
  const s = board();
  const attempt = attemptOn(s, launched);
  const current = value(currentOf(s, setup, attempt, at(3), sha256));
  const texts = value(currentTexts(s, setup, "T-1"));
  assert.deepEqual(current, {
    attempt: { ref: attempt.ref, state: "running", at: attempt.at },
    brief: { text: texts.brief, digest: sha256(texts.brief) },
    profile: { text: texts.profile, digest: sha256(texts.profile) },
    now: at(3),
  });
  assert.notEqual(current.attempt.ref, attempt.ref);
  value(checkCurrent(s, setup, "T-1", current));
  const done = attemptOn(s, { state: "completed", result: "failed" });
  assert.equal(value(currentOf(s, setup, done, at(3), sha256)).attempt.result, "failed");
});

test("X27: a change of the spec makes another Current, and the old one is refused", () => {
  const s = board();
  const before = value(currentOf(s, setup, attemptOn(s), at(2), sha256));
  const edited = editItem(s, "T-1", { acceptance: ["B"] }, "service-request-manager", at(3));
  const after = value(currentOf(edited, setup, attemptOn(s), at(4), sha256));
  assert.notEqual(after.brief.digest, before.brief.digest);
  assert.deepEqual(refused(checkCurrent(edited, setup, "T-1", before)), [
    "grant-denied /current/brief",
  ]);
});

test("currentOf refuses what it cannot establish and never throws", () => {
  const s = board();
  const good = attemptOn(s);
  for (const bad of [undefined, null, {}, { ref: {} }, attemptFixture("a", {}, "T-9")])
    assert.deepEqual(refused(currentOf(s, setup, bad as never, at(2), sha256)), [
      "grant-denied /item",
    ]);
  const ports = [
    () => {
      throw new Error("no");
    },
    () => "sha256:short",
    () => undefined as never,
  ];
  for (const port of ports)
    assert.deepEqual(refused(currentOf(s, setup, good, at(2), port)), ["grant-denied /current"]);
  // one bad digest of the two is enough
  let calls = 0;
  const second = (text: string) => (++calls === 2 ? "x" : sha256(text));
  assert.deepEqual(refused(currentOf(s, setup, good, at(2), second)), ["grant-denied /current"]);
});

test("workersOfItem names every attempt of the item, however it ended", () => {
  const ended = { startedAt: at(2), tableId: "table-1", deadlineAt: at(62) };
  const record = recordFixture([
    attemptFixture("queued", { actor: "q", role: "r1" }),
    attemptFixture("running", { ...launched, actor: "r", role: "r2" }),
    attemptFixture("crashed", { ...ended, state: "crashed", outcome: "unknown", actor: "c" }),
    attemptFixture("refused", { actor: "f", refused: { count: 1, digests: [] } }),
    attemptFixture("old-run", { ...ended, state: "crashed", outcome: "left", run: 0, actor: "o" }),
    attemptFixture("verify", { purpose: "verify", actor: "v", role: "qa" }),
    attemptFixture("other", { actor: "not-here" }, "T-2"),
  ]);
  assert.deepEqual(
    new Set(workersOfItem(record, "T-1").map((w) => `${w.actor} ${w.role}`)),
    new Set(["c dev", "f dev", "o dev", "q r1", "r r2", "v qa"]),
  );
  assert.equal(workersOfItem(record, "T-1").length, 6);
  assert.deepEqual(workersOfItem(record, "T-3"), []);
});

test("X48: an actor of a lost attempt may not approve", () => {
  const s = board();
  const lost = attemptFixture("lost", { actor: "agent-9", role: "gone" });
  const mine = attemptOn(s);
  const workers = workersOfItem(recordFixture([lost, mine]), "T-1");
  const current = value(currentOf(s, setup, mine, at(2), sha256));
  const asked = value(
    requestAuthorization(
      s,
      setup,
      {
        grantId: "g-1",
        action: "git.push",
        resource: "git:o/r#main",
        identity: { ...mine.ref, role: mine.role, actor: mine.actor },
        workflowRevision: `seq:${s.events.at(-1)!.seq}`,
        by: "host",
      },
      current,
    ),
  ).state;
  const approve = (actor: string) =>
    issueAuthorization(
      asked,
      setup,
      {
        grantId: "g-1",
        decision: "approve",
        by: "human",
        actor,
        note: "",
        expiresAt: at(600),
        workers,
      },
      value(currentOf(asked, setup, mine, at(3), sha256)),
    );
  assert.deepEqual(refused(approve("agent-9")), ["grant-denied /issuedBy/actor"]);
  const issued = value(approve("person-1"));
  // and the same values carry the grant to its use
  const now = value(currentOf(issued, setup, mine, at(4), sha256));
  const request = {
    action: "git.push",
    resource: "git:o/r#main",
    actor: mine.actor,
    attempt: mine.ref,
    inputDigest: now.brief.digest,
    profileRevision: now.profile.digest,
  };
  value(
    consumeAuthorization(
      issued,
      setup,
      { grantId: "g-1", request, purpose: "start", workers },
      now,
    ),
  );
});

/** The state with the record of one launched attempt whose digests are those of the dispatch. */
function dispatched(): { s: State; attempt: Attempt } {
  const s = board();
  const current = value(currentOf(s, setup, attemptOn(s), at(2), sha256));
  const attempt = attemptOn(s, {
    ...launched,
    actor: "agent-7",
    inputDigest: current.brief.digest,
    profileRevision: current.profile.digest,
    workflowRevision: `seq:${s.events.at(-1)!.seq}`,
  });
  return { s: writeRecord(s, recordFixture([attempt])), attempt };
}

test("envelopeOf rebuilds the dispatch from the stored attempt and its ledger line", () => {
  const { s, attempt } = dispatched();
  assert.deepEqual(envelopeOf(s, setup, attempt), {
    contractVersion: 1,
    kind: "dispatch",
    identity: { ...attempt.ref, role: attempt.role, actor: "agent-7" },
    revisions: {
      workflowRevision: attempt.workflowRevision,
      profileRevision: attempt.profileRevision,
      inputDigest: attempt.inputDigest,
    },
    brief: synthesizeBrief(s, setup.methodology, s.items["T-1"]!),
    reservation: { key: accountingKey(attempt.ref), tokens: 700, wallclockMs: 3_600_000 },
    grants: [],
    issuedAt: at(2),
    deadlineAt: at(3602),
  });
});

const without = (a: Attempt, key: "startedAt" | "deadlineAt"): Attempt => {
  const copy = { ...a };
  delete copy[key];
  return copy;
};

test("envelopeOf throws when there is no dispatch to rebuild", () => {
  const { s, attempt } = dispatched();
  const none = /no item, no ledger line or was not launched/;
  const cases: Array<[State, Attempt]> = [
    [s, { ...attempt, ref: { ...attempt.ref, itemId: "T-9" } }],
    [s, { ...attempt, ref: { ...attempt.ref, attemptId: "b" } }],
    [s, without(attempt, "startedAt")],
    [s, without(attempt, "deadlineAt")],
    [board(), attempt],
    [{ ...s, ext: { integrated: { v: 2 } } }, attempt],
  ];
  for (const [state, a] of cases) assert.throws(() => envelopeOf(state, setup, a), none);
});

test("C5 accepts a report against the rebuilt dispatch, after recordDispatch and recordSubject", () => {
  const { s, attempt } = dispatched();
  const report = sampleReport();
  Object.assign(report, {
    identity: { ...attempt.ref, role: attempt.role, actor: attempt.actor },
    inputDigest: attempt.inputDigest,
    startedAt: at(2),
    endedAt: at(3),
    observedAt: at(3),
  });
  report.evidence = report.evidence.map((e) => ({ ...e, attemptId: "a", at: at(3) }));
  const worker = workersOfItem(recordFixture([attempt]), "T-1")[0]!;
  let state = value(recordDispatch(s, { attempt: attempt.ref, worker }, at(2)));
  const [run] = report.evidence;
  state = value(
    recordSubject(
      state,
      {
        item: "T-1",
        commit: run!.commit!,
        artifactDigest: run!.artifactDigest!,
        stage: "delivered",
        hostId: "host-1",
        by: worker,
      },
      ["host-1"],
      at(3),
    ),
  );
  const current = value(currentOf(state, setup, attempt, at(4), sha256));
  const accepted = value(
    acceptExecution(
      state,
      report,
      {
        dispatch: envelopeOf(state, setup, attempt),
        attempt: current.attempt,
        trustedHosts: ["host-1"],
      },
      at(4),
    ),
  );
  assert.equal(accepted.added, true);
});
