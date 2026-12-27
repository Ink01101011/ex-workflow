// ADLC C3 (ex-workflow #62, docs/adlc/specs/C3-spec.md sections 2 and 6): the durable record of the
// integrated runtime in `state.ext.integrated`, its reader and its writer. The stored record is input
// like any other: it is copied once and checked in full. Experimental.
import { plainCopy } from "../common/adlc/evidence-book.ts";
import { accountingKey, type Ledger } from "../common/adlc/ledger.ts";
import type {
  AttemptRef,
  AttemptResult,
  AttemptState,
  ContractId,
  Digest,
  RejectionCode,
  Timestamp,
  WorkflowRevision,
} from "../common/adlc/types.ts";
import type { ApplyResult, CeremonyInput, Methodology, WorkflowState } from "../core/types.ts";
import { readExt, writeExt } from "../interface/ext.ts";
import { ADLC_DEFINITIONS } from "../schema/generated.ts";
import { validate } from "../schema/validate.ts";

export interface Lease {
  holder: ContractId;
  token: number;
  until: Timestamp;
  /** its length when it was last written; a launch and an older release store none */
  ms?: number;
}
export type AttemptOutcome =
  /** `complete()` took the handoff */
  | "accepted"
  /** it ended, and is known not to be a completion */
  | "not-accepted"
  /** nobody knows whether or how it ended */
  | "unknown"
  /** stopped on request */
  | "cancelled"
  /** sealed */
  | "never-started"
  /** queued, then rejected, stale, revoked or expired */
  | "denied"
  /** a verify attempt whose report was accepted */
  | "verified"
  /** the item left this run by another hand */
  | "left";
export interface Attempt {
  ref: AttemptRef;
  purpose: "work" | "verify";
  role: ContractId;
  actor: string;
  model: string;
  state: AttemptState;
  result?: AttemptResult;
  /** last change of `state`; a renewed lease does not move it */
  at: Timestamp;
  /** of C5's brief text and profile text, at the dispatch */
  inputDigest: Digest;
  profileRevision: string;
  /** `seq:<n>`, the last event when the dispatch was decided */
  workflowRevision: WorkflowRevision;
  run: number;
  lane: "enforced" | "advisory";
  /** the start grant that was asked for */
  startGrant?: ContractId;
  // from the launch on
  startedAt?: Timestamp;
  /** the host's table of keys the launch was made for */
  tableId?: ContractId;
  deadlineAt?: Timestamp;
  lease?: Lease;
  /** by effect key */
  effects?: Record<
    string,
    { grantId: ContractId; at: Timestamp; result?: "done" | "failed" | "unknown" }
  >;
  cancel?: { by: string; reason: string; at: Timestamp };
  // from the end on
  outcome?: AttemptOutcome;
  why?: string;
  receipt?: Digest;
  /** a receipt read after the end: booked as late usage, or only seen; either way it can be acknowledged */
  late?: Digest;
  /** its accounting line, 1-based among the lines of the item */
  line?: number;
  sealed?: true;
  /** the fence of the last try to seal it after its end, when it has no lease any more */
  sealToken?: number;
  pending?: string;
  /** its handoff asked for a review, and its gate refused it */
  review?: true;
  answer?: { decision: "approve" | "reject"; by: string; at: Timestamp };
  /** refused reports, denied uses, and receipts after `late` with another digest; the first 8 are events (D8) */
  refused?: { count: number; digests: Digest[] };
}
export interface IntegratedRecord {
  v: 1;
  runId: ContractId;
  /** the highest fencing token ever given */
  fence: number;
  attempts: Record<ContractId, Attempt>;
  ledger: Ledger;
}

export type RefusalCode =
  | RejectionCode
  | "invalid-record"
  | "unknown-attempt"
  | "stale-lease"
  | "unsupported-host"
  | "engine-refused"
  | "effect-replayed"
  | "untrusted-pass"
  | "actor-conflict"
  | "over-budget"
  | "conflict";
