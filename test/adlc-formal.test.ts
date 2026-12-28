// ADLC (ex-workflow #66): the runner of the formal model gives each of its statuses for the right reason,
// and the mapping of the model names what the code, its tests and the model have. A fake tool stands for
// TLC, so no Java is needed here. The recorded runs are about the files that are there now.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
// @ts-expect-error: a script without types
import { driftOf } from "../docs/adlc/formal/drift.mjs";
// @ts-expect-error: a script without types
import { checkFormal, EXIT } from "../scripts/check-formal.mjs";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const FORMAL = "docs/adlc/formal";
const read = (file: string) => readFileSync(path.join(ROOT, file), "utf8");
const sha = (text: string) => createHash("sha256").update(text).digest("hex");

const VERSION = "2026.01.01.000001";
const HEAD = `TLC2 Version ${VERSION} (rev: 0)\\nRunning with 4 workers (OS 1 arm, Vendor 25.0.5 64bit, x).\\n`;
const DONE = "Model checking completed. No error has been found.\\n";
const COUNT = "2,040 states generated, 610 distinct states found, 0 states left on queue.\\n";
const DEPTH = "The depth of the complete state graph search is 32.\\n";
const say = (text: string, code = 0) =>
  `process.stdout.write("${text}"); process.exitCode = ${code};`;

interface Result {
  status: keyof typeof EXIT;
  reason?: string;
  [key: string]: unknown;
}

