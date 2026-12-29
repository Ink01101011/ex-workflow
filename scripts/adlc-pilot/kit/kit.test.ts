import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { compareRuns } from "../../../src/common/compare-runs.ts";
import {
  blindRuns,
  checkBudget,
  claudeCommand,
  readRuns,
  runText,
  totalTokens,
  toRunRecords,
  unblindVerdicts,
  type Checked,
  type KeptRun,
  type PilotConfig,
  type RunRequest,
} from "./index.ts";

const STAND_IN = fileURLToPath(new URL("./stand-in.mjs", import.meta.url));
/** Every process that these tests start carries this mark in its command line. */
const MARK = `kit-test-mark-${process.pid}`;
const stores: string[] = [];
test.after(() => stores.forEach((s) => rmSync(s, { recursive: true, force: true })));
const newStore = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "kit-test-"));
  stores.push(dir);
  return dir;
};

const standIn = (mode: string, env?: Record<string, string>) => ({
  program: process.execPath,
  args: [STAND_IN, mode, MARK],
  ...(env ? { env } : {}),
});
const config = (mode: string, extra: Partial<PilotConfig> = {}): PilotConfig => ({
  store: newStore(),
  model: "stand-in-1",
  command: standIn(mode),
  timeoutMs: 20_000,
  estimateTokens: 1000,
  clock: () => 1_000_000,
  ...extra,
});
const request: RunRequest = { variant: "base", scenario: "t01", prompt: "do it", input: "data" };

const ok = <T>(r: Checked<T>): T => {
  if (!r.ok) assert.fail(r.reason);
  return r.value;
};
const refused = <T>(r: Checked<T>, why: RegExp): void => {
  assert.equal(r.ok, false);
  if (!r.ok) assert.match(r.reason, why);
};
const run = async (mode: string, extra: Partial<PilotConfig> = {}): Promise<KeptRun> =>
  ok(await runText(config(mode, extra), request));

test("a good run is valid, metered in four parts and tied to its digests", async () => {
  const cfg = config("ok");
  const { manifest, output } = ok(await runText(cfg, request));
  assert.deepEqual(manifest.reasons, []);
  assert.equal(manifest.valid, true);
  assert.equal(output, "answer to: do it\n\ndata");
  assert.deepEqual(manifest.meter, {
    input: { value: 10 },
    output: { value: 20 },
    cacheWrite: { value: 30 },
    cacheRead: { value: 0 },
  });
  assert.deepEqual(manifest.model, {
    requested: "stand-in-1",
    reported: "stand-in-1",
    clientVersion: "0.0.0",
  });
  for (const d of Object.values(manifest.digests)) assert.match(d!, /^sha256:[0-9a-f]{64}$/);
  assert.deepEqual(ok(readRuns(cfg.store)), [{ manifest, output }]);
});

test("an empty input sends the prompt alone", async () => {
  const kept = ok(await runText(config("ok"), { ...request, input: "" }));
  assert.equal(kept.output, "answer to: do it");
});

for (const [mode, why] of [
  ["crash", /exit code 3/],
  ["broken-json", /not JSON objects/],
  ["has-tools", /without tools/],
  ["has-mcp", /without MCP/],
  ["other-model", /reports model stand-in-2/],
  ["tool-call", /called a tool/],
  ["no-init", /no init event/],
  ["no-result", /0 result events/],
  ["two-results", /2 result events/],
  ["error-result", /result is an error/],
  ["no-text", /no text/],
] as const)
  test(`${mode}: the run is kept and invalid`, async () => {
    const cfg = config(mode);
    const { manifest } = ok(await runText(cfg, request));
    assert.equal(manifest.valid, false);
    assert.match(manifest.reasons.join("; "), why);
    assert.equal(ok(readRuns(cfg.store))[0]!.manifest.valid, false);
  });

test("a hang is stopped, a flood is stopped, a program that does not exist is kept", async () => {
  const hang = await run("hang", { timeoutMs: 500 });
  assert.match(hang.manifest.reasons.join(), /timed out after 500 ms/);
  assert.ok("unknown" in totalTokens(hang.manifest.meter));
  const flood = await run("flood");
  assert.match(flood.manifest.reasons.join(), /bytes of output/);
  const absent = await run("ok", { command: { program: "/no/such/program", args: [] } });
  assert.match(absent.manifest.reasons.join(), /could not start/);
});

