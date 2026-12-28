// ADLC D1 (ex-workflow #63, spec section 2): reads one profile. A profile is input like any other.
import { accept, refuse, rejection } from "../adlc/checked.ts";
import { reservedKind } from "../adlc/evidence-book.ts";
import type { Checked, Rejection } from "../adlc/types.ts";
import { deepFreeze } from "../deep-freeze.ts";
import { closed, isObject, oneOf, strictCopy, type Obj } from "./plain.ts";
import { keyOf, LEVELS, SECURITY_REVIEW, TOPICS } from "./practices.ts";
import { MAX_NAME, MAX_TEXT, modelIn, quoted, textIssue } from "./text.ts";
import type { Practice, Profile, TaskClass } from "./types.ts";

export const TASK_CLASSES: readonly TaskClass[] = /* @__PURE__ */ deepFreeze([
  "bug-fix",
  "feature",
  "refactor",
  "investigation",
  "performance",
  "experiment",
  "release",
]);

const ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
/** Words of `sources` that are no profile. */
const RESERVED_IDS: readonly string[] = ["floor", "operator"];
/** A name becomes a key of an object in a binding or a policy, where these are there already. */
const INHERITED: readonly string[] = [
  "__defineGetter__",
  "__defineSetter__",
  "__lookupGetter__",
  "__lookupSetter__",
  "__proto__",
  "constructor",
  "hasOwnProperty",
  "isPrototypeOf",
  "propertyIsEnumerable",
  "toLocaleString",
  "toString",
  "valueOf",
];
/** kind -> [the keys it must have, the keys it may have] */
const KEYS: Readonly<Record<string, readonly [readonly string[], readonly string[]]>> = {
  acceptance: [["kind"], ["optional"]],
  grounding: [["kind"], ["optional"]],
  check: [
    ["kind", "evidence"],
    ["from", "optional"],
  ],
  review: [
    ["kind", "evidence"],
    ["from", "optional"],
  ],
  record: [
    ["kind", "evidence"],
    ["from", "optional"],
  ],
  approval: [
    ["kind", "by"],
    ["from", "optional"],
  ],
  action: [["kind", "action", "issuer", "use", "maxTtlMs"], []],
  choice: [["kind", "topic", "value"], []],
  constraint: [["kind", "text"], []],
  advice: [["kind", "text"], []],
};

/** A checked copy of a profile, or every reason why it is none. */
export function readProfile(value: unknown): Checked<Profile> {
  const copy = strictCopy(value);
  if (!copy.ok) return copy;
  const out: Rejection[] = [];
  const p = copy.value;
  if (!isObject(p)) return refuse([rejection("invalid-shape", "", "a profile is an object")]);
  closed(p, ["id", "version", "title", "applies", "practices"], [], "", out);
  if ("id" in p) idProblems(p.id, out);
  if ("version" in p && !isWhole(p.version))
    out.push(rejection("invalid-shape", "/version", "the version is not a whole number from 1"));
  if ("title" in p) named(p.title, "/title", MAX_TEXT, out);
  if ("applies" in p) appliesProblems(p.applies, out);
  if ("practices" in p) practicesProblems(p.practices, out);
  return out.length ? refuse(out) : accept(p as unknown as Profile);
}

function idProblems(id: unknown, out: Rejection[]): void {
  if (!nameOf(id, "/id", out)) return;
  if (!ID.test(id)) out.push(rejection("invalid-shape", "/id", "not an id"));
  if (RESERVED_IDS.includes(id.toLowerCase()))
    out.push(rejection("invalid-shape", "/id", `"${id}" is a word of the engine`));
}

function appliesProblems(v: unknown, out: Rejection[]): void {
  if (!isObject(v)) {
    out.push(rejection("invalid-shape", "/applies", "not an object"));
    return;
  }
  closed(v, ["classes"], ["from"], "/applies", out);
  if ("from" in v) oneOf(v.from, LEVELS, "/applies/from", out);
  if (!("classes" in v)) return;
  const classes: unknown = v.classes;
  if (!Array.isArray(classes) || classes.length === 0) {
    out.push(rejection("invalid-shape", "/applies/classes", "no list of classes"));
    return;
  }
  for (let i = 0; i < classes.length; i++) {
    oneOf(classes[i], TASK_CLASSES, `/applies/classes/${i}`, out);
    if (classes.indexOf(classes[i]) < i)
      out.push(rejection("invalid-shape", `/applies/classes/${i}`, "named twice"));
  }
}

