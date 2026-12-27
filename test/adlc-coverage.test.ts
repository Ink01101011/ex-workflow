// ADLC C5 (ex-workflow #61): every case of the spec tables, negative (N) and positive (P), is named
// by a test title, and the test the table cites is there. A new row without a test is red. This
// checks names only; that a test is red without its guard is proven where the test is written.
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

/** Cases whose test names them in a comment or a message and not in its title. */
const INSIDE: Record<string, [string, string]> = {
  P16: [
    "src/interface/authorization-events.test.ts",
    "N80: the host tells which event may have changed its facts; only false says no",
  ],
  P24: [
    "src/interface/untrusted-passes.test.ts",
    "N109: an item that is added behind a guarded gate",
  ],
};

/** The test files of ADLC: other areas number their cases too, and those must not count. */
const ADLC =
  /^(src\/common\/adlc\/|src\/interface\/(authorization|config-events|evidence|trusted-evidence|untrusted-passes)|test\/adlc-)/;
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
  [...spec.matchAll(/^\| ([NP]\d+) \|/gm)].map((m) => m[1]!);
const named = (titles: string[]) => new Set(titles.flatMap((t) => t.match(/\b[NP]\d+\b/g) ?? []));
const unnamed = (rows: string[], titles: string[]) => {
  const have = named(titles);
  return rows.filter(
    (row) => !have.has(row) && !Object.hasOwn(OPEN, row) && !Object.hasOwn(INSIDE, row),
  );
};

/** The proofs a row cites in its last cell: `file` "title", once or more. */
const cited = (spec: string): { row: string; proofs: [string, string][] }[] =>
  [...spec.matchAll(/^\| ([NP]\d+) \|.*\| ([^|]*) \|$/gm)].map((m) => ({
    row: m[1]!,
    proofs: [...m[2]!.matchAll(/`([^`]+\.(?:ts|json))` "([^"]+)"/g)].map((p) => [p[1]!, p[2]!]),
  }));
/** A title as `titlesOf` reads it: of a template only its fixed parts. */
const fixed = (title: string) => title.replace(/\$\{[^}]*\}/g, " ");

const files = [...testFiles("src"), ...testFiles("test")].filter((f) => ADLC.test(f) && f !== SELF);
// the titles of test/adlc-fixtures.test.ts are the names of the shared cases
const cases = JSON.parse(read("test/fixtures/adlc/cases.json")) as { cases: { name: string }[] };
const CASES = "test/fixtures/adlc/cases.json";
const inFile = new Map(files.map((f) => [f, titlesOf(f, read(f))]));
inFile.set(
  CASES,
  cases.cases.map((c) => c.name),
);
const titles = [...inFile.values()].flat();
const spec = read("docs/adlc/specs/C5-spec.md");
const rows = specRows(spec);

test("the spec tables are read in full: N and P to their last row, without a gap or a repeat", () => {
  for (const [letter, least] of [
    ["N", 112],
    ["P", 25],
  ] as const) {
    const numbers = rows.filter((r) => r.startsWith(letter)).map((r) => Number(r.slice(1)));
    assert.ok(numbers.length >= least, `only ${numbers.length} ${letter} rows found`);
    // no Array#toSorted: the tests run on Node 18
    // oxlint-disable-next-line unicorn/no-array-sort
    numbers.sort((x, y) => x - y);
    assert.deepEqual(
      numbers,
      numbers.map((_, i) => i + 1),
    );
  }
});

test("every case of the spec is named by a test title, or is listed as open or inside one", () => {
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

test("every row cites a test that is there, with its title as written", () => {
  const got = cited(spec);
  assert.deepEqual(
    got.map((r) => r.row),
    rows,
  );
  const wrong = got.flatMap(({ row, proofs }) => {
    if (Object.hasOwn(OPEN, row)) return [];
    if (!proofs.length) return [`${row} cites no test`];
    return proofs
      .filter(([file, title]) => !inFile.get(file)?.includes(fixed(title)))
      .map(([file, title]) => `${row}: no test "${title}" in ${file}`);
  });
  assert.deepEqual(wrong, []);
});

test("a case that is named inside a test is there, and no title claims it", () => {
  const have = named(titles);
  for (const [row, [file, title]] of Object.entries(INSIDE)) {
    assert.ok(rows.includes(row), `${row} is not in the spec`);
    assert.ok(!have.has(row), `${row} has a title now: take it off the list`);
    assert.ok(inFile.get(file)?.includes(title), `${row}: no test "${title}" in ${file}`);
    assert.match(read(file), new RegExp(`\\b${row}\\b`), `${file} does not name ${row}`);
  }
});

test("the check is red for a row without a title, and only a title counts", () => {
  assert.deepEqual(unnamed(["N1", "N2", "N67"], ["N1: x"]), ["N2"]);
  assert.deepEqual(unnamed(["N1"], ["N10, N11: x"]), ["N1"]);
  assert.deepEqual(unnamed(["P1", "P2"], ["P1: x"]), ["P2"]);
  const source = '// N1\nconst N2 = 1;\ntest("N3 a", f);\ntest(`N4 ${x}: N5`, f);\nit("N6", f);';
  assert.deepEqual([...named(titlesOf("x.ts", source))], ["N3", "N4", "N5"]);
  assert.deepEqual(specRows("| N7 | a |\ntext N8 |\n| P1 | b |"), ["N7", "P1"]);
  assert.deepEqual(cited('| N7 | a | `x.test.ts` "N7: y" |'), [
    { row: "N7", proofs: [["x.test.ts", "N7: y"]] },
  ]);
});
