import { isObject } from "./read-stream.ts";
import type { Checked } from "./types.ts";

export type Scores = Record<string, boolean>;

const no = (reason: string): Checked<Scores> => ({ ok: false, reason });

/** The verdicts of a judge, back on their run ids: exactly one for every item of the pack. */
export function unblindVerdicts(key: Record<string, string>, verdicts: unknown): Checked<Scores> {
  if (!Array.isArray(verdicts)) return no("verdicts is not a list");
  const scores: Scores = {};
  for (const v of verdicts as unknown[]) {
    if (!isObject(v) || typeof v["blindId"] !== "string" || typeof v["passed"] !== "boolean")
      return no("a verdict is not { blindId, passed: boolean }");
    const runId = Object.hasOwn(key, v["blindId"]) ? key[v["blindId"]] : undefined;
    if (runId === undefined) return no(`verdict for ${v["blindId"]}, which is not in the key`);
    if (Object.hasOwn(scores, runId)) return no(`two verdicts for ${v["blindId"]}`);
    scores[runId] = v["passed"];
  }
  const open = Object.keys(key).length - Object.keys(scores).length;
  if (open > 0) return no(`${open} item(s) have no verdict`);
  return { ok: true, value: scores };
}
