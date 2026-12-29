// The source of a build: which files the artifacts are made of, and one digest over them.
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, posix } from "node:path";
import { call, Refusal } from "./refusal.mjs";

// files that are no module but change the artifact
const BUILD_INPUTS = [
  "package.json",
  "pnpm-lock.yaml",
  "tsup.config.ts",
  "tsconfig.json",
  "README.md",
  "LICENSE",
  "CHANGELOG.md",
];

export const sha256 = (data) => createHash("sha256").update(data).digest("hex");

function read(root, file) {
  const path = join(root, file);
  if (!existsSync(path)) throw new Refusal("missing-source", `no such file: ${file}`);
  return readFileSync(path);
}

/** The commit of a tree with nothing changed and nothing untracked. */
export function cleanCommit(root) {
  const changed = call("git", ["-C", root, "status", "--porcelain", "--untracked-files=all"]);
  if (changed !== "") throw new Refusal("dirty-tree", `the tree is not clean:\n${changed}`);
  return call("git", ["-C", root, "rev-parse", "HEAD"]).trim();
}

/** Built file without its ending ("scrum/index") -> source file, as tsup.config.ts names them. */
export function entrySources(root) {
  const text = readFileSync(join(root, "tsup.config.ts"), "utf8");
  const found = [...text.matchAll(/"?([\w/-]+)"?: "(src\/[^"]+\.ts)"/g)].map((m) => [m[1], m[2]]);
  if (found.length === 0) throw new Refusal("no-entries", "tsup.config.ts names no source file");
  return Object.fromEntries(found);
}

/** Every file that the entries import, types too (they are in the .d.ts files), and the build inputs. */
export function closure(root, entries = Object.values(entrySources(root))) {
  const ts = createRequire(import.meta.url)("typescript");
  const own = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  const packages = new Set([own.name, ...Object.keys(own.dependencies ?? {})]);
  const files = new Set(entries);
  // a Set visits the members added while it is walked
  for (const file of files) {
    for (const { fileName } of ts.preProcessFile(read(root, file).toString()).importedFiles)
      if (fileName.startsWith(".")) files.add(posix.join(dirname(file), fileName));
      else if (!fileName.startsWith("node:") && !packages.has(fileName.split("/")[0]))
        throw new Refusal("unknown-package", `${file} imports ${fileName}`);
  }
  // oxlint-disable-next-line unicorn/no-array-sort
  return [...new Set([...files, ...BUILD_INPUTS])].sort();
}

/** The sha256 of each file of the closure, and of that list as one digest. */
export function sourceDigest(root, entries) {
  const files = closure(root, entries).map((file) => {
    return { path: file, sha256: sha256(read(root, file)) };
  });
  return { digest: sha256(files.map((f) => `${f.sha256}  ${f.path}\n`).join("")), files };
}
