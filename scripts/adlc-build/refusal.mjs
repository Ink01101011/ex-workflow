// Shared by the build scripts: a refusal with a code, and one way to start a program.
import { spawnSync } from "node:child_process";

/** Input or a result that must stop the build. `code` is stable; the message is for a person. */
export class Refusal extends Error {
  constructor(code, message) {
    super(message);
    this.name = "Refusal";
    this.code = code;
  }
}

/** Runs a program to its end and gives its output; anything but exit 0 is a refusal. */
export function call(command, args, options = {}) {
  const r = spawnSync(command, args, { encoding: "utf8", maxBuffer: 1 << 28, ...options });
  const said = `${r.stdout ?? ""}${r.stderr ?? ""}`.trim().slice(-2000);
  if (r.error || r.status !== 0)
    throw new Refusal(
      "command-failed",
      `${[command, ...args.slice(0, 3)].join(" ").slice(0, 200)}: ${r.error?.message ?? r.status ?? r.signal}\n${said}`,
    );
  return r.stdout;
}
