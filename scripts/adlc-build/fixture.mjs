// Test support: a small repository with one commit, and a stand-in for the compiler with its pins.
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after } from "node:test";
import { fileURLToPath } from "node:url";
import { call } from "./refusal.mjs";
import { sha256 } from "./source.mjs";

const made = [];
after(() => made.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

export function tempDir() {
  const dir = mkdtempSync(join(tmpdir(), "adlc-build-"));
  made.push(dir);
  return dir;
}

export function put(dir, files) {
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), text);
  }
}

const git = (dir, ...args) =>
  call("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args]);

export function commitAll(dir) {
  git(dir, "add", "-A");
  git(dir, "-c", "core.hooksPath=/dev/null", "commit", "-q", "-m", "x");
}

/** The least that the scripts read of a repository. */
export function smallRepo() {
  const own = fileURLToPath(new URL("../../package.json", import.meta.url));
  const { packageManager } = JSON.parse(readFileSync(own, "utf8"));
  const dir = tempDir();
  put(dir, {
    "package.json": JSON.stringify({
      name: "ex-workflow",
      version: "9.9.9",
      packageManager,
      dependencies: { "ex-flow": "1" },
    }),
    "pnpm-lock.yaml": "lock\n",
    "tsup.config.ts": 'export default { entry: { index: "src/index.ts" } };\n',
    "tsconfig.json": "{}\n",
    "README.md": "r\n",
    LICENSE: "l\n",
    "CHANGELOG.md": "c\n",
    "src/index.ts": 'import type { T } from "./t.ts";\nimport "ex-flow";\nexport const a: T = 1;\n',
    "src/t.ts": "export type T = number;\n",
    "src/unused.ts": "export {};\n",
    "src/common/adlc/version.ts": "export const CONTRACT_VERSION = 1;\n",
    "src/profiles/schema.ts": "export {};\n",
    "test/fixtures/adlc/schema-fingerprint.json": '{"sha256":"f"}',
  });
  git(dir, "init", "-q");
  commitAll(dir);
  return dir;
}

/** A program that answers as the compiler does, and the pins that accept it. */
export function standInCompiler({ says = "crabpot 1.0.0", helper = "helper" } = {}) {
  const path = join(tempDir(), "crabpot");
  const lines = [`#!/bin/sh`, `[ "$1" = --version ] && echo "${says}"`];
  lines.push(`[ "$1" = --emit-runtime ] && printf "${helper}" > "$2"`, `exit 0`, "");
  writeFileSync(path, lines.join("\n"));
  chmodSync(path, 0o755);
  const pins = {
    name: "crabpot",
    version: "1.0.0",
    helper: sha256("helper"),
    platforms: { here: { binary: sha256(readFileSync(path)) }, never: { integrity: "x" } },
  };
  return { compiler: path, pins, platform: "here" };
}

/** Matches a refusal by its code and by a part of its message. */
export const refusal =
  (code, text = "") =>
  (e) =>
    e.name === "Refusal" && e.code === code && e.message.includes(text);
