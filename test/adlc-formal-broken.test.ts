// ADLC (ex-workflow #66): the files of the broken models are those of the models that are there, and the
// runner of the broken models says ok only when each is violated as it has to be. A fake tool stands for
// TLC, so no Java is needed here. test/adlc-formal-traces.test.ts plays the traces on the code.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
// @ts-expect-error: a script without types
import { BROKEN, changesOf, configOf } from "../docs/adlc/formal/broken.mjs";
// @ts-expect-error: a script without types
import { fixtureOf, stepsOf, textOf } from "../docs/adlc/formal/traces.mjs";
// @ts-expect-error: a script without types
import { checkBroken } from "../scripts/check-formal.mjs";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const FORMAL = path.join(ROOT, "docs/adlc/formal");
const FIXTURES = path.join(ROOT, "test/fixtures/adlc/formal");
const NAMES = Object.keys(BROKEN);
const read = (...file: string[]) => readFileSync(path.join(...file), "utf8");
const sha = (text: string) => createHash("sha256").update(text).digest("hex");

test("the fixtures and counterexamples are those of the models that are there", () => {
  const files = (dir: string) => readdirSync(dir).map((f) => path.parse(f).name);
  assert.deepEqual(files(FIXTURES).sort(), [...NAMES].sort());
  assert.deepEqual(files(path.join(FORMAL, "counterexamples")).sort(), [...NAMES].sort());
  for (const name of NAMES) {
    const text = read(FIXTURES, `${name}.json`);
    const fixture = JSON.parse(text);
    const hint = `run scripts/check-formal.mjs --broken ${name} --record`;
    assert.equal(fixture.name, name);
    for (const [file, hash] of Object.entries(fixture.models))
      assert.equal(hash, sha(read(FORMAL, file)), hint);
    assert.deepEqual(Object.keys(fixture.models), ["Lifecycle.tla", "Broken.tla", "Lifecycle.cfg"]);
    const actions = stepsOf(fixture).map((x: { action: string }) => x.action);
    assert.equal(actions.lastIndexOf(BROKEN[name].product.step), fixture.at - 1, hint);
    assert.equal(text, textOf(fixture), hint);
    const page = read(FORMAL, "counterexamples", `${name}.txt`);
    for (const line of [...changesOf(BROKEN[name]), `${BROKEN[name].breaks} does not hold after:`])
      assert.ok(page.includes(`${line}\n`), hint);
    const steps = [...page.matchAll(/^ +\d+\. (\w+)/gm)].map(([, action]) => action);
    assert.deepEqual(steps, actions, hint);
  }
});

test("each rule of the model has a broken model", () => {
  const { rules } = JSON.parse(read(FORMAL, "mapping.json"));
  assert.deepEqual(new Set(NAMES.map((n) => BROKEN[n].off)), new Set(Object.keys(rules)));
});

test("a configuration without Off or without a bound that is to change is refused", () => {
  assert.throws(() => configOf(BROKEN["fence"], "CONSTANTS"), /no Off/);
  const bounds = { Luck: "3" };
  assert.throws(() => configOf({ off: "fence", bounds }, "CONSTANTS\n  Off = {}\n"), /Luck/);
});

test("the configuration of a broken model has its bounds, its lead and its property, and no other", () => {
  const cfg = "SYMMETRY S\nCONSTANTS\n  A = 1\n  Off = {}\nINVARIANTS\n  X\nPROPERTIES\n  Y\n";
  const off = "fence";
  assert.equal(configOf({ off }, cfg), cfg.replace("{}", '{"fence"}'));
  assert.equal(
    configOf({ off, bounds: { A: "2" }, lead: "L", property: "P" }, cfg),
    'SYMMETRY S\nACTION_CONSTRAINT L\nCONSTANTS\n  A = 2\n  Off = {"fence"}\nPROPERTIES\n  P\n',
  );
});

