// Developer tool (not part of `pnpm run ci`): runs test/fixtures/adlc/cases.json on Node and on Python
// compiled from the same TypeScript by crabpot, and compares the two byte for byte.
//
//   node scripts/adlc-parity/run.mjs --compiler <crabpot> [--python <exe>] [--out <new or empty dir>]
//       [--root <repo>] [--ex-flow <git checkout>] [--exsorted <git checkout>]
//
// Exit 0: every case equal on both sides. Exit 1: a difference, refusal or missing row. Exit 2: usage.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const COMPILER_VERSION = "crabpot 1.0.0";
const SEEDS = ["0", "4242"];
const RUNNER = "test/support/adlc-case-runner.ts";
const CASES = "test/fixtures/adlc/cases.json";
const PINNED = "test/fixtures/adlc/schema-fingerprint.json";
const SCHEMA = { file: "src/schema/generated.ts", name: "ADLC_DEFINITIONS" };
const PACKAGE = "ex_workflow";
const RUNTIME = "_crabpot_runtime";
// package name -> option, and the source folder of each import path below it
const PACKAGES = {
  "ex-flow": { option: "ex-flow", paths: { "ex-flow": "src" } },
  exsorted: {
    option: "exsorted",
    paths: {
      exsorted: "src",
      "exsorted/base": "src/sorted/base",
      "exsorted/non-compare": "src/sorted/non-compare",
    },
  },
};

const HERE = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);

class Usage extends Error {}

function options(argv) {
  const known = ["compiler", "python", "out", "root", "ex-flow", "exsorted"];
  const out = {};
  for (let i = 0; i < argv.length; i += 2) {
    const name = argv[i].replace(/^--/, "");
    if (!argv[i].startsWith("--") || !known.includes(name) || argv[i + 1] === undefined)
      throw new Usage(`bad argument: ${argv[i]}`);
    out[name] = argv[i + 1];
  }
  return out;
}

function call(command, args, extra = {}) {
  const r = spawnSync(command, args, { encoding: "utf8", maxBuffer: 1 << 28, ...extra });
  if (r.error) throw new Error(`cannot run ${command}: ${r.error.message}`);
  if (r.status !== 0)
    throw new Error(
      `${command} ${args.slice(0, 3).join(" ")} failed (${r.status ?? r.signal})\n${r.stdout}${r.stderr}`,
    );
  return r.stdout;
}

function outDir(given) {
  if (given === undefined) return mkdtempSync(join(tmpdir(), "adlc-parity-"));
  const dir = resolve(given);
  if (existsSync(dir) && readdirSync(dir).length > 0) throw new Usage(`--out is not empty: ${dir}`);
  mkdirSync(dir, { recursive: true });
  return dir;
}

/** Stages a package from a tag of its own checkout; returns its `--package` flags and entry files. */
function stagePackage(name, opts, version, out) {
  const { option, paths } = PACKAGES[name];
  if (!opts[option]) throw new Usage(`the input imports ${name}: pass --${option} <git checkout>`);
  const tag = version.replace(/^[\^~]/, "");
  const dir = join(out, "deps", name);
  mkdirSync(dir, { recursive: true });
  const tar = join(out, "deps", `${name}.tar`);
  call("git", ["-C", resolve(opts[option]), "archive", "-o", tar, tag, "src"]);
  call("tar", ["-x", "-f", `../${name}.tar`], { cwd: dir });
  rmSync(tar);
  const flags = [];
  const entries = {};
  for (const [path, folder] of Object.entries(paths)) {
    flags.push("--package", `${path}=${join(dir, folder)}`);
    entries[path] = join(dir, folder, "index.ts");
  }
  return { flags, entries };
}

