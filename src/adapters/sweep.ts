import { readdir, stat, unlink } from "node:fs/promises";
import path from "node:path";
import { claiming, contentOf } from "./claim.ts";
import { ownerDied, tempLeftBehind } from "./owner.ts";

/**
 * Remove what killed processes left in the state folder `base`: their temp files, and their claims
 * on locks that are gone. Best effort; the holder of `lock` calls it.
 */
export async function sweep(base: string, lock: string): Promise<void> {
  const claims = `${path.basename(lock)}.`;
  const visit = async (dir: string, below: boolean): Promise<void> => {
    for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
      const file = path.join(dir, entry.name);
      // a link is no directory here, so the sweep never leaves the state folder
      if (entry.isDirectory() && below && /^(briefs|handoffs)$/.test(entry.name))
        await visit(file, false);
      if (!entry.isFile()) continue;
      if (await tempLeftBehind(entry.name, async () => (await stat(file)).mtimeMs))
        await unlink(file);
      else if (below && entry.name.startsWith(claims)) {
        const mark = await contentOf(file);
        if (mark !== undefined && (await ownerDied(mark)))
          await claiming(lock, file, mark, () => unlink(file));
      }
    }
  };
  await visit(base, true).catch(() => undefined);
}
