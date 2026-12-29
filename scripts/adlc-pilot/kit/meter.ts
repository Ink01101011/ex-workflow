import { isObject, type Event } from "./read-stream.ts";
import type { Figure, Meter } from "./types.ts";

/** Meter field, then its name in `usage` and in `modelUsage`. */
const FIELDS = [
  ["input", "input_tokens", "inputTokens"],
  ["output", "output_tokens", "outputTokens"],
  ["cacheWrite", "cache_creation_input_tokens", "cacheCreationInputTokens"],
  ["cacheRead", "cache_read_input_tokens", "cacheReadInputTokens"],
] as const;

const isCount = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0;

const all = (reason: string): Meter => ({
  input: { unknown: reason },
  output: { unknown: reason },
  cacheWrite: { unknown: reason },
  cacheRead: { unknown: reason },
});

const figure = (rows: unknown[], key: string, where: string): Figure => {
  let sum = 0;
  for (const row of rows) {
    const v = isObject(row) ? row[key] : undefined;
    if (!isCount(v)) return { unknown: `${where}.${key} is missing or not a count` };
    sum += v;
  }
  return { value: sum };
};

/**
 * The tokens of one run, from its `result` event. `modelUsage` is preferred: it also counts
 * calls outside the main loop, which `usage` leaves out.
 */
export function readMeter(result: Event | null): Meter {
  if (!result) return all("the run has no result event");
  const perModel = result["modelUsage"];
  const rows = isObject(perModel) ? Object.values(perModel) : [];
  const fromModels = rows.length > 0;
  const meter = all("");
  for (const [field, usageKey, modelKey] of FIELDS)
    meter[field] = fromModels
      ? figure(rows, modelKey, "modelUsage")
      : figure([result["usage"]], usageKey, "usage");
  // a crashed session may report zeros for everything
  if (Object.values(meter).every((f) => "value" in f && f.value === 0))
    return all("every figure is zero, which no real run costs");
  return meter;
}

/** The four figures added up; unknown when any of them is. */
export function totalTokens(meter: Meter): Figure {
  let sum = 0;
  for (const [field] of FIELDS) {
    const f = meter[field];
    if (!("value" in f)) return { unknown: `${field}: ${f.unknown}` };
    sum += f.value;
  }
  return { value: sum };
}
