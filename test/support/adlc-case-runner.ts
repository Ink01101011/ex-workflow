// Runs one case of test/fixtures/adlc/cases.json. Node tests use this file and crabpot compiles it
// to Python (scripts/adlc-parity), so neither side writes it again. Pure: no node: or test import.
import {
  acceptReport,
  failsKind,
  standing,
  type AcceptanceContext,
  type StandingFacts,
} from "../../src/common/adlc/acceptance.ts";
import type { AttemptRecord } from "../../src/common/adlc/attempt.ts";
import {
  addRequest,
  endRecord,
  issueRecord,
  useRecord,
  type AuthorizationBook,
  type AuthorizationRecord,
} from "../../src/common/adlc/authorization.ts";
import { briefText, profileText, type ProfileInput } from "../../src/common/adlc/canonical.ts";
import {
  readEvidenceBook,
  type AcceptedReport,
  type ArtifactSubject,
  type DispatchRecord,
  type LogEvent,
} from "../../src/common/adlc/evidence-book.ts";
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
import { ingestCheck, type IngestStep } from "./adlc-ingest-cases.ts";
import {
  candidateCheck,
  candidateTextCheck,
  loosenedCheck,
  planBookCheck,
  planCheck,
  profileCheck,
  promotionBookCheck,
  versionSetCheck,
  profileChangeCheck,
  versionTextCheck,
  type ProfileBase,
} from "./adlc-profile-cases.ts";
import { recoverCheck, type RecoverInput } from "./adlc-recover-cases.ts";

const LEDGER_TIME = "2026-12-18T00:10:00.000Z";

export interface Base {
  dispatch: DispatchEnvelope;
  report: ExecutionReport;
  attempt: AttemptRecord;
  context: Pick<ReportContext, "trustedHosts" | "expected">;
  grant: AuthorizationGrant;
  request: AuthorizationRequest;
  record: AuthorizationRecord;
  subject: ArtifactSubject;
  dispatched?: DispatchRecord;
  profile: ProfileInput;
  standing: { record: AcceptedReport; facts: StandingFacts };
  evidence: { book?: unknown; log: LogEvent[] };
  practice: ProfileBase;
}
type AuthorizationStep =
  | { op: "request"; set?: Record<string, unknown> }
  | { op: "issue"; grantId: string; by: Parameters<typeof issueRecord>[2]; now: string }
  | { op: "use"; grantId: string; set?: Record<string, unknown>; now: string }
  | {
      op: "end";
      grantId: string;
      to: Parameters<typeof endRecord>[2];
      why: { by: string; reason: string };
      now: string;
    };
type LedgerStep =
  | { op: "reserve"; key: string; tokens: number; wallclockMs: number }
  | { op: "reconcile"; key: string; usage: Usage }
  | { op: "release"; key: string };
