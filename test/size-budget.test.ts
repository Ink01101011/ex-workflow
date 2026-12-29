import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

type Manifest = { exports: Record<string, unknown> };
type Budget = Record<string, unknown>;

const script = join(process.cwd(), "scripts/size.mjs");
const read = (file: string) => JSON.parse(readFileSync(file, "utf8"));

/** `size.mjs` on a changed copy of the manifest and the budget, in a folder with nothing else. */
function size(change: (pkg: Manifest, budget: Budget) => void, args = ["--entries"]) {
  const pkg: Manifest = read("package.json");
  const budget: Budget = read("size-budget.json");
  change(pkg, budget);
  const dir = mkdtempSync(join(tmpdir(), "exwf-size-"));
  try {
    writeFileSync(join(dir, "package.json"), JSON.stringify(pkg));
    writeFileSync(join(dir, "size-budget.json"), JSON.stringify(budget));
    return spawnSync(process.execPath, [script, ...args], { cwd: dir, encoding: "utf8" });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const ghost = { import: { default: "./dist/ghost/index.mjs" } };

function refused(run: ReturnType<typeof size>, line: string) {
  assert.notEqual(run.status, 0);
  assert.ok(run.stderr.includes(line), run.stderr);
}

test("the budget of this package has a row for every entry and an entry for every row", () => {
  const run = size(() => {});
  assert.equal(run.status, 0, run.stderr);
});

test("an entry without a row is refused by name, with and without --entries", () => {
  for (const args of [["--entries"], []]) {
    const run = size((pkg) => void (pkg.exports["./ghost"] = ghost), args);
    refused(run, 'entry "./ghost" has no row "dist/ghost/index.mjs"');
  }
});

test("an entry without a file to import is refused", () => {
  const run = size((pkg) => void (pkg.exports["./ghost"] = "./dist/ghost/index.mjs"));
  refused(run, 'entry "./ghost" names no file to import');
});

test("a row without an entry is refused", () => {
  const run = size((pkg) => void delete pkg.exports["./scrum"]);
  refused(run, 'row "dist/scrum/index.mjs" has no entry');
});

test("a row that nothing measures is refused", () => {
  const run = size((pkg, budget) => {
    pkg.exports["./ghost"] = ghost;
    budget["dist/ghost/index.mjs"] = 1;
  });
  refused(run, 'row "dist/ghost/index.mjs" is not measured');
});

test("a measured bundle without a row is refused", () => {
  for (const row of ["core+scrum", "schema"])
    refused(
      size((_, budget) => void delete budget[row]),
      `"${row}" is measured and has no row`,
    );
});
