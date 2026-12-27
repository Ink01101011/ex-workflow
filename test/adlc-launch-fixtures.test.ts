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
  assert.ok(names.length >= 38, `only ${names.length} cases`);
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

test("the launch runner refuses an unknown op", async () => {
  const c = { ...file.cases[0]!, steps: [{ op: "no-such-op", at: 1 }] };
  await assert.rejects(runCase(c as unknown as LaunchCase), /unknown launch op/);
});
