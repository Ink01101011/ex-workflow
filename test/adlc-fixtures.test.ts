// ADLC B2 (ex-workflow #60): runs the shared cross-runtime fixtures in test/fixtures/adlc/cases.json
// against the TypeScript contract. The Python side runs the same file with the same case runner
// (test/support/adlc-case-runner.ts) compiled by crabpot; it is never hand-ported.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { sampleAttempt, sampleDispatch, sampleReport } from "../src/common/adlc/fixtures.ts";
import { runCase, type Base, type Case } from "./support/adlc-case-runner.ts";

const FILE = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "fixtures",
  "adlc",
  "cases.json",
);
const file = JSON.parse(readFileSync(FILE, "utf8")) as {
  contractVersion: number;
  base: Base;
  cases: Case[];
};

test("the fixture file is contract version 1 and its base matches the TypeScript samples", () => {
  assert.equal(file.contractVersion, 1);
  assert.deepEqual(file.base.dispatch, sampleDispatch());
  assert.deepEqual(file.base.report, sampleReport());
  assert.deepEqual(file.base.attempt, sampleAttempt());
  const names = file.cases.map((c) => c.name);
  assert.equal(new Set(names).size, names.length, "case names are unique");
});

test("every rejection code of the contract has at least one fixture", () => {
  const seen = new Set(file.cases.flatMap((c) => c.expect.codes ?? []));
  for (const code of [
    "unknown-schema",
    "invalid-shape",
    "wrong-dispatch",
    "wrong-attempt",
    "forged-attestation",
    "wrong-artifact",
    "stale-evidence",
    "duplicate-usage",
    "unsupported-transition",
    "grant-denied",
    "unknown-key",
  ])
    assert.ok(seen.has(code), code);
});

test("every case of the flows of C3 says why and has a recorded answer", () => {
  for (const check of ["recover-step", "ingest"]) {
    const cases = file.cases.filter((c) => c.check === check);
    assert.ok(cases.length >= 27, `only ${cases.length} ${check} cases`);
    for (const c of cases) assert.ok(c.why && c.expect.totals !== undefined, c.name);
  }
});

for (const c of file.cases)
  test(`fixture: ${c.name}`, () => {
    const { ok, codes, result, extra } = runCase(c, file.base);
    assert.equal(ok, c.expect.ok, JSON.stringify(result));
    if (!c.expect.ok) assert.deepEqual(codes, c.expect.codes);
    for (const k of ["state", "totals", "version"] as const)
      if (c.expect[k] !== undefined) assert.deepEqual(extra[k], c.expect[k], k);
  });

const broken = (part: object): Case =>
  ({ name: "broken", expect: { ok: true }, ...part }) as unknown as Case;

test("the case runner refuses an unknown check kind", () => {
  assert.throws(() => runCase(broken({ check: "no-such-check" }), file.base), /unknown check/);
  assert.throws(() => runCase(broken({}), file.base), /unknown check/);
});

test("the case runner refuses an unknown ledger op", () => {
  const c = broken({ check: "ledger", ops: [{ op: "no-such-op", key: "k" }] });
  assert.throws(() => runCase(c, file.base), /unknown ledger op/);
});

test("the case runner refuses an unknown ingest op", () => {
  const c = broken({ check: "ingest", steps: [{ op: "no-such-op", at: 1 }] });
  assert.throws(() => runCase(c, file.base), /unknown ingest op/);
});

test("running a case does not change the base", () => {
  const before = JSON.stringify(file.base);
  runCase(broken({ check: "report", set: { "/report/attemptId": "x" } }), file.base);
  assert.equal(JSON.stringify(file.base), before);
});
