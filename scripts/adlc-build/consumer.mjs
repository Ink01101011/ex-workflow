// An empty project that has only the tarball and its locked dependencies installed.
import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { pack } from "./pack.mjs";
import { call, Refusal } from "./refusal.mjs";

const IN_CONSUMER = fileURLToPath(new URL("./in-consumer/", import.meta.url));

/** One version of each package, from what `pnpm licenses list --json` says. */
export function oneVersionEach(listed) {
  return Object.values(listed)
    .flat()
    .map(({ name, versions, license, paths }) => {
      if (versions.length !== 1)
        throw new Refusal("two-versions", `${name} is locked at ${versions.join(" and ")}`);
      return { name, version: versions[0], licence: license, path: paths[0] };
    });
}

/** The runtime dependencies that the lockfile gave to `tree`: name, version, licence, folder. */
export const lockedPackages = (tree) =>
  oneVersionEach(JSON.parse(call("pnpm", ["licenses", "list", "--json", "--prod"], { cwd: tree })));

/**
 * Installs the tarball. The dependencies are packed from the locked install of `tree`: a plain offline
 * install takes any version in range that the npm cache of this machine happens to hold.
 */
export function installConsumer(dir, tarball, locked) {
  const consumer = join(dir, "consumer");
  mkdirSync(consumer, { recursive: true });
  const overrides = Object.fromEntries(
    locked.map((p) => [p.name, `file:${pack(p.path, join(dir, "deps", p.name))}`]),
  );
  const own = { name: "consumer", version: "0.0.0", private: true, type: "module", overrides };
  writeFileSync(join(consumer, "package.json"), JSON.stringify(own));
  const quiet = ["--no-audit", "--no-fund", "--ignore-scripts", "--offline"];
  call("npm", ["install", ...quiet, tarball], { cwd: consumer });
  cpSync(IN_CONSUMER, consumer, { recursive: true });
  return consumer;
}

/** Every installed package with its version and licence, as npm sees the consumer. */
export function installedPackages(consumer) {
  const found = new Map();
  const walk = (node) => {
    for (const [name, p] of Object.entries(node.dependencies ?? {})) {
      // an optional peer that is not there is listed without a version
      if (p.version !== undefined)
        found.set(name, { name, version: p.version, licence: p.license ?? "none" });
      walk(p);
    }
  };
  walk(JSON.parse(call("npm", ["ls", "--all", "--json", "--long"], { cwd: consumer })));
  return [...found.values()];
}

/** The package closure is the package and what the lockfile has below it: nothing else, no other version. */
export function checkClosure(installed, own, locked) {
  const text = (list) =>
    list
      .map((p) => `${p.name}@${p.version}`)
      // oxlint-disable-next-line unicorn/no-array-sort
      .sort()
      .join(", ");
  const want = text([own, ...locked]);
  if (text(installed) !== want)
    throw new Refusal("other-closure", `installed: ${text(installed)}; locked: ${want}`);
}

/** Loads every entry with import() and require(), and starts the program. */
export function loadEntries(consumer, tree) {
  const { exports, version } = JSON.parse(readFileSync(join(tree, "package.json"), "utf8"));
  const { entries } = JSON.parse(readFileSync(join(tree, "test/api-surface.json"), "utf8"));
  // the surface file does not list adapters, cli and types: they must load, their names are not compared
  const want = Object.keys(exports).map((entry) => [entry, entries[entry] ?? null]);
  const out = call(process.execPath, ["entries.mjs", JSON.stringify(want), version], {
    cwd: consumer,
  });
  const exwf = join(consumer, "node_modules/.bin/exwf");
  writeFileSync(join(consumer, "kanban.json"), "{}");
  call(exwf, ["init", "kanban", "--config", "kanban.json"], { cwd: consumer });
  call(exwf, ["status"], { cwd: consumer });
  return JSON.parse(out).loaded;
}
