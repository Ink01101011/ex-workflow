// Runs the model checker TLC on docs/adlc/formal and writes one JSON result (#66). Opt-in: it is not in
// `pnpm run ci`, and nothing here needs Java but the run itself. The jar is not in the repository:
//   node scripts/check-formal.mjs --jar <tla2tools.jar> [--config <file.cfg>] [--java <command>]
//     [--workers 4] [--heap-mb 4096] [--limit-s 600]
//   node scripts/check-formal.mjs --broken <all|name> [--record]
// runs the broken models of broken.mjs: exit 0 when each is violated as it has to be, else 1. `--record`
// writes their counterexamples and the fixtures of test/adlc-formal-traces.test.ts.
// or EXWF_TLA_JAR instead of --jar. A result never says more than "holds within these bounds".
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { BROKEN, changesOf, configOf } from "../docs/adlc/formal/broken.mjs";
import {
  boundsOf,
  constraintsOf,
  driftOf,
  propertiesOf,
  strangeIn,
} from "../docs/adlc/formal/drift.mjs";
import { fixtureOf, textOf } from "../docs/adlc/formal/traces.mjs";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const FORMAL = path.join(ROOT, "docs/adlc/formal");
const MODEL = "Lifecycle.tla";
const MAX_TEXT = 2000;

/** The exit code of each status; only 0 is a run that ended without a finding. */
export const EXIT = {
  "holds-within-bounds": 0,
  violated: 1,
  inconclusive: 2,
  "tool-failure": 3,
  "model-drift": 4,
};

const sha256 = (file) => createHash("sha256").update(readFileSync(file)).digest("hex");
const number = (text) => (text === undefined ? undefined : Number(text.replaceAll(",", "")));

/** One run of TLC in a folder of its own, killed at the limit. */
function runTool([command, ...before], args, limitMs) {
  return new Promise((resolve) => {
    const child = spawn(command, [...before, ...args], { cwd: FORMAL });
    let output = "";
    let timedOut = false;
    const take = (chunk) => (output += chunk);
    const stop = () => child.kill("SIGKILL");
    const timer = setTimeout(() => {
      timedOut = true;
      stop();
    }, limitMs);
    const end = (rest) => {
      clearTimeout(timer);
      process.off("exit", stop);
      resolve({ output, timedOut, ...rest });
    };
    process.on("exit", stop);
    child.stdout.on("data", take);
    child.stderr.on("data", take);
    child.on("error", (error) => end({ error }));
    child.on("close", (code, signal) => end({ code, signal }));
  });
}

/** What TLC printed: the last figures, and the steps to a violation. */
function readOutput(output) {
  const last = (re) => [...output.matchAll(re)].at(-1);
  const count = last(
    /([\d,]+) states generated.*?, ([\d,]+) distinct states found.*?, ([\d,]+) states left on queue/g,
  );
  const steps = [...output.matchAll(/^State \d+: <(.+?) line \d/gm)].map((m) => m[1]);
  return {
    version: output.match(/^TLC2 Version (\S+)/m)?.[1],
    java: output.match(/, ([^,()]+) 64bit/)?.[1],
    states: number(count?.[1]),
    distinctStates: number(count?.[2]),
    left: number(count?.[3]),
    depth: number(output.match(/depth of the complete state graph search is ([\d,]+)/)?.[1]),
    broken: output.match(
      /^Error: (?:Invariant|Action property|Temporal property) (\w+) (?:is|was) violated/m,
    )?.[1],
    done: output.includes("Model checking completed. No error has been found."),
    noMemory: /OutOfMemoryError|StackOverflowError|[Oo]ut of memory/.test(output),
    steps,
  };
}

/** The status of a run that was started. What is not clearly one of the others is a failure of the tool. */
function judge(run, seen, pinned) {
  if (run.error)
    return { status: "tool-failure", reason: `Java did not start: ${run.error.message}` };
  if (seen.noMemory) return { status: "inconclusive", reason: "the memory limit was reached" };
  if (run.timedOut) return { status: "inconclusive", reason: "the time limit was reached" };
  if (run.signal) return { status: "inconclusive", reason: `stopped by ${run.signal}` };
  if (seen.version !== pinned)
    return {
      status: "tool-failure",
      reason: `TLC says version ${seen.version ?? "nothing"}, not ${pinned}`,
    };
  if (seen.broken) return { status: "violated", reason: `${seen.broken} does not hold` };
  const whole = seen.done && seen.left === 0 && seen.distinctStates > 0 && seen.depth > 0;
  if (run.code === 0 && whole) return { status: "holds-within-bounds" };
  return { status: "tool-failure", reason: `TLC ended with code ${run.code} and no result` };
}

