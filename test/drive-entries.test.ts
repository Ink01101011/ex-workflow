// The import of a job is an entry of its own (design spec 33.15): a host that only runs jobs must not load it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const DRIVE = fileURLToPath(new URL("../src/methodologies/drive/", import.meta.url));

/** Every source file that loading `entry` loads; `import type` is erased and loads nothing. */
function loaded(entry: string, seen = new Set<string>()): Set<string> {
  if (seen.has(entry)) return seen;
  seen.add(entry);
  const js = ts.transpileModule(readFileSync(entry, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  for (const { fileName } of ts.preProcessFile(js).importedFiles)
    if (fileName.startsWith(".")) loaded(path.resolve(path.dirname(entry), fileName), seen);
  return seen;
}

test("ex-workflow/drive loads no file of the import", () => {
  const imports = (entry: string) =>
    [...loaded(path.join(DRIVE, entry))]
      .map((f) => path.basename(f))
      .filter((f) => f.startsWith("import"));
  assert.deepEqual(imports("import.ts").sort(), ["import-input.ts", "import-runs.ts", "import.ts"]);
  assert.deepEqual(imports("index.ts"), []);
});
