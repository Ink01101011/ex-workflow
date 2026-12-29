// The manifest of one build (docs/adlc/specs/F1-spec.md section 5): what it was made of, by what, and what came
// out. It refuses instead of writing a manifest that is not true.
//
//   node scripts/adlc-build/manifest.mjs <manifest.json> --compiler <crabpot> [--root <repo>]
//
// holds a stored manifest against the tree, the compiler and the artifacts beside it.
// Exit 0: all is as written. Exit 1: refused. Exit 2: usage.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { COMPILER, LICENCES } from "./pins.mjs";
import { call, Refusal } from "./refusal.mjs";
import { cleanCommit, sha256, sourceDigest } from "./source.mjs";

/** The compiler, after its version, its binary and its runtime helper are each the pinned one. */
export function pinnedCompiler(
  path,
  pins = COMPILER,
  platform = `${process.platform}-${process.arch}`,
) {
  const pin = pins.platforms[platform]?.binary;
  if (pin === undefined)
    throw new Refusal("unpinned-compiler", `no pinned ${pins.name} for ${platform}`);
  // the digest comes first: an unknown binary is not started
  const binary = sha256(readFileSync(path));
  if (binary !== pin)
    throw new Refusal("other-compiler", `${path} has sha256 ${binary}, the pin is ${pin}`);
  const version = call(path, ["--version"]).trim();
  if (version !== `${pins.name} ${pins.version}`)
    throw new Refusal("other-compiler", `it says "${version}", the pin is ${pins.version}`);
  const dir = mkdtempSync(join(tmpdir(), "adlc-helper-"));
  try {
    call(path, ["--emit-runtime", join(dir, "helper.py")]);
    const helper = sha256(readFileSync(join(dir, "helper.py")));
    if (helper !== pins.helper)
      throw new Refusal("other-compiler", `its helper has sha256 ${helper}, not ${pins.helper}`);
    return { name: pins.name, version: pins.version, platform, binary, helper };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** pnpm of the version that package.json pins. */
export function pinnedPnpm(root, version = call("pnpm", ["--version"], { cwd: root }).trim()) {
  const { packageManager } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  if (packageManager !== `pnpm@${version}`)
    throw new Refusal("other-pnpm", `pnpm is ${version}, package.json pins ${packageManager}`);
  return version;
}

function contractVersions(root) {
  const text = readFileSync(join(root, "src/common/adlc/version.ts"), "utf8");
  const current = /^export const CONTRACT_VERSION = (\d+);$/m.exec(text)?.[1];
  if (current === undefined) throw new Refusal("no-contract-version", "version.ts names none");
  // a profile has no version of its own in the source: its shape is pinned by the digest of its schema
  const profileShape = sha256(readFileSync(join(root, "src/profiles/schema.ts")));
  const schema = readFileSync(join(root, "test/fixtures/adlc/schema-fingerprint.json"), "utf8");
  return { contract: Number(current), schemaFingerprint: JSON.parse(schema).sha256, profileShape };
}

/** An artifact as its builder gives it: `source` is the digest of the tree it was built from. */
function checkArtifact(artifact, source) {
  const { name, licences } = artifact;
  if (artifact.source !== source)
    throw new Refusal(
      "stale-artifact",
      `${name} was built from source ${artifact.source}, the source is now ${source}`,
    );
  if (!Array.isArray(artifact.files) || artifact.files.length === 0)
    throw new Refusal("empty-artifact", `${name} lists no file`);
  if (!Array.isArray(licences) || licences.length === 0)
    throw new Refusal("no-licence", `${name} has no licence inventory`);
  const other = licences.filter((l) => !LICENCES.includes(l.licence));
  if (other.length > 0)
    throw new Refusal("other-licence", other.map((l) => `${l.name}: ${l.licence}`).join(", "));
}

/** The manifest of artifacts that were just built from `root`. */
export function makeManifest({ root, compiler, artifacts, pins = COMPILER, platform }) {
  const commit = cleanCommit(root);
  const source = sourceDigest(root);
  if (artifacts.length === 0) throw new Refusal("empty-artifact", "there is no artifact");
  for (const artifact of artifacts) checkArtifact(artifact, source.digest);
  return {
    manifestVersion: 1,
    commit,
    cleanTree: true,
    source,
    lockfile: sha256(readFileSync(join(root, "pnpm-lock.yaml"))),
    versions: contractVersions(root),
    tools: {
      node: process.version,
      pnpm: pinnedPnpm(root),
      platform: `${process.platform}-${process.arch}`,
      compiler: pinnedCompiler(compiler, pins, platform),
    },
    artifacts,
  };
}

/** Refuses a stored manifest that is not the one of this tree, this compiler and these bytes. */
export function checkManifest({ manifest, dir, root, compiler, pins = COMPILER, platform }) {
  if (manifest?.manifestVersion !== 1 || !Array.isArray(manifest.artifacts))
    throw new Refusal("bad-manifest", "this is no manifest of version 1");
  for (const { name, file, sha256: digest } of manifest.artifacts)
    if (sha256(readFileSync(join(dir, file))) !== digest)
      throw new Refusal("changed-artifact", `${name}: ${file} is not the file of the manifest`);
  const now = makeManifest({ root, compiler, artifacts: manifest.artifacts, pins, platform });
  // the commit may differ (a text elsewhere); what the artifact is made of may not
  for (const key of ["source", "lockfile", "versions"])
    if (JSON.stringify(now[key]) !== JSON.stringify(manifest[key]))
      throw new Refusal("changed-manifest", `${key} is not what the tree gives`);
  if (JSON.stringify(now.tools.compiler) !== JSON.stringify(manifest.tools?.compiler))
    throw new Refusal("changed-manifest", "the compiler is not the one of the manifest");
}

function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { compiler: { type: "string" }, root: { type: "string" } },
  });
  if (positionals.length !== 1 || !values.compiler) {
    console.error("usage: manifest.mjs <manifest.json> --compiler <crabpot> [--root <repo>]");
    return 2;
  }
  const file = resolve(positionals[0]);
  const root = resolve(values.root ?? join(dirname(fileURLToPath(import.meta.url)), "../.."));
  const manifest = JSON.parse(readFileSync(file, "utf8"));
  checkManifest({ manifest, dir: dirname(file), root, compiler: resolve(values.compiler) });
  console.log(`ok: ${manifest.artifacts.map((a) => `${a.name} ${a.sha256}`).join(", ")}`);
  return 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href)
  try {
    process.exitCode = main();
  } catch (e) {
    console.error(`REFUSED ${e.code ?? e.name}: ${e.message}`);
    process.exitCode = 1;
  }
