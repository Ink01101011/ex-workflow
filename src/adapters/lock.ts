import { AsyncLocalStorage } from "node:async_hooks";
import { realpath, stat, unlink } from "node:fs/promises";
import path from "node:path";
import { WorkflowError, failInput } from "../core/errors.ts";
import { claiming, contentOf, createWhole } from "./claim.ts";
import { stateFolder } from "./folder.ts";
import { newMark, ownerDied } from "./owner.ts";
import { WORKFLOW_DIR } from "./paths.ts";
import { sweep } from "./sweep.ts";

export interface LockOptions {
  retries?: number;
  intervalMs?: number;
  staleMs?: number;
}

interface Held {
  lock: string;
  /** The real path of the lock's directory, so another spelling of the same root finds the lock. */
  dir: string;
  /** What this holder wrote into the lock file; no other holder ever writes the same. */
  mark: string;
  /** `withStateLock` has returned, or is about to: its lock is given back. */
  ended: boolean;
  /** The writes under this lock, one after another. */
  writes: Promise<unknown>;
}

/** The locks held by the `withStateLock` calls around the running code, the innermost first. */
const holding = new AsyncLocalStorage<readonly Held[]>();

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function acquire(lock: string, mark: string, opts: LockOptions): Promise<void> {
  const { retries = 40, intervalMs = 50, staleMs = 60_000 } = opts;
  // What the lock contains, when it is stale. The content is read before the age: a lock put there in
  // between is young, so a claim is never made on a lock whose holder still needs it.
  const staleMark = async () => {
    const found = await contentOf(lock);
    if (found === undefined) return undefined;
    const at = await stat(lock).catch(() => undefined);
    if (at === undefined) return undefined;
    return Date.now() - at.mtimeMs > staleMs || (await ownerDied(found)) ? found : undefined;
  };
  for (let attempt = 0; ; attempt++) {
    if (await createWhole(lock, mark)) return;
    const stale = await staleMark();
    if (stale !== undefined) {
      // bounded like the wait below: a stale lock that cannot be removed must not loop forever
      if (attempt > retries)
        failInput(
          `cannot remove the stale lock ${lock}`,
          `delete ${lock} by hand (check its permissions) once no exwf process is running`,
        );
      // asked again under the claim: the empty lock of an older release is like any other empty one
      const removed = await claiming(lock, lock, stale, async () => {
        if ((await staleMark()) === stale) await unlink(lock);
      }).catch(() => false);
      if (!removed) await sleep(intervalMs);
      continue;
    }
    if (attempt >= retries)
      failInput(
        "another exwf command holds .workflow/state.lock",
        "retry, or delete the file if no exwf process is running",
      );
    await sleep(intervalMs);
  }
}

/**
 * Run `fn` while holding `.workflow/state.lock`, so concurrent exwf commands cannot lose each other's
 * updates. A lock whose process has ended on this computer is taken over at once, and any lock older
 * than `staleMs` may be: from then on `saveState`, `saveBrief` and `saveHandoff` called inside `fn`
 * refuse to write, and the end of this call leaves the other process's lock alone.
 */
export async function withStateLock<T>(
  root: string,
  fn: () => Promise<T>,
  opts: LockOptions = {},
): Promise<T> {
  let lock = path.join(path.resolve(root), WORKFLOW_DIR, "state.lock");
  const mark = await newMark();
  let dir: string;
  try {
    dir = await stateFolder(root);
    lock = path.join(dir, "state.lock");
    await acquire(lock, mark, opts);
  } catch (e) {
    if (e instanceof WorkflowError) throw e;
    return failInput(
      `cannot create ${lock}: ${(e as Error).message}`,
      `check that ${path.dirname(lock)} is a writable directory`,
    );
  }
  const held: Held = { lock, dir, mark, ended: false, writes: Promise.resolve() };
  try {
    await sweep(dir, lock);
    return await holding.run([held, ...(holding.getStore() ?? [])], fn);
  } finally {
    held.ended = true;
    await held.writes;
    await claiming(lock, lock, mark, () => unlink(lock)).catch(() => undefined);
  }
}

async function heldFor(root: string): Promise<Held | undefined> {
  const all = holding.getStore();
  if (!all) return undefined;
  const dir = await realpath(path.join(root, WORKFLOW_DIR));
  return all.find((h) => h.dir === dir);
}

/**
 * Run `write`, the step that puts a finished file in place. Inside `withStateLock` it runs only
 * while the lock is still this call's own, and nobody can take the lock during it; when the lock was
 * lost it fails and nothing is written. Outside `withStateLock` it just runs.
 */
export async function writeUnderLock(
  root: string,
  file: string,
  write: () => Promise<void>,
): Promise<void> {
  const held = await heldFor(root);
  if (!held) return write();
  const late = held.ended;
  const run = held.writes.then(() => claiming(held.lock, held.lock, held.mark, write));
  held.writes = run.catch(() => undefined);
  if (await run) return;
  if (late)
    failInput(
      `${file} was not written: the withStateLock call it belongs to had already ended`,
      "await the write inside the function passed to withStateLock",
    );
  failInput(
    `${file} was not written: this process no longer holds ${held.lock}`,
    "run the command again, so that it starts from the current state; another process took the lock over (it was older than staleMs) or the file was deleted",
  );
}
