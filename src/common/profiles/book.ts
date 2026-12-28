// ADLC D1 (ex-workflow #63, docs/adlc/specs/D1-spec.md section 5): the reader of the stored plans.
// The state file is input like any other: the book is copied once, checked and compared with the log.
// Whether a plan is still the right one is asked where the profiles are known.
import { canonicalJson } from "../adlc/canonical.ts";
import { accept, refuse, rejection } from "../adlc/checked.ts";
import type { LogEvent } from "../adlc/evidence-book.ts";
import type { Checked, Rejection } from "../adlc/types.ts";
import { readOperator } from "./operator.ts";
import { closed, isObject, oneOf, strictCopy, type Obj } from "./plain.ts";
import { keyOf, LEVELS } from "./practices.ts";
import { readProfile, TASK_CLASSES } from "./read.ts";
import { MAX_NAME, MAX_TEXT, textIssue } from "./text.ts";
import type { PlanBook, Practice } from "./types.ts";

const WRITER = "profile.resolved";
const ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const REF = /^[A-Za-z0-9][A-Za-z0-9._-]*@[1-9][0-9]*$/;
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
/** Practices that have no level or no choice of their own in a profile, only in a plan. */
const NO_LEVEL: readonly unknown[] = ["acceptance", "grounding", "action"];

/** The stored book as a checked copy; `undefined` is an empty one. */
export function readPlanBook(value: unknown, log: readonly LogEvent[]): Checked<PlanBook> {
  const copy = strictCopy(value === undefined ? { version: 1, items: {} } : value);
  if (!copy.ok) return refuse(moved(copy.rejections, "/book"));
  const book = copy.value;
  if (!isObject(book))
    return refuse([rejection("invalid-shape", "/book", "the plan book is not an object")]);
  const out: Rejection[] = [];
  closed(book, ["version", "items"], [], "/book", out);
  if (book.version !== 1)
    out.push(rejection("invalid-shape", "/book/version", "the version of the book is unknown"));
  const items = book.items;
  if (!isObject(items)) out.push(rejection("invalid-shape", "/book/items", "no items"));
  else for (const id of Object.keys(items)) itemProblems(items[id], id, out);
  if (out.length) return refuse(out);
  const plans = book as unknown as PlanBook;
  logProblems(plans, log, out);
  return out.length ? refuse(out) : accept(plans);
}

function itemProblems(records: unknown, id: string, out: Rejection[]): void {
  const at = `/book/items/${id}`;
  if (!ID.test(id)) out.push(rejection("invalid-shape", "/book/items", "an item id is not valid"));
  if (!Array.isArray(records) || records.length === 0) {
    out.push(rejection("invalid-shape", at, "no list of plans"));
    return;
  }
  let last = -1;
  for (let i = 0; i < records.length; i++) {
    const record: unknown = records[i];
    recordProblems(record, id, `${at}/${i}`, out);
    const seq = isObject(record) && isPosition(record.seq) ? record.seq : last + 1;
    if (seq <= last)
      out.push(rejection("invalid-shape", `${at}/${i}/seq`, "the plans are not in event order"));
    last = seq;
  }
}

function recordProblems(v: unknown, id: string, at: string, out: Rejection[]): void {
  if (!isObject(v)) {
    out.push(rejection("invalid-shape", at, "the record is not an object"));
    return;
  }
  closed(v, ["plan", "by", "found", "seq", "at"], ["gone"], at, out);
  textProblems(v.by, `${at}/by`, MAX_NAME, out);
  if (!isPosition(v.seq))
    out.push(rejection("invalid-shape", `${at}/seq`, "not an event position"));
  if (typeof v.at !== "string" || !INSTANT.test(v.at) || Number.isNaN(Date.parse(v.at)))
    out.push(rejection("invalid-shape", `${at}/at`, "not a UTC instant"));
  if (!isObject(v.found)) out.push(rejection("invalid-shape", `${at}/found`, "not an object"));
  else {
    closed(v.found, ["level", "assessment"], [], `${at}/found`, out);
    oneOf(v.found.level, LEVELS, `${at}/found/level`, out);
    if (v.found.assessment !== null && typeof v.found.assessment !== "string")
      out.push(rejection("invalid-shape", `${at}/found/assessment`, "neither a ref nor null"));
  }
  if (isObject(v.plan)) planProblems(v.plan, id, `${at}/plan`, out);
  else out.push(rejection("invalid-shape", `${at}/plan`, "the plan is not an object"));
  if (!Object.hasOwn(v, "gone")) return;
  requirementsProblems(list(v.gone, `${at}/gone`, out), `${at}/gone`, out);
  if (isObject(v.plan) && !Object.hasOwn(v.plan, "operator"))
    out.push(rejection("invalid-shape", `${at}/gone`, "nobody let these rows go"));
}

