import { lstat, mkdir, realpath } from "node:fs/promises";
import path from "node:path";
import { failInput } from "../core/errors.ts";
import { WORKFLOW_DIR } from "./paths.ts";

/**
 * The real path of `.workflow/`, made when it is not there. Every write, rename and delete works
 * below this path. This is the one place that decides whether `.workflow` itself may be a link: it
 * may, as long as it leads to a folder inside the project.
 */
export async function stateFolder(root: string): Promise<string> {
  const named = path.join(path.resolve(root), WORKFLOW_DIR);
  await mkdir(named, { recursive: true });
  const real = await realpath(named);
  const within = path.relative(await realpath(root), real);
  if (within === "" || within.split(path.sep)[0] === ".." || path.isAbsolute(within))
    failInput(
      `${named} is a link to ${real}, which is not a folder inside the project; nothing is written there`,
      `delete the link if you did not make it. To keep the state there on purpose, name that folder ${WORKFLOW_DIR} and use the folder that holds it as the project root (run exwf from it, or pass it as root)`,
    );
  return real;
}

/** The real path of the folder `name` directly below the state folder `base`; a link is refused. */
export async function folderIn(base: string, name: string): Promise<string> {
  const dir = path.join(base, name);
  // not recursive: that would accept a link to a folder
  await mkdir(dir).catch((e: NodeJS.ErrnoException) => {
    if (e.code !== "EEXIST") throw e;
  });
  const real = (await lstat(dir)).isDirectory() ? await realpath(dir) : undefined;
  if (real === undefined || path.dirname(real) !== base)
    failInput(
      `${dir} is not a folder of its own (a link, or a file); nothing is written there`,
      `delete it; the next command makes the folder`,
    );
  return real;
}

/** Whether `dir`, a real path, still leads to itself: no part of it was replaced by a link. */
export async function inPlace(dir: string): Promise<boolean> {
  return (await realpath(dir).catch(() => undefined)) === dir;
}
