// The driver and the report of #53 with the stand-in of the kit. No model runs.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { readRuns } from "../kit/index.ts";
import { pilotCli } from "./cli-args.ts";
import type { DriveOptions } from "./paid-calls.ts";
import type { CallSpec } from "./pilot-store.ts";
import { callPlan } from "./plan.ts";
import { report } from "./report.ts";
import { plan, run } from "./run.ts";
import { slotsOf, type Stage } from "./slots.ts";
import { TASKS } from "./tasks.ts";

const STAND_IN = fileURLToPath(new URL("../kit/stand-in.mjs", import.meta.url));
const MARK = `handoff-run-test-${process.pid}`;
const stores: string[] = [];
test.after(() => stores.forEach((s) => rmSync(s, { recursive: true, force: true })));
const newStore = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "handoff-run-"));
  stores.push(dir);
  return dir;
};

/** The check corrects the planted error; without it the error is carried to the answer. */
function answer(key: string): string {
  const [id, a, variant, c] = key.split(".") as [string, string, string?, string?];
  const stage = (c ?? a) as Stage;
  const task = TASKS.find((t) => t.id === id)!;
  const { truth, wrong } = slotsOf(task, stage);
  const carried = a === "error" && variant === "baseline";
  return JSON.stringify(carried ? wrong : truth);
}

/** `modes` puts a failing stand-in mode, or another answer, on single calls. */
const options = (
  extra: Partial<DriveOptions> = {},
  modes: Record<string, string> = {},
): DriveOptions => ({
  store: newStore(),
  model: "stand-in-1",
  maxCalls: 1000,
  command: (spec: CallSpec) => {
    const mode = modes[spec.key] ?? "env";
    const failing = !mode.startsWith("{");
    return {
      program: process.execPath,
      args: [STAND_IN, failing ? mode : "env", MARK],
      env: { PILOT_MARK: failing ? answer(spec.key) : mode },
    };
  },
  ...extra,
});

const runsIn = (store: string) => {
  const read = readRuns(store);
  if (!read.ok) assert.fail(read.reason);
  return read.value;
};
const count = (store: string): number =>
  existsSync(join(store, "runs")) ? readdirSync(join(store, "runs")).length : 0;
const ids = callPlan().map((c) => c.id);

