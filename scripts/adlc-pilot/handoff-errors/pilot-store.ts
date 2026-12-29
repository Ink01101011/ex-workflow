// What the drivers of #53 and #54 keep in the store beside the kit's runs: which pilot and
// model it belongs to, a lock for one driver at a time, and one file for each call that was
// started. That file is written before the start, so a call is never paid for twice.

import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { digestText } from "../kit/digest.ts";
import { readRuns, type KeptRun, type RunRequest } from "../kit/index.ts";
import { Halt } from "./halt.ts";

/** One planned call; `key` names it for good. */
export interface CallSpec extends RunRequest {
  key: string;
}

export type CallState =
  | { state: "done"; run: KeptRun; output: string }
  /** Started and without an answer to use; `run` is null when none was kept. */
  | { state: "invalid"; run: KeptRun | null; reasons: string[] }
  | { state: "missing" };

const REPOSITORY = realpathSync(fileURLToPath(new URL("../../..", import.meta.url)));
const refuse = (reason: string): never => {
  throw new Halt("refused", reason);
};

const realOf = (path: string): string =>
  existsSync(path)
    ? realpathSync(path)
    : join(realOf(dirname(path)), relative(dirname(path), path));

const filesIn = (folder: string): string[] => (existsSync(folder) ? readdirSync(folder) : []);

/** Refuses a store inside the repository: kept runs are never committed. */
function checkPlace(store: string): void {
  if (store === "") refuse("no store");
  const away = relative(REPOSITORY, realOf(resolve(store)));
  if (away !== ".." && !away.startsWith(`..${sep}`) && !isAbsolute(away))
    refuse("the store is inside the repository");
}

/** The model the store belongs to; null for a store that no driver has used. */
export function storeModel(store: string, pilot: string): string | null {
  checkPlace(store);
  const file = join(store, "pilot.json");
  if (!existsSync(file)) {
    if (filesIn(join(store, "runs")).length > 0) refuse("the store has runs of no known pilot");
    return null;
  }
  let kept: { pilot?: unknown; model?: unknown } = {};
  try {
    kept = JSON.parse(readFileSync(file, "utf8")) as typeof kept;
  } catch {
    refuse("pilot.json cannot be read");
  }
  if (kept.pilot !== pilot) refuse(`the store is not of the pilot ${pilot}`);
  if (typeof kept.model !== "string") refuse("pilot.json names no model");
  if (filesIn(join(store, "runs")).length > filesIn(join(store, "calls")).length)
    refuse("the store has runs that no started call accounts for");
  return kept.model as string;
}

/** Takes the store for one driver; the result gives it back. A lock left behind stays. */
export function holdStore(store: string, pilot: string, model: string): () => void {
  checkPlace(store);
  mkdirSync(join(store, "calls"), { recursive: true });
  const lock = join(store, "driver.lock");
  try {
    writeFileSync(lock, `${process.pid}\n`, { flag: "wx" });
  } catch {
    refuse(`another driver holds the store; if none is running, a person removes ${lock}`);
  }
  const release = (): void => unlinkSync(lock);
  try {
    const kept = storeModel(store, pilot);
    if (kept === null)
      writeFileSync(join(store, "pilot.json"), JSON.stringify({ pilot, model }), { flag: "wx" });
    else if (kept !== model) refuse(`the store holds runs of ${kept}: one model for a pilot`);
  } catch (e) {
    release();
    throw e;
  }
  return release;
}

/** Notes that a call starts; `forget` is for a start that did not happen. */
export function markCall(store: string, key: string) {
  const file = join(store, "calls", key);
  writeFileSync(file, "", { flag: "wx" });
  return {
    kept: (runId: string): void => writeFileSync(file, runId),
    forget: (): void => unlinkSync(file),
  };
}

/** What the store knows of one call. A kept run of another text refuses. */
export function readCall(store: string, spec: CallSpec): CallState {
  const file = join(store, "calls", spec.key);
  if (!existsSync(file)) return { state: "missing" };
  const runId = readFileSync(file, "utf8");
  let run: KeptRun | undefined;
  if (runId !== "") {
    const runs = readRuns(store);
    if (!runs.ok) return refuse(runs.reason);
    run = runs.value.find((r) => r.manifest.runId === runId);
  }
  if (!run) {
    const reasons = ["the call was started and no run of it is known"];
    return { state: "invalid", run: null, reasons };
  }
  const { valid, reasons, digests } = run.manifest;
  if (!valid || run.output === null) return { state: "invalid", run, reasons };
  if (digests.prompt !== digestText(spec.prompt) || digests.input !== digestText(spec.input))
    refuse(`${spec.key} was run with another prompt or input`);
  return { state: "done", run, output: run.output };
}
