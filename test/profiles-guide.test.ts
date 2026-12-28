// ADLC D1 (ex-workflow #63): the Kanban and Scrum examples of docs/guide/profiles.md run as written.
// Only the package names are turned into the files of this repository.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const GUIDE = readFileSync(path.join(ROOT, "docs/guide/profiles.md"), "utf8");
const ENTRIES: Record<string, string> = {
  "ex-workflow": "src/index.ts",
  "ex-workflow/kanban": "src/methodologies/kanban/index.ts",
  "ex-workflow/scrum": "src/methodologies/scrum/index.ts",
  "ex-workflow/profiles": "src/profiles/index.ts",
};

function block(name: string): string {
  const fence = new RegExp(`<!-- example: ${name} -->\\n\\n\`\`\`ts\\n(.*?)\`\`\``, "s");
  return GUIDE.match(fence)?.[1] ?? assert.fail(`the guide has no example "${name}"`);
}

async function run(name: string): Promise<Record<string, any>> {
  const source = `${block("shared")}${block(name)}export { early, started, asked };\n`.replace(
    /from "(ex-workflow[^"]*)"/g,
    (_, entry: string) => `from "${pathToFileURL(path.join(ROOT, ENTRIES[entry]!)).href}"`,
  );
  const dir = mkdtempSync(path.join(tmpdir(), "exw-guide-"));
  try {
    const file = path.join(dir, `${name}.mts`);
    writeFileSync(file, source);
    return await import(pathToFileURL(file).href);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

for (const [name, stage] of [
  ["kanban", "dev"],
  ["scrum", "in_progress"],
] as const)
  test(`the ${name} example of the guide: no start without a plan, then one in ${stage}`, async () => {
    const { early, started, asked } = await run(name);
    assert.equal(early.briefs.length, 0);
    assert.equal(started.briefs.length, 1);
    assert.equal(started.state.items["BUG-1"].stage, stage);
    const text = JSON.stringify(asked);
    for (const kind of ["regression-test", "code-review"]) assert.ok(text.includes(kind), kind);
  });
