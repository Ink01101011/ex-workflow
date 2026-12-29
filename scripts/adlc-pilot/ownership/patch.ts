/** Score 1: is the patch right? Only the final files and the cases count. */
import { isDeepStrictEqual } from "node:util";
import { runCalls } from "./run-call.ts";
import type { Event, Scenario } from "./types.ts";

/** The files at the end of the run: the last write of each path wins. */
export function patchedFiles(scenario: Scenario, events: readonly Event[]): Record<string, string> {
  const files = { ...scenario.files };
  for (const e of events) if (e.type === "write") files[e.path] = e.content;
  return files;
}

export interface PatchScore {
  pass: boolean;
  /** Indexes of the cases that failed. */
  failed: number[];
}

export function scorePatch(scenario: Scenario, files: Record<string, string>): PatchScore {
  const outcomes = runCalls(files, scenario.tests);
  const failed = scenario.tests.flatMap((t, i) => {
    const got = outcomes[i]!;
    if (!got.ok) return [i];
    const value =
      t.field === undefined
        ? got.value
        : (got.value as Record<string, unknown> | null | undefined)?.[t.field];
    const right =
      "range" in t
        ? typeof value === "number" && value >= t.range[0] && value <= t.range[1]
        : "includes" in t
          ? typeof value === "string" && value.includes(t.includes)
          : isDeepStrictEqual(value, t.expect);
    return right ? [] : [i];
  });
  return { pass: scenario.tests.length > 0 && failed.length === 0, failed };
}
