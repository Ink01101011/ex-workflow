import { test } from "node:test";
import assert from "node:assert/strict";
import {
  acceptReport,
  failsKind,
  sameReport,
  standing,
  type AcceptanceContext,
  type StandingFacts,
} from "./acceptance.ts";
import type { AcceptedReport, ArtifactSubject, DispatchRecord } from "./evidence-book.ts";
import {
  ARTIFACT,
  COMMIT,
  INPUT,
  T0,
  T1,
  sampleAttempt,
  sampleDispatch,
  sampleReport,
} from "./fixtures.ts";
import type { Checked, ExecutionReport } from "./types.ts";

type Loose = Record<string, any>;
const OTHER = "f".repeat(40);
const OTHER_ARTIFACT = `sha256:${"c".repeat(64)}`;
const HARNESS = `sha256:${"d".repeat(64)}`;

const subject = (over: Partial<ArtifactSubject> = {}): ArtifactSubject => ({
  commit: COMMIT,
  artifactDigest: ARTIFACT,
  stage: "delivered",
  hostId: "host-1",
  by: { actor: "agent-7", role: "dev" },
  seq: 44,
  at: T1,
  ...over,
});
const dispatched = (over: Partial<DispatchRecord> = {}): DispatchRecord => ({
  id: "run-1/d-1/a-1",
  attempt: { runId: "run-1", dispatchId: "d-1", itemId: "T-1", attemptId: "a-1" },
  worker: { actor: "agent-7", role: "dev" },
  seq: 43,
  at: T1,
  ...over,
});
const context = (over: Partial<AcceptanceContext> = {}): AcceptanceContext => ({
  dispatch: sampleDispatch(),
  attempt: sampleAttempt(),
  trustedHosts: ["host-1"],
  subject: subject(),
  dispatched: dispatched(),
  seq: 50,
  ...over,
});
/** A sample report after `change`, which may break any type. */
const reportWith = (change: (r: Loose) => void): ExecutionReport => {
  const r = sampleReport() as unknown as Loose;
  change(r);
  return r as unknown as ExecutionReport;
};
const problems = (c: Checked<unknown>) =>
  c.ok ? [] : c.rejections.map((r) => `${r.code} ${r.path}`);
const record = (over: Partial<AcceptedReport> = {}): AcceptedReport => {
  const r = acceptReport(sampleReport(), context());
  assert.ok(r.ok);
  return { ...r.value, ...over };
};

test("an accepted report is bound to attempt, commit, artifact, harness, profile and verifier", () => {
  const report = reportWith((r) => (r.evidence[0].harnessDigest = HARNESS));
  const got = acceptReport(report, context({ scope: ["src/a.ts"] }));
  assert.deepEqual(got, {
    ok: true,
    value: {
      id: "run-1/d-1/a-1",
      attempt: { runId: "run-1", dispatchId: "d-1", itemId: "T-1", attemptId: "a-1" },
      worker: { actor: "agent-7", role: "dev" },
      hostId: "host-1",
      outcome: "succeeded",
      commit: COMMIT,
      artifactDigest: ARTIFACT,
      inputDigest: INPUT,
      profileRevision: "scrum@1",
      since: 42,
      seq: 50,
      at: T1,
      scope: ["src/a.ts"],
      evidence: [
        {
          kind: "test-run",
          ref: "ci/run/1",
          at: T1,
          result: "succeeded",
          harnessDigest: HARNESS,
          hostId: "host-1",
          verifier: { actor: "verifier-2", role: "qa", hostId: "host-1" },
        },
      ],
    },
  });
});

test("N34, N35: evidence for another commit or artifact than the subject is refused", () => {
  assert.deepEqual(
    problems(
      acceptReport(
        reportWith((r) => (r.evidence[0].commit = OTHER)),
        context(),
      ),
    ),
    ["stale-evidence /evidence/0/commit"],
  );
  assert.deepEqual(
    problems(
      acceptReport(
        reportWith((r) => (r.evidence[0].artifactDigest = OTHER_ARTIFACT)),
        context(),
      ),
    ),
    ["wrong-artifact /evidence/0/artifactDigest"],
  );
});