test("a run without a status is invalid, even with a whole answer", async () => {
  const lost = await run("kills-supervisor");
  assert.match(lost.manifest.reasons.join(), /ended without a status/);
  const unnamed = await run("ok", { command: { program: "", args: [MARK] } });
  assert.match(unnamed.manifest.reasons.join(), /could not start/);
});

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const until = async (done: () => boolean, what: string): Promise<void> => {
  for (let i = 0; i < 400; i++) {
    if (done()) return;
    await setTimeout(25);
  }
  assert.fail(`never: ${what}`);
};
const pidsIn = (file: string): number[] =>
  existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean).map(Number) : [];

test("a child that keeps the pipes open does not keep the run open, and is ended", async () => {
  const pidFile = join(newStore(), "pids");
  const command = standIn("leaves-child", { PILOT_PID_FILE: pidFile });
  const kept = await run("leaves-child", { command });
  assert.deepEqual(kept.manifest.reasons, []);
  const pids = pidsIn(pidFile);
  assert.equal(pids.length, 2);
  await until(() => !pids.some(alive), "the program and its child are gone");
});

for (const signal of ["SIGKILL", "SIGTERM"] as const)
  test(`a run ends when its starter ends by ${signal}`, async () => {
    const pidFile = join(newStore(), "pids");
    const code = `
      import { spawnCommand } from ${JSON.stringify(new URL("./spawn-command.ts", import.meta.url))};
      const command = ${JSON.stringify(standIn("hang", { PILOT_PID_FILE: pidFile }))};
      await spawnCommand(command, "", ${JSON.stringify(tmpdir())}, 600_000);`;
    const starter = spawn(
      process.execPath,
      ["--import", "tsx", "--input-type=module", "-e", code, MARK],
      { stdio: "ignore" },
    );
    try {
      await until(() => pidsIn(pidFile).length === 1, "the program runs");
      starter.kill(signal);
      await until(() => !alive(pidsIn(pidFile)[0]!), "the program is gone");
    } finally {
      starter.kill("SIGKILL");
      for (const pid of pidsIn(pidFile)) if (alive(pid)) process.kill(pid, "SIGKILL");
    }
  });

test("the command's environment reaches the program", async () => {
  const command = standIn("env", { PILOT_MARK: "m1" });
  assert.equal((await run("env", { command })).output, "m1");
});

for (const mode of ["no-usage", "zero-usage", "crash", "no-result"])
  test(`${mode}: the figures are unknown with a reason, never 0`, async () => {
    const { manifest } = await run(mode);
    for (const figure of Object.values(manifest.meter)) {
      assert.ok("unknown" in figure);
      assert.ok(figure.unknown.length > 0);
    }
  });

test("one bad figure is unknown alone; modelUsage is added up over models", async () => {
  const bad = (await run("bad-usage")).manifest.meter;
  assert.ok("unknown" in bad.output);
  assert.deepEqual(bad.input, { value: 10 });
  assert.ok("unknown" in totalTokens(bad));
  const perModel = (await run("model-usage")).manifest.meter;
  assert.deepEqual(totalTokens(perModel), { value: 20 });
});

test("an assistant event without a content list is not a tool call", async () => {
  assert.deepEqual((await run("odd-assistant")).manifest.reasons, []);
});

test("a start is refused for a bad request or config, and nothing is started", async () => {
  const cfg = config("ok");
  for (const [bad, why] of [
    [{ variant: "a b" }, /variant is not an id/],
    [{ scenario: "" }, /scenario is not an id/],
    [{ prompt: " " }, /empty prompt/],
    [{ input: undefined }, /input is not a string/],
  ] as const)
    refused(await runText(cfg, { ...request, ...bad } as RunRequest), why);
  for (const [bad, why] of [
    [{ model: "" }, /no model/],
    [{ store: "" }, /no store/],
    [{ timeoutMs: 0 }, /timeoutMs/],
    [{ estimateTokens: Number.NaN }, /estimateTokens/],
    [{ unknownRunTokens: 0 }, /unknownRunTokens/],
  ] as const)
    refused(await runText({ ...cfg, ...bad }, request), why);
  refused(readRuns(cfg.store), /no runs folder/);
});

