// ADLC C5 (ex-workflow #61, spec C5 section 4): the authorization book, one record for each request,
// oldest first. Pure: a function returns a new book or refuses. A stored book is untrusted input.
import { grantOf, isHidden, readable } from "./authorization-policy.ts";
import { accept, refuse, rejection } from "./checked.ts";
import { checkGrant } from "./grant.ts";
import type {
  AttemptRef,
  AuthorizationRequest,
  Checked,
  ContractId,
  Digest,
  Rejection,
  Timestamp,
  WorkflowRevision,
} from "./types.ts";

export type AuthorizationStatus =
  | "requested"
  | "issued"
  | "rejected"
  | "consumed"
  | "revoked"
  | "superseded";
export interface AuthorizationRecord {
  grantId: ContractId;
  status: AuthorizationStatus;
  resource: string;
  action: string;
  /** who may use the grant, and the role of that attempt */
  actor: string;
  role: ContractId;
  attempt: AttemptRef;
  /** runOf(item) at the request */
  run: number;
  inputDigest: Digest;
  profileRevision: string;
  workflowRevision: WorkflowRevision;
  use: "once" | "attempt";
  uses: number;
  lastUsedAt?: Timestamp;
  requestedBy: string;
  requestedAt: Timestamp;
  pendingId: string;
  issuedBy?: string;
  issuerActor?: string;
  issuedAt?: Timestamp;
  expiresAt?: Timestamp;
  ended?: { by: string; at: Timestamp; reason: string };
  /** the first revoke that came after the use */
  revokeAfterUse?: { by: string; at: Timestamp; reason: string };
}
export interface AuthorizationBook {
  version: 1;
  records: AuthorizationRecord[];
}

/** Open (`requested` or `issued`) records one item may have. */
const MAX_OPEN = 16;
/** Longest `action` or `resource`. */
const MAX_NAME = 512;
const MAX_REASON = 500;
const MAX_ID = 128;
const NOT_VISIBLE = "has a control, bidirectional or zero-width character";

const ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const DIGEST = /^sha256:[0-9a-f]{64}$/;
const SEQ = /^seq:\d+$/;
const UTC_MS = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

const BOOK_KEYS = ["version", "records"];
const REF_KEYS = ["runId", "dispatchId", "itemId", "attemptId"];
const END_KEYS = ["by", "at", "reason"];
const RECORD_KEYS = [
  "grantId",
  "status",
  "resource",
  "action",
  "actor",
  "role",
  "attempt",
  "run",
  "inputDigest",
  "profileRevision",
  "workflowRevision",
  "use",
  "uses",
  "lastUsedAt",
  "requestedBy",
  "requestedAt",
  "pendingId",
  "issuedBy",
  "issuerActor",
  "issuedAt",
  "expiresAt",
  "ended",
  "revokeAfterUse",
];
const ISSUE_KEYS = ["issuedBy", "issuedAt", "expiresAt"];
const STATUSES = ["requested", "issued", "rejected", "consumed", "revoked", "superseded"];
const OPEN = ["requested", "issued"];
/** Statuses that say who ended the record and why. */
const ENDED = ["rejected", "revoked", "superseded"];
/** Statuses of a record that was never, or was certainly, issued; the others may be either. */
const NEVER_ISSUED = ["requested", "rejected"];
const ISSUED = ["issued", "consumed"];

/** undefined gives an empty book; anything malformed refuses. */
export function readBook(value: unknown): Checked<AuthorizationBook> {
  return readable(() => {
    if (value === undefined) return accept({ version: 1, records: [] });
    if (!isPlain(value)) return invalid("/book", "the authorization book is not an object");
    const out = unknownKeys(value, BOOK_KEYS, "/book");
    if (value.version !== 1)
      out.push(rejection("invalid-shape", "/book/version", "the book version is not 1"));
    const records: unknown = value.records;
    if (!Array.isArray(records)) {
      out.push(rejection("invalid-shape", "/book/records", "the book has no list of records"));
      return refuse(out);
    }
    const seen: unknown[] = [];
    for (let i = 0; i < records.length; i++) {
      const record: unknown = records[i];
      out.push(...recordProblems(record, `/book/records/${i}`));
      const id = isPlain(record) ? record.grantId : undefined;
      if (id !== undefined && seen.includes(id))
        out.push(
          rejection(
            "invalid-shape",
            `/book/records/${i}/grantId`,
            "two records have this grant id",
          ),
        );
      seen.push(id);
    }
    return out.length ? refuse(out) : accept(value as unknown as AuthorizationBook);
  });
}

