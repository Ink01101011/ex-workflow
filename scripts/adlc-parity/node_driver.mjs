// Node side of run.mjs (started through tsx). Prints { output, fingerprint } as JSON.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const [root, runner, casesFile, schemaFile, schemaName] = process.argv.slice(2);
const load = (file) => import(pathToFileURL(join(root, file)).href);
const { runCase } = await load(runner);
const schema = (await load(schemaFile))[schemaName];
const { base, cases } = JSON.parse(readFileSync(join(root, casesFile), "utf8"));

const rows = [];
// one after the other: a case may be async
for (const c of cases) {
  try {
    rows.push(JSON.stringify(await runCase(c, base)));
  } catch (e) {
    rows.push(JSON.stringify({ name: c.name, check: c.check, error: `${e.name}: ${e.message}` }));
  }
}
process.stdout.write(
  JSON.stringify({
    output: rows.map((r) => r + "\n").join(""),
    fingerprint: createHash("sha256").update(JSON.stringify(schema)).digest("hex"),
  }),
);
