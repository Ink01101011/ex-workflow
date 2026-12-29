import { totalTokens, type Figure, type Meter } from "../kit/index.ts";
import type { CallState } from "./pilot-store.ts";

const FIELDS = ["input", "output", "cacheWrite", "cacheRead"] as const;

/** The four figures of the started calls, apart. One unknown figure makes its sum unknown. */
export function costOf(calls: readonly CallState[]): Meter {
  const sum = (field: (typeof FIELDS)[number]): Figure => {
    let value = 0;
    for (const call of calls) {
      if (call.state === "missing") continue;
      if (call.run === null) return { unknown: "a started call has no kept run" };
      const figure = call.run.manifest.meter[field];
      if (!("value" in figure)) return { unknown: `${call.run.manifest.runId}: ${figure.unknown}` };
      value += figure.value;
    }
    return { value };
  };
  return {
    input: sum("input"),
    output: sum("output"),
    cacheWrite: sum("cacheWrite"),
    cacheRead: sum("cacheRead"),
  };
}

/** All four of one call; `charge` stands in for an unknown cost when a person set one. */
export function callTokens(call: CallState, charge: number | undefined): number | undefined {
  if (call.state === "missing" || call.run === null) return charge;
  const total = totalTokens(call.run.manifest.meter);
  return "value" in total ? total.value : charge;
}