/** A run of the files of a recorded result gives the same number of states, or one of the two is wrong. */
function sameAsBefore(verdict, seen, { model, config }, recorded) {
  const file = path.join(recorded, config.file.replace(/\.cfg$/, ".json"));
  if (verdict.status !== "holds-within-bounds" || !existsSync(file)) return verdict;
  const before = JSON.parse(readFileSync(file, "utf8"));
  const same = before.model.sha256 === model.sha256 && before.config.sha256 === config.sha256;
  if (!same || before.distinctStates === seen.distinctStates) return verdict;
  const reason = `${seen.distinctStates} states, and ${before.distinctStates} in the recorded run`;
  return { status: "tool-failure", reason };
}

/**
 * One check. `model` is a module of docs/adlc/formal; `more` are arguments for TLC.
 * `java` is the command and its first arguments, `tool` what the jar has to be; both and
 * `drift` are given by tests. The command line always uses the pinned jar and the real comparison; the Java
 * is what --java names, and the result says which command it was and what TLC says of it. `expects`:
 * sections of the configuration that are not plain. `recorded`: the folder of the recorded results.
 */
export async function checkFormal({
  jar,
  model = MODEL,
  more = [],
  expects = [],
  recorded = path.join(FORMAL, "results"),
  config = path.join(FORMAL, "Lifecycle.cfg"),
  java = ["java"],
  workers = 4,
  heapMb = 4096,
  limitS = 600,
  tool = JSON.parse(readFileSync(path.join(FORMAL, "tool.json"), "utf8")),
  drift = () => driftOf(ROOT),
}) {
  const cfg = readFileSync(config, "utf8");
  const result = {
    status: "tool-failure",
    model: { file: model, sha256: sha256(path.join(FORMAL, model)) },
    config: { file: path.basename(config), sha256: sha256(config) },
    bounds: boundsOf(cfg),
    constraints: constraintsOf(cfg),
    checked: propertiesOf(cfg),
    tool: { name: tool.name, release: tool.release, sha256: tool.sha256, command: java[0] },
    limits: { workers, heapMb, limitS },
  };
  const problems = drift();
  if (problems.length)
    return { ...result, status: "model-drift", reason: "the mapping is behind", problems };
  const strange = strangeIn(cfg, expects);
  if (strange.length) return { ...result, reason: "the configuration is not a plain one", strange };
  if (!result.checked.length) return { ...result, reason: "the configuration checks nothing" };
  if (!jar) return { ...result, reason: "no jar: give --jar or EXWF_TLA_JAR; see tool.json" };
  let found;
  try {
    found = sha256(jar);
  } catch {
    return { ...result, reason: "the jar cannot be read" };
  }
  if (found !== tool.sha256)
    return { ...result, reason: `the jar has sha256 ${found}, not the one of tool.json` };

  const scratch = mkdtempSync(path.join(os.tmpdir(), "check-formal-"));
  const started = performance.now();
  try {
    const args = [
      `-Xmx${heapMb}m`,
      "-XX:+UseParallelGC",
      `-Djava.io.tmpdir=${scratch}`,
      "-cp",
      path.resolve(jar),
      "tlc2.TLC",
      "-noGenerateSpecTE",
      "-workers",
      String(workers),
      "-metadir",
      scratch,
      "-config",
      path.resolve(config),
      ...more,
      model,
    ];
    const run = await runTool(java, args, limitS * 1000);
    const seen = readOutput(run.output);
    const verdict = sameAsBefore(judge(run, seen, tool.version), seen, result, recorded);
    return {
      ...result,
      ...verdict,
      tool: { ...result.tool, version: seen.version, java: seen.java },
      states: seen.states,
      distinctStates: seen.distinctStates,
      statesLeft: seen.left,
      depth: seen.depth,
      seconds: Math.round((performance.now() - started) / 1000),
      ...(verdict.status === "violated" ? { broken: seen.broken, steps: seen.steps } : {}),
      ...(verdict.status === "tool-failure" ? { output: run.output.slice(-MAX_TEXT) } : {}),
    };
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

/** A counterexample to read: how to get it, what the broken model is, and the steps as TLC names them. */
const pageOf = (name, { reason, steps }) =>
  [
    `$ node scripts/check-formal.mjs --broken ${name}`,
    "Lifecycle.cfg with:",
    ...changesOf(BROKEN[name]).map((line) => `  ${line}`),
    `${reason} after:`,
    ...steps.map((step, k) => `  ${k + 1}. ${step}`),
    "",
  ].join("\n");

/**
 * Runs broken models, one after the other and each with one worker: the shortest counterexample is then
 * the same in every run. `ok` when each one is violated, by the property that its rule is there for.
 * `record` is a folder for the files, laid out as the repository; tests give one of their own.
 */
export async function checkBroken({ names = Object.keys(BROKEN), record, ...options }) {
  const original = readFileSync(path.join(FORMAL, "Lifecycle.cfg"), "utf8");
  const models = Object.fromEntries(
    [MODEL, "Broken.tla", "Lifecycle.cfg"].map((f) => [f, sha256(path.join(FORMAL, f))]),
  );
  const problems = (options.drift ?? (() => driftOf(ROOT)))();
  const scratch = mkdtempSync(path.join(os.tmpdir(), "check-broken-"));
  const results = [];
  try {
    for (const name of names) {
      const cfg = configOf(BROKEN[name], original);
      const config = path.join(scratch, `${name}.cfg`);
      const dump = path.join(scratch, `${name}.json`);
      writeFileSync(config, cfg);
      const result = await checkFormal({
        ...options,
        drift: () => problems,
        config,
        model: "Broken.tla",
        expects: ["ACTION_CONSTRAINT"],
        workers: 1,
        more: ["-dumpTrace", "json", dump],
      });
      const { status, reason, broken, steps } = result;
      // only a violated model names what is broken
      const ok = broken === BROKEN[name].breaks;
      results.push({ name, ok, status, reason, broken, steps });
      if (!ok || !record) continue;
      const { step } = BROKEN[name].product;
      const fixture = fixtureOf(name, step, models, JSON.parse(readFileSync(dump, "utf8")));
      const page = path.join(record, "docs/adlc/formal/counterexamples", `${name}.txt`);
      writeFileSync(page, pageOf(name, result));
      const file = path.join(record, "test/fixtures/adlc/formal", `${name}.json`);
      writeFileSync(file, textOf(fixture));
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
  return { ok: results.length > 0 && results.every((r) => r.ok), results };
}

function optionsOf(argv) {
  const text = { type: "string" };
  const options = {
    jar: text,
    config: text,
    java: text,
    workers: text,
    "heap-mb": text,
    "limit-s": text,
    broken: text,
    record: { type: "boolean" },
  };
  const { values } = parseArgs({ args: argv, options });
  const positive = (name) => {
    if (values[name] === undefined) return undefined;
    const n = Number(values[name]);
    if (!Number.isInteger(n) || n < 1) throw new Error(`--${name} is a whole number above 0`);
    return n;
  };
  const { broken, record, config } = values;
  if (broken !== undefined && broken !== "all" && !Object.hasOwn(BROKEN, broken))
    throw new Error(`--broken is "all" or one of ${Object.keys(BROKEN).join(", ")}`);
  if (broken === undefined ? record : config !== undefined)
    throw new Error("--record goes with --broken, and --config does not");
  return {
    ...(broken === undefined || broken === "all" ? {} : { names: [broken] }),
    ...(record ? { record: ROOT } : {}),
    isBroken: broken !== undefined,
    jar: values.jar ?? process.env.EXWF_TLA_JAR,
    config: values.config,
    java: values.java === undefined ? undefined : [values.java],
    workers: positive("workers"),
    heapMb: positive("heap-mb"),
    limitS: positive("limit-s"),
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  let result;
  let code;
  try {
    const { isBroken, ...options } = optionsOf(process.argv.slice(2));
    result = isBroken ? await checkBroken(options) : await checkFormal(options);
    code = isBroken ? Number(!result.ok) : EXIT[result.status];
  } catch (error) {
    result = { status: "tool-failure", reason: error.message };
    code = EXIT["tool-failure"];
  }
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  process.exitCode = code;
}
