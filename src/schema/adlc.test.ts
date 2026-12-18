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
