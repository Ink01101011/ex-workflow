// ADLC (ex-workflow #66): the optional verifier profile. The JSON results of scripts/check-formal.mjs are
// mapped to what a host reports, and only a full pass opens a real gate. No model checker is run here: the
// passes are the recorded results, the rest comes from the runner with a program that stands for TLC.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  ARTIFACT,
  COMMIT,
  sampleAttempt,
  sampleDispatch,
  sampleReport,
} from "../src/common/adlc/fixtures.ts";
import { readProfile } from "../src/common/profiles/read.ts";
import { acceptExecution } from "../src/interface/evidence-state.ts";
import { bindingOf, HARNESS, HOSTS, must, Run, site } from "../src/interface/profiles.fixtures.ts";
import { drive } from "../src/methodologies/drive/index.ts";
import { methodologyFactory } from "../src/registry.ts";
// @ts-expect-error: a script without types
import { formalEvidence, harnessDigest, harnessFiles } from "../scripts/adlc-formal-evidence.mjs";
// @ts-expect-error: a script without types
import { checkFormal, EXIT } from "../scripts/check-formal.mjs";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const FORMAL = "docs/adlc/formal";
const read = (file: string) => readFileSync(path.join(ROOT, file), "utf8");
const json = (file: string) => JSON.parse(read(file));
const sha = (text: string) => createHash("sha256").update(text).digest("hex");

const RECORDED: any[] = readdirSync(path.join(ROOT, FORMAL, "results")).map((f) =>
  json(`${FORMAL}/results/${f}`),
);
const DIGEST: string = harnessDigest();

// ---- results of the runner ------------------------------------------

const VERSION = "2026.01.01.000001";
const HEAD = `TLC2 Version ${VERSION} (rev: 0)\n`;
const COUNT = "20 states generated, 6 distinct states found, 0 states left on queue.\n";

