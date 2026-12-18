import { test } from "node:test";
import assert from "node:assert/strict";
import { ARTIFACT, COMMIT, T1, sampleAttempt, sampleDispatch, sampleReport } from "./fixtures.ts";
import { checkReport, type ReportContext } from "./report.ts";
import type { Checked, ExecutionReport, RejectionCode } from "./types.ts";

const ctx = (over: Partial<ReportContext> = {}): ReportContext => ({
  dispatch: sampleDispatch(),
  attempt: sampleAttempt(),
  trustedHosts: ["host-1"],
  expected: { commit: COMMIT, artifactDigest: ARTIFACT },
  ...over,
});
const codes = (r: Checked<unknown>) => (r.ok ? [] : r.rejections.map((x) => x.code));
const withReport = (patch: (r: ExecutionReport) => void) => {
  const r = sampleReport();
  patch(r);
  return r;
};

test("a matching host report completes the attempt", () => {
  assert.deepEqual(checkReport(sampleReport(), ctx()), {
    ok: true,
    value: { ...sampleAttempt(), state: "completed", result: "succeeded", at: T1 },
  });
});

test("wrong dispatch: run, dispatch, item, role, actor or input digest", () => {
  for (const k of ["runId", "dispatchId", "itemId", "role", "actor"] as const) {
    const r = checkReport(
      withReport((x) => (x.identity[k] = "other")),
      ctx(),
    );
    assert.ok(codes(r).includes("wrong-dispatch"), k);
  }
  const digest = withReport((x) => (x.inputDigest = `sha256:${"c".repeat(64)}`));
  assert.deepEqual(codes(checkReport(digest, ctx())), ["wrong-dispatch"]);
});

test("wrong attempt: a superseded attempt's late report is refused", () => {
  const late = withReport((x) => {
    x.identity.attemptId = "a-0";
    for (const e of x.evidence) e.attemptId = "a-0";
  });
  assert.deepEqual(codes(checkReport(late, ctx())), ["wrong-attempt"]);
});

test("forged self-attestation: untrusted host, agent-sourced actual usage or evidence, self-verification", () => {
  assert.deepEqual(
    codes(checkReport(sampleReport(), ctx({ trustedHosts: [] }))),
    Array(4).fill("forged-attestation"),
  );
  const agentUsage = withReport(
    (x) => (x.usage.provenance = { source: "agent", actor: "agent-7" }),
  );
  assert.deepEqual(codes(checkReport(agentUsage, ctx())), ["forged-attestation"]);
  const otherHostUsage = withReport(
    (x) => (x.usage.provenance = { source: "host", hostId: "host-2" }),
  );
  assert.deepEqual(
    codes(checkReport(otherHostUsage, ctx({ trustedHosts: ["host-1", "host-2"] }))),
    ["forged-attestation"],
  );
  const agentEvidence = withReport(
    (x) => (x.evidence[0]!.provenance = { source: "agent", actor: "agent-7" }),
  );
  assert.deepEqual(codes(checkReport(agentEvidence, ctx())), ["forged-attestation"]);
  const selfVerified = withReport(
    (x) => (x.evidence[0]!.verifier = { actor: "agent-7", role: "qa", hostId: "host-1" }),
  );
  assert.deepEqual(codes(checkReport(selfVerified, ctx())), ["forged-attestation"]);
});

test("estimated or unknown usage from the agent is not attestation and is accepted as such", () => {
  const est = withReport(
    (x) =>
      (x.usage = {
        kind: "estimated",
        tokensIn: 1,
        tokensOut: 1,
        durationMs: 1,
        model: "m",
        provenance: { source: "agent", actor: "agent-7" },
        basis: "self-estimate",
      }),
  );
  assert.equal(checkReport(est, ctx()).ok, true);
});

test("wrong artifact and stale evidence (another attempt, or a commit before rework)", () => {
  const wrong = withReport((x) => (x.evidence[0]!.artifactDigest = `sha256:${"d".repeat(64)}`));
  assert.deepEqual(codes(checkReport(wrong, ctx())), ["wrong-artifact"]);
  const otherAttempt = withReport((x) => (x.evidence[0]!.attemptId = "a-0"));
  assert.deepEqual(codes(checkReport(otherAttempt, ctx())), ["stale-evidence"]);
  const oldCommit = withReport((x) => (x.evidence[0]!.commit = "f".repeat(40)));
  assert.deepEqual(codes(checkReport(oldCommit, ctx())), ["stale-evidence"]);
});