test("the budget stops the next start at 1.5 times the estimate", async () => {
  // one run costs 60
  const at = config("ok", { estimateTokens: 40 });
  ok(await runText(at, request));
  refused(await runText(at, request), /60 tokens spent, the stop is at 60/);
  assert.equal(ok(readRuns(at.store)).length, 1);
  const under = config("ok", { estimateTokens: 41 });
  ok(await runText(under, request));
  ok(await runText(under, request));
});

test("a run of unknown cost stops the pilot until a person sets a charge", async () => {
  const cfg = config("crash");
  ok(await runText(cfg, request));
  refused(await runText(cfg, request), /cost of r0001 is unknown/);
  ok(await runText({ ...cfg, unknownRunTokens: 100 }, request));
  refused(await runText({ ...cfg, unknownRunTokens: 750 }, request), /the stop is at 1500/);
});

test("a run that was never finished counts as unknown and is not overwritten", async () => {
  const cfg = config("ok");
  mkdirSync(join(cfg.store, "runs", "r0002"), { recursive: true });
  const kept = ok(readRuns(cfg.store));
  assert.match(kept[0]!.manifest.reasons[0]!, /never finished/);
  refused(checkBudget(cfg, kept), /unknown/);
  const next = ok(await runText({ ...cfg, unknownRunTokens: 1 }, request));
  assert.equal(next.manifest.runId, "r0003"); // r0002 is taken
});

test("a changed file or manifest makes the kept run invalid", async () => {
  for (const [name, content, why] of [
    ["output.txt", "other", /output.txt does not match/],
    ["prompt.txt", "other", /prompt.txt does not match/],
    ["input.txt", "other", /input.txt does not match/],
    ["stream.jsonl", "", /stream.jsonl does not match/],
    ["manifest.json", "{", /cannot be read/],
    ["manifest.json", '{"kit":1,"runId":"r9999"}', /cannot be read/],
  ] as const) {
    const cfg = config("ok");
    ok(await runText(cfg, request));
    writeFileSync(join(cfg.store, "runs", "r0001", name), content);
    const [kept] = ok(readRuns(cfg.store));
    assert.equal(kept!.manifest.valid, false);
    assert.match(kept!.manifest.reasons[0]!, why);
    assert.equal(kept!.output, null);
  }
});

test("a manifest of the wrong shape or of another run is not believed", async () => {
  const cfg = config("ok");
  const { manifest } = ok(await runText(cfg, request));
  const file = join(cfg.store, "runs", "r0001", "manifest.json");
  const figures = manifest.meter;
  for (const change of [
    { runId: "r0009" },
    { kit: 2 },
    { variant: 1 },
    { scenario: null },
    { startedAt: 0 },
    { durationMs: "1" },
    { model: null },
    { model: {} },
    { meter: null },
    { meter: { ...figures, output: {} } },
    { meter: { ...figures, output: { value: -1 } } },
    { meter: { ...figures, cacheRead: undefined } },
    { reasons: "none" },
    { reasons: ["a reason on a valid run"] },
    { valid: false, reasons: "none" },
    { reasons: "" },
  ]) {
    writeFileSync(file, JSON.stringify({ ...manifest, ...change }));
    const [kept] = ok(readRuns(cfg.store));
    assert.equal(kept!.manifest.valid, false, JSON.stringify(change));
  }
});

test("a store that cannot be read or written refuses", async () => {
  const unreadable = config("ok");
  writeFileSync(join(unreadable.store, "runs"), "not a folder");
  refused(readRuns(unreadable.store), /cannot be read/);
  refused(await runText(unreadable, request), /cannot be read/);
  const readOnly = config("ok");
  mkdirSync(join(readOnly.store, "runs"), { mode: 0o500 });
  refused(await runText(readOnly, request), /could not be kept: EACCES/);
});

test("the real command asks for no tools, no MCP and no settings", () => {
  const { program, args } = claudeCommand("claude-x");
  assert.equal(program, "claude");
  assert.equal(args[args.indexOf("--tools") + 1], "");
  assert.equal(args[args.indexOf("--setting-sources") + 1], "");
  assert.equal(args[args.indexOf("--model") + 1], "claude-x");
  assert.ok(args.includes("--strict-mcp-config"));
  assert.ok(!args.includes("--restricted"));
});

/** A store with two valid runs of each arm on one task, then one crash. */
async function pilot(): Promise<KeptRun[]> {
  const cfg = config("ok");
  for (const variant of ["base", "check"]) ok(await runText(cfg, { ...request, variant }));
  const crash = standIn("crash");
  ok(await runText({ ...cfg, command: crash }, { ...request, variant: "check" }));
  return ok(readRuns(cfg.store));
}

