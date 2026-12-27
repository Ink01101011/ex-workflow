// ADLC C5 (ex-workflow #61, spec C5 section 5): the arguments of an authorization call, read once and
// checked before anything uses them. A malformed argument is a refusal, never a throw.
import { accept, refuse, rejection } from "../common/adlc/checked.ts";
import type { Checked, Rejection } from "../common/adlc/types.ts";

/**
 * A copy of each argument, or a refusal for one that is missing or is not data. The copy is read
 * once: a getter cannot give the check one value and the write another.
 */
export function copyOf<T extends Record<string, unknown>>(given: T): Checked<T> {
  const absent = Object.keys(given)
    .filter((name) => typeof given[name] !== "object" || given[name] === null)
    .map((name) => malformed(`/${name}`, `${name} is missing`));
  if (absent.length) return refuse(absent);
  const copy: Record<string, unknown> = {};
  const out: Rejection[] = [];
  for (const name of Object.keys(given))
    try {
      copy[name] = structuredClone(given[name]);
    } catch {
      out.push(malformed(`/${name}`, `${name} holds a value that is not data`));
    }
  return out.length ? refuse(out) : accept(copy as T);
}

/** The values that must be texts before a message or a lookup may use them, by their path. */
export function textProblems(given: Record<string, unknown>): Rejection[] {
  return Object.keys(given)
    .filter((name) => typeof given[name] !== "string")
    .map((name) => malformed(`/${name}`, `${name} is not a text`));
}

const malformed = (path: string, why: string) => rejection("invalid-shape", path, why);
