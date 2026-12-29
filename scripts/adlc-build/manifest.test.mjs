import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { commitAll, put, refusal, smallRepo, standInCompiler, tempDir } from "./fixture.mjs";
import { checkManifest, makeManifest, pinnedCompiler, pinnedPnpm } from "./manifest.mjs";
import { cleanCommit, closure, entrySources, sha256, sourceDigest } from "./source.mjs";

const licences = [{ name: "ex-workflow", version: "9.9.9", licence: "MIT" }];
/** A repository, an artifact that was built from it, and the options that make its manifest. */
function built(change = {}) {
  const root = smallRepo();
  const dir = tempDir();
  writeFileSync(join(dir, "a.tgz"), "bytes");
  const artifact = {
    name: "npm",
    file: "a.tgz",
    sha256: sha256("bytes"),
    source: sourceDigest(root).digest,
    files: [{ path: "x", size: 1, sha256: "s" }],
    licences,
    ...change,
  };
  return { root, dir, artifacts: [artifact], ...standInCompiler() };
}

test("a manifest names the commit, the source, the lockfile, the tools and the artifact", () => {
  const b = built();
  const m = makeManifest(b);
  assert.equal(m.commit, cleanCommit(b.root));
  assert.equal(m.lockfile, sha256("lock\n"));
  assert.deepEqual(m.versions, {
    contract: 1,
    schemaFingerprint: "f",
    profileShape: sha256("export {};\n"),
  });
  assert.equal(m.tools.compiler.helper, sha256("helper"));
  assert.equal(m.tools.node, process.version);
  assert.deepEqual(m.artifacts, b.artifacts);
  const paths = m.source.files.map((f) => f.path);
  // a file that only a type comes from is in, a file that nothing imports is not
  assert.ok(paths.includes("src/t.ts") && paths.includes("pnpm-lock.yaml"));
  assert.ok(!paths.includes("src/unused.ts"));
  checkManifest({ ...b, manifest: JSON.parse(JSON.stringify(m)) });
});

test("a changed or an untracked file makes the tree dirty", () => {
  const b = built();
  put(b.root, { "new.txt": "" });
  assert.throws(() => makeManifest(b), refusal("dirty-tree", "new.txt"));
  commitAll(b.root);
  makeManifest(b);
  put(b.root, { "README.md": "other\n" });
  assert.throws(() => makeManifest(b), refusal("dirty-tree", "README.md"));
});

test("an artifact of another source is stale", () => {
  const b = built();
  const manifest = makeManifest(b);
  put(b.root, { "src/t.ts": "export type T = 1;\n" });
  commitAll(b.root);
  assert.throws(() => makeManifest(b), refusal("stale-artifact"));
  assert.throws(() => checkManifest({ ...b, manifest }), refusal("stale-artifact"));
});

test("a commit that does not touch the source keeps the manifest good", () => {
  const b = built();
  const manifest = makeManifest(b);
  put(b.root, { "docs/x.md": "x" });
  commitAll(b.root);
  checkManifest({ ...b, manifest });
});

test("the compiler must be the pinned one in platform, bytes, version and helper", () => {
  const { compiler, pins } = standInCompiler();
  assert.throws(() => pinnedCompiler(compiler, pins, "never"), refusal("unpinned-compiler"));
  assert.throws(() => pinnedCompiler(compiler, pins, "win32-x64"), refusal("unpinned-compiler"));
  // the other program must not even start: it would leave a file
  const mark = join(tempDir(), "started");
  put(join(compiler, ".."), { other: `#!/bin/sh\ntouch ${mark}\n` });
  assert.throws(
    () => pinnedCompiler(join(compiler, "../other"), pins, "here"),
    refusal("other-compiler", "the pin is"),
  );
  assert.equal(spawnSync("ls", [mark]).status === 0, false);
  const old = standInCompiler({ says: "crabpot 0.9.0" });
  assert.throws(
    () => pinnedCompiler(old.compiler, old.pins, "here"),
    refusal("other-compiler", "0.9.0"),
  );
  const patched = standInCompiler({ helper: "patched" });
  assert.throws(
    () => pinnedCompiler(patched.compiler, patched.pins, "here"),
    refusal("other-compiler", "its helper"),
  );
});

