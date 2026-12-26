import { createHash, randomBytes } from "node:crypto";
import { readFile, readlink } from "node:fs/promises";
import { hostname } from "node:os";

/** How old a temp file of a release that did not name its host must be before it counts as left behind. */
const UNNAMED_MS = 3_600_000;

/**
 * Sixteen hex digits for the set of processes in which a process id means one process: this
 * computer, and on Linux this start of it and this pid namespace, since two containers may share a
 * folder and a host name.
 */
const here: Promise<string> = (async () => {
  const parts = [hostname()];
  if (process.platform === "linux")
    parts.push(
      // unreadable: a random part, so that no other process is ever judged by its id
      await readFile("/proc/sys/kernel/random/boot_id", "utf8").catch(() => randomHex(8)),
      await readlink("/proc/self/ns/pid").catch(() => randomHex(8)),
    );
  return createHash("sha256").update(parts.join("\n")).digest("hex").slice(0, 16);
})();

function randomHex(bytes: number): string {
  return randomBytes(bytes).toString("hex");
}

/** True only when no process has this id; one of another user counts as alive. */
function gone(pid: string): boolean {
  try {
    process.kill(Number(pid), 0);
    return false;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "ESRCH";
  }
}

/** What this process writes into a lock or a claim; no two are the same. */
export async function newMark(): Promise<string> {
  return `${process.pid} ${new Date().toISOString()} ${randomHex(8)} ${await here}\n`;
}

/** Whether the process that wrote `mark` ran here and has ended. Anything else is false. */
export async function ownerDied(mark: string): Promise<boolean> {
  const m = /^(\d+) \S+ \S+ ([0-9a-f]{16})\n$/.exec(mark);
  return m !== null && m[2] === (await here) && gone(m[1]!);
}

/** What follows the name of a file while it is being written. */
export async function tempSuffix(): Promise<string> {
  return `.tmp-${process.pid}-${await here}-${randomHex(4)}`;
}

/** Whether `name` is a temp file whose process ran here and has ended. */
export async function tempLeftBehind(
  name: string,
  modified: () => Promise<number>,
): Promise<boolean> {
  const m = /\.tmp-(\d+)-(?:([0-9a-f]{16})-)?[0-9a-f]{8}$/.exec(name);
  if (!m || !gone(m[1]!)) return false;
  return m[2] === undefined ? Date.now() - (await modified()) > UNNAMED_MS : m[2] === (await here);
}
