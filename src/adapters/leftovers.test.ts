// What a killed process leaves in .workflow/, and who may take it away (lock.test.ts has the rest of
// the lock). A process that ended is a real one: its id is free, or belongs to somebody alive.
import { mock, test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fsp, {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  symlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { WorkflowError } from "../core/errors.ts";
import { withStateLock } from "./file.ts";
import { newMark, tempSuffix } from "./owner.ts";

const deadPid = () => spawnSync(process.execPath, ["-e", "0"]).pid;
const markOf = async (pid: number) => (await newMark()).replace(/^\d+/, String(pid));
const tempOf = async (pid: number) => (await tempSuffix()).replace(/\d+/, String(pid));
const claimOf = (lock: string, mark: string) =>
  `${lock}.${createHash("sha256").update(mark).digest("hex").slice(0, 16)}`;
const newRoot = async () => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "exwf-left-")));
  await mkdir(path.join(root, ".workflow", "briefs"), { recursive: true });
  const lock = path.join(root, ".workflow", "state.lock");
  return { root, lock, folder: path.dirname(lock) };
};
const ONCE = { retries: 1, intervalMs: 1 };
const take = (root: string) => withStateLock(root, async () => "held", ONCE);
const busy = (e: unknown) => e instanceof WorkflowError && /another exwf/.test(e.message);

test("the lock of a process that ended here is taken over at once", async () => {
  const { root, lock, folder } = await newRoot();
  await writeFile(lock, await markOf(deadPid()));
  assert.equal(await take(root), "held");
  assert.deepEqual(await readdir(folder), ["briefs"]);
});

test("a lock stays when its process lives, ran elsewhere, or is not named", async () => {
  const live = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
  try {
    const dead = await markOf(deadPid());
    for (const mark of [
      await markOf(live.pid!),
      await markOf(process.pid),
      dead.replace(/[0-9a-f]{16}\n$/, "0123456789abcdef\n"),
      dead.replace(/ [0-9a-f]{16}\n$/, "\n"),
      "",
    ]) {
      const { root, lock } = await newRoot();
      await writeFile(lock, mark);
      await assert.rejects(take(root), busy, JSON.stringify(mark));
      assert.equal(await readFile(lock, "utf8"), mark);
    }
  } finally {
    live.kill("SIGKILL");
  }
});

test("a claim whose process ended does not keep the lock, nor does a claim on that claim", async () => {
  const { root, lock, folder } = await newRoot();
  let mark = await markOf(deadPid());
  let file = lock;
  for (let depth = 0; depth < 4; depth++) {
    await writeFile(file, mark);
    file = claimOf(lock, mark);
    mark = await markOf(deadPid());
  }
  assert.equal(await take(root), "held");
  assert.deepEqual(await readdir(folder), ["briefs"]);
});

test("a claim whose process lives keeps the lock", async () => {
  const { root, lock } = await newRoot();
  const mark = await markOf(deadPid());
  await writeFile(lock, mark);
  await writeFile(claimOf(lock, mark), await markOf(process.ppid));
  await assert.rejects(take(root), (e) => e instanceof WorkflowError);
  assert.equal(await readFile(lock, "utf8"), mark);
});

test("many takers of one dead lock and its dead claim: never two at once", async () => {
  for (let round = 0; round < 20; round++) {
    const { root, lock, folder } = await newRoot();
    const mark = await markOf(deadPid());
    await writeFile(lock, mark);
    await writeFile(claimOf(lock, mark), await markOf(deadPid()));
    let inside = 0;
    let held = 0;
    const one = () =>
      withStateLock(
        root,
        async () => {
          assert.equal(++inside, 1);
          await readdir(folder);
          held++;
          inside--;
        },
        { retries: 2000, intervalMs: 1 },
      );
    await Promise.all(Array.from({ length: 6 }, one));
    assert.equal(held, 6);
    assert.deepEqual(await readdir(folder), ["briefs"]);
  }
});

test("a taker that read a dead claim before another removed it leaves the new claim alone", async () => {
  const { root, lock } = await newRoot();
  const mark = await markOf(deadPid());
  const claim = claimOf(lock, mark);
  const old = await markOf(deadPid());
  const fresh = await markOf(process.ppid);
  await writeFile(lock, mark);
  await writeFile(claim, old);
  const realOpen = fsp.open;
  let swapped = false;
  mock.method(fsp, "open", async (...args: Parameters<typeof realOpen>) => {
    // the claim on the old claim is about to be made: by now another process has a claim of its own
    if (!swapped && String(args[0]).startsWith(claimOf(lock, old))) {
      swapped = true;
      await writeFile(claim, fresh);
    }
    return realOpen(...args);
  });
  syncBuiltinESMExports();
  try {
    await assert.rejects(take(root), (e) => e instanceof WorkflowError);
  } finally {
    mock.restoreAll();
    syncBuiltinESMExports();
  }
  assert.ok(swapped);
  assert.equal(await readFile(claim, "utf8"), fresh);
  assert.equal(await readFile(lock, "utf8"), mark);
});

test("an old empty lock replaced by a young empty one: the young one stays", async () => {
  const { root, lock } = await newRoot();
  const day = new Date(Date.now() - 86_400_000);
  await writeFile(lock, "");
  await utimes(lock, day, day);
  const realOpen = fsp.open;
  let replaced = false;
  mock.method(fsp, "open", async (...args: Parameters<typeof realOpen>) => {
    if (
      !replaced &&
      String(args[0]).startsWith(`${lock}.`) &&
      !String(args[0]).includes("lock.tmp-")
    ) {
      replaced = true;
      await utimes(lock, new Date(), new Date());
    }
    return realOpen(...args);
  });
  syncBuiltinESMExports();
  try {
    await assert.rejects(take(root), (e) => e instanceof WorkflowError);
  } finally {
    mock.restoreAll();
    syncBuiltinESMExports();
  }
  assert.ok(replaced);
  assert.equal(await readFile(lock, "utf8"), "");
});

test("temp files and claims of ended processes are removed, others and other files stay", async () => {
  const { root, lock, folder } = await newRoot();
  const outside = await realpath(await mkdtemp(path.join(tmpdir(), "exwf-left-")));
  const dead = await tempOf(deadPid());
  const unnamed = `.tmp-${deadPid()}-0123abcd`;
  const day = new Date(Date.now() - 86_400_000);
  const put = async (file: string, content = "") => {
    await writeFile(file, content);
    return path.basename(file);
  };
  await put(`${folder}/state.json${dead}`);
  await put(`${folder}/briefs/A.json${dead}`);
  await put(claimOf(lock, "gone"), await markOf(deadPid()));
  await put(`${folder}/briefs/B.json${unnamed}`);
  await utimes(`${folder}/briefs/B.json${unnamed}`, day, day);
  const kept = [
    await put(`${folder}/state.json${await tempOf(process.ppid)}`),
    await put(`${folder}/state.json${dead.replace(/-[0-9a-f]{16}-/, "-0123456789abcdef-")}`),
    await put(`${folder}/state.json${unnamed}`),
    await put(claimOf(lock, "alive"), await markOf(process.ppid)),
    await put(claimOf(lock, "unnamed")),
    await put(`${folder}/notes.txt`),
    "briefs",
    "handoffs",
  ];
  await put(`${outside}/C.json${dead}`);
  await symlink(outside, `${folder}/handoffs`);
  await take(root);
  assert.deepEqual((await readdir(folder)).sort(), kept.sort());
  assert.deepEqual(await readdir(`${folder}/briefs`), []);
  assert.equal((await readdir(outside)).length, 1);
});