test("another pnpm is refused", () => {
  assert.throws(() => pinnedPnpm(smallRepo(), "1.0.0"), refusal("other-pnpm"));
});

test("an artifact needs files, licences, and only known licences", () => {
  const refused = (change, code) => assert.throws(() => makeManifest(built(change)), refusal(code));
  refused({ files: [] }, "empty-artifact");
  refused({ files: undefined }, "empty-artifact");
  refused({ licences: [] }, "no-licence");
  refused({ licences: undefined }, "no-licence");
  refused({ licences: [{ name: "p", licence: "GPL-3.0" }] }, "other-licence");
  refused({ licences: [{ name: "p", licence: "none" }] }, "other-licence");
  assert.throws(
    () => makeManifest({ ...built(), artifacts: [] }),
    refusal("empty-artifact", "no artifact"),
  );
});

test("a stored manifest is refused when it or its artifact was changed", () => {
  const b = built();
  const manifest = makeManifest(b);
  const refused = (change, code) =>
    assert.throws(
      () => checkManifest({ ...b, manifest: { ...manifest, ...change } }),
      refusal(code),
    );
  refused({ manifestVersion: 2 }, "bad-manifest");
  refused({ artifacts: undefined }, "bad-manifest");
  refused({ artifacts: [] }, "empty-artifact");
  refused({ lockfile: "x" }, "changed-manifest");
  refused({ versions: { ...manifest.versions, contract: 2 } }, "changed-manifest");
  refused({ source: { ...manifest.source, files: [] } }, "changed-manifest");
  refused({ tools: { ...manifest.tools, compiler: { version: "2" } } }, "changed-manifest");
  assert.throws(() => checkManifest({ ...b, manifest: null }), refusal("bad-manifest"));
  writeFileSync(join(b.dir, "a.tgz"), "other bytes");
  refused({}, "changed-artifact");
});

test("a source that is not whole is refused", () => {
  const root = smallRepo();
  put(root, { "src/index.ts": 'import "./gone.ts";\n' });
  assert.throws(() => closure(root), refusal("missing-source", "src/gone.ts"));
  put(root, { "src/index.ts": 'export { a } from "bantamkit";\n' });
  assert.throws(() => closure(root), refusal("unknown-package", "bantamkit"));
  put(root, { "src/index.ts": 'await import("left-pad");\n' });
  assert.throws(() => closure(root), refusal("unknown-package", "left-pad"));
  put(root, { "src/index.ts": 'import "node:fs";\n', "tsup.config.ts": "export default {};\n" });
  assert.throws(() => entrySources(root), refusal("no-entries"));
  const without = smallRepo();
  spawnSync("rm", [join(without, "LICENSE")]);
  assert.throws(() => sourceDigest(without), refusal("missing-source", "LICENSE"));
  put(root, { "src/common/adlc/version.ts": "" });
  const b = built();
  put(b.root, { "src/common/adlc/version.ts": "" });
  commitAll(b.root);
  assert.throws(() => makeManifest(b), refusal("no-contract-version"));
});

test("the program says how it is used, and refuses by exit code", () => {
  const script = fileURLToPath(new URL("./manifest.mjs", import.meta.url));
  const run = (...args) => spawnSync(process.execPath, [script, ...args], { encoding: "utf8" });
  assert.equal(run().status, 2);
  assert.equal(run("m.json").status, 2);
  const b = built();
  put(b.dir, { "manifest.json": "{}" });
  const r = run(join(b.dir, "manifest.json"), "--compiler", b.compiler, "--root", b.root);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /^REFUSED bad-manifest/);
});