export interface Case {
  name: string;
  check:
    | "document"
    | "report"
    | "report-direct"
    | "ledger"
    | "grant"
    | "negotiate"
    | "brief-text"
    | "profile-text"
    | "authorization"
    | "acceptance"
    | "standing"
    | "fails-kind"
    | "evidence-book"
    | "profile"
    | "plan"
    | "plan-book"
    | "candidate"
    | "candidate-text"
    | "version-text"
    | "loosened"
    | "promotion-book"
    | "version-set"
    | "profile-change"
    | "recover-step"
    | "ingest";
  /** of the flow checks of C3 and the profiles: why the recorded answer is right */
  why?: string;
  input?: RecoverInput;
  launched?: boolean;
  steps?: IngestStep[];
  document?: ContractDocumentName;
  set?: Record<string, unknown>;
  remove?: string[];
  ops?: (LedgerStep | AuthorizationStep)[];
  facts?: Record<string, unknown>;
  seq?: number;
  scope?: string[];
  /** fails-kind: what the run was started for, and the kind asked about */
  kinds?: string[];
  kind?: string;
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
  for (const s of (c.ops ?? []) as LedgerStep[]) {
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

// For the kinds below `totals` is what the kind compares (spec C5 section 9).

function textCheck(r: Checked<string>): Outcome {
  return { result: r, extra: r.ok ? { totals: r.value } : {} };
}

/** The book operations in their order on an empty book; the first refusal ends the case. */
function authorizationCheck(c: Case, b: Base): Outcome {
  let book: AuthorizationBook = { version: 1, records: [] };
  const view = () => ({
    totals: book.records.map((r) => ({ grantId: r.grantId, status: r.status, uses: r.uses })),
  });
  for (const s of (c.ops ?? []) as AuthorizationStep[]) {
    let r: Checked<AuthorizationBook>;
    if (s.op === "request")
      r = addRequest(book, { ...b.record, ...s.set } as unknown as AuthorizationRecord);
    else if (s.op === "issue") r = issueRecord(book, s.grantId, s.by, s.now);
    else if (s.op === "use")
      r = useRecord(
        book,
        s.grantId,
        { ...b.request, ...s.set } as unknown as AuthorizationRequest,
        s.now,
      );
    else if (s.op === "end") {
      const ended = endRecord(book, s.grantId, s.to, s.why, s.now);
      r = ended.ok ? { ok: true, value: ended.value.book } : ended;
    } else throw new Error("unknown authorization op in case " + c.name);
    if (!r.ok) return { result: r, extra: view() };
    book = r.value;
  }
  return { result: { ok: true, value: book }, extra: view() };
}

function acceptanceCheck(c: Case, b: Base): Outcome {
  const context: AcceptanceContext = {
    dispatch: b.dispatch,
    attempt: b.attempt,
    trustedHosts: b.context.trustedHosts,
    subject: b.subject,
    seq: c.seq!,
  };
  if (b.dispatched !== undefined) context.dispatched = b.dispatched;
  if (c.scope !== undefined) context.scope = c.scope;
  const r = acceptReport(b.report, context);
  return {
    result: r,
    extra: r.ok ? { totals: { outcome: r.value.outcome, evidence: r.value.evidence } } : {},
  };
}

function standingCheck(b: Base): Outcome {
  const stale = standing(b.standing.record, b.standing.facts);
  return { result: { ok: true, value: stale }, extra: { totals: stale } };
}

function failsKindCheck(c: Case, b: Base): Outcome {
  const fails = failsKind(b.standing.record, c.kinds, c.kind!);
  return { result: { ok: true, value: fails }, extra: { totals: fails } };
}

/** The stored book against the log; `totals` is where the faults are, or the items read. */
function evidenceBookCheck(b: Base): Outcome {
  const r = readEvidenceBook(b.evidence.book, b.evidence.log);
  const totals = r.ok ? Object.keys(r.value.items) : r.rejections.map((x) => x.path);
  return { result: r, extra: { totals } };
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
    case "brief-text":
      return textCheck(briefText(b.dispatch.brief, c.facts!));
    case "profile-text":
      return textCheck(profileText(b.profile));
    case "authorization":
      return authorizationCheck(c, b);
    case "acceptance":
      return acceptanceCheck(c, b);
    case "standing":
      return standingCheck(b);
    case "fails-kind":
      return failsKindCheck(c, b);
    case "evidence-book":
      return evidenceBookCheck(b);
    case "profile":
      return profileCheck(b.practice);
    case "plan":
      return planCheck(b.practice);
    case "plan-book":
      return planBookCheck(b.practice);
    case "candidate":
      return candidateCheck(b.practice);
    case "candidate-text":
      return candidateTextCheck(b.practice);
    case "version-text":
      return versionTextCheck(b.practice);
    case "loosened":
      return loosenedCheck(b.practice);
    case "promotion-book":
      return promotionBookCheck(b.practice);
    case "version-set":
      return versionSetCheck(b.practice);
    case "profile-change":
      return profileChangeCheck(b.practice);
    case "recover-step":
      return recoverCheck(c.input!);
    case "ingest":
      return ingestCheck({ launched: c.launched ?? true, steps: c.steps! });
    default:
      throw new Error("unknown check in case " + c.name);
  }
}

export function runCase(c: Case, base: Base) {
  const { result, extra } = dispatchCheck(c, prepareCase(base, c));
  return { name: c.name, check: c.check, ok: result.ok, codes: codeSet(result), result, extra };
}
