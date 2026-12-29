// The npm artifact of the present commit (docs/adlc/specs/F1-spec.md section 6): two clean builds that must be the same
// bytes, an empty consumer, every entry, the shared cases, and the manifest. Publishes nothing.
//
//   node scripts/adlc-build/npm.mjs --compiler <crabpot> --out <new or empty folder> [--root <repo>]
//
// Exit 0: all shared cases ran on the installed package and are equal. Exit 3: all is well, but some cases need a
// function that the package does not export: a limit, not a pass. Exit 1: refused. Exit 2: usage.
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { runCases } from "./cases.mjs";
import {
  checkClosure,
  installConsumer,
  installedPackages,
  loadEntries,
  lockedPackages,
} from "./consumer.mjs";
import { makeManifest, pinnedCompiler, pinnedPnpm } from "./manifest.mjs";
import { buildOnce, sameBuild } from "./pack.mjs";
import { cleanCommit } from "./source.mjs";

function outFolder(given, root) {
  const out = resolve(given);
  if (!relative(root, out).startsWith("..")) return "--out is inside the repository";
  if (existsSync(out) && readdirSync(out).length > 0) return `--out is not empty: ${out}`;
  mkdirSync(out, { recursive: true });
  return undefined;
}

function build(root, compiler, out) {
  // the cheap refusals come before the two builds
  const commit = cleanCommit(root);
  pinnedPnpm(root);
  pinnedCompiler(compiler);

  const first = buildOnce(root, commit, join(out, "build-1"));
  const digest = sameBuild(first, buildOnce(root, commit, join(out, "build-2")));
  console.log(`commit ${commit}\ntwo builds, one tarball: sha256 ${digest}`);

  const locked = lockedPackages(first.tree);
  const consumer = installConsumer(out, first.tarball, locked);
  const installed = installedPackages(consumer);
  const own = JSON.parse(readFileSync(join(first.tree, "package.json"), "utf8"));
  checkClosure(installed, own, locked);
  const entries = loadEntries(consumer, first.tree);
  console.log(`installed: ${installed.map((p) => `${p.name}@${p.version}`).join(", ")}`);
  console.log(`${entries} entries load with import and require`);

  const cases = runCases(first.tree, consumer);
  const file = basename(first.tarball);
  copyFileSync(first.tarball, join(out, file));
  const artifact = {
    name: "npm",
    file,
    sha256: digest,
    source: first.source,
    files: first.files,
    licences: installed,
    entries,
    cases,
  };
  const manifest = makeManifest({ root, compiler, artifacts: [artifact] });
  writeFileSync(join(out, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  return cases;
}

function main() {
  const { values } = parseArgs({
    options: { compiler: { type: "string" }, out: { type: "string" }, root: { type: "string" } },
  });
  const root = resolve(values.root ?? join(dirname(fileURLToPath(import.meta.url)), "../.."));
  const bad = values.compiler && values.out ? outFolder(values.out, root) : "--compiler and --out";
  if (bad) {
    console.error(
      `usage: npm.mjs --compiler <crabpot> --out <empty folder> [--root <repo>]\n${bad}`,
    );
    return 2;
  }
  const cases = build(root, resolve(values.compiler), resolve(values.out));
  for (const [suite, s] of Object.entries(cases.suites))
    for (const [check, n] of Object.entries(s.checks))
      console.log(`${suite} ${check}: ${n.equal} of ${n.total}`);
  console.log(`shared cases equal on the installed package: ${cases.equal} of ${cases.total}`);
  if (cases.notPublic === 0) return 0;
  console.log(
    `LIMIT: ${cases.notPublic} cases did not run, the package does not export what they need`,
  );
  return 3;
}

try {
  process.exitCode = main();
} catch (e) {
  console.error(`REFUSED ${e.code ?? e.name}: ${e.message}`);
  process.exitCode = 1;
}
