// ADLC E5 (ex-workflow #67, docs/adlc/specs/E5-spec.md section 1): a candidate is a new version of one
// profile with the checks and instructions it brings. It is input like any other, and it holds no
// score, path or command: words of a proposal are `remarks`, which nothing reads.
import { canonicalJson } from "../adlc/canonical.ts";
import { accept, refuse, rejection } from "../adlc/checked.ts";
import type { Checked, Digest, Rejection } from "../adlc/types.ts";
import { deepFreeze } from "../deep-freeze.ts";
import { closed, isObject, oneOf, strictCopy, type Obj } from "./plain.ts";
import type { CandidateRecord, StoredVersion } from "./promotion.ts";
import { readProfile } from "./read.ts";
import { MAX_NAME, MAX_TEXT, quoted, textIssue } from "./text.ts";
import type { Profile, ProfileVersion } from "./types.ts";

/** An instruction artifact that the host keeps. No path, no address, no command. */
export interface InstructionRef {
  id: string;
  version: ProfileVersion;
  digest: Digest;
}
export interface Candidate {
  v: 1;
  profile: Profile;
  /** New checks: evidence kind -> digests of the harnesses. */
  checks?: Record<string, Digest[]>;
  instructions?: InstructionRef[];
  /** Who wrote it: an actor name, a person or an agent. */
  author: string;
  origin: { kind: "correction" | "experiment" | "person"; ref: string; digest?: Digest };
  /** Untrusted words: a reflection, a score, a judgement. Shown in quotes, read by nothing. */
  remarks?: string[];
}

/** What a candidate is judged by. The site pins the harnesses; no candidate names one of these. */
export const PROMOTION_KINDS = /* @__PURE__ */ deepFreeze({
  heldOut: "held-out",
  regression: "regression",
  security: "security-check",
  review: "candidate-review",
} as const);

const ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const DIGEST = /^sha256:[0-9a-f]{64}$/;
const INSTRUCTION = "instruction ";
/** Most remarks, checks or instructions of one candidate. */
const MAX_ENTRIES = 20;

/** A checked copy of a candidate, or every reason why it is none. */
export function readCandidate(value: unknown): Checked<Candidate> {
  const copy = strictCopy(value);
  if (!copy.ok) return copy;
  const c = copy.value;
  if (!isObject(c)) return refuse([rejection("invalid-shape", "", "a candidate is an object")]);
  const out: Rejection[] = [];
  const optional = ["checks", "instructions", "remarks"];
  closed(c, ["v", "profile", "author", "origin"], optional, "", out);
  if ("v" in c && c.v !== 1) out.push(rejection("invalid-shape", "/v", "the version is unknown"));
  if ("author" in c) textProblems(c.author, "/author", MAX_NAME, out);
  if ("origin" in c) originProblems(c.origin, out);
  if ("remarks" in c)
    for (const [i, text] of entries(c.remarks, "/remarks", out).entries())
      textProblems(text, `/remarks/${i}`, MAX_TEXT, out);
  if (!("profile" in c)) return refuse(out);
  const profile = readProfile(c.profile);
  if (!profile.ok) {
    for (const r of profile.rejections)
      out.push(rejection(r.code, r.path === "/" ? "/profile" : `/profile${r.path}`, r.message));
    return refuse(out);
  }
  if ("checks" in c) checksProblems(c.checks, profile.value, out);
  instructionsProblems(c.instructions, profile.value, out);
  return out.length ? refuse(out) : accept(c as unknown as Candidate);
}

/** The one text of a candidate and its base: the host hashes it, and that is the artifact (V3, V4). */
export function candidateText({
  base,
  candidate,
}: Pick<CandidateRecord, "candidate" | "base">): Checked<string> {
  return canonicalJson({ adlc: "candidate", v: 1, base, candidate });
}

/** The one text of a version that was there before the promotions began. */
export function versionText({
  profile,
  checks,
  instructions,
}: Pick<StoredVersion, "profile" | "checks" | "instructions">): Checked<string> {
  return canonicalJson({ adlc: "version", v: 1, profile, checks, instructions });
}

/** The text of the `constraint` that takes an instruction into the plan and the brief (V7). */
export function instructionLine({ id, version, digest }: InstructionRef): string {
  return `${INSTRUCTION}${id}@${version} ${digest}`;
}