/** A real result of the runner; `output` is what the stand-in for TLC prints. */
async function ran(output: string, code: number, more: object = {}): Promise<any> {
  const dir = mkdtempSync(path.join(os.tmpdir(), "adlc-profile-"));
  try {
    const jar = path.join(dir, "fake.jar");
    const fake = path.join(dir, "fake.mjs");
    writeFileSync(jar, "a jar");
    writeFileSync(
      fake,
      `process.stdout.write(${JSON.stringify(output)}); process.exitCode = ${code};`,
    );
    const tool = { name: "fake", release: "v0", version: VERSION, sha256: sha("a jar") };
    const java = [process.execPath, fake];
    return await checkFormal({ jar, java, tool, drift: () => [], recorded: dir, ...more });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
const violated = () => ran(`${HEAD}Error: Invariant OneStart is violated.\n${COUNT}`, 12);
const inconclusive = () => ran(`${HEAD}java.lang.OutOfMemoryError: Java heap space\n`, 1);
const toolFailure = () => ran(`${HEAD}***Parse Error***\n`, 150);
const drifted = () => ran(HEAD, 0, { drift: () => ["x is gone"] });

/** The recorded passes with the first one changed. */
const withFirst = (change: (r: any) => void) => {
  const results = structuredClone(RECORDED);
  change(results[0]);
  return results;
};

// ---- the profile ----------------------------------------------------

test("the profile is one valid check row, outside the class examples", () => {
  const profile = must(readProfile(json(`${FORMAL}/verifier-profile.json`)));
  assert.deepEqual(profile.practices, [{ kind: "check", evidence: "formal-model" }]);
});

test("opt-in: not in ci, not in the package", () => {
  const { scripts, files } = json("package.json");
  assert.doesNotMatch(JSON.stringify(scripts), /formal/);
  assert.deepEqual(
    files.filter((f: string) => /^(docs|scripts)/.test(f)),
    [],
  );
});

// ---- the mapping ----------------------------------------------------

test("a full pass is the recorded result of every configuration", () => {
  const { ok, value } = formalEvidence(RECORDED);
  assert.ok(ok);
  assert.deepEqual(value, {
    state: "completed",
    result: "succeeded",
    evidence: [{ kind: "formal-model", result: "succeeded", harnessDigest: DIGEST }],
  });
});

test("each status of the runner has its outcome, and there is no sixth", async () => {
  const results = await Promise.all([violated(), inconclusive(), toolFailure(), drifted()]);
  const seen = ["holds-within-bounds", ...results.map((r) => r.status)];
  assert.equal(seen.length, Object.keys(EXIT).length);
  assert.deepEqual(new Set(seen), new Set(Object.keys(EXIT)));
  const [v, i, t, d] = results.map((r) => formalEvidence([r]));
  assert.deepEqual([v.value.state, v.value.result], ["completed", "failed"]);
  assert.equal(v.value.evidence[0].result, "failed");
  assert.deepEqual([i.value.state, i.value.result], ["completed", "inconclusive"]);
  assert.equal(i.value.evidence[0].result, "inconclusive");
  assert.deepEqual([t.value.state, t.value.result, t.value.evidence], ["crashed", undefined, []]);
  assert.equal(t.value.error.class, "tool-error");
  assert.deepEqual([d.ok, d.value], [false, undefined]);
  assert.match(d.reason, /behind the code/);
});

const outcomeWith = (more: unknown[]) => formalEvidence([...RECORDED, ...more]).value;

test("among several results the worst one decides", async () => {
  const [v, i, t] = await Promise.all([violated(), inconclusive(), toolFailure()]);
  assert.equal(outcomeWith([i]).result, "inconclusive");
  assert.equal(outcomeWith([i, t]).state, "crashed");
  assert.equal(outcomeWith([i, t, v]).result, "failed");
  // the order of the list says nothing
  assert.equal(formalEvidence([v, t, i, ...RECORDED]).value.result, "failed");
  assert.equal(formalEvidence([t, i, ...RECORDED]).value.state, "crashed");
});

for (const [name, results, reason] of [
  ["no list", RECORDED[0], /no list of results/],
  ["an empty list", [], /no list of results/],
  ["null", [null], /unknown status/],
  ["a text", ["holds-within-bounds"], /unknown status/],
  ["no status", [{}], /unknown status/],
  ["a status of another tool", [...RECORDED, { status: "passed" }], /unknown status/],
  ["a name that every object has", [{ status: "toString" }], /unknown status/],
  ["the summary of --broken", [{ ok: true, results: [] }], /unknown status/],
  ["one configuration less", RECORDED.slice(1), /no pass of /],
  ["a bare pass", [{ status: "holds-within-bounds" }], /another model/],
  ["another model", withFirst((r) => (r.model.file = "Broken.tla")), /another model/],
  ["an older model", withFirst((r) => (r.model.sha256 = sha("old"))), /another model/],
  ["another configuration", withFirst((r) => (r.config.file = "No.cfg")), /configuration/],
  ["a changed configuration", withFirst((r) => (r.config.sha256 = sha("x"))), /configuration/],
  ["another jar", withFirst((r) => (r.tool.sha256 = sha("x"))), /another tool/],
  ["another version of the tool", withFirst((r) => (r.tool.version = "1")), /another tool/],
  ["states left", withFirst((r) => (r.statesLeft = 7)), /not searched/],
  ["no state", withFirst((r) => (r.distinctStates = 0)), /not searched/],
  ["no depth", withFirst((r) => delete r.depth), /not searched/],
] as const)
  test(`refused: ${name}`, () => {
    const mapped = formalEvidence(results);
    assert.deepEqual([mapped.ok, mapped.value], [false, undefined]);
    assert.match(mapped.reason, reason);
  });

test("the harness digest is of every file that makes a result", () => {
  assert.match(DIGEST, /^sha256:[0-9a-f]{64}$/);
  const files: string[] = harnessFiles();
  const cfgs = readdirSync(path.join(ROOT, FORMAL)).filter((f) => f.endsWith(".cfg"));
  for (const f of [...cfgs, "Lifecycle.tla", "mapping.json", "tool.json", "drift.mjs"])
    assert.ok(files.includes(`${FORMAL}/${f}`), f);
  assert.ok(files.includes("scripts/check-formal.mjs"));
  assert.ok(files.includes("scripts/adlc-formal-evidence.mjs"));
  const copy = mkdtempSync(path.join(os.tmpdir(), "adlc-harness-"));
  try {
    for (const f of files) cpSync(path.join(ROOT, f), path.join(copy, f), { recursive: true });
    assert.equal(harnessDigest(copy), DIGEST);
    for (const f of files) {
      writeFileSync(path.join(copy, f), `${read(f)} `);
      assert.notEqual(harnessDigest(copy), DIGEST, f);
      writeFileSync(path.join(copy, f), read(f));
    }
  } finally {
    rmSync(copy, { recursive: true, force: true });
  }
});

test("the command: exit 0 for a full pass only", () => {
  const script = path.join(ROOT, "scripts/adlc-formal-evidence.mjs");
  const run = (...args: string[]) => {
    const { stdout, status } = spawnSync(process.execPath, [script, ...args], {
      encoding: "utf8",
    });
    return { out: JSON.parse(stdout), status };
  };
  const recorded = readdirSync(path.join(ROOT, FORMAL, "results")).map((f) =>
    path.join(ROOT, FORMAL, "results", f),
  );
  assert.equal(run(...recorded).status, 0);
  assert.equal(run(...recorded.slice(1)).status, 1);
  const missing = run(path.join(ROOT, "no-such.json"));
  assert.deepEqual([missing.status, missing.out.ok], [1, false]);
  assert.deepEqual(run("--harness").out, { harnessDigest: DIGEST });
});

// ---- the gate -------------------------------------------------------

const { flowOf } = site(methodologyFactory, drive, readFileSync);
const PROFILE = must(readProfile(json(`${FORMAL}/verifier-profile.json`)));

/** A feature at the guarded gate with all else that its plan asks at low risk. */
function atGate(): Run {
  const flow = flowOf("kanban");
  const base = bindingOf(flow);
  const binding = bindingOf(flow, {
    profiles: [...base.profiles, PROFILE],
    active: [...base.active, "formal-model@1"],
    harness: { ...base.harness, "formal-model": [DIGEST] as any },
  });
  const run = new Run(flow, { binding });
  return run.plan().ground().toGate().proof("low", ["test-run"]);
}

let runs = 0;
/** What the host does with a mapping: a run of its own, reported as the mapping says. */
function report(run: Run, mapped: any): void {
  assert.ok(mapped.ok, mapped.reason);
  const { state, result, error, evidence } = mapped.value;
  const who = run.worker;
  const attemptId = `formal-${++runs}`;
  const workflowRevision = `seq:${run.s.events.at(-1)!.seq}`;
  run.sent(who, attemptId);
  const dispatch = sampleDispatch() as any;
  const attempt = sampleAttempt() as any;
  const r = sampleReport() as any;
  for (const x of [dispatch.identity, r.identity])
    Object.assign(x, who, { attemptId, itemId: run.id });
  Object.assign(attempt.ref, { attemptId, itemId: run.id });
  dispatch.brief.item.id = run.id;
  dispatch.revisions.workflowRevision = workflowRevision;
  dispatch.reservation.key = `run-1/d-1/${attemptId}`;
  const [sample] = r.evidence;
  delete sample.verifier;
  r.evidence = evidence.map((e: object) => ({
    ...sample,
    ...e,
    ref: `ci/${attemptId}`,
    attemptId,
    commit: COMMIT,
    artifactDigest: ARTIFACT,
  }));
  Object.assign(r, { state, ...(error ? { error } : {}) });
  if (result === undefined) delete r.result;
  else r.result = result;
  const ctx = { dispatch, attempt, trustedHosts: HOSTS };
  run.s = must(acceptExecution(run.s, r, ctx as never, "2026-12-18T00:20:00.000Z")).state;
}

const shut = (run: Run, why: RegExp) => {
  assert.throws(() => run.finish(), why);
  assert.equal(run.passed, false);
};

test("gate: a full pass opens it", () => {
  const run = atGate();
  report(run, formalEvidence(RECORDED));
  assert.equal(run.finish().passed, true);
});

test("gate: shut without the evidence", () => {
  shut(atGate(), /"formal-model" is missing/);
});

for (const [name, result, why] of [
  ["violated", violated, /"formal-model" says failed/],
  ["inconclusive", inconclusive, /"formal-model" says inconclusive/],
  ["tool-failure", toolFailure, /the last run ended crashed/],
] as const)
  test(`gate: shut on ${name}, also after an earlier full pass`, async () => {
    const mapped = formalEvidence([await result()]);
    const alone = atGate();
    report(alone, mapped);
    shut(alone, why);
    const later = atGate();
    report(later, formalEvidence(RECORDED));
    report(later, mapped);
    shut(later, why);
  });

test("gate: a pass on a harness that is not pinned does not open it", () => {
  const run = atGate();
  const mapped = structuredClone(formalEvidence(RECORDED));
  mapped.value.evidence[0].harnessDigest = HARNESS;
  report(run, mapped);
  shut(run, /"formal-model" ran on a harness that is not pinned/);
});
