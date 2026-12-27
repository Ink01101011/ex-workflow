// ADLC C5 (ex-workflow #61): every negative case of the spec table is named by a test title. A new
// row without a test is red. This checks names only; that a test is red without its guard is proven
// where the test is written.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (file: string) => readFileSync(path.join(ROOT, file), "utf8");

/** Rows no test of this repository can hold, with who owes it. */
const OPEN: Record<string, string> = {
  N67: "two real processes: C3-9",
  N68: "interception on a real host: C1 (bantamkit #377), C3-H",
};

/** The test files of ADLC: other areas number their cases too, and those must not count. */
const ADLC =
  /^(src\/common\/adlc\/|src\/interface\/(authorization|config-events|evidence|trusted-evidence)|test\/adlc-)/;
const SELF = "test/adlc-coverage.test.ts";

function testFiles(dir: string): string[] {
  return readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap((entry) => {
    const file = `${dir}/${entry.name}`;
    if (entry.isDirectory()) return testFiles(file);
    return file.endsWith(".test.ts") ? [file] : [];
  });
}

/** The first argument of each `test(...)` call; of a template only its fixed parts. */
function titlesOf(file: string, text: string): string[] {
  const out: string[] = [];
  const visit = (n: ts.Node): void => {
    if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === "test") {
      const title = n.arguments[0];
      if (title && ts.isStringLiteralLike(title)) out.push(title.text);
      else if (title && ts.isTemplateExpression(title))
        out.push([title.head.text, ...title.templateSpans.map((s) => s.literal.text)].join(" "));
    }
    ts.forEachChild(n, visit);
  };
  visit(ts.createSourceFile(file, text, ts.ScriptTarget.Latest));
  return out;
}

const specRows = (spec: string): string[] =>
  [...spec.matchAll(/^\| (N\d+) \|/gm)].map((m) => m[1]!);
const named = (titles: string[]) => new Set(titles.flatMap((t) => t.match(/\bN\d+\b/g) ?? []));
const unnamed = (rows: string[], titles: string[]) => {
  const have = named(titles);
  return rows.filter((row) => !have.has(row) && !Object.hasOwn(OPEN, row));
};

const files = [...testFiles("src"), ...testFiles("test")].filter((f) => ADLC.test(f) && f !== SELF);
// the titles of test/adlc-fixtures.test.ts are the names of the shared cases
const cases = JSON.parse(read("test/fixtures/adlc/cases.json")) as { cases: { name: string }[] };
const titles = [...files.flatMap((f) => titlesOf(f, read(f))), ...cases.cases.map((c) => c.name)];
const rows = specRows(read("docs/adlc/specs/C5-spec.md"));

test("the spec table is read in full: N1 to its last row, without a gap or a repeat", () => {
  assert.ok(rows.length >= 72, `only ${rows.length} rows found`);
  // no Array#toSorted: the tests run on Node 18
  // oxlint-disable-next-line unicorn/no-array-sort
  const numbers = rows.map((r) => Number(r.slice(1))).sort((a, b) => a - b);
  assert.deepEqual(
    numbers,
    numbers.map((_, i) => i + 1),
  );
});

test("every negative case of the spec is named by a test title, or is listed as open", () => {
  assert.ok(files.length >= 10, `only ${files.length} test files found`);
  assert.deepEqual(unnamed(rows, titles), []);
});

test("an open row is a row of the spec and no test claims it", () => {
  const have = named(titles);
  for (const [row, owner] of Object.entries(OPEN)) {
    assert.ok(rows.includes(row), `${row} is not in the spec`);
    assert.ok(!have.has(row), `${row} has a test now: take it off the open list (${owner})`);
  }
});

test("the check is red for a row without a title, and only a title counts", () => {
  assert.deepEqual(unnamed(["N1", "N2", "N67"], ["N1: x"]), ["N2"]);
  assert.deepEqual(unnamed(["N1"], ["N10, N11: x"]), ["N1"]);
  const source = '// N1\nconst N2 = 1;\ntest("N3 a", f);\ntest(`N4 ${x}: N5`, f);\nit("N6", f);';
  assert.deepEqual([...named(titlesOf("x.ts", source))], ["N3", "N4", "N5"]);
  assert.deepEqual(specRows("| N7 | a |\ntext N8 |\n| P1 | b |"), ["N7"]);
});
