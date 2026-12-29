import type { RunRecord } from "../../../src/common/compare-runs.ts";
import { toRunRecords, type Checked, type KeptRun } from "../kit/index.ts";

/**
 * The calls of one driven run as ONE record for `compareRuns`: one accounting line for each
 * call, so the tokens add up and `turns` is the number of calls. An unknown figure or an
 * invalid call refuses the record; it never counts as less.
 */
export function sumCalls(calls: readonly KeptRun[], passed: boolean): Checked<RunRecord> {
  const [first] = calls;
  if (!first) return { ok: false, reason: "a driven run has no call" };
  const { variant, scenario } = first.manifest;
  if (calls.some((c) => c.manifest.variant !== variant || c.manifest.scenario !== scenario))
    return { ok: false, reason: "the calls are not of one case and arm" };
  const scores = Object.fromEntries(calls.map((c) => [c.manifest.runId, passed]));
  const converted = toRunRecords(calls, scores);
  if (!converted.ok) return converted;
  const accounting = converted.value.records.flatMap((r) => r.state.accounting);
  const [record] = converted.value.records as [RunRecord];
  return { ok: true, value: { ...record, state: { ...record.state, accounting } } };
}
