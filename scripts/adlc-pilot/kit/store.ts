/** One folder for each start under `<store>/runs`. Nothing is overwritten or removed. */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { digestText } from "./digest.ts";
import { isObject } from "./read-stream.ts";
import type { Checked, KeptRun, Manifest, Meter } from "./types.ts";

const runsOf = (store: string): string => join(store, "runs");

/** Makes the folder of the next run. It exists from before the start to the end of time. */
export function openRun(store: string): { runId: string; dir: string } {
  mkdirSync(runsOf(store), { recursive: true });
  for (let n = readdirSync(runsOf(store)).length + 1; ; n++) {
    const runId = `r${String(n).padStart(4, "0")}`;
    const dir = join(runsOf(store), runId);
    try {
      mkdirSync(dir);
      return { runId, dir };
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    }
  }
}

export const writeRunFile = (dir: string, name: string, content: string): void =>
  writeFileSync(join(dir, name), content, { flag: "wx" });

const isText = (v: unknown): boolean => typeof v === "string";
const isFigure = (f: unknown): boolean =>
  isObject(f) &&
  (typeof f["unknown"] === "string" ||
    (Number.isSafeInteger(f["value"]) && (f["value"] as number) >= 0));

/** The fields that the budget, the judge pack and the comparison rely on. */
function hasShape(m: Manifest): boolean {
  return (
    isText(m.variant) &&
    isText(m.scenario) &&
    isText(m.startedAt) &&
    Number.isFinite(m.durationMs) &&
    isText(m.model?.requested) &&
    (["input", "output", "cacheWrite", "cacheRead"] as const).every((k) => isFigure(m.meter[k])) &&
    Array.isArray(m.reasons) &&
    m.valid === (m.reasons.length === 0)
  );
}

const lost = (reason: string): Meter => ({
  input: { unknown: reason },
  output: { unknown: reason },
  cacheWrite: { unknown: reason },
  cacheRead: { unknown: reason },
});

/** The record of a folder that cannot be trusted: kept, invalid, its usage unknown. */
function broken(runId: string, reason: string): KeptRun {
  const manifest: Manifest = {
    kit: 1,
    runId,
    variant: "unknown",
    scenario: "unknown",
    command: { program: "", args: [] },
    model: { requested: "", reported: null, clientVersion: null },
    digests: { prompt: "", input: "", model: "", output: null, stream: "" },
    startedAt: "",
    durationMs: 0,
    meter: lost(reason),
    valid: false,
    reasons: [reason],
  };
  return { manifest, output: null };
}

function readRun(dir: string, runId: string): KeptRun {
  const read = (name: string): string | null =>
    existsSync(join(dir, name)) ? readFileSync(join(dir, name), "utf8") : null;
  const raw = read("manifest.json");
  if (raw === null) return broken(runId, "no manifest: the run was started and never finished");
  let manifest: Manifest;
  try {
    manifest = JSON.parse(raw) as Manifest;
    if (manifest.kit !== 1 || manifest.runId !== runId) throw new Error("not of this run");
    if (!hasShape(manifest)) throw new Error("fields are missing");
    const { digests } = manifest;
    for (const [name, want] of [
      ["prompt.txt", digests.prompt],
      ["input.txt", digests.input],
      ["output.txt", digests.output],
      ["stream.jsonl", digests.stream],
    ] as const) {
      const content = read(name);
      if ((content === null ? null : digestText(content)) !== want)
        return broken(runId, `${name} does not match its digest`);
    }
  } catch {
    return broken(runId, "the manifest cannot be read");
  }
  return { manifest, output: read("output.txt") };
}

/** Every run of the store, in order of start. A store that does not exist is refused. */
export function readRuns(store: string): Checked<KeptRun[]> {
  if (!existsSync(runsOf(store))) return { ok: false, reason: `no runs folder in ${store}` };
  try {
    const ids = readdirSync(runsOf(store)).sort();
    return { ok: true, value: ids.map((id) => readRun(join(runsOf(store), id), id)) };
  } catch (e) {
    return { ok: false, reason: `the store cannot be read: ${(e as Error).message}` };
  }
}
