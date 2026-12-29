import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import type { Readable, Writable } from "node:stream";
import type { Command } from "./types.ts";

export interface ProcessResult {
  stdout: string;
  stderr: string;
  /** `null` when the program ended with exit code 0 in time. */
  failure: string | null;
}

const MAX_BYTES = 8 * 1024 * 1024;
/** Time for the pipes to drain once the run has ended. */
const DRAIN_MS = 500;
const SUPERVISOR = fileURLToPath(new URL("./supervise.mjs", import.meta.url));

/**
 * Runs the command once, under `supervise.mjs`: the run ends when this process ends, however
 * it ends. Never rejects; on a limit the whole process group is killed.
 */
export function spawnCommand(
  command: Command,
  stdin: string,
  cwd: string,
  timeoutMs: number,
): Promise<ProcessResult> {
  return new Promise((resolve) => {
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    let bytes = 0;
    let status = "";
    let failure: string | null = null;
    let drain: NodeJS.Timeout | undefined;
    const child = spawn(process.execPath, [SUPERVISOR, command.program, ...command.args], {
      cwd,
      env: { ...process.env, ...command.env },
      detached: true,
      stdio: ["pipe", "pipe", "pipe", "pipe"],
    });
    const [input, stdout, stderr, line] = child.stdio as unknown as [
      Writable,
      Readable,
      Readable,
      Readable,
    ];
    const killGroup = (): void => {
      try {
        if (child.pid !== undefined) process.kill(-child.pid, "SIGKILL");
      } catch {
        child.kill("SIGKILL"); // no process group (Windows) or already gone
      }
    };
    const stop = (why: string): void => {
      failure ??= why;
      killGroup();
    };
    const timer = setTimeout(() => stop(`timed out after ${timeoutMs} ms`), timeoutMs);
    const collect = (into: Buffer[]) => (chunk: Buffer) => {
      bytes += chunk.length;
      if (bytes > MAX_BYTES) stop(`more than ${MAX_BYTES} bytes of output`);
      else into.push(chunk);
    };
    stdout.on("data", collect(out));
    stderr.on("data", collect(err));
    line.on("data", (chunk: Buffer) => (status += chunk.toString("utf8")));
    line.on("error", () => {}); // no status is a failure, see below
    input.on("error", () => {}); // a program that ends without reading is judged by its status
    input.end(stdin);
    child.on("error", (e) => {
      failure ??= `could not start: ${e.message}`;
    });
    child.on("exit", () => {
      drain = setTimeout(() => {
        stdout.destroy(); // a process that left the group still holds the pipes
        stderr.destroy();
        line.destroy();
      }, DRAIN_MS);
    });
    child.on("close", () => {
      clearTimeout(timer);
      clearTimeout(drain);
      if (status !== "ok") failure ??= status || "the run ended without a status";
      resolve({
        stdout: Buffer.concat(out).toString("utf8"),
        stderr: Buffer.concat(err).toString("utf8"),
        failure,
      });
    });
  });
}
