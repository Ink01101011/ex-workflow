// ADLC C3 (ex-workflow #62), X42: the integrated runtime stands on host ports. No file of src/ imports
// bantamkit, src/integration/ imports no Python and no compiler, and nothing outside it imports it, so
// no existing entry grows and the fake host is exported by no entry. Fails closed: an import that
// cannot be read is a finding.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const SRC = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "src");
const INTEGRATION = path.join(SRC, "integration");
const SOURCE = /\.[cm]?[tj]sx?$/;
const PYTHON_OR_COMPILER = /crabpot|python|pyodide|\.py$|^typescript($|\/)/i;

const walk = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = path.join(dir, e.name);
    return e.isDirectory() ? walk(full) : SOURCE.test(e.name) ? [full] : [];
  });

const lit = (n: ts.Node | undefined) => (n && ts.isStringLiteralLike(n) ? n.text : undefined);

/** Every module a file names; undefined for one that is not a fixed string. */
function specifiers(file: string, text: string): Array<string | undefined> {
  const out: Array<string | undefined> = [];
  const visit = (n: ts.Node): void => {
    if ((ts.isImportDeclaration(n) || ts.isExportDeclaration(n)) && n.moduleSpecifier)
      out.push(lit(n.moduleSpecifier));
    else if (ts.isImportEqualsDeclaration(n) && ts.isExternalModuleReference(n.moduleReference))
      out.push(lit(n.moduleReference.expression));
    else if (ts.isImportTypeNode(n))
      out.push(ts.isLiteralTypeNode(n.argument) ? lit(n.argument.literal) : undefined);
    else if (
      ts.isCallExpression(n) &&
      (n.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(n.expression) && n.expression.text === "require"))
    )
      out.push(lit(n.arguments[0]));
    ts.forEachChild(n, visit);
  };
  visit(ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true));
  return out;
}

const inside = (target: string, dir: string) => target.startsWith(dir + path.sep);

/** One finding per import of `file` that the boundary does not allow. */
function findings(file: string, text: string): string[] {
  const out: string[] = [];
  const isTest = /\.test\.[cm]?[tj]sx?$/.test(file);
  for (const spec of specifiers(file, text)) {
    const at = `${path.relative(SRC, file)} imports ${spec ?? "a module that is not a fixed string"}`;
    if (spec === undefined || /bantamkit/i.test(spec)) out.push(at);
    else if (inside(file, INTEGRATION) && PYTHON_OR_COMPILER.test(spec)) out.push(at);
    else if (spec.startsWith(".")) {
      const target = path.resolve(path.dirname(file), spec);
      if (!inside(file, INTEGRATION) && inside(target, INTEGRATION)) out.push(at);
      // the fake host is test support: only tests may use it
      if (!isTest && /[/\\]fake-host(\.[cm]?[tj]s)?$/.test(target)) out.push(at);
    }
  }
  return out;
}

test("X42: the boundary holds for every file of src/", () => {
  const files = walk(SRC);
  assert.ok(
    files.some((f) => inside(f, INTEGRATION)),
    "no file under src/integration",
  );
  assert.deepEqual(
    files.flatMap((f) => findings(f, readFileSync(f, "utf8"))),
    [],
  );
});

const at = (rel: string, source: string) => findings(path.join(SRC, rel), source).length;

test("an import of bantamkit in any file of src/ is found, in every form, tests too", () => {
  for (const source of [
    'import "bantamkit";',
    'import type { T } from "@bantamkit/core";',
    'export * from "../../bantamkit/index.ts";',
    'const m = await import("bantamkit/x");',
    'const r = require("bantamkit");',
    'import x = require("bantamkit");',
    'type T = import("bantamkit").T;',
    "const n = 'x'; await import(n);",
  ]) {
    assert.ok(at("core/probe.ts", source) > 0, source);
    assert.ok(at("integration/probe.test.ts", source) > 0, source);
  }
});

test("src/integration imports no Python and no compiler", () => {
  for (const spec of ["crabpot", "python-shell", "pyodide", "./x.py", "typescript"]) {
    assert.ok(at("integration/probe.ts", `import "${spec}";`) > 0, spec);
  }
  assert.equal(at("schema/probe.ts", 'import "typescript";'), 0);
});

test("nothing outside src/integration imports it, and only tests import the fake host", () => {
  assert.ok(at("index.ts", 'export * from "./integration/node-ports.ts";') > 0);
  assert.ok(at("cli/probe.ts", 'import type { T } from "../integration/ports.ts";') > 0);
  assert.ok(at("integration/index.ts", 'export * from "./fake-host.ts";') > 0);
  assert.equal(at("integration/probe.test.ts", 'import "./fake-host.ts";'), 0);
  assert.equal(at("integration/index.ts", 'export * from "./node-ports.ts";'), 0);
});