test("the judge sees no arm, run or model, and the verdicts come back to the runs", async () => {
  const runs = await pilot();
  const blinded = ok(blindRuns(runs, "seed"));
  assert.equal(blinded.pack.length, 2);
  assert.deepEqual(
    blinded.leftOut.map((l) => l.runId),
    ["r0003"],
  );
  for (const item of blinded.pack)
    assert.deepEqual(Object.keys(item), ["blindId", "scenario", "output"]);
  assert.doesNotMatch(JSON.stringify(blinded.pack), /"base"|"check"|r000|stand-in/);
  assert.deepEqual(ok(blindRuns(runs, "seed")), blinded);
  assert.notDeepEqual(Object.keys(ok(blindRuns(runs, "other")).key), Object.keys(blinded.key));
  const ids = blinded.pack.map((p) => p.blindId);
  assert.deepEqual(ids, [...ids].sort());

  const verdicts = ids.map((blindId) => ({ blindId, passed: true }));
  const scores = ok(unblindVerdicts(blinded.key, verdicts));
  assert.deepEqual(scores, { r0001: true, r0002: true });
  const [first, second] = verdicts;
  refused(unblindVerdicts(blinded.key, null), /not a list/);
  refused(unblindVerdicts(blinded.key, [first, { blindId: "b0" }]), /not \{ blindId/);
  refused(unblindVerdicts(blinded.key, [first, { blindId: "b0", passed: true }]), /not in the/);
  refused(unblindVerdicts(blinded.key, [first, first, second]), /two verdicts/);
  refused(unblindVerdicts(blinded.key, [first]), /1 item\(s\) have no verdict/);
});

test("blinding refuses no seed, no run, a double and an output that names an arm", async () => {
  const runs = await pilot();
  refused(blindRuns(runs, ""), /no seed/);
  refused(blindRuns([runs[2]!], "s"), /no run to judge/);
  refused(blindRuns([runs[0]!, runs[0]!], "s"), /appears twice/);
  const telling = { manifest: runs[0]!.manifest, output: "As the BASE arm, I say yes." };
  refused(blindRuns([telling], "s"), /names "base"/);
  const model = { manifest: runs[0]!.manifest, output: "I am stand-in-1." };
  refused(blindRuns([model], "s"), /names "stand-in-1"/);
  const harmless = { manifest: runs[0]!.manifest, output: "a database" };
  ok(blindRuns([harmless], "s"));
});

test("compareRuns takes the converted runs; invalid ones refuse or are listed", async () => {
  const runs = await pilot();
  const scores = { r0001: false, r0002: true };
  refused(toRunRecords(runs, scores), /r0003: exit code 3/);
  const { records, excluded } = ok(toRunRecords(runs, scores, { onInvalid: "list" }));
  assert.deepEqual(
    excluded.map((e) => [e.runId, e.variant]),
    [["r0003", "check"]],
  );
  const compared = compareRuns(records, { baseline: "base" });
  assert.equal(compared.winner, "check");
  assert.equal(compared.variants[0]!.mean.tokens, 60);
  assert.equal(compared.variants[0]!.mean.turns, 1);
});

test("the converter refuses what it cannot vouch for", async () => {
  const runs = await pilot();
  const good = runs.slice(0, 2);
  refused(toRunRecords(good, { r0001: true }), /r0002 has no score/);
  refused(toRunRecords(good, { r0001: true, r0002: true, r0009: true }), /not a run/);
  refused(toRunRecords([good[0]!, good[0]!], { r0001: true }), /twice/);
  refused(toRunRecords([runs[2]!], {}, { onInvalid: "list" }), /no run to compare/);
  // valid, but one figure unknown
  const unmetered = await run("bad-usage");
  refused(toRunRecords([unmetered], { r0001: true }), /token figure is unknown/);
});

// the last test: it counts what the tests above left behind
test("no process of this test run is left", async () => {
  const left = (): string[] =>
    execFileSync("ps", ["-axo", "pid=,command="], { encoding: "utf8", maxBuffer: 2 ** 25 })
      .split("\n")
      .filter((line) => line.includes(MARK));
  await setTimeout(200);
  assert.deepEqual(left(), []);
});
