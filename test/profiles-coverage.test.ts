// ADLC D1 (ex-workflow #63): every case of the tables in docs/adlc/specs/D1-spec.md, negative (N) and
// positive (P), has a test. The numbers of C5 and C3 are others, so a title counts only in the files of
// the profiles; a proof elsewhere is named here with its full title. This checks names only: that a
// test is red without its guard is proven where the test is written.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (file: string) => readFileSync(path.join(ROOT, file), "utf8");
const SPEC = "docs/adlc/specs/D1-spec.md";
const TRUSTED = "src/interface/trusted-evidence.test.ts";

/** The files whose numbers are those of D1. */
const OWN =
  /^(src\/common\/profiles\/|src\/interface\/profile|src\/profiles\/|src\/integration\/guard\.|test\/profiles[.-]|test\/integration-boundary\.)/;
const SELF = "test/profiles-coverage.test.ts";

/** Rows whose proof is in a file with other numbers: that file and the title of the test. */
const ELSEWHERE: Record<string, [file: string, title: string][]> = {
  N19: [
    [
      "src/interface/evidence-state.test.ts",
      "N19: evidence from before another plan of the item is stale, that of a plan of another item is not",
    ],
    [
      TRUSTED,
      "N19: another plan of the item makes its check stale and its low assessment out of date",
    ],
  ],
  N24: [
    [
      TRUSTED,
      "N24: a check is asked from its level on, and with an irreversible factor up to high",
    ],
  ],
  N25: [
    [
      TRUSTED,
      "N25: a further review is asked from its level on and is independent of every author",
    ],
    [TRUSTED, "N25: one author among the reviewers is one too many"],
  ],
  N26: [
    [
      TRUSTED,
      "N26: the main review is asked at high risk whatever its level, and earlier when it says so",
    ],
  ],
  N27: [
    [TRUSTED, "N27: settings with and without the new fields do not confirm each other"],
    [
      "src/interface/trusted-evidence-options.test.ts",
      "N27, P7: the settings have the new fields only when they were given",
    ],
  ],
};
/** Rows that no title names: the file that runs them, and a text of it that is there only for them. */
const RUN_BY: Record<string, [file: string, text: string]> = {
  N21: ["src/interface/profiles.test.ts", '"N21: other content under the same version"'],
  N22: ["src/interface/profiles.test.ts", '"N22: the version is taken out of the binding"'],
  // Node reads the same file in test/adlc-fixtures.test.ts
  P12: ["test/fixtures/adlc/cases.json", '"name": "profile: an example is read"'],
  P14: ["scripts/check-dist.mjs", "await installed(gateOpens);"],
};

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

const rowsOf = (spec: string) => [...spec.matchAll(/^\| ([NP]\d+) \|/gm)].map((m) => m[1]!);
const named = (titles: string[]) => new Set(titles.flatMap((t) => t.match(/\b[NP]\d+\b/g) ?? []));

const files = [...testFiles("src"), ...testFiles("test")].filter((f) => OWN.test(f) && f !== SELF);
const have = named(files.flatMap((f) => titlesOf(f, read(f))));
const rows = rowsOf(read(SPEC));

test("the tables are read in full: N1 to N44 and P1 to P14, each once", () => {
  const upTo = (letter: string, n: number) =>
    Array.from({ length: n }, (_, i) => `${letter}${i + 1}`);
  assert.deepEqual(rows, [...upTo("N", 44), ...upTo("P", 14)]);
});

test("every row has a test: a title in the files of the profiles, or a named proof elsewhere", () => {
  assert.ok(files.length >= 15, `only ${files.length} test files found`);
  const missing = rows.filter(
    (row) => !have.has(row) && !Object.hasOwn(ELSEWHERE, row) && !Object.hasOwn(RUN_BY, row),
  );
  assert.deepEqual(missing, []);
});

test("a proof elsewhere is there with its title as written", () => {
  for (const [row, proofs] of Object.entries(ELSEWHERE)) {
    assert.ok(rows.includes(row) && proofs.length > 0, row);
    for (const [file, title] of proofs)
      assert.ok(
        titlesOf(file, read(file)).includes(title),
        `${row}: no test "${title}" in ${file}`,
      );
  }
  for (const [row, [file, text]] of Object.entries(RUN_BY)) {
    assert.ok(rows.includes(row), row);
    assert.ok(read(file).includes(text), `${row}: "${text}" is not in ${file}`);
  }
});

test("only the title of a test counts, and no number of another spec", () => {
  const source = '// N1\nconst N2 = 1;\ntest("N3 a", f);\ntest(`N4 ${x}: N5`, f);\nit("N6", f);';
  assert.deepEqual([...named(titlesOf("x.ts", source))], ["N3", "N4", "N5"]);
  assert.deepEqual(rowsOf("| N7 | a |\ntext N8 |\n| P1 | b |"), ["N7", "P1"]);
  assert.ok(!files.includes(TRUSTED));
});
