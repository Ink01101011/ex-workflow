// ADLC E5 (ex-workflow #67): every case of the tables in docs/adlc/specs/E5-spec.md, negative (NE) and
// positive (PE), has a test whose title names it. This checks names only: that a test is red without
// its guard is proven where the test is written.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (file: string) => readFileSync(path.join(ROOT, file), "utf8");
const SELF = "test/promotion-coverage.test.ts";

/** Rows that no title names: the file that runs them, and a text of it that is there only for them. */
const RUN_BY: Record<string, [file: string, text: string]> = {
  // Node reads the same file in test/adlc-fixtures.test.ts
  PE11: ["test/fixtures/adlc/cases.json", '"check": "candidate-text"'],
};

function filesIn(dir: string): string[] {
  return readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap((entry) => {
    const file = `${dir}/${entry.name}`;
    if (entry.isDirectory()) return filesIn(file);
    return file.endsWith(".ts") ? [file] : [];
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

const rowsOf = (spec: string) => [...spec.matchAll(/^\| ([NP]E\d+) \|/gm)].map((m) => m[1]!);
/** The numbers at the start of a title: "NE3, NE4: ...". */
const named = (title: string) => (/^((?:[NP]E\d+(?:, )?)+):/.exec(title)?.[1] ?? "").split(", ");

const all = [...filesIn("src"), ...filesIn("test")];
const files = all.filter((f) => f.endsWith(".test.ts") && f !== SELF);
const have = new Set(files.flatMap((f) => titlesOf(f, read(f))).flatMap(named));
const rows = rowsOf(read("docs/adlc/specs/E5-spec.md"));

test("the tables are read in full: NE1 to NE39 and PE1 to PE13, each once", () => {
  const upTo = (letters: string, n: number) =>
    Array.from({ length: n }, (_, i) => `${letters}${i + 1}`);
  assert.deepEqual(rows, [...upTo("NE", 39), ...upTo("PE", 13)]);
});

test("every row has a test that begins with its number, or is run by a named file", () => {
  const missing = rows.filter((row) => !have.has(row) && !Object.hasOwn(RUN_BY, row));
  assert.deepEqual(missing, []);
  for (const [row, [file, text]] of Object.entries(RUN_BY))
    assert.ok(rows.includes(row) && read(file).includes(text), `${row}: not in ${file}`);
});

test("only the start of the title of a test counts", () => {
  const source = '// NE1\ntest("NE3, PE4: a", f);\ntest(`PE5: ${x} NE6`, f);\nit("NE7: b", f);';
  const found = titlesOf("x.ts", source).flatMap(named);
  assert.deepEqual(found, ["NE3", "PE4", "PE5"]);
  assert.deepEqual(named("a title about NE8: x"), [""]);
  assert.deepEqual(rowsOf("| NE7 | a |\ntext NE8 |\n| N9 | b |\n| PE1 | b |"), ["NE7", "PE1"]);
});

/** What test/integration-boundary.test.ts asks of the first files of E5, for those that came after. */
const LATER = /[/](activation|dry-run|profile-(approval|versions|impact))\.ts$/;
const outside = (file: string, text: string): string[] =>
  ts
    .preProcessFile(text)
    .importedFiles.map((i) => i.fileName)
    .filter((name) => {
      if (!name.startsWith(".")) return true;
      const target = path.posix.join(path.posix.dirname(file), name);
      return !target.startsWith("src/") || target.startsWith("src/integration/");
    });

test("NE39: the files of the acts and of the dry run import files of src/ only, never the runtime", () => {
  const later = all.filter((f) => f.startsWith("src/") && LATER.test(f));
  assert.equal(later.length, 5, later.join());
  for (const file of later) assert.deepEqual(outside(file, read(file)), [], file);
  const at = (text: string) => outside("src/interface/profile-versions.ts", text).length;
  assert.equal(at('import { readFileSync } from "node:fs";'), 1);
  assert.equal(at('import type { X } from "bantamkit";'), 1);
  assert.equal(at('export * from "../integration/run.ts";'), 1);
  assert.equal(at('const x = await import("../../test/x.ts");'), 1);
  assert.equal(at('import { standing } from "./profile-approval.ts";'), 0);
});
