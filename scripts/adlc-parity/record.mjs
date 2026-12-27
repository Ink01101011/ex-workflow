// Developer tool: records on Node the expected answer of each case that says in words why it is right
// (`why`). Run it through tsx after a case is added; read every recorded answer against the spec.
//
//   node --import tsx scripts/adlc-parity/record.mjs <runner.ts> <cases.json>
//
// The cases without `why` are older and are left as they are.
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const [runner, casesFile] = process.argv.slice(2);
if (!casesFile) {
  console.error("usage: record.mjs <runner.ts> <cases.json>");
  process.exit(2);
}
const { runCase } = await import(pathToFileURL(resolve(runner)).href);
const file = JSON.parse(readFileSync(casesFile, "utf8"));
let recorded = 0;
for (const c of file.cases) {
  if (c.why === undefined) continue;
  const { ok, codes, extra } = await runCase(c, file.base);
  c.expect = { ok, ...(ok ? {} : { codes }), totals: extra.totals };
  recorded++;
}
// a character that cannot be seen stays an escape in the file
const hidden = /[\p{Default_Ignorable_Code_Point}\p{Cf}\u00a0]/gu;
const escape = (c) =>
  Array.from(
    { length: c.length },
    (_, i) => `\\u${c.charCodeAt(i).toString(16).padStart(4, "0")}`,
  ).join("");
writeFileSync(casesFile, `${JSON.stringify(file, null, 2).replace(hidden, escape)}\n`);
console.log(`recorded: ${recorded} of ${file.cases.length}`);
