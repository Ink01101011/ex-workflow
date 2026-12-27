// Runs one case of test/fixtures/adlc/cases.json. Node tests use this file and crabpot compiles it
// to Python (scripts/adlc-parity), so neither side writes it again. Pure: no node: or test import.
import type { AttemptRecord } from "../../src/common/adlc/attempt.ts";
import { checkGrant } from "../../src/common/adlc/grant.ts";
import {
  ledgerTotals,
  reconcile,
  release,
  reserve,
  type Ledger,
} from "../../src/common/adlc/ledger.ts";
import { checkReport, type ReportContext } from "../../src/common/adlc/report.ts";
import type {
  AuthorizationGrant,
  AuthorizationRequest,
  Checked,
  DispatchEnvelope,
  ExecutionReport,
  Usage,
} from "../../src/common/adlc/types.ts";
import { negotiateContractVersion } from "../../src/common/adlc/version.ts";
import { readContractDocument, type ContractDocumentName } from "../../src/schema/adlc.ts";

const LEDGER_TIME = "2026-12-18T00:10:00.000Z";

export interface Base {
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
export interface Case {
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
interface Outcome {
  result: Checked<unknown>;
  extra: Record<string, unknown>;
}

/** Splits a JSON pointer into keys (RFC 6901 unescaping). */
const keys = (pointer: string) =>
  pointer
    .split("/")
    .slice(1)
    .map((k) => k.replace(/~1/g, "/").replace(/~0/g, "~"));

function edit(root: Record<string, unknown>, pointer: string, value: unknown, remove: boolean) {
  const ks = keys(pointer);
  const last = ks.pop()!;
  let at = root;
  for (const k of ks) at = at[k] as Record<string, unknown>;
  if (remove) delete at[last];
  else at[last] = structuredClone(value);
}

/** A copy of `base` with the case's `set` and `remove` pointers applied. */
export function prepareCase(base: Base, c: Case): Base {
  const b = structuredClone(base) as unknown as Record<string, unknown>;
  for (const [p, v] of Object.entries(c.set ?? {})) edit(b, p, v, false);
  for (const p of c.remove ?? []) edit(b, p, undefined, true);
  return b as unknown as Base;
}

// no Array#toSorted: it needs Node 20 and the tests run on Node 18
// oxlint-disable-next-line unicorn/no-array-sort
const sorted = (xs: string[]): string[] => xs.sort();
const codeSet = (r: Checked<unknown>) =>
  r.ok ? [] : sorted([...new Set(r.rejections.map((x) => x.code))]);

function documentCheck(c: Case, b: Base): Outcome {
  const doc = c.document === "DispatchEnvelope" ? b.dispatch : b.report;
  return { result: readContractDocument(c.document!, doc), extra: {} };
}

/** checkReport alone, on the raw document: it must stand without the schema read in front of it. */
function directReportCheck(report: ExecutionReport, b: Base): Outcome {
  const r = checkReport(report, { dispatch: b.dispatch, attempt: b.attempt, ...b.context });
  return { result: r, extra: r.ok ? { state: r.value.state } : {} };
}

function reportCheck(b: Base): Outcome {
  const read = readContractDocument("ExecutionReport", b.report);
  if (!read.ok) return { result: read, extra: {} };
  return directReportCheck(read.value as ExecutionReport, b);
}

function ledgerCheck(c: Case): Outcome {
  let ledger: Ledger = { lines: {} };
  for (const s of c.ops ?? []) {
    let r: Checked<Ledger>;
    if (s.op === "reserve")
      r = reserve(
        ledger,
        { key: s.key, tokens: s.tokens, wallclockMs: s.wallclockMs },
        LEDGER_TIME,
      );
    else if (s.op === "reconcile") r = reconcile(ledger, s.key, s.usage, LEDGER_TIME);
    else if (s.op === "release") r = release(ledger, s.key, LEDGER_TIME);
    else throw new Error("unknown ledger op in case " + c.name);
    if (!r.ok) return { result: r, extra: {} };
    ledger = r.value;
  }
  return { result: { ok: true, value: ledger }, extra: { totals: ledgerTotals(ledger) } };
}

function grantCheck(c: Case, b: Base): Outcome {
  const consumed = ("consumed" in c ? c.consumed : []) as string[];
  return { result: checkGrant(b.grant, b.request, c.now!, consumed), extra: {} };
}

function negotiateCheck(c: Case): Outcome {
  const r = negotiateContractVersion("offered" in c ? (c.offered as never) : []);
  return { result: r, extra: r.ok ? { version: r.value } : {} };
}

/** The one place a new check kind is added. An unknown kind is an error, never a pass. */
function dispatchCheck(c: Case, b: Base): Outcome {
  switch (c.check) {
    case "document":
      return documentCheck(c, b);
    case "report":
      return reportCheck(b);
    case "report-direct":
      return directReportCheck(b.report, b);
    case "ledger":
      return ledgerCheck(c);
    case "grant":
      return grantCheck(c, b);
    case "negotiate":
      return negotiateCheck(c);
    default:
      throw new Error("unknown check in case " + c.name);
  }
}

export function runCase(c: Case, base: Base) {
  const { result, extra } = dispatchCheck(c, prepareCase(base, c));
  return { name: c.name, check: c.check, ok: result.ok, codes: codeSet(result), result, extra };
}
