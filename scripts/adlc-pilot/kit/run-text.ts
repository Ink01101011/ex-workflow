import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assertId } from "../../../src/core/errors.ts";
import { checkBudget } from "./budget.ts";
import { digestText } from "./digest.ts";
import { judgeRun } from "./judge-run.ts";
import { readMeter } from "./meter.ts";
import { readStream } from "./read-stream.ts";
import { spawnCommand } from "./spawn-command.ts";
import { openRun, readRuns, writeRunFile } from "./store.ts";
import type { Checked, KeptRun, Manifest, PilotConfig, RunRequest } from "./types.ts";

function refusal(config: PilotConfig, request: RunRequest): string | null {
  for (const key of ["variant", "scenario"] as const)
    try {
      assertId(request[key], key);
    } catch {
      return `${key} is not an id`;
    }
  if (typeof request.prompt !== "string" || request.prompt.trim() === "") return "empty prompt";
  if (typeof request.input !== "string") return "input is not a string";
  if (typeof config.model !== "string" || config.model === "") return "no model";
  if (typeof config.store !== "string" || config.store === "") return "no store";
  if (!(Number.isFinite(config.timeoutMs) && config.timeoutMs > 0))
    return "timeoutMs is not a positive number";
  return null;
}

/**
 * Starts one run and keeps it, valid or not. Nothing is retried. Runs of one store go one
 * after another: a run that is still open has no cost yet, which refuses the next start.
 */
export async function runText(config: PilotConfig, request: RunRequest): Promise<Checked<KeptRun>> {
  const why = refusal(config, request);
  if (why) return { ok: false, reason: why };
  try {
    const before: Checked<KeptRun[]> = existsSync(join(config.store, "runs"))
      ? readRuns(config.store)
      : { ok: true, value: [] };
    if (!before.ok) return before;
    const budget = checkBudget(config, before.value);
    if (!budget.ok) return budget;
    return { ok: true, value: await keepRun(config, request) };
  } catch (e) {
    // a run folder without a manifest may be left: its cost is unknown, which stops the next start
    return { ok: false, reason: `the run could not be kept: ${(e as Error).message}` };
  }
}

async function keepRun(config: PilotConfig, request: RunRequest): Promise<KeptRun> {
  const { prompt, input, variant, scenario } = request;
  const clock = config.clock ?? Date.now;
  const { runId, dir } = openRun(config.store);
  writeRunFile(dir, "prompt.txt", prompt);
  writeRunFile(dir, "input.txt", input);

  const cwd = mkdtempSync(join(tmpdir(), "pilot-run-"));
  const started = clock();
  const sent = input === "" ? prompt : `${prompt}\n\n${input}`;
  const done = await spawnCommand(config.command, sent, cwd, config.timeoutMs).finally(() =>
    rmSync(cwd, { recursive: true, force: true }),
  );
  const durationMs = clock() - started;

  const stream = readStream(done.stdout);
  const judged = judgeRun(stream, done.failure, config.model);
  writeRunFile(dir, "stream.jsonl", done.stdout);
  writeRunFile(dir, "stderr.txt", done.stderr);
  if (judged.output !== null) writeRunFile(dir, "output.txt", judged.output);

  const model = {
    requested: config.model,
    reported: judged.reportedModel,
    clientVersion: judged.clientVersion,
  };
  const manifest: Manifest = {
    kit: 1,
    runId,
    variant,
    scenario,
    command: { program: config.command.program, args: config.command.args },
    model,
    digests: {
      prompt: digestText(prompt),
      input: digestText(input),
      model: digestText(JSON.stringify(model)),
      output: judged.output === null ? null : digestText(judged.output),
      stream: digestText(done.stdout),
    },
    startedAt: new Date(started).toISOString(),
    durationMs,
    meter: readMeter(stream.results.at(-1) ?? null),
    valid: judged.reasons.length === 0,
    reasons: judged.reasons,
  };
  writeRunFile(dir, "manifest.json", `${JSON.stringify(manifest, null, 2)}\n`);
  return { manifest, output: judged.output };
}
