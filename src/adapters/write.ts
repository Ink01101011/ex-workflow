import { lstat, open, rename, stat, unlink } from "node:fs/promises";
import path from "node:path";
import { WorkflowError, failInput } from "../core/errors.ts";
import { folderIn, inPlace, stateFolder } from "./folder.ts";
import { writeUnderLock } from "./lock.ts";
import { tempSuffix } from "./owner.ts";
import { WORKFLOW_DIR } from "./paths.ts";

const moved = (dir: string): never =>
  failInput(
    `${dir} was replaced while a file was written there; nothing was put in place`,
    "find out what changes the folder, then run the command again",
  );

/** Create `tmp` in the folder `dir` and fill it, once it is sure that it lies there. */
async function fill(dir: string, tmp: string, file: string, content: string): Promise<void> {
  const mode = (await stat(file).catch(() => undefined))?.mode;
  const kept = mode === undefined ? undefined : mode & 0o777;
  // never wider than the file it replaces, not even while it is written; "wx" follows no link
  const handle = await open(tmp, "wx", kept ?? 0o666);
  try {
    const [mine, there] = [await handle.stat(), await lstat(tmp).catch(() => undefined)];
    if (mine.ino !== there?.ino || mine.dev !== there.dev || !(await inPlace(dir))) moved(dir);
    // the umask may have taken bits that the file has
    if (kept !== undefined && (await lstat(file)).isFile()) await handle.chmod(kept);
    await handle.writeFile(content, "utf8");
  } finally {
    await handle.close();
  }
}

/** Put `content` at `file`, a path below `.workflow/` of `root`, in one step. */
export async function writeAtomic(root: string, file: string, content: string): Promise<void> {
  let tmp: string | undefined;
  try {
    const sub = path.relative(path.join(root, WORKFLOW_DIR), path.dirname(file));
    const base = await stateFolder(root);
    const dir = sub === "" ? base : await folderIn(base, sub);
    const target = path.join(dir, path.basename(file));
    // not named after the target: that name may already be as long as a name can be
    const filled = (tmp = path.join(dir, `new${await tempSuffix()}`));
    await fill(dir, filled, target, content);
    await writeUnderLock(root, file, async () => {
      if (!(await inPlace(dir))) moved(dir);
      // a link at `target` is replaced, not followed
      await rename(filled, target);
    });
  } catch (e) {
    // best effort: remove the temp file if it was created; ignore failure
    if (tmp !== undefined) await unlink(tmp).catch(() => undefined);
    if (e instanceof WorkflowError) throw e;
    failInput(
      `cannot write ${file}: ${(e as Error).message}`,
      "check the directory exists and is writable",
    );
  }
}
