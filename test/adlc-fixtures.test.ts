// ADLC B2 (ex-workflow #60): runs the shared cross-runtime fixtures in test/fixtures/adlc/cases.json
// against the TypeScript contract. The Python side runs the same file through the generated core
// once crabpot #27 (B3) lands; it is never hand-ported.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { AttemptRecord } from "../src/common/adlc/attempt.ts";
import { sampleAttempt, sampleDispatch, sampleReport } from "../src/common/adlc/fixtures.ts";
import { checkGrant } from "../src/common/adlc/grant.ts";
import {
  ledgerTotals,
  reconcile,
  release,
  reserve,
  type Ledger,
} from "../src/common/adlc/ledger.ts";
import { checkReport, type ReportContext } from "../src/common/adlc/report.ts";
import type {
  AuthorizationGrant,
  AuthorizationRequest,
  Checked,
  DispatchEnvelope,
  ExecutionReport,
  Usage,
} from "../src/common/adlc/types.ts";
import { negotiateContractVersion } from "../src/common/adlc/version.ts";
import { readContractDocument, type ContractDocumentName } from "../src/schema/adlc.ts";

const FILE = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "fixtures",
  "adlc",
  "cases.json",
);
const T = "2026-12-18T00:10:00.000Z";

interface Base {
  dispatch: DispatchEnvelope;
  report: ExecutionReport;
  attempt: AttemptRecord;
  context: Pick<ReportContext, "trustedHosts" | "expected">;
  grant: AuthorizationGrant;
  request: AuthorizationRequest;
}
type LedgerStep =
  | { op: "reserve"; key: string; tokens: number; wallclockMs: number }
  | { op: "reconcile"; key: string; usage: Usage }
  | { op: "release"; key: string };
interface Case {
  name: string;
  check: "document" | "report" | "report-direct" | "ledger" | "grant" | "negotiate";
  document?: ContractDocumentName;
  set?: Record<string, unknown>;
  remove?: string[];
  ops?: LedgerStep[];
  now?: string;
  consumed?: unknown;
  offered?: unknown;
  expect: { ok: boolean; codes?: string[]; state?: string; totals?: unknown; version?: number };
}
const file = JSON.parse(readFileSync(FILE, "utf8")) as {
  contractVersion: number;
  base: Base;
  cases: Case[];
};

/** Splits a JSON pointer into keys (RFC 6901 unescaping). */
const keys = (pointer: string) =>
  pointer
    .split("/")
    .slice(1)
    .map((k) => k.replace(/~1/g, "/").replace(/~0/g, "~"));
function edit(root: Record<string, unknown>, pointer: string, value: unknown, remove: boolean) {
  const ks = keys(pointer);
  const last = ks.pop()!;
  let at = root as Record<string, unknown>;
  for (const k of ks) at = at[k] as Record<string, unknown>;
  if (remove) delete at[last];
  else at[last] = structuredClone(value);
}
function prepare(c: Case): Base {
  const b = structuredClone(file.base) as unknown as Record<string, unknown>;
  for (const [p, v] of Object.entries(c.set ?? {})) edit(b, p, v, false);
  for (const p of c.remove ?? []) edit(b, p, undefined, true);
  return b as unknown as Base;
}
// no Array#toSorted: it needs Node 20 and the tests run on Node 18
// oxlint-disable-next-line unicorn/no-array-sort
const sorted = (xs: string[]): string[] => xs.sort();
const codeSet = (r: Checked<unknown>) =>
  r.ok ? [] : sorted([...new Set(r.rejections.map((x) => x.code))]);

function run(c: Case, b: Base): { result: Checked<unknown>; extra: Record<string, unknown> } {
  switch (c.check) {
    case "document": {
      const doc = c.document === "DispatchEnvelope" ? b.dispatch : b.report;
      return { result: readContractDocument(c.document!, doc), extra: {} };
    }
    case "report": {
      const read = readContractDocument("ExecutionReport", b.report);
      if (!read.ok) return { result: read, extra: {} };
      const r = checkReport(read.value, { dispatch: b.dispatch, attempt: b.attempt, ...b.context });
      return { result: r, extra: r.ok ? { state: r.value.state } : {} };
    }
    case "report-direct": {
      // checkReport alone, on the raw document: it must stand without the schema read in front of it
      const r = checkReport(b.report, { dispatch: b.dispatch, attempt: b.attempt, ...b.context });
      return { result: r, extra: r.ok ? { state: r.value.state } : {} };
    }
    case "ledger": {
      let ledger: Ledger = { lines: {} };
      for (const s of c.ops ?? []) {
        const r =
          s.op === "reserve"
            ? reserve(ledger, { key: s.key, tokens: s.tokens, wallclockMs: s.wallclockMs }, T)
            : s.op === "reconcile"
              ? reconcile(ledger, s.key, s.usage, T)
              : release(ledger, s.key, T);
        if (!r.ok) return { result: r, extra: {} };
        ledger = r.value;
      }
      return { result: { ok: true, value: ledger }, extra: { totals: ledgerTotals(ledger) } };
    }
    case "grant":
      return {
        result: checkGrant(
          b.grant,
          b.request,
          c.now!,
          ("consumed" in c ? c.consumed : []) as string[],
        ),
        extra: {},
      };
    case "negotiate": {
      const r = negotiateContractVersion("offered" in c ? (c.offered as never) : []);
      return { result: r, extra: r.ok ? { version: r.value } : {} };
    }
  }
}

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

for (const c of file.cases)
  test(`fixture: ${c.name}`, () => {
    const { result, extra } = run(c, prepare(c));
    assert.equal(result.ok, c.expect.ok, JSON.stringify(result));
    if (!c.expect.ok) assert.deepEqual(codeSet(result), c.expect.codes);
    for (const k of ["state", "totals", "version"] as const)
      if (c.expect[k] !== undefined) assert.deepEqual(extra[k], c.expect[k], k);
  });