test("the whole pilot: 110 calls in plan order, fed as preregistered, scored as a gain", async () => {
  const o = options();
  assert.deepEqual(await run(o), { ended: "finished", started: 110 });
  const runs = runsIn(o.store);
  assert.deepEqual(
    runs.map((r) => r.manifest.scenario),
    ids,
  );
  const inputOf = (key: string): string =>
    readFileSync(
      join(o.store, "runs", runs[ids.indexOf(key)]!.manifest.runId, "input.txt"),
      "utf8",
    );
  const outputOf = (key: string): string => runs[ids.indexOf(key)]!.output!;
  assert.match(inputOf("db-pool.clean.baseline.stage2"), /Handoff note:\n\{.*"instances":8,/);
  assert.match(inputOf("db-pool.error.baseline.stage2"), /Handoff note:\n\{.*"instances":2,/);
  assert.match(inputOf("db-pool.error.check.check"), /Handoff note:\n\{.*"instances":2,/);
  for (const [to, from] of [
    ["db-pool.error.check.stage2", "db-pool.error.check.check"],
    ["db-pool.error.check.stage3", "db-pool.error.check.stage2"],
    ["db-pool.clean.baseline.stage3", "db-pool.clean.baseline.stage2"],
  ] as const)
    assert.ok(inputOf(to).endsWith(`Handoff note:\n${outputOf(from)}`), to);

  const r = await report(o.store);
  assert.equal(r.model, "stand-in-1");
  assert.equal(r.verdict.result, "gain");
  assert.equal(r.verdict.won.length, 10);
  assert.deepEqual([r.verdict.lost, r.verdict.cleanRegressions], [[], []]);
  assert.equal(r.stages.length, 110);
  assert.equal(r.endpoints.length, 40);
  assert.equal(r.planted.length, 10);
  assert.deepEqual(
    r.planted.find((p) => p.task === "db-pool"),
    { task: "db-pool", key: "instances", before: 8, after: 2 },
  );
  assert.equal(r.stages.find((s) => s.call === "db-pool.error.baseline.stage3")!.fate, "amplified");
  assert.deepEqual(r.cost.stage1.input, { value: 100 });
  assert.deepEqual(r.cost.baseline.output, { value: 40 * 20 });
  assert.deepEqual(r.cost.check.cacheWrite, { value: 60 * 30 });
  assert.deepEqual(r.cost.check.cacheRead, { value: 0 });

  // a finished store starts nothing more
  assert.deepEqual(await run(o), { ended: "finished", started: 0 });
  assert.equal(count(o.store), 110);
});

test("max-calls starts that many, and a restart goes on without a second payment", async () => {
  const o = options({ maxCalls: 1 });
  const first = await run(o);
  assert.deepEqual([first.ended, first.started, count(o.store)], ["max-calls", 1, 1]);
  const second = await run(o);
  assert.deepEqual([second.started, count(o.store)], [1, 2]);
  await run({ ...o, maxCalls: 11 });
  assert.deepEqual(
    runsIn(o.store).map((r) => r.manifest.scenario),
    ids.slice(0, 13),
  );
  const r = await report(o.store);
  assert.equal(r.verdict.result, "incomplete");
  assert.ok(r.unfinished.length > 0);
  assert.equal(r.invalid.length, 0);
});

test("a report on a store that was never used is incomplete", async () => {
  const r = await report(join(newStore(), "none"));
  assert.equal(r.verdict.result, "incomplete");
  assert.equal(r.model, null);
  assert.equal(r.unfinished.length, 110);
});

test("two drivers on one store: at most one start", async () => {
  const o = options({ maxCalls: 1 });
  const both = await Promise.all([run(o), run(o)]);
  assert.deepEqual(both.map((s) => s.started).sort(), [0, 1]);
  assert.match(both.find((s) => s.started === 0)!.reason!, /another driver/);
  assert.equal(count(o.store), 1);
  // the lock is given back
  assert.equal((await run(o)).started, 1);
  writeFileSync(join(o.store, "driver.lock"), "1\n");
  const locked = await run(o);
  assert.deepEqual([locked.ended, locked.started], ["refused", 0]);
});

test("a start that was interrupted is invalid and is not paid again", async () => {
  const o = options({ maxCalls: 1 });
  await run(o);
  // as after a driver that died during the second call
  writeFileSync(join(o.store, "calls", ids[1]!), "");
  await run(o);
  assert.deepEqual(
    runsIn(o.store).map((r) => r.manifest.scenario),
    [ids[0], ids[2]],
  );
  const r = await report(o.store);
  assert.deepEqual(
    r.invalid.map((i) => i.call),
    [ids[1]],
  );
  assert.ok("unknown" in r.cost.stage1.input);
});

test("an invalid call in the middle of a chain ends the chain, not the pilot", async () => {
  const chain = callPlan()[10]!.id.replace(/\.[^.]+$/, "");
  const first = callPlan()[10]!.id;
  const o = options({ maxCalls: 14 }, { [first]: "tool-call" });
  const out = await run(o);
  assert.equal(out.ended, "max-calls");
  assert.ok(!runsIn(o.store).some((r) => r.manifest.scenario === `${chain}.stage3`));
  const r = await report(o.store);
  assert.equal(r.verdict.result, "incomplete");
  assert.deepEqual(
    r.invalid.map((i) => i.call),
    [first],
  );
  assert.ok(r.unfinished.includes(`${chain}.stage3`));
});

test("two invalid calls stop, until a person names the stop", async () => {
  const o = options({}, { [ids[2]!]: "tool-call", [ids[3]!]: "error-result" });
  const out = await run(o);
  assert.deepEqual([out.ended, out.stop, out.started], ["stopped", "invalid-calls", 4]);
  assert.equal((await run(o)).started, 0);
  const yes = await run({ ...o, allow: ["invalid-calls"], maxCalls: 2 });
  assert.equal(yes.started, 2);
});

test("three invalid stage-1 notes stop, and their tasks make no chain call", async () => {
  const bad = Object.fromEntries(ids.slice(0, 3).map((id) => [id, "{}"]));
  const o = options({}, bad);
  const out = await run(o);
  assert.deepEqual([out.stop, out.started], ["invalid-notes", 3]);
  const yes = await run({ ...o, allow: ["invalid-notes"] });
  assert.equal(yes.ended, "finished");
  assert.equal(count(o.store), 110 - 3 * 10);
  const r = await report(o.store);
  assert.equal(r.excluded.length, 3);
  assert.equal(r.verdict.result, "incomplete");
  assert.match(r.verdict.reason, /7 valid tasks/);
});

for (const dear of [0, 1])
  test(`a dear call ${dear + 1} stops before the third`, async () => {
    // the stand-in costs 60 a call, and 20 with `model-usage`
    const modes = { [ids[1 - dear]!]: "model-usage" };
    const o = options({ perCallTokens: 59 }, modes);
    const out = await run(o);
    assert.deepEqual([out.stop, out.started], ["per-call", 2]);
    assert.equal((await run({ ...o, allow: ["per-call"], maxCalls: 1 })).started, 1);
    const under = await run(options({ perCallTokens: 60, maxCalls: 3 }));
    assert.deepEqual([under.ended, under.started], ["max-calls", 3]);
  });

test("the budget stops at 1.5 times the estimate, until a person names it", async () => {
  const o = options({ estimateTokens: 80 });
  const out = await run(o);
  assert.deepEqual([out.stop, out.started], ["budget", 2]);
  assert.equal((await run({ ...o, allow: ["budget"], maxCalls: 1 })).started, 1);
});

test("unknown usage stops until a person sets a charge", async () => {
  const o = options({}, { [ids[0]!]: "no-usage" });
  const out = await run(o);
  assert.deepEqual([out.stop, out.started], ["unknown-cost", 1]);
  const yes = await run({ ...o, unknownRunTokens: 100, maxCalls: 2 });
  assert.equal(yes.started, 2);
  const r = await report(o.store);
  assert.ok("unknown" in r.cost.stage1.input);
  // the charge is what the per-call limit reads for a call of unknown cost
  const dear = await run({ ...o, unknownRunTokens: 100, perCallTokens: 99 });
  assert.deepEqual([dear.stop, dear.started], ["per-call", 0]);
});

test("a wrong option refuses and starts nothing", async (t) => {
  // a store inside the repository would stay behind if its guard were gone
  const inside = new URL("kept", import.meta.url);
  const forget = () => rmSync(inside, { recursive: true, force: true });
  forget();
  t.after(forget);
  for (const [bad, why] of [
    [{ maxCalls: 0 }, /maxCalls/],
    [{ maxCalls: 1.5 }, /maxCalls/],
    [{ model: "" }, /no model/],
    [{ store: "" }, /no store/],
    [{ allow: ["everything"] }, /no stop is named/],
    [{ unknownRunTokens: Number.NaN }, /unknownRunTokens/],
    [{ store: fileURLToPath(inside) }, /inside the repository/],
    [{ store: fileURLToPath(new URL("../../..", import.meta.url)) }, /inside the repository/],
  ] as const) {
    const o = options(bad);
    const out = await run(o);
    assert.deepEqual([out.ended, out.started], ["refused", 0], String(why));
    assert.match(out.reason!, why);
    assert.ok(!existsSync(join(o.store, "pilot.json")) || "store" in bad, String(why));
  }
  assert.ok(!existsSync(inside));
});

test("a store of another model, pilot or prompt, or with stray runs, refuses", async () => {
  const o = options({ maxCalls: 1 });
  await run(o);
  const refusedWith = async (extra: Partial<DriveOptions>, why: RegExp) => {
    const out = await run({ ...o, ...extra });
    assert.deepEqual([out.ended, out.started], ["refused", 0]);
    assert.match(out.reason!, why);
  };
  await refusedWith({ model: "stand-in-2" }, /one model/);
  const pilot = join(o.store, "pilot.json");
  const kept = readFileSync(pilot, "utf8");
  for (const [content, why] of [
    ['{"pilot":"clarification","model":"stand-in-1"}', /not of the pilot/],
    ['{"pilot":"handoff-errors"}', /names no model/],
    ["{", /cannot be read/],
  ] as const) {
    writeFileSync(pilot, content);
    await refusedWith({}, why);
  }
  rmSync(pilot);
  await refusedWith({}, /no known pilot/);
  writeFileSync(pilot, kept);
  mkdirSync(join(o.store, "runs", "r0002"));
  await refusedWith({}, /no started call accounts/);
  rmSync(join(o.store, "runs", "r0002"), { recursive: true });
  // a call that was sent with another text than the one of today
  const key = join(o.store, "calls", ids[0]!);
  writeFileSync(join(o.store, "calls", ids[1]!), readFileSync(key, "utf8"));
  await refusedWith({ maxCalls: 1 }, /another prompt or input/);
  await assert.rejects(report(o.store), /another prompt or input/);
});

test("a store that cannot be read refuses, for a kept call and for a new one", async (t) => {
  const o = options({ maxCalls: 1 });
  await run(o);
  const manifest = join(o.store, "runs", "r0001", "manifest.json");
  chmodSync(manifest, 0o000);
  t.after(() => chmodSync(manifest, 0o600));
  const unreadable = async () => {
    const out = await run(o);
    assert.deepEqual([out.ended, out.started], ["refused", 0]);
    assert.match(out.reason!, /cannot be read/);
  };
  await unreadable();
  await assert.rejects(report(o.store), /cannot be read/);
  // the first call as one that was interrupted: the next start still reads the store
  writeFileSync(join(o.store, "calls", ids[0]!), "");
  await unreadable();
});

test("an error on the way refuses and gives the store back", async () => {
  const o = options({ maxCalls: 1 });
  const out = await run({
    ...o,
    command: () => {
      throw new Error("boom");
    },
  });
  assert.deepEqual(out, { ended: "refused", started: 0, reason: "boom" });
  assert.equal((await run(o)).started, 1);
});

test("a start that the kit refuses leaves no mark", async () => {
  const o = options({ timeoutMs: 0, maxCalls: 1 });
  const out = await run(o);
  assert.deepEqual([out.ended, out.started], ["refused", 0]);
  assert.deepEqual(readdirSync(join(o.store, "calls")), []);
  assert.equal((await run({ ...o, timeoutMs: 20_000 })).started, 1);
});

test("the file is a command line", () => {
  const script = fileURLToPath(new URL("run.ts", import.meta.url));
  const out = execFileSync(process.execPath, ["--import", "tsx", script, "plan"], {
    encoding: "utf8",
  });
  assert.equal(JSON.parse(out).calls.length, 110);
});

test("plan prints the calls and the approved numbers and starts nothing", () => {
  const p = plan();
  assert.equal(p.calls.length, 110);
  assert.deepEqual(
    [p.estimateTokens, p.stopTokens, p.perCallTokens],
    [1_300_000, 1_950_000, 18_000],
  );
});

test("the command line: run needs model, store and max-calls", async () => {
  const seen: unknown[] = [];
  const pilot = {
    plan: () => "the plan",
    run: async (given: DriveOptions) => {
      seen.push(given);
      const ended = given.maxCalls === 9 ? ("stopped" as const) : ("max-calls" as const);
      return { ended, started: 0 };
    },
    report: async (store: string) => {
      if (store === "bad") throw new Error("no");
      return { store };
    },
  };
  const cli = (line: string) => pilotCli(line.split(" "), pilot, () => {});
  for (const line of [
    "run --model m --store s",
    "run --model m --max-calls 1",
    "run --store s --max-calls 1",
    "report",
    "walk --model m --store s --max-calls 1",
    "run extra --model m --store s --max-calls 1",
    "run --model m --store s --max-calls 1 --force",
  ])
    assert.equal(await cli(line), 2, line);
  assert.equal(seen.length, 0);
  assert.equal(await cli("plan"), 0);
  assert.equal(await cli("report --store s"), 0);
  assert.equal(await cli("report --store bad"), 1);
  assert.equal(await cli("run --model m --store s --max-calls 1"), 0);
  assert.equal(await cli("run --model m --store s --max-calls 9"), 1);
  const line = "run --model m --store s --max-calls 2 --allow-stop a --allow-stop b";
  await cli(`${line} --unknown-run-tokens 7`);
  const last = seen.at(-1) as DriveOptions;
  assert.deepEqual([last.maxCalls, last.allow, last.unknownRunTokens], [2, ["a", "b"], 7]);
  const { program, args } = last.command({} as CallSpec);
  assert.equal(program, "claude");
  assert.equal(args[args.indexOf("--model") + 1], "m");
});

// the last test: it counts what the tests above left behind
test("no process of this test run is left", () => {
  const left = execFileSync("ps", ["-axo", "pid=,command="], {
    encoding: "utf8",
    maxBuffer: 2 ** 25,
  })
    .split("\n")
    .filter((line) => line.includes(MARK));
  assert.deepEqual(left, []);
});
