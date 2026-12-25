import { AsyncLocalStorage } from "node:async_hooks";
import { createHash, randomBytes } from "node:crypto";
import { mkdir, open, readFile, realpath, stat, unlink } from "node:fs/promises";
import path from "node:path";
import { WorkflowError, fail } from "../core/errors.ts";
import { WORKFLOW_DIR } from "./paths.ts";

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

const contentOf = (file: string) => readFile(file, "utf8").catch(() => undefined);

/**
 * Run `fn` while nobody else can remove the lock file that contains `mark`. Every removal of a lock,
 * by its holder or by a process that finds it stale, and every write under it goes through here, so
 * each of them acts on the very lock it looked at. The claim is a second file named after the
 * content of the lock. Answers false, without running `fn`, when the lock is gone, has other
 * content, or is claimed by someone else.
 */
async function claiming(lock: string, mark: string, fn: () => Promise<void>): Promise<boolean> {
  const claim = `${lock}.${createHash("sha256").update(mark).digest("hex").slice(0, 16)}`;
  try {
    await (await open(claim, "wx")).close();
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw e;
  }
  try {
    // read after the claim: before it the lock could still be replaced
    if ((await contentOf(lock)) !== mark) return false;
    await fn();
    return true;
  } finally {
    await unlink(claim).catch(() => undefined);
  }
}

/** Remove the lock if it is still stale once it is claimed; false when it could not be removed. */
async function removeStale(lock: string, isStale: () => Promise<boolean>): Promise<boolean> {
  const mark = await contentOf(lock);
  if (mark === undefined) return false;
  return claiming(lock, mark, async () => {
    if (await isStale()) await unlink(lock);
  }).catch(() => false);
}

async function acquire(lock: string, mark: string, opts: LockOptions): Promise<void> {
  const { retries = 40, intervalMs = 50, staleMs = 60_000 } = opts;
  const isStale = async () => {
    const at = await stat(lock).catch(() => undefined);
    return at !== undefined && Date.now() - at.mtimeMs > staleMs;
  };
  for (let attempt = 0; ; attempt++) {
    try {
      const fh = await open(lock, "wx");
      try {
        await fh.writeFile(mark);
      } finally {
        await fh.close();
      }
      return;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    }
    if (await isStale()) {
      // bounded like the wait below: a stale lock that cannot be removed must not loop forever
      if (attempt > retries)
        fail(
          "invalid-input",
          `cannot remove the stale lock ${lock}`,
          `delete ${lock} by hand (check its permissions) once no exwf process is running`,
        );
      if (!(await removeStale(lock, isStale))) await sleep(intervalMs);
      continue;
    }
    if (attempt >= retries)
      fail(
        "invalid-input",
        "another exwf command holds .workflow/state.lock",
        "retry, or delete the file if no exwf process is running",
      );
    await sleep(intervalMs);
  }
}

/**
 * Run `fn` while holding `.workflow/state.lock`, so concurrent exwf commands cannot lose each other's
 * updates. A lock older than `staleMs` may be taken over by another process; from then on
 * `saveState`, `saveBrief` and `saveHandoff` called inside `fn` refuse to write, and the end of this
 * call leaves the other process's lock alone.
 */
export async function withStateLock<T>(
  root: string,
  fn: () => Promise<T>,
  opts: LockOptions = {},
): Promise<T> {
  const lock = path.join(path.resolve(root), WORKFLOW_DIR, "state.lock");
  const mark = `${process.pid} ${new Date().toISOString()} ${randomBytes(8).toString("hex")}\n`;
  let dir: string;
  try {
    await mkdir(path.dirname(lock), { recursive: true });
    dir = await realpath(path.dirname(lock));
    await acquire(lock, mark, opts);
  } catch (e) {
    if (e instanceof WorkflowError) throw e;
    return fail(
      "invalid-input",
      `cannot create ${lock}: ${(e as Error).message}`,
      `check that ${path.dirname(lock)} is a writable directory`,
    );
  }
  const held: Held = { lock, dir, mark, ended: false, writes: Promise.resolve() };
  try {
    return await holding.run([held, ...(holding.getStore() ?? [])], fn);
  } finally {
    held.ended = true;
    await held.writes;
    await claiming(lock, mark, () => unlink(lock)).catch(() => undefined);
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
  const run = held.writes.then(() => claiming(held.lock, held.mark, write));
  held.writes = run.catch(() => undefined);
  if (await run) return;
  if (late)
    fail(
      "invalid-input",
      `${file} was not written: the withStateLock call it belongs to had already ended`,
      "await the write inside the function passed to withStateLock",
    );
  fail(
    "invalid-input",
    `${file} was not written: this process no longer holds ${held.lock}`,
    "run the command again, so that it starts from the current state; another process took the lock over (it was older than staleMs) or the file was deleted",
  );
}