test("N36: a missing or malformed subject or position is refused", () => {
  const at = (over: Loose) =>
    problems(acceptReport(sampleReport(), { ...context(), ...over } as AcceptanceContext));
  assert.deepEqual(at({ subject: undefined }), ["invalid-shape /subject"]);
  assert.deepEqual(at({ subject: subject({ commit: "abc" }) }), ["invalid-shape /subject/commit"]);
  assert.deepEqual(at({ subject: { ...subject(), stage: "merged" } }), [
    "invalid-shape /subject/stage",
  ]);
  assert.deepEqual(at({ seq: -1 }), ["invalid-shape /seq"]);
  assert.deepEqual(problems(acceptReport(sampleReport(), null as unknown as AcceptanceContext)), [
    "invalid-shape /",
  ]);
  assert.deepEqual(problems(acceptReport(null as unknown as ExecutionReport, context())), [
    "invalid-shape /",
  ]);
});

test("N37: a reporting or observing host that is not trusted is refused", () => {
  const forged = "forged-attestation";
  const byHost = reportWith((r) => {
    r.reportedBy.hostId = "host-x";
    r.usage.provenance.hostId = "host-x";
  });
  assert.ok(problems(acceptReport(byHost, context())).includes(`${forged} /reportedBy/hostId`));
  const agent = reportWith(
    (r) => (r.evidence[0].provenance = { source: "agent", actor: "agent-7" }),
  );
  assert.deepEqual(problems(acceptReport(agent, context())), [`${forged} /evidence/0/provenance`]);
});

test("D32: without a named verifier the reporting attempt is the verifier", () => {
  const got = acceptReport(
    reportWith((r) => delete r.evidence[0].verifier),
    context(),
  );
  assert.ok(got.ok);
  assert.deepEqual(got.value.evidence[0]!.verifier, {
    actor: "agent-7",
    role: "dev",
    hostId: "host-1",
  });
});

test("N53: kinds that are statements of another source are refused", () => {
  for (const kind of ["risk-assessment", "context-snapshot", "policy:x", "policy:", ""])
    assert.deepEqual(
      problems(
        acceptReport(
          reportWith((r) => (r.evidence[0].kind = kind)),
          context(),
        ),
      ),
      ["invalid-shape /evidence/0/kind"],
      kind,
    );
});

test("what checkReport leaves open is refused before it is stored", () => {
  const cases: [string, (r: Loose) => void][] = [
    ["/evidence/0/ref", (r) => (r.evidence[0].ref = "")],
    ["/evidence/0/harnessDigest", (r) => (r.evidence[0].harnessDigest = "sha256:xyz")],
    ["/evidence/0/verifier/role", (r) => (r.evidence[0].verifier.role = "a/b")],
  ];
  for (const [path, change] of cases)
    assert.deepEqual(problems(acceptReport(reportWith(change), context())), [
      `invalid-shape ${path}`,
    ]);
  // ids with a slash would give two attempts one accounting key
  const dispatch = sampleDispatch();
  dispatch.identity.runId = "run/1";
  dispatch.reservation.key = "run/1/d-1/a-1";
  const attempt = sampleAttempt();
  attempt.ref.runId = "run/1";
  assert.deepEqual(
    problems(
      acceptReport(
        reportWith((r) => (r.identity.runId = "run/1")),
        context({
          dispatch,
          attempt,
          dispatched: dispatched({ attempt: { ...attempt.ref } }),
        }),
      ),
    ),
    ["invalid-shape /identity/runId"],
  );
  const short = sampleDispatch();
  short.revisions.inputDigest = "abc";
  assert.deepEqual(
    problems(
      acceptReport(
        reportWith((r) => (r.inputDigest = "abc")),
        context({ dispatch: short }),
      ),
    ),
    ["invalid-shape /inputDigest"],
  );
  const profile = sampleDispatch();
  profile.revisions.profileRevision = "";
  assert.deepEqual(problems(acceptReport(sampleReport(), context({ dispatch: profile }))), [
    "invalid-shape /dispatch/revisions/profileRevision",
  ]);
});

test("the dispatch position must be seq:<n> of an event before the start of the run", () => {
  for (const [revision, ok] of [
    ["seq:43", true],
    ["seq:44", false],
    ["seq:49", false],
    ["seq:0", true],
    ["seq:50", false],
    ["seq:999999", false],
    ["seq:99999999999999999999", false],
    ["seq:-1", false],
    ["seq:4.5", false],
    ["seq:", false],
    ["seq:42\n", false],
    ["42", false],
    [undefined, false],
  ] as const) {
    const dispatch = sampleDispatch();
    (dispatch.revisions as Loose).workflowRevision = revision;
    assert.deepEqual(
      problems(acceptReport(sampleReport(), context({ dispatch }))),
      ok ? [] : ["invalid-shape /dispatch/revisions/workflowRevision"],
      String(revision),
    );
  }
});

