import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Call } from "./types.ts";

export type Outcome = { ok: true; value: unknown } | { ok: false };

/**
 * Runs each call in a process of its own, on a fresh copy of the files, with no environment and
 * with Node's permission model: it reads that copy, writes nothing and starts nothing. That model
 * does not stop network use, so outputs of real runs are scored inside the host's jail.
 */
export function runCalls(files: Record<string, string>, calls: readonly Call[]): Outcome[] {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "ownership-")));
  try {
    for (const [path, content] of Object.entries(files)) {
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      writeFileSync(join(dir, path), content);
    }
    copyFileSync(fileURLToPath(new URL("child.mjs", import.meta.url)), join(dir, "child.mjs"));
    return calls.map(({ module, fn, args }) => {
      const child = spawnSync(
        process.execPath,
        [
          "--permission",
          `--allow-fs-read=${dir}`,
          "child.mjs",
          JSON.stringify({ module, fn, args }),
        ],
        { cwd: dir, env: {}, encoding: "utf8", timeout: 10_000, killSignal: "SIGKILL" },
      );
      const line = child.stdout?.trimEnd().split("\n").at(-1) ?? "";
      if (child.status !== 0 || !line.startsWith("RESULT ")) return { ok: false };
      try {
        const { value } = JSON.parse(line.slice(7)) as { value?: unknown };
        return { ok: true, value };
      } catch {
        return { ok: false };
      }
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
