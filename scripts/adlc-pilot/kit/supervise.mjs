// The parent of one run, and leader of its process group: node supervise.mjs <program> <args...>.
// File descriptor 3 is a pipe to the starter. It closes when the starter ends, however it ends,
// also by SIGKILL. The status of the program goes back on it: "ok", or why it failed.
import { spawn } from "node:child_process";
import { writeSync } from "node:fs";
import { Socket } from "node:net";

let child;
const endGroup = () => {
  try {
    process.kill(-process.pid, "SIGKILL");
  } catch {
    child?.kill("SIGKILL"); // no process group (Windows)
  }
  process.exit(1);
};
const report = (status) => {
  try {
    writeSync(3, status);
  } finally {
    endGroup();
  }
};

const starter = new Socket({ fd: 3 });
starter.on("end", endGroup).on("error", endGroup).resume();

const [program, ...args] = process.argv.slice(2);
try {
  child = spawn(program, args, { stdio: "inherit" });
  child.on("error", (e) => report(`could not start: ${e.message}`));
  child.on("exit", (code, signal) =>
    report(code === 0 ? "ok" : signal ? `killed by ${signal}` : `exit code ${code}`),
  );
} catch (e) {
  report(`could not start: ${e.message}`);
}
