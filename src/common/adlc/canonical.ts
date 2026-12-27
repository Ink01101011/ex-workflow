// ADLC C5 (ex-workflow #61, spec C5 section 3.1): the one text of a brief and of a profile. The
// host hashes the text; the engine never does. A value without an exact text is refused.
import { accept, refuse, rejection } from "./checked.ts";
import type { Checked, DispatchEnvelope, Rejection } from "./types.ts";

export interface ProfileInput {
  methodology: string;
  config: unknown;
  agreements: readonly string[];
  stages: readonly {
    id: string;
    entryPolicy: unknown;
    exitPolicy: unknown;
    gate?: unknown;
    review?: boolean;
  }[];
  /** The plan of the item (#63). Without one the text is as it was before plans. */
  practices?: unknown;
}

/** ItemPatch keys whose edit is relevant: section 3.2. Frozen. */
export const RELEVANT_ITEM_FIELDS: readonly string[] = Object.freeze([
  "acceptance",
  "affects",
  "dependsOn",
  "description",
  "impactAnalysis",
  "parent",
  "role",
  "title",
  "traces",
  "type",
]);

const MAX_DEPTH = 64;
const ITEM_KEYS = [
  "id",
  "type",
  "title",
  "description",
  "parent",
  "stage",
  "acceptance",
  "impactAnalysis",
  "dependsOn",
  "traces",
  "affects",
];
const ITEM_SETS = ["dependsOn", "traces", "affects"];
const ROLE_KEYS = [
  "id",
  "capabilities",
  "canApprove",
  "inputs",
  "outputs",
  "do_not",
  "constraints",
];
const ROLE_SETS = ["capabilities", "canApprove"];
const CONTEXT_KEYS = ["revision", "snapshot", "assumptions", "stale"];

/**
 * JSON with object keys sorted by UTF-16 code unit at every level and no white space. A key with
 * value `undefined` is left out; anything else JSON cannot say exactly is `invalid-shape`.
 */
export function canonicalJson(value: unknown): Checked<string> {
  return readable(() => write(value, "", 1));
}

/** The canonical text of what a dispatch asks for: a fixed list of fields of the brief. */
export function briefText(
  brief: DispatchEnvelope["brief"],
  facts: Record<string, unknown>,
): Checked<string> {
  return readable(() => {
    if (!isPlain(brief)) return invalid("", "the brief is not an object");
    const b = brief as unknown as Record<string, unknown>;
    const problems: Rejection[] = [];
    const deny = (path: string, why: string) =>
      problems.push(rejection("invalid-shape", path, why));
    const part = (name: "item" | "role", keys: string[], sets: string[]) => {
      const source = b[name];
      if (!isPlain(source)) {
        deny(`/${name}`, `the brief has no ${name}`);
        return undefined;
      }
      const out = pick(source, keys);
      if (!nonEmpty(out.id)) deny(`/${name}/id`, `the ${name} has no id`);
      for (const key of sets) {
        if (out[key] === undefined) continue;
        const copy = stringsOf(out[key]);
        // no Array#toSorted: the tests run on Node 18
        // oxlint-disable-next-line unicorn/no-array-sort
        if (copy) out[key] = copy.sort();
        else deny(`/${name}/${key}`, `${key} is not a list of strings`);
      }
      return out;
    };
    const item = part("item", ITEM_KEYS, ITEM_SETS);
    const role = part("role", ROLE_KEYS, ROLE_SETS);
    if (item && !Array.isArray(item.acceptance))
      deny("/item/acceptance", "the item has no acceptance list");
    if (!Array.isArray(b.acceptance)) deny("/acceptance", "the brief has no acceptance list");
    if (b.context !== undefined && !isPlain(b.context))
      deny("/context", "the context is not an object");
    if (!isPlain(facts)) deny("/facts", "facts is not an object; give {} when there are none");
    if (problems.length) return refuse<string>(problems);
    return write(
      {
        adlc: "brief",
        v: 1,
        item,
        role,
        do_not: b.do_not,
        acceptance: b.acceptance,
        upstream: b.upstream,
        gateAhead: b.gateAhead,
        context: isPlain(b.context) ? pick(b.context, CONTEXT_KEYS) : undefined,
        parent: b.parent,
        facts,
      },
      "",
      1,
    );
  });
}