/** Adds a `requested` record. An item has at most one open record for one action on one resource. */
export function addRequest(
  book: AuthorizationBook,
  record: AuthorizationRecord,
): Checked<AuthorizationBook> {
  return readable(() => {
    const shape = recordProblems(record, "");
    if (shape.length) return refuse(shape);
    if (record.status !== "requested")
      return invalid("/status", `a new record is "requested", not "${record.status}"`);
    if (book.records.some((r) => r.grantId === record.grantId))
      return invalid("/grantId", `grant id "${record.grantId}" is already in the book`);
    const open = book.records.filter(
      (r) => OPEN.includes(r.status) && r.attempt.itemId === record.attempt.itemId,
    );
    const same = open.find((r) => r.action === record.action && r.resource === record.resource);
    if (same)
      return unsupported(
        "/resource",
        `grant "${same.grantId}" is still ${same.status} for this action and resource`,
      );
    if (open.length >= MAX_OPEN)
      return unsupported("/attempt/itemId", `the item has ${MAX_OPEN} open authorizations already`);
    return accept({ version: 1, records: [...book.records, record] });
  });
}

/** The approval: `requested` becomes `issued`. */
export function issueRecord(
  book: AuthorizationBook,
  grantId: string,
  by: { issuedBy: string; issuerActor?: string; expiresAt: Timestamp },
  now: Timestamp,
): Checked<AuthorizationBook> {
  return readable(() => {
    const at = indexOf(book, grantId);
    if (at < 0) return unknownGrant(grantId);
    const record = book.records[at]!;
    if (record.status !== "requested")
      return unsupported("/status", `grant "${grantId}" is ${record.status}, not requested`);
    const out: Rejection[] = [];
    const bad = (path: string, why: string) => out.push(rejection("invalid-shape", path, why));
    if (!isTime(now)) bad("/now", "the current time is not a UTC timestamp");
    if (!nonEmpty(by.issuedBy)) bad("/issuedBy", "nobody is named as the issuer");
    if (by.issuerActor !== undefined && !nonEmpty(by.issuerActor))
      bad("/issuedBy/actor", "the actor of the issuer is empty");
    if (!isVisible(by.issuerActor))
      bad("/issuedBy/actor", `the actor of the issuer ${NOT_VISIBLE}`);
    if (!isTime(by.expiresAt)) bad("/expiresAt", "expiresAt is not a UTC timestamp");
    else if (isTime(now) && Date.parse(by.expiresAt) <= Date.parse(now))
      bad("/expiresAt", "expiresAt is not after the current time");
    if (out.length) return refuse(out);
    return accept(
      put(book, at, {
        ...record,
        status: "issued",
        issuedBy: by.issuedBy,
        ...(by.issuerActor === undefined ? {} : { issuerActor: by.issuerActor }),
        issuedAt: now,
        expiresAt: by.expiresAt,
      }),
    );
  });
}

/** checkGrant plus status; consumes `once`, counts `attempt`. */
export function useRecord(
  book: AuthorizationBook,
  grantId: string,
  request: AuthorizationRequest,
  now: Timestamp,
): Checked<AuthorizationBook> {
  return readable(() => {
    const at = indexOf(book, grantId);
    if (at < 0) return unknownGrant(grantId);
    const record = book.records[at]!;
    const grant = grantOf(record);
    if (!grant.ok) return grant;
    // stricter than checkGrant: `now` is stored, and the book must stay readable
    if (!isTime(now))
      return refuse([rejection("grant-denied", "/now", "the current time is not a UTC timestamp")]);
    const used = book.records.filter((r) => r.status === "consumed").map((r) => r.grantId);
    const checked = checkGrant(grant.value, request, now, used);
    if (!checked.ok) return checked;
    return accept(
      put(book, at, {
        ...record,
        status: record.use === "once" ? "consumed" : "issued",
        uses: record.uses + 1,
        lastUsedAt: now,
      }),
    );
  });
}

/**
 * Ends a record without a use. A revoke of a `consumed` record comes too late: the record stays as it
 * is and names the first such revoke. `started`: the grant was used, so its effect may have started.
 */
