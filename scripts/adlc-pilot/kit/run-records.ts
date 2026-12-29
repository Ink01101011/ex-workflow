import type { RunRecord } from "../../../src/common/compare-runs.ts";
import { createState } from "../../../src/core/state.ts";
import { kanban } from "../../../src/methodologies/kanban/index.ts";
import type { Scores } from "./unblind.ts";
import type { Checked, KeptRun, Manifest } from "./types.ts";

export interface Converted {
  records: RunRecord[];
  /** Invalid runs and runs without figures: not in the comparison, still to be reported. */
  excluded: { runId: string; variant: string; scenario: string; reasons: string[] }[];
}

const no = (reason: string): Checked<Converted> => ({ ok: false, reason });

/** A finished state that holds only what `compareRuns` reads: one accounting line. */
function stateOf(m: Manifest, tokensIn: number, tokensOut: number): RunRecord["state"] {
  const method = kanban();
  const config = method.validateConfig({});
  const state = createState({
    methodology: "kanban",
    config,
    stages: method.defaultStages(config),
    roles: method.defaultRoles(config),
    now: m.startedAt,
  });
  const line = {
    item: m.scenario,
    role: "pilot",
    model: m.model.requested,
    tokensIn,
    tokensOut,
    durationMs: m.durationMs,
    startedAt: m.startedAt,
    endedAt: new Date(Date.parse(m.startedAt) + m.durationMs).toISOString(),
  };
  return { ...state, accounting: [line] };
}

/**
 * Kept runs and their scores as input of `compareRuns`. `tokens` there is all four figures.
 * A run that cannot be compared refuses the whole conversion, unless the preregistration
 * says to list such runs (`onInvalid: "list"`).
 */
export function toRunRecords(
  runs: readonly KeptRun[],
  scores: Scores,
  options: { onInvalid?: "refuse" | "list" } = {},
): Checked<Converted> {
  const out: Converted = { records: [], excluded: [] };
  const ids = new Set(runs.map((r) => r.manifest.runId));
  if (ids.size !== runs.length) return no("a run appears twice");
  const stray = Object.keys(scores).find((id) => !ids.has(id));
  if (stray !== undefined) return no(`a score for ${stray}, which is not a run`);
  for (const { manifest: m } of runs) {
    const { input, output, cacheWrite, cacheRead } = m.meter;
    if (
      !m.valid ||
      !("value" in input && "value" in output && "value" in cacheWrite && "value" in cacheRead)
    ) {
      const reasons = m.valid ? ["a token figure is unknown"] : m.reasons;
      if (options.onInvalid !== "list") return no(`${m.runId}: ${reasons.join("; ")}`);
      out.excluded.push({ runId: m.runId, variant: m.variant, scenario: m.scenario, reasons });
      continue;
    }
    const passed = Object.hasOwn(scores, m.runId) ? scores[m.runId] : undefined;
    if (typeof passed !== "boolean") return no(`${m.runId} has no score`);
    out.records.push({
      variant: m.variant,
      scenario: m.scenario,
      passed,
      state: stateOf(m, input.value + cacheWrite.value + cacheRead.value, output.value),
    });
  }
  if (out.records.length === 0) return no("no run to compare");
  return { ok: true, value: out };
}
