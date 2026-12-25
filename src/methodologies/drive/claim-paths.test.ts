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
  assert.equal(claimedPath("src/{a,b}.ts"), "src");
  assert.equal(claimedPath("src/@(a|b)/x.ts"), "src");
  assert.equal(claimedPath("app/(group)/page.ts"), "app/(group)/page.ts");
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

test("a part with brackets is a name and a pattern", () => {
  for (const [a, b] of [
    ["src/[ab].ts", "src/a.ts"],
    ["src/a.ts", "src/[ab].ts"],
    ["src/[!a].ts", "src/b.ts"],
    ["src/x[0-9]", "src/x7/y.ts"],
    ["src/[ab]/y", "src/[bc]"],
    ["src/[z-a].ts", "src/q.ts"], // no valid pattern: too much rather than too little
    ["app/[id]/page.ts", "app/[id]"],
  ] as const)
    assert.ok(clash(a, b), `${a} ${b}`);
  for (const [a, b] of [
    ["src/[ab].ts", "src/c.ts"],
    ["src/[ab].ts", "src/a_ts"],
    ["src/[!a].ts", "src/a.ts"],
    ["app/[id]/page.ts", "app/users/page.ts"],
    ["app/[id]/a.ts", "app/[id]/b.ts"],
  ] as const)
    assert.ok(!clash(a, b), `${a} ${b}`);
});