test("a trace: a line holds what changed, and the whole state is built again", () => {
  const change = (more: object, host: object) => ({
    item: { ...state.item, i2: { status: "todo", stage: "work", subject: 0 } },
    att: [{ ...EMPTY, ...more }, EMPTY],
    host: [{ ...HOST, ...host }, HOST],
  });
  const states = [
    change({}, {}),
    change({ state: "running", start: "issued" }, {}),
    change({ state: "running", start: "issued", receipt: true }, { begun: 1 }),
  ];
  const context = [{ a: 1, grant: "start" }, { a: 1 }];
  const action = ["Decide", "Guess"].map((name, k) => [
    [k + 1, states[k]],
    { name, context: context[k] },
    [k + 2, states[k + 1]],
  ]);
  const trace = { counterexample: { action } };
  const fixture = fixtureOf("x", "Guess", {}, trace);
  assert.deepEqual(fixture.steps, [
    "Decide(a=1, grant=start, word=issued) => 1.state=running, 1.start=issued",
    "Guess(a=1) => 1.receipt=true, 1.begun=1",
  ]);
  assert.equal(fixture.at, 2);
  const [first, second] = stepsOf(fixture);
  assert.deepEqual(first.with, { a: 1, grant: "start", word: "issued" });
  assert.deepEqual(first.after.items, {
    i1: { status: "todo", stage: "work", subject: 0 },
    i2: { status: "todo", stage: "work", subject: 0 },
  });
  assert.equal(second.after.attempts.length, 1);
  const { receipt, begun, start, charges } = second.after.attempts[0];
  assert.deepEqual([receipt, begun, start, charges], [true, 1, "issued", 0]);
  assert.throws(() => fixtureOf("x", "Commit", {}, trace), /x has no step Commit/);
  // a text that looks like a number would come back as one
  const odd = change({ state: "running", outcome: "7" }, {});
  const last = [[1, states[0]], { name: "Guess", context: {} }, [2, odd]];
  const counterexample = { action: [last] };
  assert.throws(
    () => fixtureOf("x", "Guess", {}, { counterexample }),
    /do not give its last state back/,
  );
  assert.throws(() => stepsOf({ ...fixture, steps: ["Guess"] }), /this is no step/);
  assert.throws(
    () => stepsOf({ ...fixture, steps: ["Guess() => 1.luck=1"] }),
    /there is no 1.luck/,
  );
  assert.throws(
    () => stepsOf({ ...fixture, steps: ["Guess() => 3.begun=1"] }),
    /there is no 3.begun/,
  );
});

// ---- the runner of the broken models, with a program that stands for Java

