// ADLC C3 (ex-workflow #62): the shared cases of `planLaunch` and of the grants of a run on Node
// (test/fixtures/adlc/launch-cases.json). scripts/adlc-parity runs the same file on Python.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runCase, type LaunchCase } from "./support/adlc-launch-case-runner.ts";

const FILE = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "fixtures",
  "adlc",
  "launch-cases.json",
);
const file = JSON.parse(readFileSync(FILE, "utf8")) as { cases: LaunchCase[] };

test("every launch case has a name of its own, says why and has a recorded answer", () => {
  const names = file.cases.map((c) => c.name);
  assert.ok(names.length >= 41, `only ${names.length} cases`);
  assert.equal(new Set(names).size, names.length);
  for (const c of file.cases) assert.ok(c.why && c.expect?.totals, c.name);
});

for (const c of file.cases)
  test(`fixture: ${c.name}`, async () => {
    const { ok, codes, extra } = await runCase(c);
    assert.equal(ok, c.expect.ok, JSON.stringify(extra.totals));
    if (!c.expect.ok) assert.deepEqual(codes, c.expect.codes);
    assert.deepEqual(extra.totals, c.expect.totals);
  });

/** The files that a file needs at run time, itself included. Type imports are erased. */
function neededBy(file: string, seen = new Set<string>()): Set<string> {
  if (seen.has(file)) return seen;
  seen.add(file);
  const source = readFileSync(file, "utf8");
  for (const [, from] of source.matchAll(/^(?:import|export) (?!type\b)[^;"]*"(\.[^"\n]+)";$/gm))
    neededBy(path.join(path.dirname(file), from!), seen);
  return seen;
}

test("nothing that the launch runner needs makes a timer: crabpot refuses it", () => {
  const runner = fileURLToPath(new URL("./support/adlc-launch-case-runner.ts", import.meta.url));
  const files = [...neededBy(runner)];
  assert.ok(files.some((f) => f.endsWith(path.join("integration", "launch.ts"))));
  const timed = files.filter((f) => /\bnew AbortController\b/.test(readFileSync(f, "utf8")));
  assert.deepEqual(timed, []);
});

test("the launch runner refuses an unknown op", async () => {
  const c = { ...file.cases[0]!, steps: [{ op: "no-such-op", at: 1 }] };
  await assert.rejects(runCase(c as unknown as LaunchCase), /unknown launch op/);
});
