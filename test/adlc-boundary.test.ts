// ADLC B2 (ex-workflow #60): the contract's boundary. It stays pure, host-neutral, internal and
// additive: no bantamkit or host import, no clock read, no public export, legacy states unchanged.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import {
  ARTIFACT,
  COMMIT,
  sampleAttempt,
  sampleDispatch,
  sampleReport,
} from "../src/common/adlc/fixtures.ts";
import { checkReport } from "../src/common/adlc/report.ts";
import { usageFromAccounting } from "../src/common/adlc/usage.ts";
import { ADLC_DEFINITIONS } from "../src/schema/generated.ts";
import { validate, workflowStateSchema } from "../src/schema/index.ts";
import * as core from "../src/index.ts";
import type { WorkflowState } from "../src/index.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(here, "..");
const ADLC_DIR = path.join(ROOT, "src", "common", "adlc");
const CONTRACT_FILES = [
  ...readdirSync(ADLC_DIR)
    .filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"))
    .map((f) => path.join(ADLC_DIR, f)),
  path.join(ROOT, "src", "schema", "adlc.ts"),
];

function specifiers(file: string): string[] {
  const sf = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, false);
  const out: string[] = [];
  for (const st of sf.statements)
    if ((ts.isImportDeclaration(st) || ts.isExportDeclaration(st)) && st.moduleSpecifier)
      out.push((st.moduleSpecifier as ts.StringLiteral).text);
  return out;
}

test("the contract imports only relative ex-workflow modules: no bantamkit, crabpot, host or node: import", () => {
  assert.ok(CONTRACT_FILES.length >= 8);
  for (const file of CONTRACT_FILES)
    for (const spec of specifiers(file))
      assert.ok(spec.startsWith("."), `${path.relative(ROOT, file)} imports ${spec}`);
});

test("the contract reads no clock and no randomness: time is always injected", () => {
  for (const file of CONTRACT_FILES) {
    const text = readFileSync(file, "utf8");
    for (const banned of ["Date.now", "new Date(", "Math.random", "nowOf("])
      assert.ok(!text.includes(banned), `${path.relative(ROOT, file)} uses ${banned}`);
  }
  const ctx = {
    dispatch: sampleDispatch(),
    attempt: sampleAttempt(),
    trustedHosts: ["host-1"],
    expected: { commit: COMMIT, artifactDigest: ARTIFACT },
  };
  assert.deepEqual(checkReport(sampleReport(), ctx), checkReport(sampleReport(), ctx));
});

test("the contract is experimental: the root entry exports none of it", () => {
  for (const name of [
    "checkReport",
    "checkGrant",
    "reserve",
    "reconcile",
    "negotiateContractVersion",
  ])
    assert.ok(!Object.hasOwn(core, name), name);
});

test("schema fingerprint: the generated contract schema matches the pinned digest", () => {
  const pinned = JSON.parse(
    readFileSync(path.join(here, "fixtures", "adlc", "schema-fingerprint.json"), "utf8"),
  ) as { sha256: string };
  const actual = createHash("sha256").update(JSON.stringify(ADLC_DEFINITIONS)).digest("hex");
  assert.equal(
    actual,
    pinned.sha256,
    "the ADLC schema changed: update test/fixtures/adlc/schema-fingerprint.json in the same commit, and bump CONTRACT_VERSION if an existing reader would refuse the new shape",
  );
});

test("legacy states load unchanged and their accounting reads back as legacy usage", () => {
  const compat = path.join(here, "fixtures", "compat");
  let states = 0;
  let lines = 0;
  for (const version of readdirSync(compat))
    for (const name of readdirSync(path.join(compat, version))) {
      const state = JSON.parse(
        readFileSync(path.join(compat, version, name, "state.json"), "utf8"),
      ) as WorkflowState;
      states++;
      assert.deepEqual(validate(workflowStateSchema, state), [], `${version}/${name}`);
      for (const line of state.accounting) {
        lines++;
        const usage = usageFromAccounting(line);
        assert.notEqual(usage.kind, "unknown");
        assert.deepEqual(usage.provenance, { source: "legacy" });
      }
    }
  assert.equal(states, 40);
  assert.ok(lines > 0, "the deep compat fixtures carry accounting lines");
});
