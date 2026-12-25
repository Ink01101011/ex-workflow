import { test } from "node:test";
import assert from "node:assert/strict";
import { claimedPath, firstClash } from "./claim-paths.ts";

const clash = (a: string, b: string) =>
  firstClash([claimedPath(a)], [claimedPath(b)]) !== undefined;

test("a folder clashes with what is in it, not with a name that starts the same", () => {
  assert.ok(clash("src/a", "src/a/b.ts"));
  assert.ok(clash("src/a/b.ts", "src/a"));
  assert.ok(clash("src/a.ts", "src/a.ts"));
  assert.ok(!clash("src/a", "src/ab.ts"));
  assert.ok(!clash("src/ab.ts", "src/a"));
  assert.ok(!clash("src/a", "test/src/a"));
  assert.ok(!clash("src/a.ts", "src/A.ts"));
});

test("every spelling of a path is one claim", () => {
  for (const same of ["src/a", "./src/a", "src/a/", "src//a", " src/a ", "src\\a", "src/x/../a"])
    assert.equal(claimedPath(same), "src/a", same);
  assert.equal(claimedPath("../other/a"), "../other/a");
  assert.equal(claimedPath("/tmp/./a/"), "/tmp/a");
  assert.equal(claimedPath("/../a"), "/a");
});

test("a wildcard claims the folder it stands in", () => {
  assert.equal(claimedPath("src/a/*.ts"), "src/a");
  assert.equal(claimedPath("src/**/x.ts"), "src");
  assert.equal(claimedPath("src/a?.ts"), "src");
  assert.equal(claimedPath("*.md"), "");
  // a folder name of some web frameworks, not a wildcard
  assert.equal(claimedPath("app/[id]/page.ts"), "app/[id]/page.ts");
});

test("the repository root holds every relative path, and `/` every absolute one", () => {
  for (const root of [".", "./", "src/..", "..", "../.."])
    assert.equal(claimedPath(root), "", root);
  assert.ok(clash(".", "src/a"));
  assert.ok(clash("src/a", "."));
  assert.ok(clash("/", "/tmp/a"));
  assert.ok(!clash(".", "/tmp/a"));
  assert.ok(!clash("/", "src"));
  assert.ok(!clash("/src", "src"));
});

test("the first clash names both paths", () => {
  assert.deepEqual(firstClash(["docs", "src/a"], ["test", "src"]), {
    mine: "src/a",
    theirs: "src",
  });
  assert.equal(firstClash([], ["src"]), undefined);
});
