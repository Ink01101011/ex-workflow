// What an error may show of a file, and which files are read at all.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFile, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { runCommand } from "../cli/commands.ts";
import { WorkflowError } from "../core/errors.ts";
import { createState } from "../core/state.ts";
import { loadState, saveState, statePath } from "./file.ts";

const SECRET = "hunter2-TOKEN";
const stages = [{ id: "todo", name: "t", entryPolicy: [], exitPolicy: [] }];
const state = () =>
  createState({
    methodology: "scrum",
    config: {},
    stages,
    roles: [],
    now: "2026-10-19T00:00:00.000Z",
  });
async function newProject() {
  const top = await mkdtemp(path.join(tmpdir(), "exwf-read-"));
  const root = path.join(top, "project");
  await mkdir(path.join(root, ".workflow", "roles"), { recursive: true });
  return { root, other: path.join(top, "other") };
}
/** The refusal of `run`, whose text must not hold any part of the secret. */
async function quiet(run: Promise<unknown>): Promise<WorkflowError> {
  const e = await run.then(
    () => assert.fail("not refused"),
    (error: unknown) => error,
  );
  assert.ok(e instanceof WorkflowError, String(e));
  assert.doesNotMatch(JSON.stringify(e.toJSON()), /hunter|TOKEN/);
  return e;
}
const texts = [
  SECRET,
  `{"a": ${SECRET}}`,
  JSON.stringify({ version: SECRET }),
  JSON.stringify({ version: 1, [SECRET]: SECRET }),
  JSON.stringify({ ...state(), methodology: SECRET }),
  JSON.stringify({ ...state(), items: { [SECRET]: 1 } }),
];

test("a state file or a manifest that is a link: the error shows nothing of its content", async () => {
  for (const text of texts) {
    const { root, other } = await newProject();
    await writeFile(other, text);
    await symlink(other, statePath(root));
    await quiet(loadState(root));
    await rm(statePath(root));
    await saveState(root, state());
    await symlink(other, path.join(root, ".workflow", "roles", "x.json"));
    assert.match((await quiet(loadState(root))).message, /x\.json/);
  }
});

test("a state file or a manifest that is no JSON, or no state, is not quoted either", async () => {
  for (const text of texts.slice(0, 3)) {
    const { root } = await newProject();
    await writeFile(statePath(root), text);
    await quiet(loadState(root));
    await saveState(root, state());
    await writeFile(path.join(root, ".workflow", "roles", "x.json"), text);
    if (text !== texts[2]) await quiet(loadState(root));
  }
  const { root } = await newProject();
  await writeFile(statePath(root), '{\n "version": 1,\n}');
  const e = await quiet(loadState(root));
  assert.match(e.message, /not valid JSON at position 17 \(line 3 column 1\)$/);
});

test("a valid state and a valid manifest are read through a link", async () => {
  const { root, other } = await newProject();
  await saveState(root, state());
  await copyFile(statePath(root), other);
  await rm(statePath(root));
  await symlink(other, statePath(root));
  assert.deepEqual(await loadState(root), state());
});

test("exwf shows nothing of an input file that a link leads to; a file named outright is explained", async () => {
  const { root, other } = await newProject();
  await writeFile(path.join(root, "c.json"), "{}");
  assert.equal((await runCommand(["init", "kanban", "--config", "c.json"], root)).exit, 0);
  await symlink(other, path.join(root, "in.json"));
  const errorOf = async (argv: string[]) => {
    const r = await runCommand(argv, root);
    assert.equal(r.exit, 1);
    return (r.out as { error: { code: string; message: string; fix: string } }).error;
  };
  for (const text of [SECRET, JSON.stringify({ [SECRET]: 1 }), JSON.stringify({ id: SECRET })]) {
    await writeFile(other, text);
    for (const argv of [
      ["add", "in.json"],
      ["edit", "A", "in.json"],
      ["complete", "A", "in.json"],
      ["role", "add", "in.json"],
      ["add", path.join(root, "in.json")],
    ]) {
      const e = await errorOf(argv);
      assert.doesNotMatch(JSON.stringify(e), /hunter|TOKEN/, argv.join(" "));
      assert.match(e.message, /in\.json/);
    }
    assert.doesNotMatch((await errorOf(["add", other])).message, /goes through a link/);
  }
  assert.match((await errorOf(["add", "none.json"])).message, /ENOENT/);
});

const pipes = { skip: process.platform === "win32" && "no pipes", timeout: 20_000 };

test("a pipe or a device is refused at once", pipes, async () => {
  const { root } = await newProject();
  const pipe = path.join(root, "pipe.json");
  execFileSync("mkfifo", [pipe]);
  const refused = /not a regular file/;
  for (const target of [pipe, "/dev/zero", root]) {
    await symlink(target, statePath(root));
    await assert.rejects(loadState(root), refused);
    await rm(statePath(root));
  }
  await saveState(root, state());
  const added = await runCommand(["add", "pipe.json"], root);
  assert.match(JSON.stringify(added.out), refused);
  await symlink(pipe, path.join(root, ".workflow", "roles", "x.json"));
  await assert.rejects(loadState(root), WorkflowError);
});
