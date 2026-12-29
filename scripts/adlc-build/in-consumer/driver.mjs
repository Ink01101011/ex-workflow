// Runs inside the consumer: the shared cases with the compiled runner in ./cases. One row for a case:
// { name, touched, row }. `touched` are the names that the case asked for and that no public entry has.
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";

const [runner, casesFile] = process.argv.slice(2);
const touched = new Set();
globalThis.adlcNotPublic = touched;
const { runCase } = await import(pathToFileURL(resolve(runner)).href);
const { base, cases } = JSON.parse(readFileSync(casesFile, "utf8"));
const rows = [];
for (const c of cases) {
  touched.clear();
  let row;
  try {
    row = JSON.stringify(await runCase(c, base));
  } catch (e) {
    row = JSON.stringify({ name: c.name, check: c.check, error: `${e.name}: ${e.message}` });
  }
  rows.push({ name: c.name, touched: [...touched], row });
}
process.stdout.write(JSON.stringify(rows));
