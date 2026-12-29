// ADLC E5 (ex-workflow #67, docs/adlc/specs/E5-spec.md sections 5 and 6): the word of a person: a name
// and a reason that a reader sees in full, given by no role.
import { accept, refuse, rejection } from "../common/adlc/checked.ts";
import type { Checked, RejectionCode } from "../common/adlc/types.ts";
import { closed, isObject, strictCopy } from "../common/profiles/plain.ts";
import { MAX_NAME, MAX_TEXT, quoted, textIssue } from "../common/profiles/text.ts";
import { isReserved } from "../core/errors.ts";
import type { WorkflowState } from "../core/types.ts";

const no = (code: RejectionCode, path: string, message: string) =>
  refuse<never>([rejection(code, path, message)]);

/** A closed input with a name and a reason, as a copy. */
export function wordOf(input: unknown, keys: readonly string[]): Checked<unknown> {
  const copy = strictCopy(input);
  if (!copy.ok) return copy;
  const v = copy.value;
  if (!isObject(v)) return no("invalid-shape", "/", "the input is not an object");
  const out: Parameters<typeof closed>[4] = [];
  closed(v, [...keys, "by", "reason"], [], "", out);
  if (out.length) return refuse(out);
  const name = textIssue(v.by, MAX_NAME);
  if (name !== undefined) return no("invalid-shape", "/by", name);
  const why = textIssue(v.reason, MAX_TEXT);
  return why === undefined ? accept(v) : no("invalid-shape", "/reason", why);
}

/** Why this is no name of a person. That the person is who they say, only the host knows. */
export const personIssue = (state: WorkflowState<string>, by: string): string | undefined =>
  isReserved(by) || Object.hasOwn(state.roles, by)
    ? `${quoted(by)} is not the name of a person`
    : undefined;