function originProblems(v: unknown, out: Rejection[]): void {
  if (!isObject(v)) {
    out.push(rejection("invalid-shape", "/origin", "not an object"));
    return;
  }
  closed(v, ["kind", "ref"], ["digest"], "/origin", out);
  if ("kind" in v) oneOf(v.kind, ["correction", "experiment", "person"], "/origin/kind", out);
  if ("ref" in v) textProblems(v.ref, "/origin/ref", MAX_TEXT, out);
  if ("digest" in v) digestProblems(v.digest, "/origin/digest", out);
}

function checksProblems(v: unknown, { practices }: Profile, out: Rejection[]): void {
  if (!isObject(v)) {
    out.push(rejection("invalid-shape", "/checks", "not an object"));
    return;
  }
  const kinds = Object.keys(v);
  if (kinds.length > MAX_ENTRIES)
    out.push(rejection("invalid-shape", "/checks", `more than ${MAX_ENTRIES} checks`));
  const judging: readonly string[] = Object.values(PROMOTION_KINDS);
  // a kind of the engine is refused too: no profile that is read has it in a row
  for (const kind of kinds) {
    const at = `/checks/${kind.replace(/~/g, "~0").replace(/\//g, "~1")}`;
    const no = (why: string) =>
      out.push(rejection("invalid-shape", at, `${quoted(kind.slice(0, MAX_NAME))} ${why}`));
    if (judging.includes(kind)) no("is not for a candidate to bring");
    else if (!practices.some((p) => p.kind === "check" && p.evidence === kind))
      no("is no check of the profile");
    const digests = entries(v[kind], at, out);
    if (digests.length === 0) no("has no harness");
    for (const [i, digest] of digests.entries()) {
      digestProblems(digest, `${at}/${i}`, out);
      if (digests.indexOf(digest) < i)
        out.push(rejection("invalid-shape", `${at}/${i}`, "named twice"));
    }
  }
}

/** Each reference has its line in the profile, and each such line its reference. */
function instructionsProblems(v: unknown, { practices }: Profile, out: Rejection[]): void {
  const refs = v === undefined ? [] : entries(v, "/instructions", out);
  const lines: string[] = [];
  const ids: unknown[] = [];
  for (const [i, ref] of refs.entries()) {
    const at = `/instructions/${i}`;
    const before = out.length;
    if (isObject(ref)) refProblems(ref, at, out);
    else out.push(rejection("invalid-shape", at, "a reference is an object"));
    if (out.length > before) continue;
    const good = ref as unknown as InstructionRef;
    if (ids.includes(good.id)) out.push(rejection("invalid-shape", `${at}/id`, "named twice"));
    ids.push(good.id);
    const line = instructionLine(good);
    lines.push(line);
    if (!practices.some((p) => p.kind === "constraint" && p.text === line))
      out.push(
        rejection(
          "invalid-shape",
          at,
          `the profile has no constraint with the text ${quoted(line)}`,
        ),
      );
  }
  for (const [i, p] of practices.entries())
    if (p.kind === "constraint" && p.text.startsWith(INSTRUCTION) && !lines.includes(p.text))
      out.push(
        rejection(
          "invalid-shape",
          `/profile/practices/${i}/text`,
          "reads as an instruction and has no reference in instructions",
        ),
      );
}

function refProblems(ref: Obj, at: string, out: Rejection[]): void {
  closed(ref, ["id", "version", "digest"], [], at, out);
  if ("id" in ref) {
    textProblems(ref.id, `${at}/id`, MAX_NAME, out);
    if (typeof ref.id === "string" && !ID.test(ref.id))
      out.push(rejection("invalid-shape", `${at}/id`, "not an id"));
  }
  const n = ref.version;
  if ("version" in ref && !(typeof n === "number" && Number.isSafeInteger(n) && n >= 1))
    out.push(rejection("invalid-shape", `${at}/version`, "not a whole number from 1"));
  if ("digest" in ref) digestProblems(ref.digest, `${at}/digest`, out);
}

/** The list itself, or an empty one with a refusal. */
function entries(v: unknown, at: string, out: Rejection[]): readonly unknown[] {
  if (!Array.isArray(v)) {
    out.push(rejection("invalid-shape", at, "not a list"));
    return [];
  }
  if (v.length > MAX_ENTRIES)
    out.push(rejection("invalid-shape", at, `more than ${MAX_ENTRIES} entries`));
  return v as unknown[];
}

function textProblems(v: unknown, at: string, max: number, out: Rejection[]): void {
  const issue = textIssue(v, max);
  if (issue !== undefined) out.push(rejection("invalid-shape", at, issue));
}

function digestProblems(v: unknown, at: string, out: Rejection[]): void {
  if (typeof v !== "string" || !DIGEST.test(v))
    out.push(rejection("invalid-shape", at, "not a sha256 digest"));
}