export function endRecord(
  book: AuthorizationBook,
  grantId: string,
  to: "rejected" | "revoked" | "superseded",
  why: { by: string; reason: string },
  now: Timestamp,
): Checked<{ book: AuthorizationBook; started: boolean }> {
  return readable(() => {
    const at = indexOf(book, grantId);
    if (at < 0) return unknownGrant(grantId);
    const record = book.records[at]!;
    const late = record.status === "consumed" && to === "revoked";
    const from = to === "rejected" ? ["requested"] : OPEN;
    if (!late && !from.includes(record.status))
      return unsupported("/status", `grant "${grantId}" is ${record.status} and cannot be ${to}`);
    const end = { by: why.by, at: now, reason: why.reason };
    const out = endProblems(end, "");
    if (out.length) return refuse(out);
    const started = record.uses > 0;
    if (!late)
      return accept({ book: put(book, at, { ...record, status: to, ended: end }), started });
    if (record.revokeAfterUse) return accept({ book, started });
    return accept({ book: put(book, at, { ...record, revokeAfterUse: end }), started });
  });
}

function recordProblems(v: unknown, at: string): Rejection[] {
  if (!isPlain(v)) return [rejection("invalid-shape", at, "the record is not an object")];
  const out = unknownKeys(v, RECORD_KEYS, at);
  const bad = (key: string, why: string) =>
    out.push(rejection("invalid-shape", `${at}/${key}`, why));
  for (const key of ["grantId", "role"]) if (!isId(v[key])) bad(key, `${key} is not a valid id`);
  if (!isPlain(v.attempt)) bad("attempt", "the record has no attempt");
  else {
    out.push(...unknownKeys(v.attempt, REF_KEYS, `${at}/attempt`));
    for (const key of REF_KEYS)
      if (!isId(v.attempt[key])) bad(`attempt/${key}`, `${key} is not a valid id`);
  }
  for (const key of ["action", "resource"]) {
    const name = v[key];
    if (!nonEmpty(name) || name.length > MAX_NAME)
      bad(key, `${key} is not a text of 1 to ${MAX_NAME} characters`);
  }
  // a name that looks like another one would be approved for that other one
  for (const key of ["action", "resource", "actor", "issuerActor"])
    if (!isVisible(v[key])) bad(key, `${key} ${NOT_VISIBLE}`);
  for (const key of ["actor", "profileRevision", "requestedBy", "pendingId"])
    if (!nonEmpty(v[key])) bad(key, `${key} is missing or empty`);
  if (!isCount(v.run) || v.run < 1) bad("run", "run is not a whole number from 1");
  if (!matches(v.inputDigest, DIGEST)) bad("inputDigest", "inputDigest is not a SHA-256 digest");
  if (!matches(v.workflowRevision, SEQ))
    bad("workflowRevision", "workflowRevision is not of the form seq:<n>");
  if (!isTime(v.requestedAt)) bad("requestedAt", "requestedAt is not a UTC timestamp");
  if (v.use !== "once" && v.use !== "attempt") bad("use", "use is missing or unknown");
  if (typeof v.status !== "string" || !STATUSES.includes(v.status)) {
    bad("status", "status is missing or unknown");
    return out;
  }
  lifecycleProblems(v, v.status, bad);
  for (const key of ["ended", "revokeAfterUse"])
    if (v[key] !== undefined) {
      if (isPlain(v[key])) out.push(...unknownKeys(v[key], END_KEYS, `${at}/${key}`));
      out.push(...endProblems(v[key], `${at}/${key}`));
    }
  return out;
}

