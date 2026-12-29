import { statSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { build } from "tsup";

const file = "size-budget.json";

// every row, in the order of the report: the file of a package entry, or a bundle measured below
const BUNDLES = {
  "core+scrum": ".size-measure/measure.mjs",
  "core+kanban": ".size-measure/measure-kanban.mjs",
  "core+waterfall": ".size-measure/measure-waterfall.mjs",
  "core+investigation": ".size-measure/measure-investigation.mjs",
  "core+experimentation": ".size-measure/measure-experimentation.mjs",
  "core+drive": ".size-measure/measure-drive.mjs",
  "core+drive-import": ".size-measure/measure-drive-import.mjs",
  schema: ".size-measure/measure-schema.mjs",
  "core+registry": ".size-measure/measure-registry.mjs",
  "core+policies": ".size-measure/measure-policies.mjs",
  // the entry with the chunk it shares: what a host that takes only this one loads
  "integrated, whole": ".size-measure/measure-integrated.mjs",
  "profiles, whole": ".size-measure/measure-profiles.mjs",
};
const ROWS = [
  "dist/index.mjs",
  "dist/scrum/index.mjs",
  "dist/kanban/index.mjs",
  "core+scrum",
  "core+kanban",
  "dist/waterfall/index.mjs",
  "core+waterfall",
  "dist/schema/index.mjs",
  "dist/investigation/index.mjs",
  "core+investigation",
  "dist/experimentation/index.mjs",
  "core+experimentation",
  "dist/drive/index.mjs",
  "core+drive",
  "dist/drive-import/index.mjs",
  "core+drive-import",
  "schema",
  "dist/registry/index.mjs",
  "core+registry",
  "dist/policies/index.mjs",
  "core+policies",
  "dist/integrated/index.mjs",
  "integrated, whole",
  "dist/profiles/index.mjs",
  "profiles, whole",
];
// these had no budget before this check; a new entry does not join them without being named here
const UNBUDGETED = ["./adapters", "./cli", "./types"];

const current = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};

/** What the budget and the entries of the package do not agree on. */
function disagreements() {
  const found = [];
  const rows = Object.keys(current).filter((k) => k !== "note" && k !== "measured");
  const files = new Set();
  for (const [name, target] of Object.entries(
    JSON.parse(readFileSync("package.json", "utf8")).exports,
  )) {
    const path = target?.import?.default?.replace(/^\.\//, "");
    if (!path) found.push(`entry "${name}" names no file to import`);
    else {
      files.add(path);
      if (!UNBUDGETED.includes(name) && !rows.includes(path))
        found.push(`entry "${name}" has no row "${path}" in ${file}`);
    }
  }
  for (const row of rows)
    if (!ROWS.includes(row)) found.push(`row "${row}" is not measured`);
    else if (!BUNDLES[row] && !files.has(row)) found.push(`row "${row}" has no entry`);
  for (const row of ROWS)
    if (!rows.includes(row)) found.push(`"${row}" is measured and has no row in ${file}`);
  return found;
}

const wrong = disagreements();
if (wrong.length) {
  console.error(wrong.join("\n"));
  process.exit(1);
}
// the check above alone, without the builds
if (process.argv.includes("--entries")) process.exit(0);

for (const [name, entry] of [
  ["measure", "scripts/measure-entry.ts"],
  ["measure-kanban", "scripts/measure-kanban-entry.ts"],
  ["measure-waterfall", "scripts/measure-waterfall-entry.ts"],
  ["measure-investigation", "scripts/measure-investigation-entry.ts"],
  ["measure-experimentation", "scripts/measure-experimentation-entry.ts"],
  ["measure-drive", "scripts/measure-drive-entry.ts"],
  ["measure-drive-import", "scripts/measure-drive-import-entry.ts"],
  ["measure-schema", "scripts/measure-schema-entry.ts"],
  ["measure-registry", "scripts/measure-registry-entry.ts"],
  ["measure-policies", "scripts/measure-policies-entry.ts"],
  ["measure-integrated", "scripts/measure-integrated-entry.ts"],
  ["measure-profiles", "scripts/measure-profiles-entry.ts"],
]) {
  await build({
    entry: { [name]: entry },
    format: ["esm"],
    minify: true,
    treeshake: true,
    splitting: false,
    dts: false,
    sourcemap: false,
    clean: name === "measure",
    silent: true,
    outDir: ".size-measure",
    platform: "node",
    target: "node18",
    external: ["ex-flow", "exsorted"],
    metafile: true,
  });
}

const measured = Object.fromEntries(ROWS.map((k) => [k, statSync(BUNDLES[k] ?? k).size]));
// the note lives in size-budget.json (hand-edited per phase); --write keeps it instead of overwriting it
const NOTE = current.note ?? "budgets set at measured size (owner decision); ratchets down only";
const budgets = {};
for (const k of ROWS) budgets[k] = current[k];

let failed = false;
for (const [k, size] of Object.entries(measured)) {
  const ok = size <= budgets[k];
  if (!ok) failed = true;
  console.log(`${ok ? "ok  " : "FAIL"} ${k} ${size} B (budget ${budgets[k]} B)`);
}
if (process.argv.includes("--write") && !failed) {
  // ratchet: a stored budget may only be lowered, never raised
  const out = {};
  for (const k of Object.keys(measured)) out[k] = Math.min(budgets[k], measured[k]);
  out.measured = { ...measured };
  out.note = NOTE;
  writeFileSync(file, JSON.stringify(out, null, 2) + "\n");
}
if (failed) {
  console.error(
    "size budget exceeded; reduce the bundle or justify a measured change in size-budget.json",
  );
  process.exit(1);
}
