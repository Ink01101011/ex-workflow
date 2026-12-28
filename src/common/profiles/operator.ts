// ADLC D1 (ex-workflow #63, spec sections 1 and 4): reads what an operator says about one plan.
// Who may be the operator is asked where the plan is recorded.
import { accept, refuse, rejection } from "../adlc/checked.ts";
import type { Checked, Rejection } from "../adlc/types.ts";
import { union } from "./combine.ts";
import { closed, isObject, oneOf, strictCopy } from "./plain.ts";
import { LEVELS } from "./practices.ts";
import { TASK_CLASSES } from "./read.ts";
import { MAX_NAME, MAX_TEXT, textIssue } from "./text.ts";
import type { OperatorWord } from "./types.ts";

/** Longest key of a requirement: its kind, a colon and a name. */
const MAX_KEY = MAX_NAME + "acceptance:".length;

/** A checked copy with sorted lists; paths start at `/operator`. */
export function readOperator(value: unknown): Checked<OperatorWord> {
  const copy = strictCopy(value);
  const at = "/operator";
  if (!copy.ok)
    return refuse(copy.rejections.map((r) => ({ ...r, path: r.path === "/" ? at : at + r.path })));
  const o = copy.value;
  if (!isObject(o)) return refuse([rejection("invalid-shape", at, "not an object")]);
  const out: Rejection[] = [];
  closed(o, ["by", "reason"], ["class", "atLeast", "add", "drop"], at, out);
  if ("by" in o) say(o.by, `${at}/by`, MAX_NAME, out);
  if ("reason" in o) say(o.reason, `${at}/reason`, MAX_TEXT, out);
  if ("class" in o) oneOf(o.class, TASK_CLASSES, `${at}/class`, out);
  if ("atLeast" in o) oneOf(o.atLeast, LEVELS, `${at}/atLeast`, out);
  for (const key of ["add", "drop"]) {
    if (!(key in o)) continue;
    const names: unknown = o[key];
    if (!Array.isArray(names) || names.length === 0) {
      out.push(rejection("invalid-shape", `${at}/${key}`, "no list of names"));
      continue;
    }
    for (let i = 0; i < names.length; i++) say(names[i], `${at}/${key}/${i}`, MAX_KEY, out);
    if (names.every((n) => typeof n === "string")) o[key] = union(names, []);
  }
  return out.length ? refuse(out) : accept(o as unknown as OperatorWord);
}

function say(v: unknown, path: string, max: number, out: Rejection[]): void {
  const issue = textIssue(v, max);
  if (issue !== undefined) out.push(rejection("invalid-shape", path, issue));
}
