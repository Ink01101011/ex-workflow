import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, readFileSync, renameSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { addSuites, countCases } from "./cases.mjs";
import { checkClosure, loadEntries, oneVersionEach } from "./consumer.mjs";
import { put, refusal, smallRepo, tempDir } from "./fixture.mjs";
import { pack, sameBuild, tarballFiles } from "./pack.mjs";
import { call } from "./refusal.mjs";
import { writeRunners } from "./runners.mjs";

test("a program that fails is a refusal with its words", () => {
  const fails = () => call(process.execPath, ["-e", "console.error('why');process.exit(3)"]);
  assert.throws(fails, refusal("command-failed", "why"));
  assert.throws(() => call("no-such-program", []), refusal("command-failed"));
});

test("a tarball lists its files, and two builds must be the same bytes", () => {
  const dir = tempDir();
  const build = (name, files) => {
    put(join(dir, name), { "package.json": '{"name":"p","version":"1.0.0"}', ...files });
    const tarball = pack(join(dir, name), join(dir, `${name}-packed`));
    return { tarball, files: tarballFiles(tarball, join(dir, `${name}-open`)) };
  };
  const a = build("a", { "x.js": "1", "deep/y.js": "2" });
  const paths = a.files.map((f) => f.path);
  assert.deepEqual(paths, ["package/deep/y.js", "package/package.json", "package/x.js"]);
  assert.match(sameBuild(a, build("b", { "x.js": "1", "deep/y.js": "2" })), /^[0-9a-f]{64}$/);
  const differs = (files, text) =>
    assert.throws(() => sameBuild(a, build(`c${text}`, files)), refusal("not-reproducible", text));
  differs({ "x.js": "other", "deep/y.js": "2" }, "x.js");
  differs({ "x.js": "1" }, "y.js");
  differs({ "x.js": "1", "deep/y.js": "2", "more.js": "" }, "more.js");
  put(dir, { "other.tgz": "x" });
  const packedOtherwise = { ...a, tarball: join(dir, "other.tgz") };
  assert.throws(() => sameBuild(a, packedOtherwise), refusal("not-reproducible", "tarballs"));
  // a folder that holds a file already: which one is the tarball is not known
  assert.throws(() => pack(join(dir, "a"), dir), refusal("no-tarball"));
});

test("a package more, less or of another version is another closure", () => {
  const own = { name: "ex-workflow", version: "1" };
  const locked = [{ name: "ex-flow", version: "1" }];
  checkClosure([locked[0], own], own, locked);
  for (const installed of [
    [own],
    [own, { name: "ex-flow", version: "2" }],
    [own, ...locked, { name: "bantamkit", version: "1" }],
  ])
    assert.throws(() => checkClosure(installed, own, locked), refusal("other-closure"));
});

test("a dependency that is locked at two versions is refused", () => {
  const p = { name: "p", versions: ["1"], license: "MIT", paths: ["/p"] };
  assert.deepEqual(oneVersionEach({ MIT: [p] }), [
    { name: "p", version: "1", licence: "MIT", path: "/p" },
  ]);
  assert.throws(
    () => oneVersionEach({ MIT: [{ ...p, versions: ["1", "2"] }] }),
    refusal("two-versions", "1 and 2"),
  );
});

test("each entry must load from the installed package, with its names and its version", () => {
  const consumer = tempDir();
  const tree = tempDir();
  const script = fileURLToPath(new URL("./in-consumer/entries.mjs", import.meta.url));
  put(tree, {
    "package.json": '{"version":"1.0.0","exports":{".":{},"./cli":{}}}',
    "test/api-surface.json": '{"entries":{".":["VERSION","a"]}}',
  });
  const home = "node_modules/ex-workflow";
  put(consumer, {
    "entries.mjs": readFileSync(script, "utf8"),
    [`${home}/package.json`]: '{"exports":{".":"./i.cjs","./cli":"./c.cjs"}}',
    [`${home}/c.cjs`]: "exports.run = 1;",
    "node_modules/.bin/exwf": "#!/bin/sh\nexit 0\n",
  });
  chmodSync(join(consumer, "node_modules/.bin/exwf"), 0o755);
  const cjs = (version, name) =>
    put(consumer, { [`${home}/i.cjs`]: `exports.VERSION = "${version}"; exports.${name} = 1;` });
  cjs("1.0.0", "a");
  assert.equal(loadEntries(consumer, tree), 2);
  cjs("1.0.0", "b");
  assert.throws(() => loadEntries(consumer, tree), refusal("command-failed", "-a +b"));
  cjs("2.0.0", "a");
  assert.throws(() => loadEntries(consumer, tree), refusal("command-failed", "VERSION is not"));
  cjs("1.0.0", "a");
  const elsewhere = tempDir();
  renameSync(join(consumer, home), join(elsewhere, "p"));
  symlinkSync(join(elsewhere, "p"), join(consumer, home));
  assert.throws(
    () => loadEntries(consumer, tree),
    refusal("command-failed", "not from the installed"),
  );
});

test("a package on which no case could run is refused", () => {
  const suite = { total: 2, equal: 0, notPublic: 2 };
  assert.throws(() => addSuites({ a: suite }), refusal("no-cases"));
  assert.equal(addSuites({ a: suite, b: { ...suite, equal: 1, notPublic: 1 } }).notPublic, 3);
});