test("N54: an empty scope, an empty path or another shape is refused; no scope stays unknown", () => {
  for (const scope of [[], [""], ["src/a.ts", ""], "src/a.ts", null, [1]])
    assert.deepEqual(
      problems(acceptReport(sampleReport(), context({ scope: scope as unknown as string[] }))),
      ["invalid-shape /scope"],
      JSON.stringify(scope),
    );
  const got = acceptReport(sampleReport(), context());
  assert.ok(got.ok);
  assert.equal(Object.hasOwn(got.value, "scope"), false);
});

test("N50: every terminal outcome is kept as it is; a pending report is not accepted", () => {
  for (const result of ["failed", "inconclusive"]) {
    const got = acceptReport(
      reportWith((r) => {
        r.result = result;
        r.evidence[0].result = result;
      }),
      context(),
    );
    assert.ok(got.ok);
    assert.equal(got.value.outcome, result);
  }
  for (const state of ["timed-out", "cancelled", "crashed"]) {
    const got = acceptReport(
      reportWith((r) => {
        r.state = state;
        delete r.result;
        r.evidence = [];
      }),
      context(),
    );
    assert.ok(got.ok);
    assert.equal(got.value.outcome, state);
    assert.equal(got.value.commit, COMMIT);
  }
  const heartbeat = reportWith((r) => {
    r.state = "running";
    delete r.result;
  });
  assert.deepEqual(problems(acceptReport(heartbeat, context())), ["unsupported-transition /state"]);
});

test("what is checked is what is stored, also with getters", () => {
  const report = reportWith((r) => {
    let reads = 0;
    Object.defineProperty(r.evidence[0], "commit", {
      enumerable: true,
      get: () => (reads++ === 0 ? COMMIT : OTHER),
    });
    let kinds = 0;
    Object.defineProperty(r.evidence[0], "kind", {
      enumerable: true,
      get: () => (kinds++ === 0 ? "test-run" : "policy:x"),
    });
  });
  const got = acceptReport(report, context());
  assert.ok(got.ok);
  assert.equal(got.value.evidence[0]!.kind, "test-run");
  const throwing = reportWith((r) =>
    Object.defineProperty(r, "state", {
      enumerable: true,
      get: () => {
        throw new Error("no");
      },
    }),
  );
  assert.deepEqual(problems(acceptReport(throwing, context())), ["invalid-shape /"]);
});

test("sameReport compares every field the record keeps and trusts no shape", () => {
  const stored = record();
  assert.equal(sameReport(stored, sampleReport()), true);
  const changes: ((r: Loose) => void)[] = [
    (r) => (r.kind = "dispatch"),
    (r) => (r.contractVersion = 2),
    (r) => (r.identity.runId = "run-2"),
    (r) => (r.identity.dispatchId = "d-2"),
    (r) => (r.identity.itemId = "T-2"),
    (r) => (r.identity.attemptId = "a-2"),
    (r) => (r.identity.actor = "agent-8"),
    (r) => (r.identity.role = "qa"),
    (r) => (r.reportedBy.hostId = "host-2"),
    (r) => (r.state = "crashed"),
    (r) => (r.result = "failed"),
    (r) => delete r.result,
    (r) => (r.inputDigest = OTHER_ARTIFACT),
    (r) => (r.observedAt = T0),
    (r) => (r.evidence = []),
    (r) => (r.evidence = null),
    (r) => r.evidence.push(r.evidence[0]),
    (r) => (r.evidence[0] = null),
    (r) => (r.evidence[0].kind = "lint"),
    (r) => (r.evidence[0].ref = "ci/run/2"),
    (r) => (r.evidence[0].at = T0),
    (r) => (r.evidence[0].result = "failed"),
    (r) => (r.evidence[0].harnessDigest = HARNESS),
    (r) => (r.evidence[0].attemptId = "a-2"),
    (r) => (r.evidence[0].commit = OTHER),
    (r) => (r.evidence[0].artifactDigest = OTHER_ARTIFACT),
    (r) => (r.evidence[0].provenance.source = "agent"),
    (r) => (r.evidence[0].provenance.hostId = "host-2"),
    (r) => (r.evidence[0].provenance = null),
    (r) => (r.evidence[0].verifier.actor = "x"),
    (r) => (r.evidence[0].verifier.role = "x"),
    (r) => (r.evidence[0].verifier.hostId = "x"),
    (r) => (r.evidence[0].verifier = null),
    (r) => delete r.evidence[0].verifier,
    (r) => (r.identity = null),
    (r) => (r.reportedBy = null),
  ];
  changes.forEach((change, i) =>
    assert.equal(sameReport(stored, reportWith(change)), false, `change ${i}: ${change}`),
  );
  for (const x of [undefined, null, [], "x", 1]) assert.equal(sameReport(stored, x), false);
});

