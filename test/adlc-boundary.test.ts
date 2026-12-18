// ADLC B2 (ex-workflow #60): the contract's boundary. It stays pure, host-neutral, internal and
// additive: no bantamkit or host import, no clock read, no public export, legacy states unchanged.
// The scan is AST-based and fails closed: a dynamic specifier, an unreadable file or an empty
// file list is a failure, never a pass.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import {
  ARTIFACT,
  COMMIT,
  sampleAttempt,
  sampleDispatch,
  sampleReport,
} from "../src/common/adlc/fixtures.ts";
import { checkReport } from "../src/common/adlc/report.ts";
import { usageFromAccounting } from "../src/common/adlc/usage.ts";
import { ADLC_DEFINITIONS } from "../src/schema/generated.ts";
import { validate, workflowStateSchema } from "../src/schema/index.ts";
import * as core from "../src/index.ts";
import type { WorkflowState } from "../src/index.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(here, "..");
const ADLC_DIR = path.join(ROOT, "src", "common", "adlc");
const SCHEMA_DIR = path.join(ROOT, "src", "schema");
/** R19: a relative import of a contract file must resolve inside one of these roots. */
const ALLOWED_ROOTS = [ADLC_DIR, SCHEMA_DIR];
/**
 * Named single files outside the roots that contract files already import (current tree):
 * - src/common/independence.ts: a leaf module (no imports), used at runtime by report.ts; scanned.
 * - src/core/types.ts: type-only imports in types.ts and usage.ts (erased at runtime); not scanned,
 *   since it imports core records. Moving these types into the contract is a coordinator decision.
 */
const ALLOWED_FILES = [
  path.join(ROOT, "src", "common", "independence.ts"),
  path.join(ROOT, "src", "core", "types.ts"),
];

function walkTs(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return walkTs(full);
    return entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts") ? [full] : [];
  });
}

/** Every non-test .ts file under the given directories, recursively. Empty is a failure. */
function contractFiles(dirs: string[]): string[] {
  const files = dirs.flatMap(walkTs);
  if (files.length === 0) throw new Error(`no contract files under ${dirs.join(", ")}`);
  return files;
}

const FORBIDDEN_GLOBALS = new Set(["fetch", "process", "crypto", "performance", "nowOf"]);
const FORBIDDEN_MEMBERS: ReadonlyArray<readonly [string, string]> = [
  ["Date", "now"],
  ["performance", "now"],
  ["Math", "random"],
];
const PURE_DATE_MEMBERS = new Set(["parse", "UTC"]);

const literalText = (n: ts.Node | undefined): string | undefined =>
  n && (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) ? n.text : undefined;

/** The rightmost name of a receiver: `a.b.Date` -> "Date", `Date` -> "Date". */
function receiverName(e: ts.Expression): string | undefined {
  if (ts.isIdentifier(e)) return e.text;
  if (ts.isPropertyAccessExpression(e)) return e.name.text;
  return undefined;
}

/**
 * AST scan of one contract file. Returns one finding per violation; an empty array means clean.
 * Walks the whole tree, so dynamic import(), require(), import x = require() and import types are seen.
 */
