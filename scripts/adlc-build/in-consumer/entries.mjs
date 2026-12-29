// Runs inside the consumer: each entry loads both ways, from the installed package, with its public names.
import { createRequire } from "node:module";
import { dirname, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { realpathSync } from "node:fs";

const require = createRequire(import.meta.url);
const [want, version] = [JSON.parse(process.argv[2]), process.argv[3]];
const home = realpathSync(dirname(fileURLToPath(import.meta.url)));
const problems = [];
for (const [entry, names] of want) {
  const spec = `ex-workflow${entry.slice(1)}`;
  if (!realpathSync(require.resolve(spec)).startsWith(`${home}${sep}node_modules${sep}`))
    problems.push(`${spec} is not from the installed package`);
  for (const [way, module] of [
    ["import", await import(spec)],
    ["require", require(spec)],
  ]) {
    if (names === null) continue;
    const has = Object.keys(module).filter((n) => n !== "default" && n !== "module.exports");
    const wrong = [
      ...names.filter((n) => !has.includes(n)).map((n) => `-${n}`),
      ...has.filter((n) => !names.includes(n)).map((n) => `+${n}`),
    ];
    if (wrong.length > 0) problems.push(`${way} ${spec}: ${wrong.join(" ")}`);
    if (entry === "." && module.VERSION !== version)
      problems.push(`${way}: VERSION is not ${version}`);
  }
}
if (problems.length > 0) {
  console.error(problems.join("\n"));
  process.exitCode = 1;
} else console.log(JSON.stringify({ loaded: want.length }));
