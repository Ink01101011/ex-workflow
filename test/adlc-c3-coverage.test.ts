// ADLC C3 (ex-workflow #62): each case of section 11 of docs/adlc/specs/C3-spec.md cites a test that is
// there and that names the case, and an end-to-end one where the table asks for it. What only a real host
// can prove is listed here, with the bantamkit issue that owes it. This checks names only, as
// test/adlc-coverage.test.ts does for #61: that a test is red without its guard is proven beside it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (file: string) => readFileSync(path.join(ROOT, file), "utf8");

/** Cases no test of this repository can hold, with who owes the proof on a real host (C3-H). */
const REAL_HOST: Record<string, string> = {
  S7: "#377", // a tool that is reached without a grant
  H1: "#377", // a broad credential within reach of the agent
  H2: "#377", // the workspace and the context of another run
  H3: "#377", // an agent that calls itself a person
  H4: "#377", // a permit that is used too late
  H5: "#376", // an agent that lies about its result
};
/** The files that run a case end to end, by the unit that the table names. */
const E2E: Record<string, RegExp> = {
  "C3-8": /^test\/adlc-recovery\.e2e\.test\.ts$/,
  "C3-9": /^test\/adlc-races(-grants)?\.e2e\.test\.ts$/,
  "C3-10": /^test\/adlc-races-grants\.e2e\.test\.ts$/,
};
const FILES =
  /^(src\/integration\/|test\/(adlc-(races|recovery)|integration-boundary)).*\.test\.ts$/;

const text = (e: ts.Node | undefined) => (e && ts.isStringLiteralLike(e) ? e.text : undefined);

/** The elements of the array literal that the nearest `for (const … of [...])` around `n` walks. */
function loopValues(n: ts.Node, name: string): (string | undefined)[] | undefined {
  for (let up = n.parent; up; up = up.parent) {
    if (!ts.isForOfStatement(up) || !ts.isVariableDeclarationList(up.initializer)) continue;
    const binding = up.initializer.declarations[0]!.name;
    let list: ts.Expression = up.expression;
    while (ts.isAsExpression(list) || ts.isParenthesizedExpression(list)) list = list.expression;
    if (!ts.isArrayLiteralExpression(list)) continue;
    if (ts.isIdentifier(binding)) {
      if (binding.text === name) return list.elements.map(text);
      continue;
    }
    if (!ts.isArrayBindingPattern(binding)) continue;
    const at = binding.elements.findIndex(
      (b) => ts.isBindingElement(b) && ts.isIdentifier(b.name) && b.name.text === name,
    );
    if (at >= 0)
      return list.elements.map((e) =>
        ts.isArrayLiteralExpression(e) ? text(e.elements[at]) : undefined,
      );
  }
  return undefined;
}

/** The titles of all `test(...)` calls; the first name in a template is filled in from its loop. */
function titlesOf(file: string, source: string): string[] {
  const out: string[] = [];
  const visit = (n: ts.Node): void => {
    if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === "test") {
      const title = n.arguments[0];
      if (title && ts.isStringLiteralLike(title)) out.push(title.text);
      else if (title && ts.isTemplateExpression(title)) {
        const [first, ...rest] = title.templateSpans;
        const name = ts.isIdentifier(first!.expression) ? first!.expression.text : "";
        const end = [first!.literal.text, ...rest.map((s) => s.literal.text)].join(" ");
        for (const value of loopValues(n, name) ?? [undefined])
          out.push(`${title.head.text}${value ?? " "}${end}`);
      }
    }
    ts.forEachChild(n, visit);
  };
  visit(ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true));
  return out;
}
/** A cited title as `titlesOf` reads it: what no loop fills in is a space. */
const fixed = (title: string) => title.replace(/\$\{[^}]*\}/g, " ");
const names = (title: string, id: string) => new RegExp(`\\b${id}\\b`).test(title);