/** The specifiers a file imports at run time (type imports are erased). */
function runtimeImports(ts, path) {
  const source = ts.createSourceFile(path, readFileSync(path, "utf8"), ts.ScriptTarget.Latest);
  return source.statements
    .filter((st) => {
      const isImport = ts.isImportDeclaration(st);
      if (!(isImport || ts.isExportDeclaration(st)) || !st.moduleSpecifier) return false;
      const names = isImport ? st.importClause?.namedBindings : st.exportClause;
      const allTypes = names?.elements?.every((e) => e.isTypeOnly);
      return isImport
        ? !st.importClause?.isTypeOnly && !(!st.importClause?.name && allTypes)
        : !st.isTypeOnly && !allTypes;
    })
    .map((st) => st.moduleSpecifier.text);
}

/** The runner, the contract and all they import, with the `--package` flags that needs. */
function inputsOf(root, opts, out) {
  const ts = require("typescript");
  const contract = readdirSync(join(root, "src/common/adlc"))
    .filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"))
    .map((f) => `src/common/adlc/${f}`);
  const files = new Set([RUNNER, ...contract, "src/schema/adlc.ts", SCHEMA.file]);
  const { dependencies } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  const staged = new Map();
  const flags = [];
  const entryOf = (spec) => {
    const name = spec.split("/")[0];
    if (!PACKAGES[name]) throw new Error(`the input imports an unknown package: ${spec}`);
    if (!staged.has(name)) {
      const made = stagePackage(name, opts, dependencies[name], out);
      staged.set(name, made.entries);
      flags.push(...made.flags);
    }
    const entry = staged.get(name)[spec];
    if (!entry) throw new Error(`the input imports an unknown package path: ${spec}`);
    return entry;
  };
  const sourceOf = (from, spec) => {
    const base = join(dirname(from), spec);
    const found = [base, `${base}.ts`, join(base, "index.ts")].find(
      (f) => f.endsWith(".ts") && existsSync(resolve(root, f)),
    );
    if (!found) throw new Error(`cannot find the file ${from} imports: ${spec}`);
    return found;
  };
  // a Set visits the members added while it is walked
  for (const file of files)
    for (const spec of runtimeImports(ts, resolve(root, file)))
      files.add(spec.startsWith(".") ? sourceOf(file, spec) : entryOf(spec));
  // no Array#toSorted: the script runs on Node 18
  // oxlint-disable-next-line unicorn/no-array-sort
  return { files: [...files].sort(), flags };
}

function initFiles(dir) {
  const init = join(dir, "__init__.py");
  if (!existsSync(init)) writeFileSync(init, "");
  for (const e of readdirSync(dir, { withFileTypes: true }))
    if (e.isDirectory()) initFiles(join(dir, e.name));
}

const moduleOf = (file) =>
  [PACKAGE, ...file.replace(/\.ts$/, "").replaceAll("-", "_").split("/")].join(".");
const sha256 = (text) => createHash("sha256").update(text).digest("hex");
const lines = (text) => text.split("\n").filter((l) => l !== "");

/** The row of `text` at each case, or why it does not count. */
function judge(row, c) {
  if (row === undefined) return "missing row";
  const value = JSON.parse(row);
  if (value.name !== c.name) return `row is for another case: ${value.name}`;
  if (value.error !== undefined) return `refused: ${value.error}`;
  return undefined;
}

function compare(cases, node, python) {
  const problems = [];
  const kinds = new Map();
  if (cases.length === 0) problems.push("zero cases");
  for (const [side, rows] of [["node", node], ...python])
    if (rows.length !== cases.length)
      problems.push(`${side}: ${rows.length} rows for ${cases.length} cases`);
  cases.forEach((c, i) => {
    const kind = kinds.get(c.check) ?? { total: 0, matched: 0 };
    kinds.set(c.check, kind);
    kind.total++;
    const found = [];
    const bad = judge(node[i], c);
    if (bad) found.push(`node: ${bad}`);
    for (const [side, rows] of python) {
      const why = judge(rows[i], c);
      if (why) found.push(`${side}: ${why}`);
      else if (rows[i] !== node[i])
        found.push(`${side}: differs\n  node ${node[i]}\n  py   ${rows[i]}`);
    }
    if (found.length === 0) kind.matched++;
    for (const f of found) problems.push(`case "${c.name}": ${f}`);
  });
  return { kinds, problems };
}