test("the position is before the acceptance, whatever the stored dispatch says", () => {
  const dispatch = sampleDispatch();
  dispatch.revisions.workflowRevision = "seq:50";
  assert.deepEqual(
    problems(
      acceptReport(sampleReport(), context({ dispatch, dispatched: dispatched({ seq: 60 }) })),
    ),
    ["invalid-shape /dispatch/revisions/workflowRevision"],
  );
});

test("N89: a report of an attempt without a recorded dispatch is refused", () => {
  for (const x of [undefined, null, {}, { ...dispatched(), worker: undefined }]) {
    const ctx = { ...context(), dispatched: x } as unknown as AcceptanceContext;
    assert.deepEqual(problems(acceptReport(sampleReport(), ctx)), [
      "unknown-key /identity/attemptId",
    ]);
  }
});

test("N90: a report by another worker than the recorded one, or for another attempt, is refused", () => {
  const at = (over: Partial<DispatchRecord>) =>
    problems(acceptReport(sampleReport(), context({ dispatched: dispatched(over) })));
  assert.deepEqual(at({ worker: { actor: "agent-8", role: "dev" } }), [
    "wrong-dispatch /identity/actor",
  ]);
  assert.deepEqual(at({ worker: { actor: "agent-7", role: "qa" } }), [
    "wrong-dispatch /identity/role",
  ]);
  for (const [key, other] of [
    ["runId", "run-2"],
    ["dispatchId", "d-2"],
    ["itemId", "T-2"],
    ["attemptId", "a-2"],
  ] as const)
    assert.deepEqual(at({ attempt: { ...dispatched().attempt, [key]: other } }), [
      `wrong-attempt /identity/${key}`,
    ]);
});

test("N94: a run that did not succeed fails every kind it was started for and brought nothing of", () => {
  for (const outcome of ["failed", "inconclusive", "timed-out", "cancelled", "crashed"] as const) {
    const r = record({ outcome, evidence: [] });
    assert.equal(failsKind(r, ["test-run"], "test-run"), true, outcome);
    assert.equal(failsKind(r, ["lint"], "test-run"), false, "started for something else");
    assert.equal(failsKind(r, [], "test-run"), false, "started for no evidence");
    assert.equal(failsKind(r, undefined, "test-run"), true, "nobody knows what it was for");
  }
  const partial = record({ outcome: "failed" });
  assert.equal(failsKind(partial, undefined, "test-run"), false, "its evidence speaks for itself");
  assert.equal(failsKind(partial, undefined, "lint"), true);
  assert.equal(failsKind(record({ evidence: [] }), ["test-run"], "test-run"), false, "succeeded");
});

test("N95, P19: a folder in the scope covers the paths under it and no other", () => {
  const at = (scope: string, path: string) =>
    standing(
      record({ scope: [scope] }),
      facts({ changes: [{ seq: 43, revision: "r", paths: [path] }] }),
    );
  for (const path of ["src", "src/a.ts", "src/x/y.ts"])
    assert.deepEqual(at("src", path), ["repo-changed"], path);
  for (const path of ["src2/a.ts", "src.ts", "lib/src/a.ts", "Src/a.ts"])
    assert.deepEqual(at("src", path), [], path);
  assert.deepEqual(at("src/a.ts", "src"), [], "a file does not cover its folder");
});

const facts = (over: Partial<StandingFacts> = {}): StandingFacts => ({
  subjects: [subject()],
  reworked: [],
  edited: [],
  config: [],
  changes: [],
  ...over,
});