const VERSION = "2026.01.01.000001";
interface Checked {
  ok: boolean;
  results: { name: string; ok: boolean; status: string; steps?: string[] }[];
}
/** `says`: what the tool prints for a configuration, and its exit code; it writes the given trace. */
async function check(says: string, code: number, more: object = {}): Promise<Checked> {
  const dir = mkdtempSync(path.join(os.tmpdir(), "adlc-broken-"));
  try {
    const [jar, fake] = [path.join(dir, "fake.jar"), path.join(dir, "fake.mjs")];
    writeFileSync(jar, "a jar");
    writeFileSync(
      fake,
      `import { readFileSync, writeFileSync } from "node:fs";
       const after = (name, n = 1) => process.argv[process.argv.indexOf(name) + n];
       const off = readFileSync(after("-config"), "utf8").match(/Off = \\{"(.*)"\\}/)[1];
       if (after("-workers") !== "1" || process.argv.at(-1) !== "Broken.tla") throw new Error("args");
       writeFileSync(after("-dumpTrace", 2), ${JSON.stringify(JSON.stringify(TRACE))});
       process.stdout.write("TLC2 Version ${VERSION}\\n" + ${JSON.stringify(says)}.replace("OFF", off));
       process.exitCode = ${code};`,
    );
    const tool = { name: "fake", release: "v0", version: VERSION, sha256: sha("a jar") };
    const java = [process.execPath, fake];
    return await checkBroken({ jar, java, tool, drift: () => [], names: ["fence"], ...more });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
const EMPTY = {
  state: "none",
  outcome: "none",
  start: "none",
  effect: "none",
  receipt: false,
  charges: 0,
};
const HOST = { begun: 0, effects: 0, acked: false };
const state = {
  item: { i1: { status: "todo", stage: "work", subject: 0 } },
  att: [EMPTY],
  host: [HOST],
};
const TRACE = {
  counterexample: {
    action: [[[1, state], { name: "EndUnstarted", context: { r: "r1", a: 1 } }, [2, state]]],
  },
};
const violated = (what: string) =>
  `Error: ${what} is violated.\nState 1: <Initial predicate>\nState 2: <EndUnstarted(r1,1) line 1, col 1>\n"CounterExample written: x.json"\n9 states generated, 5 distinct states found, 1 states left on queue.\n`;
const HOLDS =
  "Model checking completed. No error has been found.\n9 states generated, 5 distinct states found, 0 states left on queue.\nThe depth of the complete state graph search is 3.\n";

test("--broken: ok only when each model is violated by the property of its rule", async () => {
  const good = await check(violated("Invariant EndedByItsHolder"), 12);
  assert.equal(good.ok, true);
  assert.deepEqual(good.results[0]!.steps, ["EndUnstarted(r1,1)"]);
  for (const [says, code, status] of [
    [violated("Invariant OneStart"), 12, "violated"],
    [HOLDS, 0, "holds-within-bounds"],
    ["", 1, "tool-failure"],
  ] as const) {
    const bad = await check(says, code);
    assert.deepEqual([bad.ok, bad.results[0]!.status], [false, status]);
  }
  // one that is not violated is enough, and none at all is no answer
  const both = await check(violated("Invariant EndedByItsHolder"), 12, {
    names: ["fence", "seal"],
  });
  assert.deepEqual([both.ok, both.results.map((r) => r.ok)], [false, [true, false]]);
  assert.equal((await check("", 0, { names: [] })).ok, false);
});

test("--record: writes the counterexample with its command, and the fixture; not of a bad run", async () => {
  const record = mkdtempSync(path.join(os.tmpdir(), "adlc-record-"));
  try {
    const dirs = ["docs/adlc/formal/counterexamples", "test/fixtures/adlc/formal"];
    for (const dir of dirs) mkdirSync(path.join(record, dir), { recursive: true });
    await check(violated("Invariant OneStart"), 12, { record });
    assert.deepEqual(
      dirs.map((d) => readdirSync(path.join(record, d))),
      [[], []],
    );
    await check(violated("Invariant EndedByItsHolder"), 12, { record });
    const text = read(record, dirs[0]!, "fence.txt");
    assert.match(text, /^\$ node scripts\/check-formal\.mjs --broken fence\n/);
    assert.match(
      text,
      /Off = \{"fence"\}\nEndedByItsHolder does not hold after:\n {2}1\. EndUnstarted/,
    );
    assert.doesNotMatch(text, /State|states generated|written/);
    const fixture = JSON.parse(read(record, dirs[1]!, "fence.json"));
    assert.deepEqual([fixture.name, fixture.at, fixture.steps.length], ["fence", 1, 1]);
  } finally {
    rmSync(record, { recursive: true, force: true });
  }
});

test("the command: exit 1 when not every model is violated; --broken and --record have their place", () => {
  const run = (...args: string[]) => {
    const script = path.join(ROOT, "scripts/check-formal.mjs");
    const env = { ...process.env, EXWF_TLA_JAR: "" };
    const done = spawnSync(process.execPath, [script, ...args], { encoding: "utf8", env });
    return [done.status, JSON.parse(done.stdout)] as const;
  };
  const [status, { ok, results }] = run("--broken", "all");
  assert.deepEqual([status, ok, results.length], [1, false, NAMES.length]);
  assert.match(results[0].reason, /no jar/);
  assert.match(run("--broken", "luck")[1].reason, /--broken is "all" or one of start-grant/);
  for (const args of [["--record"], ["--broken", "all", "--config", "x.cfg"]])
    assert.match(run(...args)[1].reason, /--record goes with --broken/);
});
