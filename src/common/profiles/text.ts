// ADLC D1 (ex-workflow #63): what a name or a one-line text of a profile may hold. It reaches the
// screen of a person and the brief of a worker.
import { isHidden, nameIssue } from "../adlc/authorization-policy.ts";
import { MODEL_NAMES } from "./practices.ts";

/** Longest id, evidence kind, action, capability or name of a person, in UTF-16 code units. */
export const MAX_NAME = 100;
/** Longest title, constraint, advice or reason, in UTF-16 code units. */
export const MAX_TEXT = 500;

/** Why `v` is no name or one-line text; undefined when it is one. */
export function textIssue(v: unknown, max: number): string | undefined {
  if (typeof v !== "string") return "is missing or is no text";
  if (v === "") return "is empty";
  if (v.length > max) return `is longer than ${max} characters`;
  for (let i = 0; i < v.length; i++) {
    const c = v.charCodeAt(i);
    if (c < 0xd800 || c > 0xdfff) continue;
    const next = i + 1 < v.length ? v.charCodeAt(i + 1) : 0;
    if (c > 0xdbff || next < 0xdc00 || next > 0xdfff) return "has half of a character";
    i++;
  }
  return nameIssue(v);
}

/** The model that a text names as a word of its own; undefined when it names none. */
export function modelIn(text: string): string | undefined {
  const words = text.toLowerCase().split(/[^a-z0-9]+/);
  return MODEL_NAMES.find((name) => words.includes(name));
}

/**
 * Text of a profile or a person inside a line of the engine. The quotes cannot be closed from
 * inside, and a character that breaks a line or turns its direction is written as its code.
 */
export function quoted(text: string): string {
  let out = "";
  for (const ch of JSON.stringify(text)) {
    const c = ch.codePointAt(0)!;
    out +=
      isHidden(c) || c === 0x2028 || c === 0x2029 ? `\\u${c.toString(16).padStart(4, "0")}` : ch;
  }
  return out;
}