/** What the status says about the other fields: a record edited by hand must not look issued. */
function lifecycleProblems(
  v: Record<string, unknown>,
  status: string,
  bad: (key: string, why: string) => void,
): void {
  const issued =
    ISSUED.includes(status) ||
    (!NEVER_ISSUED.includes(status) && ISSUE_KEYS.some((key) => v[key] !== undefined));
  if (issued) {
    if (!nonEmpty(v.issuedBy)) bad("issuedBy", "a record that was issued names its issuer");
    for (const key of ["issuedAt", "expiresAt"])
      if (!isTime(v[key])) bad(key, `${key} is not a UTC timestamp`);
    if (v.issuerActor !== undefined && !nonEmpty(v.issuerActor))
      bad("issuerActor", "issuerActor is empty");
  } else
    for (const key of [...ISSUE_KEYS, "issuerActor"])
      if (v[key] !== undefined) bad(key, `a record that was not issued has no ${key}`);
  const uses = v.uses;
  if (!isCount(uses)) bad("uses", "uses is not a whole number from 0");
  else {
    if (v.use === "once" && uses !== (status === "consumed" ? 1 : 0))
      bad("uses", `a ${status} grant for one use cannot have ${uses} uses`);
    if (!issued && uses > 0) bad("uses", "a record that was not issued has no uses");
    if (uses > 0 && !isTime(v.lastUsedAt)) bad("lastUsedAt", "lastUsedAt is not a UTC timestamp");
    if (uses === 0 && v.lastUsedAt !== undefined)
      bad("lastUsedAt", "a record without a use has no lastUsedAt");
  }
  if (status === "consumed" && v.use !== "once")
    bad("status", "only a grant for one use is consumed");
  if (ENDED.includes(status) !== (v.ended !== undefined))
    bad("ended", `ended does not fit the status ${status}`);
  if (status !== "consumed" && v.revokeAfterUse !== undefined)
    bad("revokeAfterUse", "only a consumed record is revoked after its use");
}

function endProblems(v: unknown, at: string): Rejection[] {
  if (!isPlain(v)) return [rejection("invalid-shape", at, "the end of a record is not an object")];
  const out: Rejection[] = [];
  if (!nonEmpty(v.by)) out.push(rejection("invalid-shape", `${at}/by`, "nobody is named"));
  if (!isTime(v.at))
    out.push(rejection("invalid-shape", `${at}/at`, "the time is not a UTC timestamp"));
  if (!nonEmpty(v.reason) || v.reason.length > MAX_REASON)
    out.push(
      rejection(
        "invalid-shape",
        `${at}/reason`,
        `the reason is not a text of 1 to ${MAX_REASON} characters`,
      ),
    );
  return out;
}

function unknownKeys(v: Record<string, unknown>, known: string[], at: string): Rejection[] {
  return Object.keys(v)
    .filter((key) => !known.includes(key))
    .map((key) =>
      rejection("invalid-shape", `${at}/${pointer(key)}`, `unknown key ${JSON.stringify(key)}`),
    );
}
const pointer = (key: string): string => key.replace(/~/g, "~0").replace(/\//g, "~1");

const indexOf = (book: AuthorizationBook, grantId: string): number =>
  book.records.findIndex((r) => r.grantId === grantId);
const put = (
  book: AuthorizationBook,
  at: number,
  record: AuthorizationRecord,
): AuthorizationBook => ({
  version: 1,
  records: book.records.map((r, i) => (i === at ? record : r)),
});

function invalid<T>(path: string, why: string): Checked<T> {
  return refuse<T>([rejection("invalid-shape", path, why)]);
}
function unsupported<T>(path: string, why: string): Checked<T> {
  return refuse<T>([rejection("unsupported-transition", path, why)]);
}
function unknownGrant<T>(grantId: unknown): Checked<T> {
  return refuse<T>([
    rejection("unknown-key", "/grantId", `no authorization ${JSON.stringify(grantId)} in the book`),
  ]);
}

function isPlain(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}
function nonEmpty(v: unknown): v is string {
  return typeof v === "string" && v.length > 0;
}
/** False for a text with a character a reader does not see; what is no text is checked elsewhere. */
function isVisible(v: unknown): boolean {
  if (typeof v !== "string") return true;
  for (let i = 0; i < v.length; i++) {
    const c = v.charCodeAt(i);
    if (isHidden(c) || isInvisible(c)) return false;
  }
  return true;
}
/** Characters without a width, and the line separators. A path may have them, so `isHidden` does not. */
function isInvisible(c: number): boolean {
  return (
    c === 0xad ||
    c === 0x180e ||
    (c >= 0x200b && c <= 0x200d) ||
    c === 0x2028 ||
    c === 0x2029 ||
    (c >= 0x2060 && c <= 0x2064) ||
    c === 0xfeff ||
    // the first half of every tag character (U+E0000 to U+E01EF)
    c === 0xdb40
  );
}
function matches(v: unknown, form: RegExp): v is string {
  return typeof v === "string" && form.test(v);
}
function isId(v: unknown): boolean {
  return matches(v, ID) && v.length <= MAX_ID && !v.includes("..");
}
function isTime(v: unknown): v is string {
  return matches(v, UTC_MS) && !Number.isNaN(Date.parse(v));
}
function isCount(v: unknown): v is number {
  return typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
}