function main() {
  const opts = options(process.argv.slice(2));
  const compiler = opts.compiler ?? process.env.CRABPOT;
  if (!compiler) throw new Usage("pass --compiler <crabpot binary> or set CRABPOT");
  const binary = resolve(compiler);
  const python = opts.python ?? "python3";
  const root = resolve(opts.root ?? join(HERE, "..", ".."));
  const out = outDir(opts.out);
  console.log(`out: ${out}`);

  const version = call(binary, ["--version"]).trim();
  if (version !== COMPILER_VERSION)
    throw new Error(`compiler says "${version}", need "${COMPILER_VERSION}"`);
  console.log(`compiler: ${version}`);
  console.log(`node: ${process.version}; python: ${call(python, ["--version"]).trim()}`);

  const { files, flags } = inputsOf(root, opts, out);
  const pkg = join(out, "pkg", PACKAGE);
  const runtimeOnly = join(out, "runtime");
  mkdirSync(pkg, { recursive: true });
  mkdirSync(runtimeOnly);
  call(
    binary,
    [
      "--out-dir",
      pkg,
      "--runtime-module",
      `.${RUNTIME}`,
      "--package-root",
      ".",
      ...flags,
      ...files,
    ],
    { cwd: root },
  );
  for (const dir of [pkg, runtimeOnly])
    call(binary, ["--emit-runtime", join(dir, `${RUNTIME}.py`)]);
  initFiles(pkg);
  console.log(`compiled: ${files.length} inputs`);
  console.log(call(python, ["-I", "-B", join(HERE, "import_scan.py"), pkg, runtimeOnly]).trim());

  const tsx = require.resolve("tsx/cli");
  const node = JSON.parse(
    call(process.execPath, [
      tsx,
      join(HERE, "node_driver.mjs"),
      root,
      RUNNER,
      CASES,
      SCHEMA.file,
      SCHEMA.name,
    ]),
  );
  writeFileSync(join(out, "node.jsonl"), node.output);

  const fingerprints = [["node", node.fingerprint]];
  const sides = SEEDS.map((seed) => {
    const output = join(out, `py${seed}.jsonl`);
    const stdout = call(
      python,
      // no -I here: it would make Python ignore PYTHONHASHSEED
      [
        "-B",
        "-s",
        join(HERE, "driver.py"),
        join(out, "pkg"),
        moduleOf(RUNNER),
        join(root, CASES),
        moduleOf(SCHEMA.file),
        SCHEMA.name,
        output,
      ],
      { env: { ...process.env, PYTHONHASHSEED: seed } },
    );
    fingerprints.push([`python seed ${seed}`, stdout.trim()]);
    return [`python seed ${seed}`, readFileSync(output, "utf8")];
  });

  const { cases } = JSON.parse(readFileSync(join(root, CASES), "utf8"));
  const { kinds, problems } = compare(
    cases,
    lines(node.output),
    sides.map(([side, text]) => [side, lines(text)]),
  );
  for (const [kind, { total, matched }] of kinds) console.log(`${kind}: ${matched} of ${total}`);
  const matched = [...kinds.values()].reduce((n, k) => n + k.matched, 0);
  console.log(`total: ${matched} of ${cases.length}`);

  for (const [side, text] of [["node", node.output], ...sides]) {
    console.log(`sha256 ${side}: ${sha256(text)}`);
    if (text !== node.output) problems.push(`${side}: output is not byte-equal to node`);
  }
  const pinned = JSON.parse(readFileSync(join(root, PINNED), "utf8")).sha256;
  for (const [side, value] of fingerprints) {
    console.log(`schema fingerprint ${side}: ${value}`);
    if (value !== pinned) problems.push(`${side}: schema fingerprint is not the pinned ${pinned}`);
  }

  for (const p of problems) console.error(p);
  console.log(problems.length ? `FAIL: ${problems.length} problem(s)` : "PASS");
  return problems.length ? 1 : 0;
}

try {
  process.exitCode = main();
} catch (e) {
  console.error(e instanceof Usage ? e.message : `FAIL: ${e.message}`);
  process.exitCode = e instanceof Usage ? 2 : 1;
}
