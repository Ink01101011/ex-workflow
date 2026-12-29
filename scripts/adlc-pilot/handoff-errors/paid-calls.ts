// The one place of both drivers that starts a paid call: kept calls are read back, and a new
// one starts only after the stops, the budget and `maxCalls` allow it.

import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { checkBudget, readRuns, runText, totalTokens } from "../kit/index.ts";
import type { Command, KeptRun, PilotConfig } from "../kit/index.ts";
import { Halt } from "./halt.ts";
import { holdStore, markCall, readCall, type CallSpec, type CallState } from "./pilot-store.ts";

export interface DriveOptions {
  store: string;
  model: string;
  /** The most calls this invocation may start. */
  maxCalls: number;
  command: (spec: CallSpec) => Command;
  /** Stops a person said yes to, by name. */
  allow?: readonly string[];
  unknownRunTokens?: number;
  timeoutMs?: number;
  /** Tests only: smaller limits than the preregistered ones. */
  estimateTokens?: number;
  perCallTokens?: number;
}

export interface Stop {
  name: string;
  reason: string;
}

/** Gives a kept call back, or starts it. `stops` are the stops of the pilot that now hold. */
export type Get = (spec: CallSpec, stops: readonly Stop[]) => Promise<CallState>;

export interface Summary {
  ended: "finished" | "max-calls" | "stopped" | "refused";
  /** Calls this invocation started. */
  started: number;
  stop?: string;
  reason?: string;
}

export interface Rules {
  pilot: string;
  estimateTokens: number;
  stopNames: readonly string[];
}

const TIMEOUT_MS = 300_000;
const isCount = (v: unknown): boolean => Number.isSafeInteger(v) && (v as number) > 0;

function optionFault(rules: Rules, options: DriveOptions): string | null {
  if (!isCount(options.maxCalls)) return "maxCalls is not a positive whole number";
  if (typeof options.model !== "string" || options.model === "") return "no model";
  const known = ["budget", ...rules.stopNames];
  const odd = (options.allow ?? []).find((name) => !known.includes(name));
  if (odd !== undefined) return `no stop is named ${odd}; the stops are ${known.join(", ")}`;
  const charge = options.unknownRunTokens;
  if (charge !== undefined && !isCount(charge)) return "unknownRunTokens is not a positive number";
  return null;
}

const runFolders = (store: string): number =>
  existsSync(join(store, "runs")) ? readdirSync(join(store, "runs")).length : 0;

const stopped = (name: string, reason: string): Halt => new Halt("stopped", reason, name);

function checkStops(config: PilotConfig, allow: readonly string[], stops: readonly Stop[]): void {
  const open = stops.find((stop) => !allow.includes(stop.name));
  if (open) throw stopped(open.name, open.reason);
  let runs: KeptRun[] = [];
  if (runFolders(config.store) > 0) {
    const read = readRuns(config.store);
    if (!read.ok) throw new Halt("refused", read.reason);
    runs = read.value;
  }
  const budget = checkBudget(config, runs);
  if (budget.ok) return;
  const unknown =
    config.unknownRunTokens === undefined &&
    runs.some((r) => !("value" in totalTokens(r.manifest.meter)));
  throw stopped(unknown ? "unknown-cost" : "budget", budget.reason);
}

/** Runs `walk` once over the store, as the only driver. */
export async function drive(
  rules: Rules,
  options: DriveOptions,
  walk: (get: Get) => Promise<unknown>,
): Promise<Summary> {
  let started = 0;
  const fault = optionFault(rules, options);
  if (fault !== null) return { ended: "refused", started, reason: fault };
  const { store, model, unknownRunTokens } = options;
  const allow = options.allow ?? [];
  const estimate = options.estimateTokens ?? rules.estimateTokens;

  const get: Get = async (spec, stops) => {
    const kept = readCall(store, spec);
    if (kept.state !== "missing") return kept;
    const config: PilotConfig = {
      store,
      model,
      command: options.command(spec),
      timeoutMs: options.timeoutMs ?? TIMEOUT_MS,
      estimateTokens: allow.includes("budget") ? Number.MAX_SAFE_INTEGER : estimate,
      ...(unknownRunTokens === undefined ? {} : { unknownRunTokens }),
    };
    checkStops(config, allow, stops);
    if (started >= options.maxCalls)
      throw new Halt("max-calls", `${started} call(s) started, which is maxCalls`);
    const before = runFolders(store);
    const mark = markCall(store, spec.key);
    const { key: _key, ...request } = spec;
    const done = await runText(config, request);
    if (!done.ok) {
      if (runFolders(store) === before) mark.forget();
      throw new Halt("refused", done.reason);
    }
    mark.kept(done.value.manifest.runId);
    started++;
    return readCall(store, spec);
  };

  try {
    const release = holdStore(store, rules.pilot, model);
    try {
      await walk(get);
    } finally {
      release();
    }
  } catch (e) {
    if (!(e instanceof Halt)) return { ended: "refused", started, reason: (e as Error).message };
    const stop = e.stop === undefined ? {} : { stop: e.stop };
    return { ended: e.kind, started, reason: e.message, ...stop };
  }
  return { ended: "finished", started };
}
