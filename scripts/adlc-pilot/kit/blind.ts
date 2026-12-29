import { digestText } from "./digest.ts";
import type { Checked, KeptRun } from "./types.ts";

export interface JudgeItem {
  blindId: string;
  scenario: string;
  output: string;
}

export interface Blinded {
  /** All the judge sees. */
  pack: JudgeItem[];
  /** blindId to runId. Kept away from the judge. */
  key: Record<string, string>;
  /** Runs the judge does not get, with why. */
  leftOut: { runId: string; reason: string }[];
}

const names = (text: string, word: string): boolean => {
  const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?<![A-Za-z0-9])${escaped}(?![A-Za-z0-9])`, "i").test(text);
};

/**
 * Hides which run and arm each output came from, in an order fixed by the seed. An output that
 * names an arm or a model is not rewritten: the whole pack is refused for a person to see.
 */
export function blindRuns(runs: readonly KeptRun[], seed: string): Checked<Blinded> {
  if (typeof seed !== "string" || seed === "") return { ok: false, reason: "no seed" };
  const secrets = new Set(
    runs.flatMap((r) => [r.manifest.variant, r.manifest.model.requested]).filter((w) => w !== ""),
  );
  const out: Blinded = { pack: [], key: {}, leftOut: [] };
  for (const { manifest, output } of runs) {
    const { runId, scenario } = manifest;
    if (!manifest.valid || output === null) {
      out.leftOut.push({ runId, reason: manifest.reasons.join("; ") || "no output" });
      continue;
    }
    const leak = [...secrets].find((word) => names(output, word));
    if (leak !== undefined) return { ok: false, reason: `the output of ${runId} names "${leak}"` };
    const blindId = `b${digestText(JSON.stringify([seed, runId])).slice(7, 19)}`;
    if (Object.hasOwn(out.key, blindId)) return { ok: false, reason: `${runId} appears twice` };
    out.key[blindId] = runId;
    out.pack.push({ blindId, scenario, output });
  }
  if (out.pack.length === 0) return { ok: false, reason: "no run to judge" };
  out.pack.sort((a, b) => (a.blindId < b.blindId ? -1 : 1));
  return { ok: true, value: out };
}
