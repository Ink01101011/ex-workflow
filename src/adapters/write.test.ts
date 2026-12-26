// Where a write may land and with which mode. A folder that changes during a write is forced with a
// mocked call, never with a delay.
import { mock, test } from "node:test";
import assert from "node:assert/strict";
import fsp, {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { WorkflowError } from "../core/errors.ts";
import { createState } from "../core/state.ts";
import type { Brief, Handoff } from "../core/types.ts";
import { loadState, saveBrief, saveHandoff, saveState, statePath, withStateLock } from "./file.ts";

const stages = [{ id: "todo", name: "t", entryPolicy: [], exitPolicy: [] }];
const state = () =>
  createState({
    methodology: "scrum",
    config: {},
    stages,
    roles: [],
    now: "2026-10-19T00:00:00.000Z",
  });
const brief = { item: { id: "package" } } as Brief;
const handoff = { item: "package" } as Handoff;
const refused = (text: RegExp) => (e: unknown) =>
  e instanceof WorkflowError && e.code === "invalid-input" && text.test(e.message);

/** A project and a folder beside it that holds files no write may touch. */
async function newProject() {
  const top = await realpath(await mkdtemp(path.join(tmpdir(), "exwf-write-")));
  const root = path.join(top, "project");
  const outside = path.join(top, "outside");
  await mkdir(path.join(root, ".workflow"), { recursive: true });
  await mkdir(outside);
  for (const name of ["package.json", "package-1.json", "state.json"])
    await writeFile(path.join(outside, name), "mine");
  const untouched = async () => {
    assert.deepEqual((await readdir(outside)).sort(), [
      "package-1.json",
      "package.json",
      "state.json",
    ]);
    for (const name of await readdir(outside))
      assert.equal(await readFile(path.join(outside, name), "utf8"), "mine");
  };
  return { root, outside, untouched, folder: path.join(root, ".workflow") };
}

test("a folder below .workflow that is a link is refused, wherever it leads", async () => {
  const { root, outside, untouched, folder } = await newProject();
  for (const target of [outside, "../../outside", "..", ".", "nowhere"]) {
    await symlink(target, path.join(folder, "briefs"));
    await symlink(target, path.join(folder, "handoffs"));
    await assert.rejects(saveBrief(root, brief), refused(/briefs is not a folder/));
    await assert.rejects(saveHandoff(root, handoff, 1), refused(/handoffs is not a folder/));
    await rm(path.join(folder, "briefs"));
    await rm(path.join(folder, "handoffs"));
  }
  await untouched();
  assert.deepEqual(await readdir(root), [".workflow"]);
  assert.deepEqual(await readdir(folder), []);
});

test("a target file that is a link is replaced; what it leads to stays", async () => {
  const { root, outside, untouched, folder } = await newProject();
  await mkdir(path.join(folder, "briefs"));
  await symlink(path.join(outside, "state.json"), statePath(root));
  await symlink(path.join(outside, "package.json"), path.join(folder, "briefs", "package.json"));
  await saveState(root, state());
  const file = await saveBrief(root, brief);
  await untouched();
  assert.ok((await lstat(statePath(root))).isFile());
  assert.ok((await lstat(file)).isFile());
});

test("a folder replaced by a link during the write: nothing is changed or left behind outside", async () => {
  for (const at of ["before the file is opened", "before it is put in place"]) {
    const { root, outside, untouched, folder } = await newProject();
    const briefs = path.join(folder, "briefs");
    const swap = async () => {
      await rename(briefs, path.join(root, "moved"));
      await symlink(outside, briefs);
    };
    const realOpen = fsp.open;
    let swapped = 0;
    mock.method(fsp, "open", async (...args: Parameters<typeof realOpen>) => {
      if (at.includes("opened")) {
        swapped++;
        await swap();
        const opened = await realOpen(...args);
        opened.writeFile = () => assert.fail("content was written outside");
        return opened;
      }
      const handle = await realOpen(...args);
      const close = handle.close.bind(handle);
      handle.close = async () => {
        await close();
        swapped++;
        await swap();
      };
      return handle;
    });
    syncBuiltinESMExports();
    try {
      await assert.rejects(saveBrief(root, brief), refused(/was replaced/), at);
    } finally {
      mock.restoreAll();
      syncBuiltinESMExports();
    }
    assert.equal(swapped, 1);
    await untouched();
  }
});

test("a folder that is a link only while the file is opened gets no content outside", async () => {
  const { root, outside, folder } = await newProject();
  const briefs = path.join(folder, "briefs");
  const realOpen = fsp.open;
  mock.method(fsp, "open", async (...args: Parameters<typeof realOpen>) => {
    await rename(briefs, path.join(root, "moved"));
    await symlink(outside, briefs);
    const handle = await realOpen(...args);
    await rm(briefs);
    await rename(path.join(root, "moved"), briefs);
    return handle;
  });
  syncBuiltinESMExports();
  try {
    await assert.rejects(saveBrief(root, brief), refused(/was replaced/));
  } finally {
    mock.restoreAll();
    syncBuiltinESMExports();
  }
  const extra = (await readdir(outside)).filter((f) => f.includes(".tmp-"));
  for (const f of extra) assert.equal(await readFile(path.join(outside, f), "utf8"), "");
  assert.deepEqual(await readdir(briefs), []);
});

test(".workflow as a link out of the project: read, never written, and the error names the way out", async () => {
  for (const target of ["../outside", "."]) {
    const { root, untouched, folder } = await newProject();
    await rm(folder, { recursive: true });
    await symlink(target, folder);
    const way = (e: unknown) =>
      refused(/is a link to .* not a folder inside the project/)(e) &&
      /delete the link.*project root/.test((e as WorkflowError).fix);
    await assert.rejects(saveState(root, state()), way);
    await assert.rejects(saveBrief(root, brief), way);
    await assert.rejects(
      withStateLock(root, async () => "never"),
      way,
    );
    await untouched();
    assert.deepEqual(await readdir(root), [".workflow"]);
  }
  const { root, outside, folder } = await newProject();
  await saveState(root, state());
  await rename(folder, path.join(outside, ".workflow"));
  await symlink("../outside/.workflow", folder);
  assert.deepEqual(await loadState(root), state());
  await saveState(outside, state());
});

test(".workflow as a link to a folder inside the project works", async () => {
  const { root, folder } = await newProject();
  await rename(folder, path.join(root, "kept"));
  await symlink("kept", folder);
  await withStateLock(root, async () => {
    await saveState(root, state());
    await saveBrief(root, brief);
  });
  assert.deepEqual(await loadState(root), state());
  assert.deepEqual((await readdir(path.join(root, "kept"))).sort(), ["briefs", "state.json"]);
});

const posix = { skip: process.platform === "win32" && "no file modes" };
const modeOf = async (file: string) => (await stat(file)).mode & 0o777;

test(
  "a write keeps the mode of the file; a new file gets what the umask gives",
  posix,
  async () => {
    const umask = process.umask(0o027);
    try {
      const { root } = await newProject();
      await saveState(root, state());
      assert.equal(await modeOf(statePath(root)), 0o640);
      for (const mode of [0o600, 0o400, 0o666]) {
        await chmod(statePath(root), mode);
        await saveState(root, state());
        assert.equal(await modeOf(statePath(root)), mode);
      }
    } finally {
      process.umask(umask);
    }
  },
);

test("the temp file is never wider than the file it replaces", posix, async () => {
  const { root } = await newProject();
  await saveState(root, state());
  await chmod(statePath(root), 0o600);
  const realOpen = fsp.open;
  const modes: number[] = [];
  mock.method(fsp, "open", async (...args: Parameters<typeof realOpen>) => {
    const handle = await realOpen(...args);
    modes.push((await handle.stat()).mode & 0o777);
    return handle;
  });
  syncBuiltinESMExports();
  try {
    await saveState(root, state());
  } finally {
    mock.restoreAll();
    syncBuiltinESMExports();
  }
  assert.deepEqual(modes, [0o600]);
});