test("unsupported transition: a second terminal report, or completed without a result", () => {
  const done = { ...sampleAttempt(), state: "completed" as const, result: "succeeded" as const };
  assert.deepEqual(codes(checkReport(sampleReport(), ctx({ attempt: done }))), [
    "unsupported-transition",
  ]);
  const noResult = withReport((x) => delete x.result);
  assert.deepEqual(codes(checkReport(noResult, ctx())), ["invalid-shape"]);
});

test("a repeated pending state is a heartbeat; a crash keeps its usage for reconciliation", () => {
  const beat = withReport((x) => {
    x.state = "running";
    delete x.result;
  });
  assert.deepEqual(checkReport(beat, ctx()), { ok: true, value: { ...sampleAttempt(), at: T1 } });
  const crash = withReport((x) => {
    x.state = "crashed";
    delete x.result;
    x.error = { class: "crash", retryable: true, message: "worker exited 137" };
  });
  const r = checkReport(crash, ctx());
  assert.equal(r.ok && r.value.state, "crashed");
});

test("all rejections are listed, not only the first", () => {
  const many = withReport((x) => {
    x.identity.runId = "other";
    x.evidence[0]!.artifactDigest = `sha256:${"d".repeat(64)}`;
  });
  assert.deepEqual(codes(checkReport(many, ctx())), ["wrong-dispatch", "wrong-artifact"]);
});

// --- fail closed on malformed input (B2-T8F1) ---
const rejected = (r: Checked<unknown>) => {
  assert.equal(r.ok, false);
  return codes(r);
};
const bad = (v: unknown) => v as never;
const noDeadlineDispatch = () => {
  const d = sampleDispatch();
  delete d.deadlineAt;
  return d;
};

test("a missing or null part of the report or context is a rejection, never a throw", () => {
  const cases: Array<[string, () => Checked<unknown>]> = [
    ["report", () => checkReport(bad(undefined), ctx())],
    ["null report", () => checkReport(bad(null), ctx())],
    [
      "identity",
      () =>
        checkReport(
          withReport((x) => ((x as never as Record<string, unknown>).identity = null)),
          ctx(),
        ),
    ],
    [
      "usage",
      () =>
        checkReport(
          withReport((x) => ((x as never as Record<string, unknown>).usage = undefined)),
          ctx(),
        ),
    ],
    [
      "usage.provenance",
      () =>
        checkReport(
          withReport((x) => ((x.usage as never as Record<string, unknown>).provenance = null)),
          ctx(),
        ),
    ],
    [
      "reportedBy",
      () =>
        checkReport(
          withReport((x) => ((x as never as Record<string, unknown>).reportedBy = undefined)),
          ctx(),
        ),
    ],
    [
      "evidence",
      () =>
        checkReport(
          withReport((x) => ((x as never as Record<string, unknown>).evidence = undefined)),
          ctx(),
        ),
    ],
    [
      "evidence item",
      () =>
        checkReport(
          withReport((x) => ((x.evidence as unknown[])[0] = null)),
          ctx(),
        ),
    ],
    [
      "evidence provenance",
      () =>
        checkReport(
          withReport(
            (x) => ((x.evidence[0] as never as Record<string, unknown>).provenance = undefined),
          ),
          ctx(),
        ),
    ],
    ["trustedHosts", () => checkReport(sampleReport(), ctx({ trustedHosts: bad(undefined) }))],
    ["ctx", () => checkReport(sampleReport(), bad(undefined))],
    ["dispatch", () => checkReport(sampleReport(), ctx({ dispatch: bad(undefined) }))],
    ["attempt", () => checkReport(sampleReport(), ctx({ attempt: bad(null) }))],
  ];
  for (const [name, run] of cases) {
    const r = run();
    assert.equal(r.ok, false, name);
  }
});

test("observedAt must be a strict UTC instant inside the attempt's window", () => {
  for (const v of ["garbage", undefined, "2026-12-18T00:10:00+07:00", "2026-12-18"])
    assert.ok(
      rejected(
        checkReport(
          withReport((x) => ((x as never as Record<string, unknown>).observedAt = v)),
          ctx(),
        ),
      ).includes("invalid-shape"),
      String(v),
    );
  const before = withReport((x) => (x.observedAt = "2026-12-17T23:59:59.000Z"));
  assert.deepEqual(rejected(checkReport(before, ctx())), ["stale-evidence"]);
  const after = withReport((x) => (x.observedAt = "2026-12-18T01:00:00.001Z"));
  assert.deepEqual(rejected(checkReport(after, ctx())), ["stale-evidence"]);
  const noDeadline = ctx({ dispatch: noDeadlineDispatch() });
  assert.equal(
    checkReport(
      withReport((x) => (x.observedAt = "2026-12-19T00:00:00.000Z")),
      noDeadline,
    ).ok,
    true,
  );
});

