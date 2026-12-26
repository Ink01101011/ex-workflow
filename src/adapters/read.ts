import { constants } from "node:fs";
import { open, realpath } from "node:fs/promises";
import path from "node:path";
import { WorkflowError, failInput } from "../core/errors.ts";

/** The error of `readRegular` for a folder, a pipe, a socket or a device. */
export class NotAFile extends Error {
  constructor() {
    super("not a regular file");
  }
}

/** The text of a regular file. A pipe or a device is refused at once instead of waited for. */
export async function readRegular(file: string): Promise<string> {
  // without O_NONBLOCK the open of a pipe waits for a writer; Windows has no such flag
  const handle = await open(file, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
  try {
    if (!(await handle.stat()).isFile()) throw new NotAFile();
    return await handle.readFile("utf8");
  } finally {
    await handle.close();
  }
}

/** Whether a link at or below `root` stands between `root` and `file`. A path outside `root` is as it was named. */
export async function throughLink(root: string, file: string): Promise<boolean> {
  const rel = path.relative(root, file);
  if (rel.split(path.sep)[0] === ".." || path.isAbsolute(rel)) return false;
  // a file system may know one file by several spellings of its name; those are no links
  const same = (p: string) => p.normalize("NFC").toLowerCase();
  try {
    return same(path.join(await realpath(root), rel)) !== same(await realpath(file));
  } catch (e) {
    return (e as NodeJS.ErrnoException).code !== "ENOENT";
  }
}

/**
 * The error to show for `e`, a refusal after the content of `files` was judged. When a link led to
 * one of them, the content may be of any file of this computer, so the error keeps only its code.
 */
export async function shownError(root: string, files: string[], e: unknown): Promise<unknown> {
  if (e instanceof WorkflowError)
    for (const file of files)
      if (await throughLink(root, file))
        return new WorkflowError(
          e.code,
          `refused after reading ${file}; the reason is not shown, because the path goes through a link`,
          "name the file itself to see the reason, or put the file in place of the link",
        );
  return e;
}

/** `JSON.parse` whose error names the place of the fault and never quotes the text. */
export function parseJson(text: string, what: string, fix: string): unknown {
  try {
    return JSON.parse(text);
  } catch (e) {
    if (e instanceof RangeError) throw e;
    const at = / at position \d+( \(line \d+ column \d+\))?/.exec((e as Error).message)?.[0] ?? "";
    return failInput(`${what} is not valid JSON${at}`, fix);
  }
}
