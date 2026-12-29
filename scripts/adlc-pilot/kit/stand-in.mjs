// The stand-in of the tests: it answers like `claude -p --output-format stream-json`.
// Usage: node stand-in.mjs <mode> <mark>. It runs no model. The mark names the test run that
// owns the process; process ids go to the file PILOT_PID_FILE, when it is set.
import { spawn } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";

const mode = process.argv[2] ?? "ok";
const mark = process.argv[3] ?? "";
const record = (pid) => {
  if (process.env.PILOT_PID_FILE) appendFileSync(process.env.PILOT_PID_FILE, `${pid}\n`);
};
record(process.pid);
const stdin = readFileSync(0, "utf8");
const emit = (event) => process.stdout.write(`${JSON.stringify(event)}\n`);

const init = {
  type: "system",
  subtype: "init",
  model: mode === "other-model" ? "stand-in-2" : "stand-in-1",
  tools: mode === "has-tools" ? ["Read"] : [],
  mcp_servers: mode === "has-mcp" ? [{ name: "x", status: "connected" }] : [],
  claude_code_version: "0.0.0",
};
const usage = {
  input_tokens: 10,
  output_tokens: 20,
  cache_creation_input_tokens: 30,
  cache_read_input_tokens: 0,
};
const result = {
  type: "result",
  subtype: mode === "error-result" ? "error_during_execution" : "success",
  is_error: mode === "error-result",
  result: mode === "no-text" ? undefined : `answer to: ${stdin}`,
  usage,
};
if (mode === "env") result.result = process.env.PILOT_MARK;
if (mode === "no-usage") delete result.usage;
if (mode === "zero-usage") for (const key of Object.keys(usage)) usage[key] = 0;
if (mode === "bad-usage") usage.output_tokens = -1;
if (mode === "model-usage")
  result.modelUsage = Object.fromEntries(
    ["a", "b"].map((name) => [
      name,
      { inputTokens: 1, outputTokens: 2, cacheCreationInputTokens: 3, cacheReadInputTokens: 4 },
    ]),
  );

if (mode !== "no-init") emit(init);
if (mode === "tool-call")
  emit({ type: "assistant", message: { content: [{ type: "tool_use", name: "Read" }] } });
if (mode === "odd-assistant") {
  emit({ type: "assistant" });
  emit({ type: "assistant", message: { content: "text" } });
}
if (mode === "broken-json") process.stdout.write('{"type":"assist\n');
if (mode === "crash") {
  process.stderr.write("boom\n");
  process.exit(3);
}
if (mode === "hang") setInterval(() => {}, 1000);
else if (mode === "flood") {
  const chunk = "x".repeat(1024 * 1024);
  for (let i = 0; i < 10; i++) process.stdout.write(chunk);
  setInterval(() => {}, 1000);
} else {
  if (mode === "leaves-child") {
    const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)", mark], {
      stdio: "inherit",
    });
    child.unref();
    record(child.pid);
  }
  if (mode !== "no-result") emit(result);
  if (mode === "kills-supervisor") process.kill(process.ppid, "SIGKILL");
  if (mode === "two-results") emit(result);
}
