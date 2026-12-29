// The shared cases on the installed package, against their recorded answers and against the source tree.
// A case that needs a function which is not public is counted as `notPublic`, never as passed.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { call, Refusal } from "./refusal.mjs";
import { writeRunners } from "./runners.mjs";

const require = createRequire(import.meta.url);
const NODE_DRIVER = fileURLToPath(new URL("../adlc-parity/node_driver.mjs", import.meta.url));

const SUITES = [
  {
    name: "contract",
    runner: "test/support/adlc-case-runner.ts",
    cases: "test/fixtures/adlc/cases.json",
  },
  {
    name: "launch",
    runner: "test/support/adlc-launch-case-runner.ts",
    cases: "test/fixtures/adlc/launch-cases.json",
  },
];

/** Why the row is not the recorded answer of the case; undefined when it is. */
function judge(row, c) {
  const value = JSON.parse(row);
  if (value.error !== undefined) return value.error;
  const { ok, codes, ...extra } = c.expect;
  const same =
    value.ok === ok &&
    (ok || isDeepStrictEqual(value.codes, codes)) &&
    Object.entries(extra).every(([key, want]) => isDeepStrictEqual(value.extra?.[key], want));
  return same ? undefined : "not the recorded answer";
}

/** Counts of one suite. `rows` are of the installed package, `source` of the source tree. */
export function countCases(cases, rows, source) {
  if (cases.length === 0) throw new Refusal("no-cases", "the suite has no case");
  if (rows.length !== cases.length || source.length !== cases.length)
    throw new Refusal(
      "missing-rows",
      `${cases.length} cases, ${rows.length} rows installed, ${source.length} rows of the source`,
    );
  const count = { total: cases.length, equal: 0, notPublic: 0, checks: {}, missing: [] };
  const missing = new Set();
  const wrong = [];
  cases.forEach((c, i) => {
    const kind = (count.checks[c.check] ??= { total: 0, equal: 0 });
    kind.total++;
    const { name, touched, row } = rows[i];
    if (name !== c.name) wrong.push(`row ${i} is for "${name}", not "${c.name}"`);
    // the answer does not count when a name was missing, even if the runner caught the error
    else if (touched.length > 0) {
      count.notPublic++;
      for (const t of touched) missing.add(t);
    } else {
      const why = judge(row, c) ?? (row === source[i] ? undefined : "not the answer of the source");
      if (why) wrong.push(`case "${c.name}": ${why}`);
      else {
        kind.equal++;
        count.equal++;
      }
    }
  });
  if (wrong.length > 0) throw new Refusal("case-differs", wrong.join("\n"));
  // oxlint-disable-next-line unicorn/no-array-sort
  count.missing = [...missing].sort();
  return count;
}

/** The counts of all suites; a package on which nothing could run is refused. */
export function addSuites(suites) {
  const total = (key) => Object.values(suites).reduce((n, s) => n + s[key], 0);
  if (total("equal") === 0) throw new Refusal("no-cases", "no case could run on the package");
  return { total: total("total"), equal: total("equal"), notPublic: total("notPublic"), suites };
}

/** Runs every suite on the package that is installed in `consumer`. */
export function runCases(tree, consumer) {
  writeRunners(
    tree,
    join(consumer, "cases"),
    SUITES.map((s) => s.runner),
  );
  const result = {};
  for (const { name, runner, cases } of SUITES) {
    const file = join(tree, cases);
    const args = ["driver.mjs", join("cases", runner.replace(/\.ts$/, ".js")), file];
    const rows = JSON.parse(call(process.execPath, args, { cwd: consumer }));
    const source = JSON.parse(
      call(process.execPath, [
        require.resolve("tsx/cli"),
        NODE_DRIVER,
        tree,
        runner,
        cases,
        "src/schema/generated.ts",
        "ADLC_DEFINITIONS",
      ]),
    );
    result[name] = countCases(
      JSON.parse(readFileSync(file, "utf8")).cases,
      rows,
      source.output.split("\n").filter((l) => l !== ""),
    );
  }
  return addSuites(result);
}
