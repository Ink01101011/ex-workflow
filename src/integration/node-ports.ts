// The Node ports of the integrated runtime (C3-spec section 1, "Default store"). The store uses the
// lock and the atomic write of src/adapters as they are.
import { createHash, randomUUID } from "node:crypto";
import { open } from "node:fs/promises";
import path from "node:path";
import { loadState, saveState, statePath, withStateLock } from "../adapters/file.ts";
import { parseJson, readRegular, shownError } from "../adapters/read.ts";
import { writeAtomic } from "../adapters/write.ts";
import { failInput } from "../core/errors.ts";
import type { WorkflowState } from "../core/types.ts";
import { withoutLegacyMirrors } from "../interface/ext.ts";
import { assertValid, driveStateSchema } from "../schema/index.ts";
import type { ClockPort, DigestPort, IdPort, StateStorePort } from "./ports.ts";

/** The longest delay a Node timer keeps; a longer one would fire at once. */
const MAX_DELAY = 2_147_483_647;

const digestOf = (text: string) =>
  `sha256:${createHash("sha256").update(text, "utf8").digest("hex")}`;

/** The compare-and-swap value of a state: every writer and every field moves it (D7). */
export function revisionOf(state: WorkflowState<string>): string {
  return digestOf(JSON.stringify(withoutLegacyMirrors(state)));
}

async function loadDrive(root: string): Promise<WorkflowState<string>> {
  const file = statePath(root);
  const fix = "put the drive state file back, or restore it from git";
  const raw = await readRegular(file).catch((e: Error) =>
    failInput(`cannot read ${file}: ${e.message}`, fix),
  );
  try {
    const state = parseJson(raw, file, fix) as WorkflowState<string>;
    assertValid(driveStateSchema, state, file);
    for (const [key, item] of Object.entries(state.items))
      if (item.id !== key)
        failInput(`${file}: an item is stored under a key that is not its id`, fix);
    return state;
  } catch (e) {
    throw await shownError(root, [file], e);
  }
}

async function saveDrive(root: string, state: WorkflowState<string>): Promise<void> {
  const file = statePath(root);
  const json = JSON.stringify(withoutLegacyMirrors(state), null, 2) + "\n";
  assertValid(driveStateSchema, JSON.parse(json), file);
  await writeAtomic(root, file, json);
}

async function sync(target: string, flags: string): Promise<void> {
  const handle = await open(target, flags);
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

/** Without this a power loss could undo an intent whose run had already started. */
async function makeDurable(file: string): Promise<void> {
  // Windows flushes only a handle that may write, and opens no folder
  const windows = process.platform === "win32";
  await sync(file, windows ? "r+" : "r");
  if (!windows) await sync(path.dirname(file), "r");
}

export function fileStore(root: string, options: { methodology?: "drive" } = {}): StateStorePort {
  const drive = options.methodology === "drive";
  const read = async () => (drive ? await loadDrive(root) : await loadState(root)) as WorkflowState;
  const load = async () => {
    const state = await read();
    return { state, revision: revisionOf(state) };
  };
  return {
    load,
    save: (state, expected) =>
      withStateLock(root, async () => {
        if ((await load()).revision !== expected) return { kind: "conflict" };
        await (drive ? saveDrive(root, state) : saveState(root, state as WorkflowState));
        // from here on the state is written: a failure is thrown, never answered as a conflict
        await makeDurable(statePath(root));
        return { kind: "saved", revision: (await load()).revision };
      }),
  };
}

export function nodeClock(): ClockPort {
  return {
    now: () => new Date().toISOString(),
    // an abort ends the wait early and is no error: the caller reads `signal.aborted`
    wait: (ms, signal) =>
      new Promise((resolve) => {
        if (signal?.aborted) return resolve();
        const done = () => {
          clearTimeout(timer);
          signal?.removeEventListener("abort", done);
          resolve();
        };
        const timer = setTimeout(done, ms > 0 ? Math.min(ms, MAX_DELAY) : 0);
        signal?.addEventListener("abort", done);
      }),
  };
}

/** Random, so that no two processes and no restored state can count the same id again (D13). */
export function nodeIds(): IdPort {
  return { next: (kind) => `${kind}-${randomUUID()}` };
}

export function nodeDigest(): DigestPort {
  return { sha256: digestOf };
}
