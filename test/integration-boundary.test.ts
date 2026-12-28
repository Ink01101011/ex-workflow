// ADLC C3 (ex-workflow #62), X42: the integrated runtime stands on host ports. No file of src/ imports
// bantamkit, src/integration/ imports no Python and no compiler, and nothing outside it imports it, so
// no existing entry grows and the fake host is exported by no entry. Fails closed: an import that
// cannot be read is a finding. ADLC D1 (#63), N41: the profiles are another entry beside it. Neither
// the runtime nor an existing entry may reach them, on any way.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const SRC = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "src");
const INTEGRATION = path.join(SRC, "integration");
const PROFILES = path.join(SRC, "profiles");
/** The code of the profiles: the entry, the data and rules, and the wrapper. */
const isProfiles = (file: string) =>
  inside(file, PROFILES) ||
  inside(file, path.join(SRC, "common", "profiles")) ||
  /[/\\]interface[/\\]profile[^/\\]*$/.test(file);
/** The one way to them: the digest of a dispatch has the plan of its item in it (D1-spec section 5). */
const isPlanText = (file: string, target: string) =>
  file === path.join(SRC, "interface", "authorization-current.ts") &&
  target === path.join(SRC, "interface", "profile-plan.ts");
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
      // the guard of the profiles has the type that the runtime asks for; its test runs with both
      const guard = inside(file, PROFILES) && (isTest || /[/\\]options\.ts$/.test(target));
      if (!inside(file, INTEGRATION) && inside(target, INTEGRATION) && !guard) out.push(at);
      if (!isTest && !isProfiles(file) && isProfiles(target) && !isPlanText(file, target))
        out.push(at);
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

// ---- N41: the profiles

const here = path.join(SRC, "..");
/** The files of every entry of the package but the one of the profiles, as the build has them. */
const entries = [
  ...readFileSync(path.join(here, "tsup.config.ts"), "utf8").matchAll(/"(src\/[^"]+\.ts)"/g),
]
  .map((m) => path.join(here, m[1]!))
  .filter((f) => !inside(f, PROFILES));

/** Every file of src/ that `file` loads, by itself or through another one, but for the plan text. */
function reached(file: string, seen = new Set<string>()): Set<string> {
  if (seen.has(file)) return seen;
  seen.add(file);
  for (const spec of specifiers(file, readFileSync(file, "utf8")))
    if (spec?.startsWith(".")) {
      const target = path.resolve(path.dirname(file), spec);
      assert.ok(existsSync(target), `${file} imports ${spec}, which is no file`);
      if (!isPlanText(file, target)) reached(target, seen);
    }
  return seen;
}

test("N41: no existing entry, and nothing in src/integration, reaches the profiles", () => {
  const { exports } = JSON.parse(readFileSync(path.join(here, "package.json"), "utf8")) as {
    exports: object;
  };
  // the build has an entry for each export, and the program of the command line
  assert.ok(entries.length >= Object.keys(exports).length - 1, `${entries.length} entries`);
  assert.ok(entries.includes(path.join(INTEGRATION, "index.ts")));
  const files = [...entries, ...walk(INTEGRATION).filter((f) => !f.endsWith(".test.ts"))];
  for (const file of files)
    assert.deepEqual(
      [...reached(file)].filter(isProfiles).map((f) => path.relative(SRC, f)),
      [],
      path.relative(SRC, file),
    );
  // the walk does find them where they are
  assert.ok([...reached(path.join(PROFILES, "index.ts"))].filter(isProfiles).length > 10);
});

test("N41: an import of the profiles from an entry or from the runtime is found", () => {
  for (const [file, spec] of [
    ["index.ts", "./profiles/index.ts"],
    ["policies/index.ts", "../interface/profiles.ts"],
    ["registry.ts", "./common/profiles/read.ts"],
    ["cli/probe.ts", "../profiles/guard.ts"],
    ["integration/guard.ts", "../profiles/guard.ts"],
    ["integration/guard.ts", "../interface/profile-plan.ts"],
    ["integration/probe.ts", "../common/profiles/types.ts"],
  ] as const)
    for (const source of [`import "${spec}";`, `import type { T } from "${spec}";`])
      assert.equal(at(file, source), 1, `${file} ${source}`);
  assert.equal(at("profiles/index.ts", 'export * from "../common/profiles/read.ts";'), 0);
});

test("N41: the profiles take the type of the guard from the runtime, and nothing else", () => {
  assert.equal(at("profiles/guard.ts", 'import type { T } from "../integration/options.ts";'), 0);
  assert.equal(
    at("profiles/guard.ts", 'import { runIntegrated } from "../integration/run.ts";'),
    1,
  );
  assert.equal(at("profiles/probe.test.ts", 'import "../integration/run.ts";'), 0);
  assert.equal(at("profiles/guard.ts", 'import "../integration/fake-host.ts";'), 2);
});

// ---- NE39: promotion of profiles (E5-spec)

/** What a file of the profiles imports besides files of src/. */
const foreign = (file: string, text: string) =>
  specifiers(file, text).filter((spec) => !spec?.startsWith("."));
/** What it names by a path that leaves src/. */
const outsideSrc = (file: string, text: string) =>
  specifiers(file, text).filter(
    (spec) => spec?.startsWith(".") && !inside(path.resolve(path.dirname(file), spec), SRC),
  );
/** Every file of the promotion; the other profile files are those of D1. */
const PROMOTION =
  /[/\\](candidate|loosened|promotion|activation|rollback|dry-run|profile-(candidate|promotion(\.fixtures)?|approval(-[a-z]+)?|versions|impact))\.ts$/;
const promotion = walk(SRC).filter(
  (f) => isProfiles(f) && !f.endsWith(".test.ts") && PROMOTION.test(f),
);

test("NE39: the files of the promotion import files of src/ only, and never the runtime", () => {
  assert.equal(promotion.length, 15, promotion.join());
  for (const file of promotion) {
    const text = readFileSync(file, "utf8");
    assert.deepEqual(
      [...foreign(file, text), ...outsideSrc(file, text), ...findings(file, text)],
      [],
      file,
    );
  }
});

test("NE39: an import of files, of bantamkit or of the runtime is found, and one from an entry", () => {
  const file = path.join(SRC, "interface", "profile-promotion.ts");
  for (const spec of ["node:fs", "fs", "bantamkit", "node:crypto"])
    assert.deepEqual(foreign(file, `import "${spec}";`), [spec]);
  const away = 'const x = await import("../../test/x.ts");';
  assert.equal(outsideSrc(file, away).length, 1);
  assert.deepEqual(outsideSrc(file, 'import "./profile-approval.ts";'), []);
  assert.equal(at("interface/profile-promotion.ts", 'import "../integration/run.ts";'), 1);
  for (const [entry, spec] of [
    ["index.ts", "./interface/profile-promotion.ts"],
    ["integration/index.ts", "../interface/profile-candidate.ts"],
    ["policies/index.ts", "../common/profiles/promotion.ts"],
  ] as const)
    assert.equal(at(entry, `import "${spec}";`), 1, entry);
});