const cases = [
  { name: "a", check: "k", expect: { ok: true, totals: { n: 1 } } },
  { name: "b", check: "k", expect: { ok: false, codes: ["c"] } },
];
const good = [
  '{"name":"a","ok":true,"codes":[],"extra":{"totals":{"n":1}}}',
  '{"name":"b","ok":false,"codes":["c"],"extra":{}}',
];
const rowsOf = (rows) => rows.map((row, i) => ({ name: cases[i].name, touched: [], row }));

test("a case counts only with the recorded answer, equal to the source", () => {
  const all = countCases(cases, rowsOf(good), good);
  assert.deepEqual([all.total, all.equal, all.notPublic], [2, 2, 0]);
  const refused = (i, row, text) => {
    const changed = good.map((r, n) => (n === i ? row : r));
    // the source gives the same wrong answer: the recorded one still decides
    assert.throws(() => countCases(cases, rowsOf(changed), changed), refusal("case-differs", text));
  };
  refused(0, good[0].replace("true", "false"), "recorded");
  refused(0, good[0].replace('"n":1', '"n":2'), "recorded");
  refused(1, good[1].replace('"c"', '"d"'), "recorded");
  refused(1, '{"name":"b","error":"boom"}', "boom");
  const longer = [good[0].replace('"ok"', '"result":1,"ok"'), good[1]];
  assert.throws(
    () => countCases(cases, rowsOf(longer), good),
    refusal("case-differs", "of the source"),
  );
});

test("a case that asked for a name which is not public is never equal", () => {
  const rows = rowsOf(good);
  rows[0].touched = ["f.ts#x"];
  const count = countCases(cases, rows, good);
  assert.deepEqual([count.equal, count.notPublic, count.missing], [1, 1, ["f.ts#x"]]);
  assert.deepEqual(count.checks, { k: { total: 2, equal: 1 } });
});

test("zero cases, a missing row and a row of another case are refused", () => {
  assert.throws(() => countCases([], [], []), refusal("no-cases"));
  assert.throws(() => countCases(cases, rowsOf(good).slice(1), good), refusal("missing-rows"));
  assert.throws(() => countCases(cases, rowsOf(good), good.slice(1)), refusal("missing-rows"));
  const swapped = rowsOf(good).map((r) => ({ ...r, name: "z" }));
  assert.throws(() => countCases(cases, swapped, good), refusal("case-differs", 'is for "z"'));
});

test("a runner gets the public function of the same source, and a stand-in for any other", async () => {
  const tree = smallRepo();
  put(tree, {
    "src/index.ts":
      'export { open as renamed } from "./parts.ts";\nexport { twin } from "./t.ts";\n',
    "src/t.ts": "export const twin = () => 1;\n",
    "src/parts.ts":
      "export const open = () => 7;\nexport const twin = () => 2;\nexport const closed = () => 3;\nexport type T = number;\n",
    "test/support/run.ts":
      'import { open, twin, closed, type T } from "../../src/parts.ts";\nimport { two } from "./more.ts";\nexport const all: [string, () => T][] = [["open", open], ["twin", twin], ["closed", closed], ["two", two]];\n',
    "test/support/more.ts": "export const two = () => 2;\n",
  });
  const out = tempDir();
  const runners = ["test/support/run.ts"];
  writeRunners(tree, out, runners);
  put(out, {
    "package.json": '{"type":"module"}',
    "node_modules/ex-workflow/package.json": '{"type":"module","exports":"./i.js"}',
    "node_modules/ex-workflow/i.js":
      "export const renamed = () => 'installed'; export const twin = 0;",
  });
  globalThis.adlcNotPublic = new Set();
  const { all } = await import(pathToFileURL(join(out, "test/support/run.js")).href);
  const f = Object.fromEntries(all);
  assert.equal(f.open(), "installed");
  assert.equal(f.two(), 2);
  // `twin` is a public name too, but of another file: it is not the same function
  assert.throws(f.twin, /not public/);
  assert.throws(f.closed, /not public/);
  assert.deepEqual([...globalThis.adlcNotPublic], ["src/parts.ts#twin", "src/parts.ts#closed"]);

  put(tree, { "test/support/run.ts": 'import * as p from "../../src/parts.ts";\np.open();\n' });
  assert.throws(() => writeRunners(tree, tempDir(), runners), refusal("unknown-import"));
});

test("the program refuses bad arguments before it builds anything", () => {
  const script = fileURLToPath(new URL("./npm.mjs", import.meta.url));
  const root = smallRepo();
  const run = (...args) =>
    spawnSync(process.execPath, [script, "--root", root, ...args], { encoding: "utf8" });
  const full = tempDir();
  put(full, { keep: "me" });
  for (const args of [
    [],
    ["--compiler", "x"],
    ["--out", tempDir()],
    ["--compiler", "x", "--out", full],
    ["--compiler", "x", "--out", join(root, "out")],
  ])
    assert.equal(run(...args).status, 2, args.join(" "));
  assert.equal(readFileSync(join(full, "keep"), "utf8"), "me");
  put(root, { dirty: "" });
  const out = join(tempDir(), "new");
  const r = run("--compiler", "x", "--out", out);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /^REFUSED dirty-tree/);
  assert.equal(existsSync(join(out, "build-1")), false);
});