export interface Refusal {
  code: RefusalCode;
  path: string;
  message: string;
}
export type Answer<T> = { ok: true; value: T } | { ok: false; refusals: Refusal[] };
/** `state` is absent when there is nothing to write. */
export interface Decision<T, N extends string = string> {
  state?: WorkflowState<N>;
  answer: Answer<T>;
}
export interface Hold {
  attemptId: ContractId;
  holder: ContractId;
  token: number;
}
/**
 * A methodology as an operator gives it. Its ceremonies are declared as a method and not as a function
 * type, which TypeScript compares loosely: `kanban()` takes kanban states only, and is accepted for a
 * job whose methodology is just a name. That it is the one of the state is up to the operator.
 */
export type GivenMethodology<N extends string = string> = Omit<
  Methodology<unknown, N>,
  "ceremonies"
> & {
  ceremonies: Record<
    string,
    { run(state: WorkflowState<N>, input: CeremonyInput): ApplyResult<N> }["run"]
  >;
};
/** Built for each decision, so that `drive` gets fresh facts. */
export type MethodologyAt<N extends string = string> = (now: Timestamp) => GivenMethodology<N>;

const INTEGRATED_KEY = "integrated";
const ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const DIGEST = /^sha256:[0-9a-f]{64}$/;
const SEQ = /^seq:\d+$/;
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const USAGE = { $ref: "#/definitions/Usage", definitions: ADLC_DEFINITIONS };

type Obj = Record<string, unknown>;
type Check = (v: unknown) => boolean;
type Checks = Record<string, Check>;
type Bad = (path: string, why: string) => void;

const isObject = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const text: Check = (v) => typeof v === "string";
const nonEmpty: Check = (v) => typeof v === "string" && v.length > 0;
const matches =
  (re: RegExp): Check =>
  (v) =>
    typeof v === "string" && re.test(v);
const id = matches(ID);
const digest = matches(DIGEST);
const instant: Check = (v) =>
  typeof v === "string" && INSTANT.test(v) && !Number.isNaN(Date.parse(v));
const count: Check = (v) => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
const positive: Check = (v) => count(v) && v !== 0;
const oneOf =
  (...values: unknown[]): Check =>
  (v) =>
    values.includes(v);

/** A closed object: every required key is there, every key is known, every value passes its check. */
function shape(v: unknown, required: Checks, optional: Checks, path: string, bad: Bad): v is Obj {
  if (!isObject(v)) {
    bad(path, "not an object");
    return false;
  }
  for (const key of Object.keys(required))
    if (!Object.hasOwn(v, key)) bad(`${path}/${key}`, `${key} is missing`);
  for (const key of Object.keys(v)) {
    const check = Object.hasOwn(required, key)
      ? required[key]
      : Object.hasOwn(optional, key)
        ? optional[key]
        : undefined;
    if (!check) bad(`${path}/${pointer(key)}`, "unknown key");
    else if (!check(v[key])) bad(`${path}/${key}`, `${key} is malformed`);
  }
  return true;
}
const closed =
  (required: Checks, optional: Checks = {}): Check =>
  (v) => {
    let ok = true;
    shape(v, required, optional, "", () => (ok = false));
    return ok;
  };