test("a missing expectation rejects instead of skipping the artifact and commit checks", () => {
  assert.ok(
    rejected(checkReport(sampleReport(), ctx({ expected: bad(undefined) }))).includes(
      "invalid-shape",
    ),
  );
  assert.ok(
    rejected(checkReport(sampleReport(), ctx({ expected: bad({}) }))).includes("invalid-shape"),
  );
  assert.ok(
    rejected(checkReport(sampleReport(), ctx({ expected: bad({ commit: COMMIT }) }))).includes(
      "invalid-shape",
    ),
  );
});

test("the attempt record must belong to the dispatch", () => {
  for (const k of ["runId", "dispatchId", "itemId"] as const) {
    const attempt = sampleAttempt();
    attempt.ref[k] = "other";
    assert.ok(rejected(checkReport(sampleReport(), ctx({ attempt }))).includes("wrong-attempt"), k);
  }
});

test("empty or missing ids and host ids never compare equal", () => {
  const blank = withReport((x) => {
    (x.identity as never as Record<string, unknown>).runId = undefined;
    (x.reportedBy as never as Record<string, unknown>).hostId = undefined;
  });
  const dispatch = sampleDispatch();
  (dispatch.identity as never as Record<string, unknown>).runId = undefined;
  assert.equal(checkReport(blank, ctx({ dispatch, trustedHosts: bad([undefined]) })).ok, false);
  assert.equal(checkReport(sampleReport(), ctx({ trustedHosts: ["", "host-1"] })).ok, false);
  const emptyHost = withReport((x) => {
    x.reportedBy.hostId = "";
    x.usage.provenance = { source: "host", hostId: "" };
    x.evidence[0]!.provenance = { source: "host", hostId: "" };
    x.evidence[0]!.verifier = { actor: "v", role: "qa", hostId: "" };
  });
  assert.equal(checkReport(emptyHost, ctx({ trustedHosts: [""] })).ok, false);
});

test("result is one of the declared values and only a completed report carries one", () => {
  assert.ok(
    rejected(
      checkReport(
        withReport((x) => (x.result = "bogus" as never)),
        ctx(),
      ),
    ).includes("invalid-shape"),
  );
  assert.ok(
    rejected(
      checkReport(
        withReport((x) => (x.state = "bogus" as never)),
        ctx(),
      ),
    ).includes("invalid-shape"),
  );
  const running = withReport((x) => (x.state = "running"));
  assert.deepEqual(rejected(checkReport(running, ctx())), ["invalid-shape"]);
  const crashed = withReport((x) => (x.state = "crashed"));
  assert.deepEqual(rejected(checkReport(crashed, ctx())), ["invalid-shape"]);
});

test("a completed report needs evidence that agrees with its result", () => {
  assert.deepEqual(
    rejected(
      checkReport(
        withReport((x) => (x.evidence = [])),
        ctx(),
      ),
    ),
    ["invalid-shape"],
  );
  const contradict = withReport((x) => (x.evidence[0]!.result = "failed"));
  assert.deepEqual(rejected(checkReport(contradict, ctx())), ["invalid-shape"]);
  const failedOk = withReport((x) => {
    x.result = "failed";
    x.evidence[0]!.result = "failed";
  });
  assert.equal(checkReport(failedOk, ctx()).ok, true);
});

test("only a success claim is constrained by its evidence", () => {
  const mixed = withReport((x) => {
    x.result = "failed";
    x.evidence.push({ ...x.evidence[0]!, ref: "ci/run/2", result: "failed" });
  });
  assert.equal(checkReport(mixed, ctx()).ok, true);
  const inconclusive = withReport((x) => {
    x.result = "inconclusive";
    x.evidence = [];
  });
  assert.equal(checkReport(inconclusive, ctx()).ok, true);
  const failedNone = withReport((x) => {
    x.result = "failed";
    x.evidence = [];
  });
  assert.equal(checkReport(failedNone, ctx()).ok, true);
  const lie = withReport((x) => x.evidence.push({ ...x.evidence[0]!, result: "failed" }));
  assert.deepEqual(rejected(checkReport(lie, ctx())), ["invalid-shape"]);
});

// --- B2-REVF1: review findings I1, I2, M11 ---
const patchCtx = (patch: (c: Record<string, any>) => void): ReportContext => {
  const c = ctx() as unknown as Record<string, any>;
  patch(c);
  return c as unknown as ReportContext;
};
const patchUsage = (patch: (u: Record<string, unknown>) => void) =>
  withReport((x) => patch(x.usage as never as Record<string, unknown>));