/** The canonical text of the rules a dispatch runs under. */
export function profileText(input: ProfileInput): Checked<string> {
  return readable(() => {
    if (!isPlain(input)) return invalid("", "the profile input is not an object");
    const { methodology, config, agreements, stages, practices } = input as unknown as ProfileInput;
    const problems: Rejection[] = [];
    const deny = (path: string, why: string) =>
      problems.push(rejection("invalid-shape", path, why));
    if (!nonEmpty(methodology)) deny("/methodology", "no methodology");
    if (!Array.isArray(agreements)) deny("/agreements", "no agreement list");
    const listed: Record<string, unknown>[] = [];
    if (!Array.isArray(stages)) deny("/stages", "no stage list");
    else
      for (let i = 0; i < stages.length; i++) {
        const stage: unknown = stages[i];
        if (isPlain(stage) && nonEmpty(stage.id))
          listed.push(pick(stage, ["id", "entryPolicy", "exitPolicy", "gate", "review"]));
        else deny(`/stages/${i}`, "a stage is not an object with an id");
      }
    if (problems.length) return refuse<string>(problems);
    return write(
      { adlc: "profile", v: 1, methodology, config, agreements, stages: listed, practices },
      "",
      1,
    );
  });
}

/** A getter or proxy that throws is a refusal, not a throw. */
function readable(build: () => Checked<string>): Checked<string> {
  try {
    return build();
  } catch {
    return invalid("", "the value cannot be read");
  }
}

/** `depth` counts the arrays and objects around `value`, itself included. */
function write(value: unknown, path: string, depth: number): Checked<string> {
  if (value === null || typeof value === "boolean" || typeof value === "string")
    return accept(JSON.stringify(value));
  if (typeof value === "number")
    return Number.isFinite(value)
      ? accept(JSON.stringify(value))
      : invalid(path, "a number that is not finite");
  const isList = Array.isArray(value);
  if (!isList && !isPlain(value))
    return invalid(path, "not a JSON value: only plain objects, arrays and scalars are");
  if (depth > MAX_DEPTH) return invalid(path, `nested deeper than ${MAX_DEPTH}`);
  const parts: string[] = [];
  if (isList) {
    const list = value as unknown[];
    // a hole or a named property would be dropped without a word
    if (Object.keys(list).length !== list.length)
      return invalid(path, "an array with holes or named properties");
    for (let i = 0; i < list.length; i++) {
      const child = write(list[i], `${path}/${i}`, depth + 1);
      if (!child.ok) return child;
      parts.push(child.value);
    }
    return accept(`[${parts.join(",")}]`);
  }
  const record = value as Record<string, unknown>;
  // the default order of sort() is by UTF-16 code unit
  // oxlint-disable-next-line unicorn/no-array-sort
  for (const key of Object.keys(record).sort()) {
    const entry = record[key];
    if (entry === undefined) continue;
    const at = `${path}/${key.replace(/~/g, "~0").replace(/\//g, "~1")}`;
    const child = write(entry, at, depth + 1);
    if (!child.ok) return child;
    parts.push(`${JSON.stringify(key)}:${child.value}`);
  }
  return accept(`{${parts.join(",")}}`);
}

/** A literal or parsed object; a class instance such as a Date or a Map would lose its content. */
function isPlain(v: unknown): v is Record<string, unknown> {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return false;
  const proto: unknown = Object.getPrototypeOf(v);
  return proto === null || proto === Object.prototype;
}

function pick(source: Record<string, unknown>, keys: string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of keys) out[key] = source[key];
  return out;
}

/** A copy of a list of strings (a hole counts as not a string), else undefined. */
function stringsOf(v: unknown): string[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const copy: unknown[] = [...v];
  return copy.every((x) => typeof x === "string") ? (copy as string[]) : undefined;
}

function invalid(path: string, why: string): Checked<string> {
  return refuse<string>([rejection("invalid-shape", path, why)]);
}

function nonEmpty(v: unknown): v is string {
  return typeof v === "string" && v.length > 0;
}
