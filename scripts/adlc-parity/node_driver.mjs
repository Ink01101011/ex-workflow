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

const rows = cases.map((c) => {
  try {
    return JSON.stringify(runCase(c, base));
  } catch (e) {
    return JSON.stringify({ name: c.name, check: c.check, error: `${e.name}: ${e.message}` });
  }
});
process.stdout.write(
  JSON.stringify({
    output: rows.map((r) => r + "\n").join(""),
    fingerprint: createHash("sha256").update(JSON.stringify(schema)).digest("hex"),
  }),
);