const pointer = (key: string) => key.replace(/~/g, "~0").replace(/\//g, "~1");

const effect = closed({ grantId: id, at: instant }, { result: oneOf("done", "failed", "unknown") });
const REQUIRED: Checks = {
  ref: closed({ runId: id, dispatchId: id, itemId: id, attemptId: id }),
  purpose: oneOf("work", "verify"),
  role: id,
  actor: nonEmpty,
  model: nonEmpty,
  state: oneOf("issued", "running", "completed", "timed-out", "cancelled", "crashed"),
  at: instant,
  inputDigest: digest,
  profileRevision: nonEmpty,
  workflowRevision: matches(SEQ),
  run: count,
  lane: oneOf("enforced", "advisory"),
};
/** The attempt keeps all three from its launch on. */
const LAUNCH: Checks = { startedAt: instant, tableId: id, deadlineAt: instant };
/** What only an attempt that was launched can have. */
const OF_LAUNCHED: Checks = {
  ...LAUNCH,
  lease: closed({ holder: id, token: positive, until: instant }, { ms: positive }),
  effects: (v) => isObject(v) && Object.keys(v).every((key) => key !== "" && effect(v[key])),
  receipt: digest,
  line: positive,
  sealed: oneOf(true),
  sealToken: positive,
};
/** What only an attempt that has ended can have. */
const OF_ENDED: Checks = {
  result: oneOf("succeeded", "failed", "inconclusive"),
  outcome: (v) => typeof v === "string" && Object.hasOwn(FITS, v),
  why: (v) => typeof v === "string" && v.length <= 300,
  receipt: digest,
  late: digest,
  line: positive,
  sealed: oneOf(true),
  sealToken: positive,
  pending: nonEmpty,
  review: oneOf(true),
  answer: closed({ decision: oneOf("approve", "reject"), by: nonEmpty, at: instant }),
};
const OPTIONAL: Checks = {
  startGrant: id,
  cancel: closed({ by: nonEmpty, reason: text, at: instant }),
  refused: (v) =>
    isObject(v) &&
    closed({ count: positive, digests: Array.isArray })(v) &&
    (v.digests as unknown[]).every(digest) &&
    (v.digests as unknown[]).length <= Math.min(8, v.count as number),
  ...OF_LAUNCHED,
  ...OF_ENDED,
};
/** What an outcome says about the attempt (section 12, C3-2). */
const FITS: Record<AttemptOutcome, Obj> = {
  accepted: { state: "completed", purpose: "work" },
  "not-accepted": { launched: true },
  unknown: { state: "crashed" },
  cancelled: { state: "cancelled" },
  "never-started": { state: "crashed", sealed: true },
  denied: { state: "cancelled", launched: false },
  verified: { state: "completed", purpose: "verify" },
  left: { purpose: "work" },
};

/** Everything that is wrong with one attempt; empty when it may be stored. */
export function attemptProblems(
  value: unknown,
  path: string,
  code: RefusalCode = "invalid-record",
): Refusal[] {
  const out: Refusal[] = [];
  const bad: Bad = (at, message) => out.push({ code, path: at, message });
  if (!shape(value, REQUIRED, OPTIONAL, path, bad) || out.length) return out;
  const { state } = value;
  const launched = value.startedAt !== undefined;
  const ended = state !== "issued" && state !== "running";
  const has = (key: string) => value[key] !== undefined;
  const never = (keys: Checks, why: string) => {
    for (const key of Object.keys(keys)) if (has(key)) bad(`${path}/${key}`, why);
  };
  if (!launched) never(OF_LAUNCHED, "the attempt was not launched");
  if (!ended) never(OF_ENDED, "the attempt has not ended");
  if (launched)
    for (const key of Object.keys(LAUNCH))
      if (!has(key)) bad(`${path}/${key}`, `a launched attempt has no ${key}`);
  if (launched && state === "issued") bad(`${path}/state`, "a launched attempt is still issued");
  if (!launched && state !== "issued" && state !== "cancelled")
    bad(`${path}/state`, `an attempt that was not launched is ${String(state)}`);
  if ((state === "running") !== has("lease"))
    bad(`${path}/lease`, "a running attempt has a lease, and no other one has");
  if ((state === "completed") !== has("result"))
    bad(`${path}/result`, "a completed attempt has a result, and no other one has");
  if (has("answer") && !has("pending")) bad(`${path}/answer`, "an answer without its question");
  if (!ended) return out;
  if (!has("outcome")) bad(`${path}/outcome`, "the attempt ended without an outcome");
  else {
    const fits = FITS[value.outcome as AttemptOutcome];
    const facts: Obj = { ...value, launched };
    for (const key of Object.keys(fits))
      if (facts[key] !== fits[key])
        bad(`${path}/outcome`, `${String(value.outcome)} does not fit the ${key} of the attempt`);
  }
  return out;
}

const LINE: Checks = {
  key: nonEmpty,
  reserved: count,
  status: oneOf("reserved", "reconciled", "released"),
  charged: count,
  at: instant,
};
const LINE_USAGE: Checks = { usage: (v) => validate(USAGE, v).length === 0 };

/** An open attempt holds its reservation, an ended one was charged; only one that never ran is free. */
function lineProblems(attempt: Attempt, line: unknown, path: string, bad: Bad): void {
  const before: string[] = [];
  const note: Bad = (at, why) => {
    before.push(at);
    bad(at, why);
  };
  if (!shape(line, LINE, LINE_USAGE, path, note) || before.length) return;
  const { status, charged, usage } = line;
  const open = attempt.state === "issued" || attempt.state === "running";
  const free = attempt.startedAt === undefined || attempt.sealed === true;
  if (line.key !== accountingKey(attempt.ref)) bad(`${path}/key`, "the line of another attempt");
  if (open !== (status === "reserved"))
    bad(`${path}/status`, `the reservation of an attempt that is ${attempt.state} is ${status}`);
  if (status === "released" && !free) bad(`${path}/status`, "a run that may have run is free");
  if (status === "reconciled" && attempt.startedAt === undefined)
    bad(`${path}/status`, "an attempt that was not launched is charged");
  if ((status === "reconciled") !== (usage !== undefined))
    bad(`${path}/usage`, "a reconciled line has a usage, and no other one has");
  if (status !== "reconciled" && charged !== 0)
    bad(`${path}/charged`, `a ${status} line is charged`);
}

/** The stored record as a checked copy; `undefined` when the state has none. */
export function readRecord(state: WorkflowState<string>): Answer<IntegratedRecord | undefined> {
  const stored = readExt(state, INTEGRATED_KEY);
  if (stored === undefined) return { ok: true, value: undefined };
  const root = `/ext/${INTEGRATED_KEY}`;
  const out: Refusal[] = [];
  const bad: Bad = (path, message) => out.push({ code: "invalid-record", path, message });
  const copy = plainCopy(stored);
  if (!copy.ok) return refused("invalid-record", root, "the record is not plain JSON data");
  const top: Checks = {
    v: oneOf(1),
    runId: id,
    fence: count,
    attempts: isObject,
    ledger: closed({ lines: isObject }),
  };
  if (!shape(copy.value, top, {}, root, bad) || out.length) return { ok: false, refusals: out };
  const record = copy.value as unknown as IntegratedRecord;
  const lines = record.ledger.lines;
  const known = new Set<string>();
  const tokens = new Set<number>();
  const last = state.events.at(-1)?.seq ?? 0;
  for (const [key, attempt] of Object.entries(record.attempts)) {
    const path = `${root}/attempts/${pointer(key)}`;
    const problems = attemptProblems(attempt, path);
    out.push(...problems);
    if (problems.length) continue;
    const { ref } = attempt;
    if (ref.attemptId !== key) bad(`${path}/ref/attemptId`, "stored under another id");
    if (ref.runId !== record.runId) bad(`${path}/ref/runId`, "an attempt of another run");
    if (!Object.hasOwn(state.items, ref.itemId))
      bad(`${path}/ref/itemId`, "the state has no such item");
    if (Number(attempt.workflowRevision.slice(4)) > last)
      bad(`${path}/workflowRevision`, "a position after the last event");
    for (const token of [attempt.lease?.token, attempt.sealToken]) {
      if (token === undefined) continue;
      if (token > record.fence) bad(`${path}/lease`, "a token above the highest one given");
      if (tokens.has(token)) bad(`${path}/lease`, "a token that was given twice");
      tokens.add(token);
    }
    const line = accountingKey(ref);
    known.add(line);
    if (!Object.hasOwn(lines, line)) bad(`${path}/ref`, "the attempt has no ledger line");
    else lineProblems(attempt, lines[line], `${root}/ledger/lines/${pointer(line)}`, bad);
  }
  for (const key of Object.keys(lines))
    if (!known.has(key) && !out.length)
      bad(`${root}/ledger/lines/${pointer(key)}`, "a ledger line without its attempt");
  return out.length ? { ok: false, refusals: out } : { ok: true, value: record };
}

export function writeRecord<N extends string>(
  state: WorkflowState<N>,
  record: IntegratedRecord,
): WorkflowState<N> {
  return writeExt(state, INTEGRATED_KEY, record);
}

export const refused = (
  code: RefusalCode,
  path: string,
  message: string,
): { ok: false; refusals: Refusal[] } => ({ ok: false, refusals: [{ code, path, message }] });

/** `ms` after `at`; undefined when one of them is malformed or the sum is no contract timestamp. */
export function instantAfter(at: Timestamp, ms: number): Timestamp | undefined {
  if (!instant(at) || !count(ms)) return undefined;
  const sum = Date.parse(at) + ms;
  // the last instant a four-digit year can name
  return sum <= 253_402_300_799_999 ? new Date(sum).toISOString() : undefined;
}
