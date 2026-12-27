// ADLC D1 (ex-workflow #63): the shape of JSON input: a strict copy, closed objects, closed lists.
import { accept, refuse, rejection } from "../adlc/checked.ts";
import type { Checked, Rejection } from "../adlc/types.ts";
import { MAX_NAME, quoted } from "./text.ts";

export type Obj = Record<string, unknown>;
/** Deeper than any document of this folder. */
const MAX_DEPTH = 16;

/**
 * A copy that shares nothing with the input. A getter, `undefined`, a hole, a function, a class
 * instance and a cycle are refused, not dropped: a reader must not pass over what it did not see.
 */
export function strictCopy(value: unknown): Checked<unknown> {
  try {
    const out: Rejection[] = [];
    const copy = copyOf(value, "", 1, out);
    return out.length ? refuse(out) : accept(copy);
  } catch {
    return refuse([rejection("invalid-shape", "", "the value cannot be read")]);
  }
}

/** One key as a part of a JSON pointer. */
const pointer = (key: string): string => key.replace(/~/g, "~0").replace(/\//g, "~1");

export const isObject = (v: unknown): v is Obj =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** A text that is not on the list is unknown; anything that is no text has the wrong shape. */
export function oneOf(v: unknown, known: readonly string[], path: string, out: Rejection[]): void {
  if (typeof v !== "string")
    out.push(rejection("invalid-shape", path, `not one of ${known.join(", ")}`));
  else if (!known.includes(v))
    out.push(rejection("unknown-key", path, `${shown(v)} is not one of ${known.join(", ")}`));
}

/** Every required key is there and no key is unknown. */
export function closed(
  o: Obj,
  required: readonly string[],
  optional: readonly string[],
  path: string,
  out: Rejection[],
): void {
  for (const key of required)
    if (!Object.hasOwn(o, key))
      out.push(rejection("invalid-shape", `${path}/${key}`, `${key} is missing`));
  for (const key of Object.keys(o))
    if (!required.includes(key) && !optional.includes(key))
      out.push(rejection("unknown-key", `${path}/${pointer(key)}`, `unknown key ${shown(key)}`));
}

/** Unknown input inside a message: in quotes and not longer than a name. */
const shown = (v: string): string => quoted(v.length > MAX_NAME ? `${v.slice(0, MAX_NAME)}...` : v);

function copyOf(value: unknown, path: string, depth: number, out: Rejection[]): unknown {
  const bad = (why: string): undefined => {
    out.push(rejection("invalid-shape", path, why));
    return undefined;
  };
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") return Number.isFinite(value) ? value : bad("not a finite number");
  if (typeof value !== "object") return bad("not JSON data");
  if (depth > MAX_DEPTH) return bad(`nested deeper than ${MAX_DEPTH}`);
  if (Array.isArray(value)) {
    if (Object.keys(value).length !== value.length)
      return bad("a list with holes or named properties");
    const list: unknown[] = [];
    for (let i = 0; i < value.length; i++)
      list.push(copyOf(own(value, String(i)), `${path}/${i}`, depth + 1, out));
    return list;
  }
  const proto: unknown = Object.getPrototypeOf(value);
  if (proto !== null && proto !== Object.prototype) return bad("not a plain object");
  const copy: Obj = {};
  for (const key of Object.keys(value)) {
    const at = `${path}/${pointer(key)}`;
    // as a key of the copy it would set the prototype and be seen by nobody
    if (key === "__proto__") out.push(rejection("unknown-key", at, 'unknown key "__proto__"'));
    else copy[key] = copyOf(own(value, key), at, depth + 1, out);
  }
  return copy;
}

/** The value of an own data property; `undefined`, which is refused, for a getter. */
function own(value: object, key: string): unknown {
  return Object.getOwnPropertyDescriptor(value, key)?.value;
}