/** Runs the check with a program that stands for Java, and a jar that has the pinned hash. */
async function check(program: string, more: Record<string, unknown> = {}): Promise<Result> {
  const dir = mkdtempSync(path.join(os.tmpdir(), "adlc-formal-"));
  try {
    const jar = path.join(dir, "fake.jar");
    const fake = path.join(dir, "fake.mjs");
    writeFileSync(jar, "a jar");
    writeFileSync(fake, program);
    const tool = { name: "fake", release: "v0", version: VERSION, sha256: sha("a jar") };
    const java = [process.execPath, fake];
    return await checkFormal({ jar, java, tool, drift: () => [], recorded: dir, ...more });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("holds-within-bounds: the whole space was searched; the result says of what, and with what", async () => {
  const result = await check(say(HEAD + DONE + COUNT + DEPTH));
  assert.equal(result.status, "holds-within-bounds");
  assert.deepEqual([result.states, result.distinctStates, result.depth], [2040, 610, 32]);
  assert.deepEqual(result.model, {
    file: "Lifecycle.tla",
    sha256: sha(read(`${FORMAL}/Lifecycle.tla`)),
  });
  assert.deepEqual(result.config, {
    file: "Lifecycle.cfg",
    sha256: sha(read(`${FORMAL}/Lifecycle.cfg`)),
  });
  assert.deepEqual(result.bounds, {
    Items: "{i1, i2}",
    Runners: "{r1, r2}",
    Actors: "{x, y}",
    MaxAttempts: "2",
    MaxTrouble: "1",
    Off: "{}",
  });
  assert.ok((result.checked as string[]).includes("NoRetryWithoutAPerson"));
  const { version, java, command } = result.tool as Record<string, string>;
  assert.deepEqual([version, java, command], [VERSION, "Vendor 25.0.5", process.execPath]);
});

test("the tool gets the limits, the jar, the configuration and a folder outside the repository", async () => {
  const result = await check(
    `process.stdout.write(JSON.stringify(process.argv.slice(2))); process.exitCode = 9;`,
    { workers: 3, heapMb: 512 },
  );
  const args = JSON.parse(result.output as string) as string[];
  assert.equal(args[0], "-Xmx512m");
  const after = (name: string) => args[args.indexOf(name) + 1]!;
  assert.equal(after("-workers"), "3");
  assert.equal(path.basename(after("-cp")), "fake.jar");
  assert.equal(after("-config"), path.join(ROOT, FORMAL, "Lifecycle.cfg"));
  assert.ok(!after("-metadir").startsWith(ROOT));
});

const VIOLATION =
  "Error: Invariant OneStart is violated.\\nError: The behavior up to this point is:\\n" +
  "State 1: <Initial predicate>\\nx = 1\\n\\nState 2: <Dispatch(r1,i1,1,x) line 5, col 1 to line 6, col 2 of module Lifecycle>\\nx = 2\\n";

for (const [name, text, broken] of [
  ["an invariant", VIOLATION, "OneStart"],
  [
    "a property of steps",
    VIOLATION.replace("Invariant OneStart", "Action property EndIsFinal"),
    "EndIsFinal",
  ],
] as const)
  test(`violated: ${name}, with its name and the steps`, async () => {
    const result = await check(say(HEAD + text + COUNT, 12));
    assert.equal(result.status, "violated");
    assert.equal(result.broken, broken);
    assert.deepEqual(result.steps, ["Dispatch(r1,i1,1,x)"]);
  });

test("inconclusive: the time limit, and the tool is stopped", async () => {
  const text = `Progress(9): 9 states generated (9 s/min), 5 distinct states found (5 ds/min), 3 states left on queue.\\n`;
  const result = await check(`${say(HEAD + text)} setInterval(() => {}, 1000);`, { limitS: 1 });
  assert.equal(result.status, "inconclusive");
  assert.match(result.reason!, /time limit/);
  assert.equal(result.distinctStates, 5);
});

test("inconclusive: the memory limit, or a tool that was killed", async () => {
  const memory = await check(say(`${HEAD}java.lang.OutOfMemoryError: Java heap space\\n`, 1));
  assert.deepEqual(
    [memory.status, memory.reason],
    ["inconclusive", "the memory limit was reached"],
  );
  const killed = await check(`process.kill(process.pid, "SIGKILL"); setInterval(() => {}, 1000);`);
  assert.equal(killed.status, "inconclusive");
});

for (const [name, program, reason] of [
  ["a parse error", say(`${HEAD}***Parse Error***\\n`, 150), /code 150/],
  [
    "another version than the pinned one",
    say((HEAD + DONE + COUNT + DEPTH).replace(VERSION, "1.0")),
    /version 1\.0/,
  ],
  ["nothing printed", "", /version nothing/],
  ["a good end that was not printed", say(HEAD + COUNT + DEPTH), /no result/],
  ["a good end with a bad code", say(HEAD + DONE + COUNT + DEPTH, 1), /code 1 /],
  [
    "states left on the queue",
    say(HEAD + DONE + COUNT.replace(", 0 ", ", 7 ") + DEPTH),
    /no result/,
  ],
  ["no state at all", say(HEAD + DONE + COUNT.replace("610", "0") + DEPTH), /no result/],
  ["no depth", say(HEAD + DONE + COUNT), /no result/],
] as const)
  test(`tool-failure: ${name}`, async () => {
    const result = await check(program);
    assert.equal(result.status, "tool-failure");
    assert.match(result.reason!, reason);
  });

test("tool-failure: no Java, no jar, a jar that is not there, a jar with another hash", async () => {
  const good = say(HEAD + DONE + COUNT + DEPTH);
  for (const [more, reason] of [
    [{ java: [path.join(ROOT, "no-such-java")] }, /Java did not start/],
    [{ jar: undefined }, /no jar: give --jar/],
    [{ jar: path.join(ROOT, "no-such.jar") }, /cannot be read/],
    [{ jar: path.join(ROOT, "package.json") }, /has sha256 [0-9a-f]{64}, not/],
  ] as const) {
    const result = await check(good, more);
    assert.equal(result.status, "tool-failure");
    assert.match(result.reason!, reason);
  }
});

test("tool-failure: a configuration that checks nothing", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "adlc-formal-"));
  try {
    const config = path.join(dir, "Empty.cfg");
    writeFileSync(config, "SPECIFICATION Spec\n\\* INVARIANT OneStart\n");
    const result = await check(say(HEAD + DONE + COUNT + DEPTH), { config });
    assert.deepEqual(
      [result.status, result.reason],
      ["tool-failure", "the configuration checks nothing"],
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("tool-failure: a configuration that would look at less than it seems to", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "adlc-formal-"));
  try {
    const config = path.join(dir, "Small.cfg");
    const good = say(HEAD + DONE + COUNT + DEPTH);
    for (const [more, what] of [
      ["ACTION_CONSTRAINT Init", 'the section "ACTION_CONSTRAINT" is not known here'],
      ["VIEW Init", 'the section "VIEW" is not known here'],
      ["CONSTANT OneEffect <- OneStart", 'the section "CONSTANT" is not known here'],
    ] as const) {
      writeFileSync(config, `${read(CFG)}\n${more}\n`);
      const { status, strange } = await check(good, { config });
      assert.equal(status, "tool-failure");
      assert.ok((strange as string[]).includes(what), what);
    }
    writeFileSync(config, `${read(CFG)}\nACTION_CONSTRAINT Init\n`);
    const expects = ["ACTION_CONSTRAINT"];
    assert.equal((await check(good, { config, expects })).status, "holds-within-bounds");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("tool-failure: another number of states than in the recorded run of the same files", async () => {
  const recorded = mkdtempSync(path.join(os.tmpdir(), "adlc-recorded-"));
  try {
    const good = say(HEAD + DONE + COUNT + DEPTH);
    const before = async (distinctStates: number, model = sha(read(TLA))) => {
      const config = { sha256: sha(read(CFG)) };
      const old = { model: { sha256: model }, config, distinctStates };
      writeFileSync(path.join(recorded, "Lifecycle.json"), JSON.stringify(old));
      return check(good, { recorded });
    };
    assert.equal((await before(610)).status, "holds-within-bounds");
    const { status, reason } = await before(5);
    assert.deepEqual([status, reason], ["tool-failure", "610 states, and 5 in the recorded run"]);
    assert.equal((await before(5, "another")).status, "holds-within-bounds");
  } finally {
    rmSync(recorded, { recursive: true, force: true });
  }
});

test("model-drift: named, and the tool is not started", async () => {
  const result = await check(say(HEAD + DONE + COUNT + DEPTH), { drift: () => ["x is gone"] });
  assert.equal(result.status, "model-drift");
  assert.deepEqual(result.problems, ["x is gone"]);
  assert.equal(result.states, undefined);
});

test("the command: one JSON result and an exit code of its own for each status", () => {
  const run = (...args: string[]) => {
    const env = { ...process.env, EXWF_TLA_JAR: "" };
    const script = path.join(ROOT, "scripts/check-formal.mjs");
    const { stdout, status } = spawnSync(process.execPath, [script, ...args], {
      encoding: "utf8",
      env,
    });
    return { result: JSON.parse(stdout) as Result, status };
  };
  assert.equal(new Set(Object.values(EXIT)).size, 5);
  assert.equal(EXIT["holds-within-bounds"], 0);
  const missing = run();
  assert.match(missing.result.reason!, /no jar/);
  assert.equal(missing.status, EXIT["tool-failure"]);
  // the command line cannot name another hash: a wrong jar never runs
  assert.match(run("--jar", path.join(ROOT, "package.json")).result.reason!, /has sha256/);
  assert.match(run("--workers", "0").result.reason!, /whole number above 0/);
  assert.match(run("--tool", "x").result.reason!, /--tool/);
});

// ---- drift ----------------------------------------------------------

/** The differences when one file reads as if `from` were `to`. */
function driftWith(file: string, from: string | RegExp, to: string): string[] {
  const text = read(file);
  const changed = text.replace(from, to);
  assert.notEqual(changed, text, `${file} does not have ${from}`);
  return driftOf(ROOT, (f: string) => (f === file ? changed : read(f)));
}

test("the mapping names what the code, the tests and the model have", () => {
  assert.deepEqual(driftOf(ROOT), []);
});

const TLA = `${FORMAL}/Lifecycle.tla`;
const MAPPING = `${FORMAL}/mapping.json`;
const CFG = `${FORMAL}/Lifecycle.cfg`;
const OTHER_MODEL =
  "Lifecycle.tla is not the model of the mapping: read what changed, then pin its sha256";
const withBounds = (more: Record<string, string>) =>
  JSON.stringify({ ...JSON.parse(read(MAPPING)).configurations["Lifecycle.cfg"].bounds, ...more });
const TYPES = "src/common/adlc/types.ts";
const RECORD = "src/integration/record.ts";
for (const [name, file, from, to, problem] of [
  [
    "a new item status",
    "src/core/types.ts",
    '| "dropped"',
    '| "dropped" | "paused"',
    'ItemStatus "paused" is not in the mapping',
  ],
  [
    "a new attempt state",
    TYPES,
    '| "crashed";',
    '| "crashed" | "parked";',
    'AttemptState "parked" is not in the mapping',
  ],
  [
    "a new pending state",
    TYPES,
    '"issued" | "running"',
    '"issued" | "running" | "held"',
    'AttemptState "held" is not in the mapping',
  ],
  [
    "a new outcome",
    RECORD,
    '| "left";',
    '| "left" | "lapsed";',
    'AttemptOutcome "lapsed" is not in the mapping',
  ],
  ["an outcome that is gone", RECORD, '| "verified"', "", 'AttemptOutcome "verified" is gone'],
  [
    "a new grant status",
    "src/common/adlc/authorization.ts",
    '| "superseded";',
    '| "superseded" | "paused";',
    'AuthorizationStatus "paused" is not in the mapping',
  ],
  [
    "a refusal code that is gone",
    RECORD,
    '| "stale-lease"',
    "",
    'refusal code "stale-lease" is gone',
  ],
  [
    "a contract code that is gone",
    TYPES,
    '| "stale-evidence"',
    "",
    'refusal code "stale-evidence" is gone',
  ],
  [
    "a function with another name",
    "src/integration/lease.ts",
    /function takeOver\b/,
    "function takeOverNow",
    "src/integration/lease.ts#takeOver is gone",
  ],
  [
    "a field with another name",
    RECORD,
    "  outcome?: AttemptOutcome;",
    "  end?: AttemptOutcome;",
    `${RECORD}#Attempt.outcome is gone`,
  ],
  [
    "a test with another title",
    "src/integration/recover.test.ts",
    "X13: a commit whose",
    "X13: one commit whose",
    'src/integration/recover.test.ts has no test "X13: a commit whose acknowledgement was lost is acknowledged, and nothing is written"',
  ],
  [
    "an action without a test",
    MAPPING,
    /"tests": \[[^\]]*\]/,
    '"tests": []',
    'the action "Dispatch" has no test',
  ],
  [
    "a new action of the model",
    TLA,
    "\\/ Launch(r, a)",
    "\\/ Launch(r, a) \\/ Guess(a)",
    'model action "Guess" is not in the mapping',
  ],
  [
    "an action that the model does not take",
    TLA,
    " \\/ SealLate(a)",
    "",
    'model action "SealLate" is gone',
  ],
  [
    "a new variable of the model",
    TLA,
    "charges |-> 0]",
    "charges |-> 0, luck |-> 0]",
    'model variable "att.luck" is not in the mapping',
  ],
  [
    "a new rule of the model",
    TLA,
    'Rules == {"start-grant"',
    'Rules == {"luck", "start-grant"',
    'model rule "luck" is not in the mapping',
  ],
  [
    "a word that the model does not have",
    MAPPING,
    '"accepted": "accepted"',
    '"accepted": "fine"',
    'AttemptOutcome "accepted" stands for "fine", which the model does not have',
  ],
  [
    "a refusal for a rule that is not there",
    MAPPING,
    /"unknown-attempt": \[[^\]]*\]/,
    '"unknown-attempt": ["luck"]',
    '"unknown-attempt" stands for no rule "luck"',
  ],
  [
    "a property that is not checked any more",
    `${FORMAL}/Lifecycle.cfg`,
    "  OneStart\n",
    "",
    'Lifecycle.cfg: property "OneStart" is gone',
  ],
  [
    "a bound that is not in the mapping",
    `${FORMAL}/Lifecycle.cfg`,
    "CONSTANTS",
    "CONSTRAINT NoEffects\nCONSTANTS",
    'Lifecycle.cfg: constraint "NoEffects" is not in the mapping',
  ],
  [
    "a property that uses what a guard uses",
    TLA,
    "att[a].charges <= 1",
    "att[a].charges <= 1 /\\ SameText(a)",
    'a safety property uses "SameText" of the protocol',
  ],
  [
    "a guard that reads the notes of the model",
    TLA,
    "  /\\ ~att[a].cancel\n",
    "  /\\ ~att[a].cancel /\\ watch[a].ender = None\n",
    "a guard may read the notes: /\\ ~att[a].cancel /\\ watch[a].ender = None",
  ],
  [
    "a guard that reads the notes, on a line with a part that may name them",
    TLA,
    "  /\\ UNCHANGED <<item, host, trouble>>\n",
    "  /\\ watch[a].said.start > 0 /\\ UNCHANGED <<item, host, trouble>>\n",
    "a guard may read the notes: /\\ watch[a].said.start > 0 /\\ UNCHANGED <<item, host, trouble>>",
  ],
  [
    "a guard that reads the notes, before their next value",
    TLA,
    "  /\\ watch' = [watch EXCEPT ![a].last = r]\n",
    "  /\\ watch[a].last # r /\\ watch' = [watch EXCEPT ![a].last = r]\n",
    "a guard may read the notes: /\\ watch[a].last # r /\\ watch' = [watch EXCEPT ![a].last = r]",
  ],
  [
    "a guard that reads the notes by way of a definition",
    TLA,
    "  /\\ ~att[a].cancel\n",
    '  /\\ ~att[a].cancel /\\ Use(a, "start").last = None\n',
    'a guard may read the notes: /\\ ~att[a].cancel /\\ Use(a, "").last = None',
  ],
  [
    "a rule that is off in the real configuration",
    `${FORMAL}/Lifecycle.cfg`,
    "Off = {}",
    'Off = {"fence"}',
    `Lifecycle.cfg: bounds is ${withBounds({ Off: '{"fence"}' })}, which is not pinned`,
  ],
  [
    "smaller bounds",
    CFG,
    "MaxAttempts = 2",
    "MaxAttempts = 0",
    `Lifecycle.cfg: bounds is ${withBounds({ MaxAttempts: "0" })}, which is not pinned`,
  ],
  [
    "a specification without fairness",
    `${FORMAL}/Ends.cfg`,
    /SPECIFICATION \w+/,
    "SPECIFICATION Spec",
    'Ends.cfg: specification is ["Spec"], which is not pinned',
  ],
  ["no symmetry", CFG, /SYMMETRY \w+\n/, "", "Lifecycle.cfg: symmetry is [], which is not pinned"],
  [
    "a constraint on steps",
    CFG,
    "CONSTANTS",
    "ACTION_CONSTRAINT Init\nCONSTANTS",
    'Lifecycle.cfg: the section "ACTION_CONSTRAINT" is not known here',
  ],
  [
    "a view",
    CFG,
    "CONSTANTS",
    "VIEW Init\nCONSTANTS",
    'Lifecycle.cfg: the section "VIEW" is not known here',
  ],
  [
    "another definition for a property",
    CFG,
    "CONSTANTS",
    "CONSTANTS\n  OneEffect <- OneStart",
    "Lifecycle.cfg: a definition is replaced with <-",
  ],
  [
    "a value for a property, however it is written",
    CFG,
    "CONSTANTS",
    "CONSTANTS\nOneEffect=TRUE",
    `Lifecycle.cfg: bounds is ${JSON.stringify({ OneEffect: "TRUE", ...JSON.parse(withBounds({})) })}, which is not pinned`,
  ],
  [
    "a constant that cannot be read",
    CFG,
    "Off = {}",
    "Off = {} [x]",
    'Lifecycle.cfg: "[x]" is no constant with a value',
  ],
  [
    "a comment over more than one line",
    CFG,
    "CONSTANTS",
    "(* x *)\nCONSTANTS",
    "Lifecycle.cfg: a comment (* *) may hide a section",
  ],
  ["a property that is always true", TLA, /^OneEffect ==.*$/m, "OneEffect == TRUE", OTHER_MODEL],
  [
    "a step that is never taken",
    TLA,
    /^Commit\(r, a\) ==$/m,
    "Commit(r, a) == FALSE /\\",
    OTHER_MODEL,
  ],
] as const)
  test(`drift: ${name}`, () => {
    assert.ok(driftWith(file, from, to).includes(problem), problem);
  });

test("drift: a file that is gone", () => {
  const problems = driftOf(ROOT, (f: string) => {
    if (f === "src/integration/fence.ts") throw new Error("ENOENT");
    return read(f);
  }) as string[];
  assert.ok(problems.includes("the file src/integration/fence.ts is gone"));
});

test("drift: an event with another name", () => {
  const problems = driftOf(ROOT, (f: string) =>
    f === MAPPING ? read(f) : read(f).replaceAll("accounting.corrected", "accounting.fixed"),
  ) as string[];
  assert.deepEqual(problems, ['the event "accounting.corrected" is gone']);
});

// ---- the recorded runs ----------------------------------------------

const { configurations, ...lists } = JSON.parse(read(MAPPING));
for (const [config, { checks, constraints }] of Object.entries<{
  checks: "properties" | "liveness";
  constraints: string[];
}>(configurations))
  test(`the recorded run of ${config} is of the files that are there, and says no more than it may`, () => {
    const { model, ...result } = JSON.parse(
      read(`${FORMAL}/results/${config.replace(".cfg", ".json")}`),
    );
    assert.equal(result.status, "holds-within-bounds");
    assert.equal(
      model.sha256,
      sha(read(TLA)),
      "the model has changed: run scripts/check-formal.mjs again",
    );
    assert.equal(result.config.sha256, sha(read(`${FORMAL}/${config}`)));
    assert.equal(result.tool.sha256, JSON.parse(read(`${FORMAL}/tool.json`)).sha256);
    assert.equal(result.bounds.Off, "{}");
    assert.deepEqual(result.checked, Object.keys(lists[checks]));
    assert.deepEqual(result.constraints, constraints);
  });