test("standing: each reason alone, and only for events after the dispatch position", () => {
  const r = record();
  assert.deepEqual(standing(r, facts()), []);
  assert.deepEqual(standing(r, facts({ reworked: [42], edited: [42], config: [42] })), []);
  assert.deepEqual(standing(r, facts({ reworked: [43] })), ["reworked"]);
  assert.deepEqual(standing(r, facts({ edited: [43] })), ["edited"]);
  assert.deepEqual(standing(r, facts({ config: [43] })), ["config-changed"]);
  assert.deepEqual(standing(r, facts({ subjects: [subject({ commit: OTHER })] })), [
    "other-subject",
  ]);
  assert.deepEqual(
    standing(r, facts({ subjects: [subject({ artifactDigest: OTHER_ARTIFACT })] })),
    ["other-subject"],
  );
  assert.deepEqual(standing(r, facts({ subjects: [subject({ stage: "integrated", seq: 43 })] })), [
    "integrated",
  ]);
  assert.deepEqual(
    standing(r, facts({ subjects: [subject({ stage: "integrated", seq: 42 })] })),
    [],
  );
});

test("N46, N47, P6: a repository change counts by scope, position and revision", () => {
  const change = (seq: number, revision: string, ...paths: string[]) =>
    facts({ changes: [{ seq, revision, paths }] });
  const scoped = record({ scope: ["src/a.ts", "A"] });
  assert.deepEqual(standing(scoped, change(43, "r2", "src/b.ts", "src/a.ts")), ["repo-changed"]);
  assert.deepEqual(standing(scoped, change(43, "r2", "src/b.ts", "a")), [], "case counts");
  assert.deepEqual(standing(scoped, change(42, "r2", "src/a.ts")), []);
  assert.deepEqual(standing(scoped, change(43, COMMIT, "src/a.ts")), []);
  assert.deepEqual(standing(record(), change(43, "r2", "docs/x.md")), ["repo-changed"]);
  assert.deepEqual(standing(record(), change(43, COMMIT, "docs/x.md")), []);
});

test("standing lists all reasons in a fixed order", () => {
  assert.deepEqual(
    standing(
      record(),
      facts({
        subjects: [subject({ commit: OTHER, stage: "integrated", seq: 60 })],
        reworked: [60],
        edited: [60],
        config: [60],
        changes: [{ seq: 60, revision: "r", paths: ["x"] }],
      }),
    ),
    ["reworked", "other-subject", "integrated", "edited", "config-changed", "repo-changed"],
  );
});

test("N69, N70: another subject or an integration after the dispatch counts for good", () => {
  const at = (...subjects: Partial<ArtifactSubject>[]) =>
    standing(record(), facts({ subjects: subjects.map((s) => subject(s)) }));
  // the normal case: older subjects, then the attempt's own delivery
  assert.deepEqual(at({ commit: OTHER, seq: 40 }, { seq: 44 }), []);
  assert.deepEqual(at({ stage: "integrated", commit: OTHER, seq: 42 }, { seq: 44 }), []);
  assert.deepEqual(at({ seq: 44 }, { commit: OTHER, seq: 51 }, { seq: 52 }), ["other-subject"]);
  assert.deepEqual(at({ seq: 44 }, { artifactDigest: OTHER_ARTIFACT, seq: 51 }, { seq: 52 }), [
    "other-subject",
  ]);
  assert.deepEqual(at({ stage: "integrated", seq: 51 }, { commit: OTHER, seq: 52 }, { seq: 53 }), [
    "other-subject",
    "integrated",
  ]);
  // even without another commit in between, which recordSubject does not allow
  assert.deepEqual(at({ stage: "integrated", seq: 51 }, { seq: 52 }), ["integrated"]);
  assert.deepEqual(at({ commit: OTHER, seq: 40 }), ["other-subject"], "the current one, any age");
  assert.deepEqual(at(), ["other-subject"], "no subject is no match");
});

test("N118: a named verifier with a character nobody sees is refused", () => {
  const named = (actor: string) =>
    problems(
      acceptReport(
        reportWith((r) => (r.evidence[0].verifier.actor = actor)),
        context(),
      ),
    );
  assert.deepEqual(named("verifier-3"), []);
  assert.deepEqual(named("agent-7\u3164"), ["invalid-shape /evidence/0/verifier/actor"]);
});
