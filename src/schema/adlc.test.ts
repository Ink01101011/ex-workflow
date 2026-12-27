import { test } from "node:test";
import assert from "node:assert/strict";
import { sampleDispatch, sampleReport } from "../common/adlc/fixtures.ts";
import { readContractDocument } from "./adlc.ts";
import { ADLC_DEFINITIONS } from "./generated.ts";
import * as schemaEntry from "./index.ts";

test("the ADLC schema is generated from src/common/adlc/types.ts and reuses the core types", () => {
  for (const name of [
    "DispatchEnvelope",
    "ExecutionReport",
    "Brief",
    "Handoff",
    "AuthorizationGrant",
  ])
    assert.ok(Object.hasOwn(ADLC_DEFINITIONS, name), name);
  // ExecutionEvidence extends Evidence: every Evidence property is present
  const evidence = ADLC_DEFINITIONS.ExecutionEvidence?.properties ?? {};
  for (const k of ["kind", "ref", "by", "at", "data", "attemptId", "commit", "artifactDigest"])
    assert.ok(Object.hasOwn(evidence, k), k);
});

test("unknown usage has no token figures in the schema", () => {
  const branches = ADLC_DEFINITIONS.Usage?.anyOf ?? [];
  const unknown = branches.find((b) => b.properties?.kind?.const === "unknown");
  assert.ok(unknown);
  assert.equal(unknown.additionalProperties, false);
  assert.ok(!Object.hasOwn(unknown.properties ?? {}, "tokensIn"));
});

test("the public schema entry does not serve the experimental contract", () => {
  assert.ok(!Object.keys(schemaEntry).some((k) => /adlc|dispatch|execution/i.test(k)));
});

test("valid documents are read", () => {
  assert.equal(readContractDocument("DispatchEnvelope", sampleDispatch()).ok, true);
  assert.equal(readContractDocument("ExecutionReport", sampleReport()).ok, true);
});

test("an unknown contract version is unknown-schema and nothing else is checked", () => {
  const r = readContractDocument("ExecutionReport", { contractVersion: 2, junk: true });
  assert.deepEqual(r.ok ? [] : r.rejections.map((x) => [x.code, x.path]), [
    ["unknown-schema", "/contractVersion"],
  ]);
});

test("shape errors are invalid-shape with a JSON pointer", () => {
  const notObject = readContractDocument("DispatchEnvelope", []);
  assert.deepEqual(notObject.ok ? [] : notObject.rejections.map((x) => x.code), ["invalid-shape"]);
  const zeroUnknown = {
    ...sampleReport(),
    usage: { kind: "unknown", reason: "x", tokensIn: 0, provenance: { source: "legacy" } },
  };
  const r = readContractDocument("ExecutionReport", zeroUnknown);
  assert.equal(r.ok, false);
  if (!r.ok) assert.ok(r.rejections.every((x) => x.code === "invalid-shape"));
  const badDigest = { ...sampleReport(), inputDigest: "md5:abc" };
  const d = readContractDocument("ExecutionReport", badDigest);
  assert.deepEqual(d.ok ? [] : d.rejections.map((x) => [x.code, x.path]), [
    ["invalid-shape", "/inputDigest"],
  ]);
  const negative = { ...sampleDispatch(), reservation: { key: "k", tokens: -1, wallclockMs: 0 } };
  const n = readContractDocument("DispatchEnvelope", negative);
  assert.deepEqual(n.ok ? [] : n.rejections.map((x) => x.path), ["/reservation/tokens"]);
});

test("a dispatch whose grant has the old shape, or a free-form workflow revision, is invalid-shape", () => {
  const grant = {
    grantId: "g-1",
    resource: "git:acme/alpha-service#feat-x",
    action: "git.push",
    actor: "agent-7",
    attempt: { runId: "run-1", dispatchId: "d-1", itemId: "T-1", attemptId: "a-1" },
    workflowRevision: "seq:42",
    inputDigest: sampleDispatch().revisions.inputDigest,
    profileRevision: "scrum@1",
    issuedBy: "pending:P3",
    issuedAt: "2026-12-18T00:00:00.000Z",
    expiresAt: "2026-12-18T01:00:00.000Z",
    use: "once" as const,
  };
  const paths = (grants: unknown[], revisions = sampleDispatch().revisions) => {
    const r = readContractDocument("DispatchEnvelope", { ...sampleDispatch(), revisions, grants });
    return r.ok ? [] : r.rejections.map((x) => [x.code, x.path]);
  };
  assert.deepEqual(paths([grant]), []);
  for (const key of ["inputDigest", "profileRevision"] as const) {
    const { [key]: _gone, ...old } = grant;
    assert.ok(paths([old]).length > 0, key);
    assert.ok(
      paths([old]).every(([code]) => code === "invalid-shape"),
      key,
    );
  }
  assert.ok(paths([{ ...grant, inputDigest: "md5:abc" }]).length > 0);
  assert.ok(paths([{ ...grant, workflowRevision: "42" }]).length > 0);
  assert.ok(paths([], { ...sampleDispatch().revisions, workflowRevision: "42" }).length > 0);
});
