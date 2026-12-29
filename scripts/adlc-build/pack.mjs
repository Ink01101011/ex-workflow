// Builds the npm tarball from a clean export of a commit, never from the working tree.
import { mkdirSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { call, Refusal } from "./refusal.mjs";
import { sha256, sourceDigest } from "./source.mjs";

function filesBelow(dir, below = "") {
  return readdirSync(join(dir, below), { withFileTypes: true }).flatMap((e) => {
    const path = below === "" ? e.name : `${below}/${e.name}`;
    return e.isDirectory() ? filesBelow(dir, path) : [path];
  });
}

/** Path, size and sha256 of every file in a tarball, unpacked into `dir`. */
export function tarballFiles(tarball, dir) {
  mkdirSync(dir, { recursive: true });
  call("tar", ["-xzf", tarball, "-C", dir]);
  // oxlint-disable-next-line unicorn/no-array-sort
  const paths = filesBelow(dir).sort();
  return paths.map((path) => {
    const full = join(dir, path);
    return { path, size: statSync(full).size, sha256: sha256(readFileSync(full)) };
  });
}

/** Packs the package in `from` into the new folder `to`; gives the path of the tarball. */
export function pack(from, to) {
  mkdirSync(to, { recursive: true });
  call("npm", ["pack", "--ignore-scripts", "--pack-destination", to], { cwd: from });
  const made = readdirSync(to);
  if (made.length !== 1) throw new Refusal("no-tarball", `npm pack made ${made.length} files`);
  return join(to, made[0]);
}

/** One build: export, install from the lockfile without network and scripts, build, pack. */
export function buildOnce(root, commit, dir) {
  const tree = join(dir, "tree");
  mkdirSync(tree, { recursive: true });
  call("git", ["-C", root, "archive", "-o", join(dir, "tree.tar"), commit]);
  call("tar", ["-xf", join(dir, "tree.tar"), "-C", tree]);
  const source = sourceDigest(tree).digest;
  call("pnpm", ["install", "--offline", "--frozen-lockfile", "--ignore-scripts"], { cwd: tree });
  // `minify` is what a release ships (prepublishOnly ends with it)
  call("pnpm", ["minify"], { cwd: tree });
  const tarball = pack(tree, join(dir, "packed"));
  return { tree, source, tarball, files: tarballFiles(tarball, join(dir, "unpacked")) };
}

/** Refuses two builds of one commit that are not the same bytes, and names the files. */
export function sameBuild(first, second) {
  const other = new Map(second.files.map((f) => [f.path, f.sha256]));
  const differ = first.files.filter((f) => other.get(f.path) !== f.sha256).map((f) => f.path);
  const paths = new Set(first.files.map((f) => f.path));
  differ.push(...second.files.filter((f) => !paths.has(f.path)).map((f) => f.path));
  if (differ.length > 0)
    throw new Refusal("not-reproducible", `two builds differ in: ${differ.join(", ")}`);
  const [a, b] = [first, second].map((x) => sha256(readFileSync(x.tarball)));
  if (a !== b) throw new Refusal("not-reproducible", "same files, but the tarballs differ");
  return a;
}
