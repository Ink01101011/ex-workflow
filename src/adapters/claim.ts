import { createHash } from "node:crypto";
import { link, open, unlink } from "node:fs/promises";
import { newMark, ownerDied, tempSuffix } from "./owner.ts";
import { readRegular } from "./read.ts";

export const contentOf = (file: string) => readRegular(file).catch(() => undefined);

/** Create `file`; when it exists, or a link stands there, that is an error. */
async function create(file: string, content: string): Promise<void> {
  const handle = await open(file, "wx");
  try {
    await handle.writeFile(content);
  } finally {
    await handle.close();
  }
}

/** Create `file` with its whole content, or answer false when it exists; it is never seen half written. */
export async function createWhole(file: string, content: string): Promise<boolean> {
  const tmp = file + (await tempSuffix());
  const exists = (e: NodeJS.ErrnoException) => {
    if (e.code === "EEXIST") return false;
    throw e;
  };
  await create(tmp, content);
  try {
    return await link(tmp, file).then(
      () => true,
      (e: NodeJS.ErrnoException) =>
        e.code === "EEXIST"
          ? false
          : // a file system without hard links: the file is empty for a moment
            create(file, content).then(() => true, exists),
    );
  } finally {
    await unlink(tmp).catch(() => undefined);
  }
}

/**
 * Run `fn` while nobody else can remove `file`, the lock or a claim, that contains `mark`. Every
 * removal of a lock, by its holder or by a process that finds it stale, and every write under it
 * goes through here, so each of them acts on the very lock it looked at. The claim is another file,
 * named after `mark`. Answers false, without running `fn`, when `file` is gone, has other content,
 * or is claimed by someone else.
 *
 * A claim whose process died is removed in the same way: by the one process that claims that claim.
 * Its content is as unique as that of a lock, so a claim made after it is never removed for it.
 */
export async function claiming(
  lock: string,
  file: string,
  mark: string,
  fn: () => Promise<void>,
): Promise<boolean> {
  const claim = `${lock}.${createHash("sha256").update(mark).digest("hex").slice(0, 16)}`;
  while (!(await createWhole(claim, await newMark()))) {
    const other = await contentOf(claim);
    if (other === undefined || !(await ownerDied(other))) return false;
    if (!(await claiming(lock, claim, other, () => unlink(claim)))) return false;
  }
  try {
    // read after the claim: before it the file could still be replaced
    if ((await contentOf(file)) !== mark) return false;
    await fn();
    return true;
  } finally {
    await unlink(claim).catch(() => undefined);
  }
}
