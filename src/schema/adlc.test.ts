import { test } from "node:test";
import assert from "node:assert/strict";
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