const patchDoc = (patch: (r: Record<string, unknown>) => void) =>
  withReport((x) => patch(x as never as Record<string, unknown>));

test("a malformed attempt state or missing revisions is a rejection, never a throw", () => {
  const cases: Array<[string, ReportContext]> = [
    ["revisions deleted", patchCtx((c) => delete c.dispatch.revisions)],
    ["revisions null", patchCtx((c) => (c.dispatch.revisions = null))],
    ["inputDigest empty", patchCtx((c) => (c.dispatch.revisions.inputDigest = ""))],
    ["state deleted", patchCtx((c) => delete c.attempt.state)],
    ["state bogus", patchCtx((c) => (c.attempt.state = "bogus"))],
    ["state toString", patchCtx((c) => (c.attempt.state = "toString"))],
    ["state __proto__", patchCtx((c) => (c.attempt.state = "__proto__"))],
    ["result bogus", patchCtx((c) => (c.attempt.result = "bogus"))],
  ];
  for (const [name, c] of cases)
    assert.ok(rejected(checkReport(sampleReport(), c)).includes("invalid-shape"), name);
});

test("malformed usage, kind, version, error and handoff are refused by checkReport alone", () => {
  const cases: Array<[string, ExecutionReport, RejectionCode]> = [
    ["usage kind missing", patchUsage((u) => delete u.kind), "invalid-shape"],
    ["usage kind bogus", patchUsage((u) => (u.kind = "bogus")), "invalid-shape"],
    ["tokensIn negative", patchUsage((u) => (u.tokensIn = -5)), "invalid-shape"],
    ["tokensIn NaN", patchUsage((u) => (u.tokensIn = Number.NaN)), "invalid-shape"],
    ["tokensIn string", patchUsage((u) => (u.tokensIn = "5")), "invalid-shape"],
    ["tokensOut fractional", patchUsage((u) => (u.tokensOut = 1.5)), "invalid-shape"],
    ["durationMs missing", patchUsage((u) => delete u.durationMs), "invalid-shape"],
    ["model missing", patchUsage((u) => delete u.model), "invalid-shape"],
    [
      "estimated NaN",
      patchUsage((u) => Object.assign(u, { kind: "estimated", basis: "x", tokensIn: Number.NaN })),
      "invalid-shape",
    ],
    [
      "estimated -1",
      patchUsage((u) => Object.assign(u, { kind: "estimated", basis: "x", tokensOut: -1 })),
      "invalid-shape",
    ],
    ["estimated without basis", patchUsage((u) => (u.kind = "estimated")), "invalid-shape"],
    [
      "unknown with figures",
      patchUsage((u) => Object.assign(u, { kind: "unknown", reason: "lost" })),
      "invalid-shape",
    ],
    ["kind dispatch", patchDoc((r) => (r.kind = "dispatch")), "invalid-shape"],
    ["contractVersion 99", patchDoc((r) => (r.contractVersion = 99)), "unknown-schema"],
    ["contractVersion missing", patchDoc((r) => delete r.contractVersion), "unknown-schema"],
    ["error string", patchDoc((r) => (r.error = "str")), "invalid-shape"],
    [
      "error class bogus",
      patchDoc((r) => (r.error = { class: "x", retryable: true, message: "m" })),
      "invalid-shape",
    ],
    ["handoff number", patchDoc((r) => (r.handoff = 5)), "invalid-shape"],
    ["handoff null", patchDoc((r) => (r.handoff = null)), "invalid-shape"],
  ];
  for (const [name, report, code] of cases)
    assert.ok(rejected(checkReport(report, ctx())).includes(code), name);
  // unknown usage without figures stays valid
  const unknown = patchUsage((u) => {
    for (const k of ["tokensIn", "tokensOut", "durationMs"]) delete u[k];
    Object.assign(u, { kind: "unknown", reason: "lost" });
  });
  assert.equal(checkReport(unknown, ctx()).ok, true);
});

test("the report must be for the dispatch's own attempt and reservation", () => {
  const other = patchCtx((c) => (c.dispatch.identity.attemptId = "a-2"));
  assert.ok(rejected(checkReport(sampleReport(), other)).includes("wrong-attempt"));
  const key = patchCtx((c) => (c.dispatch.reservation.key = "run-1/d-1/a-9"));
  assert.deepEqual(rejected(checkReport(sampleReport(), key)), ["invalid-shape"]);
  const noKey = patchCtx((c) => delete c.dispatch.reservation);
  assert.ok(rejected(checkReport(sampleReport(), noKey)).includes("invalid-shape"));
});
