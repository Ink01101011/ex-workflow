// Texts that point into a folder, in many spellings, compared with what Node makes of them.
import { test } from "node:test";
import assert from "node:assert/strict";
import { posix, win32 } from "node:path";
import { fileURLToPath } from "node:url";
import { foldersOf, onTheWay, placesBelow } from "./workspace-text.ts";

/** May the text name `dir`, or something in it? */
function names(text: string, dir: string, root: string, bases: string[] = []): boolean {
  const wanted = `/${foldersOf(dir).slice(foldersOf(root).length).join("/")}`;
  return placesBelow(text, foldersOf(root), bases.map(foldersOf)).some((place) =>
    [...onTheWay(place)].includes(wanted),
  );
}

test("one folder in every spelling", () => {
  const root = "/w/job";
  const dir = "/w/job/t";
  for (const text of [
    "/w/job/t",
    "/w/job/t/",
    "/w/job//t/o",
    "//w/job/t/o",
    "/w/job/./t/o",
    "/w/job/x/../t/o",
    "/../w/job/t/o",
    "/W/Job/T/o",
    "file:///w/job/t/o",
    "FILE:/w/job/t/o",
    "file://localhost/w/job/t/o",
    "file://host/w/job/t/o",
    "file:///w/job/%74/o",
    "file:///w/job/x/%2e%2e/t/o",
    "/w%2Fjob%2ft",
    "/w/job/%2574/o",
    "/w/job/%FF%2F../t/o",
    "/w/job/%252574/o",
    "/w/job/ //../t/o",
    "/w/job/%2525252574/o",
    "file:///w/job/t?/../x",
    "/w/job/t, and more",
    "C:t/o",
    "file:///w/jo\tb/t/o",
    "\\w\\job\\t\\o",
    "C:\\w\\job\\t",
    "/private/w/job/t",
    "/w/job/t./o",
    "/w/job /t /o",
    "/w/job/t:12",
    "/w/job/t#L3",
    "see /w/job/t/o.log.",
    "the folder /w/job/t.",
    "[log](/w/job/t)",
    "vscode://file/w/job/t/o:3",
    "t/o",
    "./t/o",
    "../job/t/o",
    "job/t/o",
    "w/job/t",
    "~/t/o",
    "~me/job/t",
    "$HOME/job/t/o",
    "${TMP}/t",
    "%TEMP%\\t\\o",
  ])
    assert.ok(names(text, dir, root), text);
  for (const text of [
    "/w/job/t2/o",
    "/w/job/t.log",
    "/w/job/t-1",
    "/w/job/u/t",
    "/w/job",
    "/w/job/t/../u",
    "/w/other/t",
    "/t/o",
    "abc123",
    "https://example.org/t/o",
    "src/t.ts",
    "",
  ])
    assert.ok(!names(text, dir, root), text);
  assert.ok(names("/w/job/t,:3", "/w/job/t,", root));
  // read from the folder it was written in
  assert.ok(names("../../job/t/o", dir, root, ["/w/x/y"]));
  assert.ok(names("dist/o", "/w/job/wt/dist", root, ["/w/job/wt"]));
  // the same letters in another Unicode form
  assert.ok(names("/w/cafe\u0301/t/o", "/w/caf\u00e9/t", "/w/caf\u00e9"));
});

/** Numbers from a fixed start, so that a failure can be repeated. */
function dice(seed: number) {
  let n = seed;
  return (sides: number) => {
    n = (Math.imul(n, 1664525) + 1013904223) >>> 0;
    return Math.floor((n / 2 ** 32) * sides);
  };
}

test("no spelling that Node resolves into the folder is missed", () => {
  const roll = dice(7);
  const pick = <T>(list: readonly T[]) => list[roll(list.length)]!;
  const bits = [
    "/",
    "//",
    "/./",
    "/../",
    "/x/../",
    "\\",
    "w",
    "job",
    "t",
    "wt",
    "T",
    "Job",
    "o",
    "..",
    ".",
    "%2e",
    "%2F",
    "%74",
    "%5c",
    "x",
    " ",
    "t.",
    "é",
  ];
  const starts = [
    "",
    "/w/job/",
    "/w/job",
    "/w/",
    "file://",
    "file:///w/job/",
    "file://localhost/w/job/",
    "file:",
    "C:/w/job/",
    "file:///C:/w/job/",
    "C:\\w\\job\\",
    "../",
    "./",
    "//w/job/",
  ];
  const cwds = ["/w/job", "/w", "/", "/w/job/wt", "/srv/repo"];
  const dirs = ["/w/job/t", "/w/job/wt/t"];
  const inside = (path: string, dir: string) =>
    `${path
      .toLowerCase()
      .replaceAll("\\", "/")
      .replace(/^[a-z]:/, "")}/`.startsWith(`${dir}/`);
  let hits = 0;
  for (let i = 0; i < 40_000; i++) {
    let text = pick(starts);
    for (let k = 1 + roll(6); k > 0; k--) text += pick(bits);
    const meant: string[] = [];
    for (const cwd of cwds) meant.push(posix.resolve(cwd, text), win32.resolve(`C:${cwd}`, text));
    if (text.startsWith("file:"))
      for (const windows of [false, true])
        try {
          // a host other than this one is refused off Windows; the path is what counts here
          const url = new URL(text);
          if (!windows) url.host = "";
          meant.push((windows ? win32 : posix).normalize(fileURLToPath(url, { windows })));
        } catch {
          // no file URL
        }
    for (const dir of dirs)
      if (meant.some((path) => inside(path, dir))) {
        hits++;
        assert.ok(names(text, dir, "/w/job", cwds), `${JSON.stringify(text)} names ${dir}`);
      }
  }
  assert.ok(hits > 1_000, `only ${hits} texts pointed into the folder`);
});