function scan(file: string, text: string): string[] {
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const rel = path.relative(ROOT, file);
  const out: string[] = [];
  const at = (n: ts.Node) => `${rel}:${sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1}`;
  const checkSpec = (spec: string | undefined, n: ts.Node) => {
    if (spec === undefined) return out.push(`${at(n)} dynamic module specifier (not analysable)`);
    if (!spec.startsWith(".")) return out.push(`${at(n)} imports ${spec}`);
    const target = path.resolve(path.dirname(file), spec);
    const inside =
      ALLOWED_FILES.includes(target) ||
      ALLOWED_ROOTS.some((root) => target === root || target.startsWith(root + path.sep));
    if (!inside) out.push(`${at(n)} imports ${spec}, which resolves outside the contract roots`);
  };
  const visit = (n: ts.Node): void => {
    // Module edges.
    if ((ts.isImportDeclaration(n) || ts.isExportDeclaration(n)) && n.moduleSpecifier)
      checkSpec(literalText(n.moduleSpecifier), n);
    else if (ts.isImportEqualsDeclaration(n) && ts.isExternalModuleReference(n.moduleReference))
      checkSpec(literalText(n.moduleReference.expression), n);
    else if (ts.isImportTypeNode(n))
      checkSpec(ts.isLiteralTypeNode(n.argument) ? literalText(n.argument.literal) : undefined, n);
    else if (
      ts.isCallExpression(n) &&
      (n.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(n.expression) && n.expression.text === "require"))
    )
      checkSpec(n.arguments.length === 1 ? literalText(n.arguments[0]) : undefined, n);
    // Member and global access.
    else if (ts.isPropertyAccessExpression(n)) {
      const recv = receiverName(n.expression);
      if (recv !== undefined && FORBIDDEN_MEMBERS.some(([o, m]) => o === recv && m === n.name.text))
        out.push(`${at(n)} uses ${recv}.${n.name.text}`);
    } else if (ts.isElementAccessExpression(n)) {
      const recv = receiverName(n.expression);
      if (recv !== undefined && ["Date", "Math", "performance", "crypto", "process"].includes(recv))
        out.push(`${at(n)} indexes ${recv} dynamically`);
    } else if (
      ts.isNewExpression(n) &&
      ts.isIdentifier(n.expression) &&
      n.expression.text === "Date"
    ) {
      // new Date(<fixed string>) parses and is allowed; any other construction reads the clock.
      if (!(n.arguments?.length === 1 && literalText(n.arguments[0]) !== undefined))
        out.push(`${at(n)} constructs Date without a fixed string`);
    } else if (
      ts.isCallExpression(n) &&
      ts.isIdentifier(n.expression) &&
      n.expression.text === "Date"
    ) {
      out.push(`${at(n)} calls Date() (returns the current time)`);
    } else if (ts.isIdentifier(n)) {
      const parent = n.parent;
      const isMemberName = ts.isPropertyAccessExpression(parent) && parent.name === n;
      if (isMemberName || ts.isTypeReferenceNode(parent)) {
        // a property name, or a type position: not a runtime reference
      } else if (n.text === "Date") {
        const pure =
          ts.isPropertyAccessExpression(parent) &&
          parent.expression === n &&
          PURE_DATE_MEMBERS.has(parent.name.text);
        const newFixed =
          ts.isNewExpression(parent) && parent.expression === n && parent.arguments?.length === 1;
        if (!pure && !newFixed) out.push(`${at(n)} references Date`);
      } else if (FORBIDDEN_GLOBALS.has(n.text)) {
        out.push(`${at(n)} references ${n.text}`);
      } else if (
        n.text === "require" &&
        !(ts.isCallExpression(parent) && parent.expression === n)
      ) {
        out.push(`${at(n)} references require outside a call`);
      }
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}

const CONTRACT_FILES = [
  ...contractFiles([ADLC_DIR]),
  path.join(SCHEMA_DIR, "adlc.ts"),
  path.join(ROOT, "src", "common", "independence.ts"),
];

/** Scan inline source as if it were the contract file `name` under src/common/adlc. */
const inline = (source: string, name = "probe.ts") => scan(path.join(ADLC_DIR, name), source);

test("the contract imports only relative modules inside its roots: no package, node: or host import", () => {
  assert.ok(CONTRACT_FILES.length >= 8);
  for (const file of CONTRACT_FILES)
    assert.deepEqual(scan(file, readFileSync(file, "utf8")), [], path.relative(ROOT, file));
});

test("every import form is scanned: static, re-export, type-only, dynamic, require, import= and import types", () => {
  const forms = [
    'import "bantamkit";',
    'import { a } from "bantamkit";',
    'import type { T } from "crabpot";',
    'export * from "pkg";',
    'export { x } from "pkg";',
    'const m = await import("node:fs");',
    'const r = require("bantamkit");',
    'import x = require("pkg");',
    'type T = import("pkg").T;',
    "const name = 'x'; const d = await import(name);",
    "const r = require; r('pkg');",
  ];
  for (const src of forms) assert.ok(inline(src).length > 0, `not rejected: ${src}`);
  assert.deepEqual(inline('import { a } from "./types.ts";\nexport const x = a;'), []);
});

test("a relative import that escapes the contract roots is rejected", () => {
  assert.ok(inline('import "../../index.ts";').length > 0, "../../index.ts");
  assert.ok(inline('import "../../../package.json";').length > 0, "../../../package.json");
  assert.deepEqual(inline('import "../adlc/types.ts";'), [], "sibling inside the adlc root");
  assert.deepEqual(inline('import "../../schema/index.ts";'), [], "schema root is allowed");
});

test("the contract reads no clock, no randomness and no host global", () => {
  const banned = [
    "Date.now();",
    "new Date();",
    "Date . now();",
    'Date["now"]();',
    "new Date(Date.now());",
    "globalThis.Date.now();",
    "performance.now();",
    "Math.random();",
    "crypto.randomUUID();",
    "crypto.getRandomValues(new Uint8Array(1));",
    'fetch("https://example.test");',
    "process.env.X;",
    "nowOf(state);",
    "const d = Date; new d();",
  ];
  for (const src of banned) assert.ok(inline(src).length > 0, `not rejected: ${src}`);
  // Parsing a fixed string is allowed; Date.parse and Date.UTC are pure.
  assert.deepEqual(
    inline(
      'const t = new Date("2026-12-18T00:00:00.000Z"); const p = Date.parse("x"); Date.UTC(2026, 0);',
    ),
    [],
  );
  for (const file of CONTRACT_FILES)
    assert.deepEqual(scan(file, readFileSync(file, "utf8")), [], path.relative(ROOT, file));
  const ctx = {
    dispatch: sampleDispatch(),
    attempt: sampleAttempt(),
    trustedHosts: ["host-1"],
    expected: { commit: COMMIT, artifactDigest: ARTIFACT },
  };
  const first = checkReport(sampleReport(), ctx);
  assert.equal(first.ok, true, "the sample report must be accepted, not merely equal to itself");
  assert.deepEqual(first, checkReport(sampleReport(), ctx));
});

test("the contract file list is recursive and fails when it is empty", () => {
  const tmp = mkdtempSync(path.join(tmpdir(), "adlc-boundary-"));
  try {
    const empty = path.join(tmp, "empty");
    const tree = path.join(tmp, "tree");
    mkdirSync(empty);
    mkdirSync(path.join(tree, "sub"), { recursive: true });
    writeFileSync(path.join(tree, "a.ts"), "export {};");
    writeFileSync(path.join(tree, "a.test.ts"), "export {};");
    writeFileSync(path.join(tree, "sub", "deep.ts"), 'import "bantamkit";');
    const files = contractFiles([tree]).map((f) => path.relative(tree, f));
    assert.ok(files.includes(path.join("sub", "deep.ts")), `subdirectory not scanned: ${files}`);
    assert.ok(!files.some((f) => f.endsWith(".test.ts")), "test files are excluded");
    assert.ok(scan(path.join(tree, "sub", "deep.ts"), 'import "bantamkit";').length > 0);
    assert.throws(() => contractFiles([empty]), /no contract files/);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("the contract is experimental: the root entry exports none of it", () => {
  for (const name of [
    "checkReport",
    "checkGrant",
    "reserve",
    "reconcile",
    "negotiateContractVersion",
  ])
    assert.ok(!Object.hasOwn(core, name), name);
});

test("schema fingerprint: the generated contract schema matches the pinned digest", () => {
  const pinned = JSON.parse(
    readFileSync(path.join(here, "fixtures", "adlc", "schema-fingerprint.json"), "utf8"),
  ) as { sha256: string };
  const actual = createHash("sha256").update(JSON.stringify(ADLC_DEFINITIONS)).digest("hex");
  assert.equal(
    actual,
    pinned.sha256,
    "the ADLC schema changed: update test/fixtures/adlc/schema-fingerprint.json in the same commit, and bump CONTRACT_VERSION if an existing reader would refuse the new shape",
  );
});

test("legacy states load unchanged and their accounting reads back as legacy usage", () => {
  const compat = path.join(here, "fixtures", "compat");
  let states = 0;
  let lines = 0;
  for (const version of readdirSync(compat))
    for (const name of readdirSync(path.join(compat, version))) {
      const state = JSON.parse(
        readFileSync(path.join(compat, version, name, "state.json"), "utf8"),
      ) as WorkflowState;
      states++;
      assert.deepEqual(validate(workflowStateSchema, state), [], `${version}/${name}`);
      for (const line of state.accounting) {
        lines++;
        const usage = usageFromAccounting(line);
        assert.notEqual(usage.kind, "unknown");
        assert.deepEqual(usage.provenance, { source: "legacy" });
      }
    }
  assert.equal(states, 40);
  assert.ok(lines > 0, "the deep compat fixtures carry accounting lines");
});