const section = (spec: string, from: number): string =>
  spec.split(`\n## ${from}. `)[1]!.split(/\n## \d+\. /)[0]!;
const cellsOf = (line: string): string[] =>
  line
    .slice(1, line.lastIndexOf("|"))
    .split(" | ")
    .map((c) => c.trim());

/** The cases in the last cell of a need. */
const provedBy = (need: string[]): string[] => need.at(-1)!.match(/\b[XPSWH]\d+\b/g) ?? [];

interface Row {
  id: string;
  e2e: string;
  proofs: [string, string][];
}
/** The rows of the case table: the first cell is the case, the last two are "E2E" and "Test". */
const rowsOf = (table: string): Row[] =>
  [...table.matchAll(/^\| [XP]\d+ .*\|$/gm)].map(([line]) => {
    const cells = cellsOf(line);
    const proofs = [...cells.at(-1)!.matchAll(/`([^`]+\.test\.ts)` "([^"]+)"/g)];
    return { id: cells[0]!, e2e: cells.at(-2)!, proofs: proofs.map((p) => [p[1]!, p[2]!]) };
  });

/** What is wrong with a row, given the titles of each file. */
function wrongIn({ id, e2e, proofs }: Row, titles: Map<string, string[]>): string[] {
  const out = proofs.flatMap(([file, title]) => {
    if (!titles.get(file)?.includes(fixed(title))) return [`${id}: no test "${title}" in ${file}`];
    return names(title, id) ? [] : [`${id}: the test "${title}" does not name it`];
  });
  if (!proofs.length) out.push(`${id} cites no test`);
  if (e2e !== "-" && !proofs.some(([file]) => E2E[e2e]?.test(file)))
    out.push(`${id} cites no test of ${e2e}`);
  return out;
}

const spec = read("docs/adlc/specs/C3-spec.md");
const cases = section(spec, 11);
const rows = rowsOf(cases);
const files = ["src/integration", "test"]
  .flatMap((dir) => readdirSync(path.join(ROOT, dir)).map((f) => `${dir}/${f}`))
  .filter((f) => FILES.test(f));
const inFile = new Map(files.map((f) => [f, titlesOf(f, read(f))]));

test("the case table is read in full, without a gap or a repeat", () => {
  const ids = rows.map((r) => r.id);
  assert.ok(ids.length >= 68, `only ${ids.length} rows found`);
  const expected = Array.from({ length: ids.length - 1 }, (_, i) => `X${i + 1}`);
  assert.deepEqual(ids, [...expected, "P1"]);
});

test("each case cites a test that is there and names it, end to end where the table says so", () => {
  assert.deepEqual(
    rows.flatMap((r) => wrongIn(r, inFile)),
    [],
  );
});

test("what only a real host can prove is on the list, and no test here claims it", () => {
  const own = [...cases.matchAll(/^\| (H\d+) /gm)].map((m) => m[1]!);
  assert.deepEqual(["S7", ...own], Object.keys(REAL_HOST));
  const titles = [...inFile.values()].flat();
  for (const id of Object.keys(REAL_HOST))
    assert.deepEqual(
      titles.filter((t) => names(t, id)),
      [],
      id,
    );
});

test("each need of a bantamkit issue names a case that is there, and each case of the list has its need", () => {
  const known = new Set([
    ...rows.map((r) => r.id),
    ...Object.keys(REAL_HOST),
    ...[...spec.matchAll(/^\| ([SW]\d+) /gm)].map((m) => m[1]!),
  ]);
  const needs = [...section(spec, 13).matchAll(/^\| \d+ .*\|$/gm)].map(([line]) => cellsOf(line));
  assert.deepEqual(
    needs.map((n) => Number(n[0])),
    needs.map((_, i) => i + 1),
  );
  assert.deepEqual([...new Set(needs.map((n) => n[1]))], ["#374", "#376", "#377"]);
  for (const need of needs) {
    assert.ok(provedBy(need).length, `need ${need[0]} names no case`);
    for (const id of provedBy(need)) assert.ok(known.has(id), `need ${need[0]}: no case ${id}`);
  }
  for (const [id, issue] of Object.entries(REAL_HOST))
    assert.ok(
      needs.some((n) => n[1] === issue && provedBy(n).includes(id)),
      `${id} has no need of ${issue}`,
    );
});

test("the check is red for a case without a test, with a wrong one, or without its end-to-end one", () => {
  const titles = new Map([
    ["src/integration/a.test.ts", ["X1: a", "X10: b"]],
    ["test/adlc-recovery.e2e.test.ts", ["X1: c"]],
  ]);
  const wrong = (e2e: string, tests: string) =>
    wrongIn(rowsOf(`| X1 | a | - | b | I1 | C3-1 | ${e2e} | ${tests} |`)[0]!, titles);
  const [unit, end] = [
    '`src/integration/a.test.ts` "X1: a"',
    '`test/adlc-recovery.e2e.test.ts` "X1: c"',
  ];
  assert.deepEqual(wrong("-", unit), []);
  assert.deepEqual(wrong("C3-8", `${unit}; ${end}`), []);
  assert.deepEqual(wrong("C3-8", unit), ["X1 cites no test of C3-8"]);
  assert.deepEqual(wrong("C3-9", end), ["X1 cites no test of C3-9"]);
  assert.deepEqual(wrong("-", "-"), ["X1 cites no test"]);
  assert.equal(wrong("-", '`src/integration/a.test.ts` "X1: z"').length, 1);
  assert.equal(wrong("-", '`src/integration/b.test.ts` "X1: a"').length, 1);
  assert.equal(wrong("-", '`src/integration/a.test.ts` "X10: b"').length, 1);
});

test("a title in a loop is read with the name that the loop gives it, and only a title counts", () => {
  const source = `// X1
    for (const [name, x] of [["X2: a", 1], ["X3: b", 2]] as const) test(\`\${name}: c \${x}\`, f);
    for (const name of ["X4"]) test(\`\${name} d\`, f);
    for (const name of list) test(\`X5: \${name} e\`, f);
    test("X6", f); it("X7", f);`;
  const expected = ["X2: a: c  ", "X3: b: c  ", "X4 d", "X5:   e", "X6"];
  assert.deepEqual(
    titlesOf("x.ts", source).map((t) => t.trimEnd()),
    expected.map((t) => t.trimEnd()),
  );
});