function practicesProblems(v: unknown, out: Rejection[]): void {
  if (!Array.isArray(v) || v.length === 0) {
    out.push(rejection("invalid-shape", "/practices", "no list of practices"));
    return;
  }
  const guardrails: string[] = [];
  const guidance: string[] = [];
  for (let i = 0; i < v.length; i++) {
    const at = `/practices/${i}`;
    const before = out.length;
    practiceProblems(v[i], at, out);
    if (out.length > before) continue;
    const practice = v[i] as Practice;
    const key = keyOf(practice);
    // a text may read like the key of a guardrail, and is not one
    const isText = practice.kind === "constraint" || practice.kind === "advice";
    const seen = isText ? guidance : guardrails;
    if (seen.includes(key))
      out.push(rejection("invalid-shape", at, `${quoted(key)} is there twice`));
    seen.push(key);
    if (practice.kind !== "check" && practice.kind !== "review") continue;
    const other = practice.kind === "check" ? "review" : "check";
    if (guardrails.includes(`${other}:${practice.evidence}`))
      out.push(rejection("invalid-shape", at, "one evidence kind is a check and a review"));
  }
}

function practiceProblems(v: unknown, at: string, out: Rejection[]): void {
  if (!isObject(v)) {
    out.push(rejection("invalid-shape", at, "a practice is an object"));
    return;
  }
  const kind = v.kind;
  oneOf(kind, Object.keys(KEYS), `${at}/kind`, out);
  if (typeof kind !== "string" || !Object.hasOwn(KEYS, kind)) return;
  const [required, optional] = KEYS[kind]!;
  closed(v, required, optional, at, out);
  if ("from" in v) oneOf(v.from, LEVELS, `${at}/from`, out);
  if ("optional" in v && typeof v.optional !== "boolean")
    out.push(rejection("invalid-shape", `${at}/optional`, "neither true nor false"));
  if ("evidence" in v) evidenceProblems(kind, v, `${at}/evidence`, out);
  if ("by" in v) issuerProblems(v.by, `${at}/by`, out);
  if ("action" in v) nameOf(v.action, `${at}/action`, out);
  if ("issuer" in v) issuerProblems(v.issuer, `${at}/issuer`, out);
  if ("use" in v) oneOf(v.use, ["once", "attempt"], `${at}/use`, out);
  if ("maxTtlMs" in v && !isWhole(v.maxTtlMs))
    out.push(rejection("invalid-shape", `${at}/maxTtlMs`, "not a whole number from 1"));
  if ("text" in v) named(v.text, `${at}/text`, MAX_TEXT, out);
  if (kind === "choice") choiceProblems(v, at, out);
}

function choiceProblems(v: Obj, at: string, out: Rejection[]): void {
  if ("topic" in v) oneOf(v.topic, Object.keys(TOPICS), `${at}/topic`, out);
  const topic = v.topic;
  if (typeof topic === "string" && Object.hasOwn(TOPICS, topic) && "value" in v)
    oneOf(v.value, TOPICS[topic]!, `${at}/value`, out);
}

function evidenceProblems(kind: string, v: Obj, path: string, out: Rejection[]): void {
  const evidence = v.evidence;
  if (!nameOf(evidence, path, out)) return;
  if (reservedKind(evidence))
    out.push(rejection("invalid-shape", path, `${quoted(evidence)} is a kind of the engine`));
  if (evidence === SECURITY_REVIEW && (kind !== "review" || v.optional === true))
    out.push(
      rejection("invalid-shape", path, `"${SECURITY_REVIEW}" is a review that nobody may drop`),
    );
}

function issuerProblems(v: unknown, path: string, out: Rejection[]): void {
  if (!isObject(v)) {
    oneOf(v, ["human"], path, out);
    return;
  }
  closed(v, ["capability"], [], path, out);
  if (!("capability" in v) || !nameOf(v.capability, `${path}/capability`, out)) return;
  // the key and the gate would take it for a person
  if (v.capability === "human")
    out.push(rejection("invalid-shape", `${path}/capability`, 'write "human" for a person'));
}

/** As `named`, for what is a key somewhere. */
function nameOf(v: unknown, path: string, out: Rejection[]): v is string {
  if (!named(v, path, MAX_NAME, out)) return false;
  if (!INHERITED.includes(v)) return true;
  out.push(rejection("invalid-shape", path, `"${v}" is a name that every object has`));
  return false;
}

/** Pushes why a name or text of a profile is none. */
function named(v: unknown, path: string, max: number, out: Rejection[]): v is string {
  const issue = textIssue(v, max);
  if (issue !== undefined) {
    out.push(rejection("invalid-shape", path, issue));
    return false;
  }
  const model = modelIn(v as string);
  if (model === undefined) return true;
  out.push(rejection("invalid-shape", path, `names the model "${model}"`));
  return false;
}

const isWhole = (v: unknown): v is number =>
  typeof v === "number" && Number.isSafeInteger(v) && v >= 1;