function planProblems(p: Obj, id: string, at: string, out: Rejection[]): void {
  const keys = ["v", "item", "class", "named", "profiles", "requirements", "guidance"];
  closed(p, keys, ["operator"], at, out);
  if (p.v !== 1) out.push(rejection("invalid-shape", `${at}/v`, "the version is unknown"));
  if (p.item !== id) out.push(rejection("invalid-shape", `${at}/item`, "a plan of another item"));
  oneOf(p.class, TASK_CLASSES, `${at}/class`, out);
  for (const [i, name] of list(p.named, `${at}/named`, out).entries())
    oneOf(name, TASK_CLASSES, `${at}/named/${i}`, out);
  for (const [i, ref] of list(p.profiles, `${at}/profiles`, out).entries())
    if (typeof ref !== "string" || !REF.test(ref))
      out.push(rejection("invalid-shape", `${at}/profiles/${i}`, "not <id>@<version>"));
  requirementsProblems(list(p.requirements, `${at}/requirements`, out), `${at}/requirements`, out);
  for (const [i, row] of list(p.guidance, `${at}/guidance`, out).entries())
    guidanceProblems(row, `${at}/guidance/${i}`, out);
  if (!Object.hasOwn(p, "operator")) return;
  const operator = readOperator(p.operator);
  if (!operator.ok) out.push(...moved(operator.rejections, at));
}

/** The guardrails of a plan are practices with two fields filled in, so the reader of a profile reads them. */
function requirementsProblems(rows: readonly unknown[], at: string, out: Rejection[]): void {
  const before = out.length;
  const practices: unknown[] = [];
  for (const [i, row] of rows.entries()) {
    const practice = isObject(row) ? row.practice : undefined;
    if (!isObject(row) || !isObject(practice)) {
      out.push(rejection("invalid-shape", `${at}/${i}`, "a requirement has a practice"));
      continue;
    }
    closed(row, ["key", "practice", "sources"], [], `${at}/${i}`, out);
    sourcesProblems(row.sources, `${at}/${i}/sources`, out);
    const { from, optional, ...own } = practice;
    oneOf(from, LEVELS, `${at}/${i}/practice/from`, out);
    if (typeof optional !== "boolean")
      out.push(rejection("invalid-shape", `${at}/${i}/practice/optional`, "not true or false"));
    practices.push({
      ...own,
      ...(NO_LEVEL.includes(own.kind) ? {} : { from }),
      ...(own.kind === "action" ? {} : { optional }),
    });
  }
  if (out.length > before) return;
  const applies = { classes: ["bug-fix"] };
  const read = readProfile({ id: "stored", version: 1, title: "Stored", applies, practices });
  if (!read.ok) {
    for (const r of read.rejections)
      out.push(rejection(r.code, r.path.replace("/practices", at), r.message));
    return;
  }
  for (const [i, practice] of read.value.practices.entries())
    if (isText(practice) || (rows[i] as Obj).key !== keyOf(practice))
      out.push(rejection("invalid-shape", `${at}/${i}/key`, "not the key of the practice"));
}

const isText = ({ kind }: Practice): boolean =>
  kind === "choice" || kind === "constraint" || kind === "advice";

function guidanceProblems(v: unknown, at: string, out: Rejection[]): void {
  if (!isObject(v)) {
    out.push(rejection("invalid-shape", at, "guidance is an object"));
    return;
  }
  closed(v, ["kind", "text", "sources"], [], at, out);
  oneOf(v.kind, ["choice", "constraint", "advice"], `${at}/kind`, out);
  textProblems(v.text, `${at}/text`, MAX_TEXT, out);
  sourcesProblems(v.sources, `${at}/sources`, out);
}

function sourcesProblems(v: unknown, at: string, out: Rejection[]): void {
  for (const [i, source] of list(v, at, out).entries())
    if (
      source !== "floor" &&
      source !== "operator" &&
      (typeof source !== "string" || !REF.test(source))
    )
      out.push(rejection("invalid-shape", `${at}/${i}`, "not a source"));
}

function textProblems(v: unknown, at: string, max: number, out: Rejection[]): void {
  const issue = textIssue(v, max);
  if (issue !== undefined) out.push(rejection("invalid-shape", at, issue));
}

/** The list itself, or an empty one with a refusal. */
function list(v: unknown, at: string, out: Rejection[]): readonly unknown[] {
  if (Array.isArray(v)) return v as unknown[];
  out.push(rejection("invalid-shape", at, "not a list"));
  return [];
}

const isPosition = (v: unknown): v is number =>
  typeof v === "number" && Number.isSafeInteger(v) && v >= 0;

function moved(rejections: readonly Rejection[], prefix: string): Rejection[] {
  return rejections.map((r) =>
    rejection(r.code, r.path === "/" ? prefix : prefix + r.path, r.message),
  );
}

/** Every record has its event with the same content, and every such event has its record. */
function logProblems(book: PlanBook, log: readonly LogEvent[], out: Rejection[]): void {
  const open = new Map<number, { path: string; payload: unknown }>();
  for (const item of Object.keys(book.items))
    for (const [i, record] of book.items[item]!.entries()) {
      const path = `/book/items/${item}/${i}`;
      if (open.has(record.seq))
        out.push(rejection("invalid-shape", `${path}/seq`, "two plans have one position"));
      open.set(record.seq, { path, payload: { item, ...record } });
    }
  for (const e of log) {
    if (e.type !== WRITER) continue;
    const found = open.get(e.seq);
    open.delete(e.seq);
    if (found === undefined)
      out.push(rejection("invalid-shape", `/events/${e.seq}`, "the book has no plan for it"));
    else if (!sameData(found.payload, e.payload))
      out.push(rejection("invalid-shape", found.path, "differs from its event"));
  }
  for (const { path } of open.values())
    out.push(rejection("invalid-shape", path, "the log has no event for it"));
}

function sameData(a: unknown, b: unknown): boolean {
  const x = canonicalJson(a);
  const y = canonicalJson(b);
  return x.ok && y.ok && x.value === y.value;
}
