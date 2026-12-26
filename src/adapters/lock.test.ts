// Who may remove the state lock, and what a holder that lost it may still write (design spec section
// 33.9, EG9). Every order of events is forced with a promise or a mocked call, never with a delay.
import { mock, test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fsp, {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  symlink,
  unlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { WorkflowError } from "../core/errors.ts";
import { addItem } from "../core/items/record.ts";
import { createState } from "../core/state.ts";
import type { Brief, Handoff } from "../core/types.ts";
import { loadState, saveBrief, saveHandoff, saveState, withStateLock } from "./file.ts";

const T0 = "2026-10-19T00:00:00.000Z";
const stages = [{ id: "todo", name: "t", entryPolicy: [], exitPolicy: [] }];
const state = (item: string) =>
  addItem(
    createState({ methodology: "scrum", config: {}, stages, roles: [], now: T0 }),
    { id: item, title: item },
    "po",
    T0,
  );
const itemsOf = async (root: string) => Object.keys((await loadState(root)).items);
const newRoot = async () => {
  // the lock is used, and named in errors, by its real path
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "exwf-lock-")));
  await mkdir(path.join(root, ".workflow"));
  return { root, lock: path.join(root, ".workflow", "state.lock") };
};
const oldLock = async (lock: string) => {
  await writeFile(lock, "123 old\n");
  const old = new Date(Date.now() - 3_600_000);
  await utimes(lock, old, old);
};
const signal = () => {
  let fire!: () => void;
  const fired = new Promise<void>((resolve) => (fire = resolve));
  return { fire, fired };
};
/** Every lock counts as stale: what a process sees when the holder has run for longer than staleMs. */
const TAKE = { retries: 0, staleMs: -1 };
const lost = (e: unknown) =>
  e instanceof WorkflowError &&
  e.code === "invalid-input" &&
  /^(?!cannot write).*no longer holds/.test(e.message);
const busy = (e: unknown) =>
  e instanceof WorkflowError && e.code === "invalid-input" && /another exwf|stale/.test(e.message);

/** Start another holder that takes the lock over and keeps it until `end`. */
async function takeOver(root: string, opts = TAKE) {
  const inside = signal();
  const leave = signal();
  const run = withStateLock(
    root,
    async () => {
      inside.fire();
      await leave.fired;
    },
    opts,
  );
  await Promise.race([inside.fired, run]);
  return { end: async () => (leave.fire(), run) };
}

async function mocked(name: "unlink" | "open" | "rename", fn: unknown, body: () => Promise<void>) {
  mock.method(fsp, name, fn as never);
  syncBuiltinESMExports();
  try {
    await body();
  } finally {
    mock.restoreAll();
    syncBuiltinESMExports();
  }
}

test("a holder that lost the lock leaves the other holder's lock in place", async () => {
  const { root, lock } = await newRoot();
  let other!: Awaited<ReturnType<typeof takeOver>>;
  await withStateLock(root, async () => {
    other = await takeOver(root);
  });
  assert.ok(await readFile(lock, "utf8"));
  await assert.rejects(
    withStateLock(root, async () => "both", { retries: 0 }),
    busy,
  );
  await other.end();
  assert.deepEqual(await readdir(path.dirname(lock)), []);
});

test("after the lock was lost nothing is written, whether the other holder still runs or has ended", async () => {
  for (const ended of [false, true]) {
    const { root, lock } = await newRoot();
    await withStateLock(root, async () => {
      await saveState(root, state("first"));
      const other = await takeOver(root);
      if (ended) await other.end();
      await assert.rejects(saveState(root, state("mine")), lost);
      await assert.rejects(saveBrief(root, { item: { id: "A" } } as Brief), lost);
      await assert.rejects(saveHandoff(root, { item: "A" } as Handoff, 1), lost);
      await other.end();
    });
    assert.deepEqual(await itemsOf(root), ["first"]);
    assert.deepEqual(await readdir(path.join(path.dirname(lock), "briefs")), []);
    assert.deepEqual((await readdir(path.dirname(lock))).sort(), [
      "briefs",
      "handoffs",
      "state.json",
    ]);
  }
});

test("the state of the process that took over survives the slow holder", async () => {
  const { root } = await newRoot();
  await assert.rejects(
    withStateLock(root, async () => {
      await withStateLock(root, () => saveState(root, state("theirs")), TAKE);
      await saveState(root, state("mine"));
    }),
    lost,
  );
  assert.deepEqual(await itemsOf(root), ["theirs"]);
});

test("a lock file that disappears stops the write, and a later lock is not removed", async () => {
  const { root, lock } = await newRoot();
  await withStateLock(root, async () => {
    await unlink(lock);
    await assert.rejects(saveState(root, state("mine")), lost);
    await writeFile(lock, "999 other\n");
  });
  assert.equal(await readFile(lock, "utf8"), "999 other\n");
});

test("the loss is seen through another spelling of the root; another root is not affected", async () => {
  const { root } = await newRoot();
  const elsewhere = await newRoot();
  const link = path.join(elsewhere.root, "link");
  await symlink(root, link);
  await withStateLock(link, async () => {
    const other = await takeOver(root);
    await assert.rejects(saveState(root, state("mine")), lost);
    await assert.rejects(saveState(path.relative(process.cwd(), link), state("mine")), lost);
    await saveState(elsewhere.root, state("free"));
    await withStateLock(elsewhere.root, async () => {
      await saveState(elsewhere.root, state("nested"));
      await assert.rejects(saveState(root, state("mine")), lost);
    });
    await other.end();
  });
  assert.deepEqual(await itemsOf(elsewhere.root), ["nested"]);
});

test("nobody takes the lock over in the middle of a write", async () => {
  const { root } = await newRoot();
  const realRename = fsp.rename;
  let tried = 0;
  const rename = async (...args: Parameters<typeof realRename>) => {
    tried++;
    await assert.rejects(
      withStateLock(root, async () => "both", TAKE),
      busy,
    );
    return realRename(...args);
  };
  await mocked("rename", rename, () => withStateLock(root, () => saveState(root, state("mine"))));
  assert.equal(tried, 1);
  assert.deepEqual(await itemsOf(root), ["mine"]);
});

test("writes started together under one lock all succeed, and the lock outlives them", async () => {
  const { root, lock } = await newRoot();
  let writes!: Promise<unknown>;
  await withStateLock(root, async () => {
    writes = Promise.all([
      saveState(root, state("a")),
      saveBrief(root, { item: { id: "A" } } as Brief),
      saveHandoff(root, { item: "A" } as Handoff, 1),
    ]);
    await writes;
  });
  assert.deepEqual((await readdir(path.dirname(lock))).sort(), [
    "briefs",
    "handoffs",
    "state.json",
  ]);
});

test("the end of a holder waits for a write it did not await, then removes the lock", async () => {
  const { root, lock } = await newRoot();
  const renaming = signal();
  const realRename = fsp.rename;
  const rename = async (...args: Parameters<typeof realRename>) => {
    renaming.fire();
    for (let i = 0; i < 50; i++) await readdir(root);
    return realRename(...args);
  };
  await mocked("rename", rename, () =>
    withStateLock(root, async () => {
      void saveState(root, state("late"));
      await renaming.fired;
    }),
  );
  assert.deepEqual(await itemsOf(root), ["late"]);
  assert.deepEqual(await readdir(path.dirname(lock)), ["state.json"]);
});

test("two holders of one process in the same millisecond are still told apart", async () => {
  const { root } = await newRoot();
  mock.method(Date.prototype, "toISOString", () => T0);
  try {
    await withStateLock(root, async () => {
      const other = await takeOver(root);
      await assert.rejects(saveState(root, state("mine")), lost);
      await other.end();
    });
  } finally {
    mock.restoreAll();
  }
});

test("two processes that find the same stale lock: only one gets it", async () => {
  const { root, lock } = await newRoot();
  await oldLock(lock);
  const inside = signal();
  const realUnlink = fsp.unlink;
  let removals = 0;
  // the second removal of the lock waits until the first process holds the new one
  const slowUnlink = async (...args: Parameters<typeof realUnlink>) => {
    if (String(args[0]) === lock && ++removals === 2) await inside.fired;
    return realUnlink(...args);
  };
  // the first holder stays until the other process was refused or, wrongly, got in as well
  const settled = signal();
  let holders = 0;
  const one = async () => {
    try {
      return await withStateLock(
        root,
        async () => {
          inside.fire();
          if (++holders === 2) settled.fire();
          await settled.fired;
          return "held";
        },
        { retries: 3, intervalMs: 1 },
      );
    } catch (e) {
      assert.ok(busy(e), String(e));
      settled.fire();
      return "refused";
    }
  };
  await mocked("unlink", slowUnlink, async () => {
    assert.deepEqual((await Promise.all([one(), one()])).sort(), ["held", "refused"]);
  });
  assert.equal(holders, 1);
});

test("a process that saw the stale lock before another took it over leaves the new lock alone", async () => {
  const { root, lock } = await newRoot();
  await oldLock(lock);
  const realOpen = fsp.open;
  let other: Awaited<ReturnType<typeof takeOver>> | undefined;
  let started = false;
  const open = async (...args: Parameters<typeof realOpen>) => {
    if (String(args[0]).startsWith(`${lock}.`) && !started) {
      started = true;
      other = await takeOver(root, { retries: 1, staleMs: 60_000 });
    }
    return realOpen(...args);
  };
  await mocked("open", open, () =>
    assert.rejects(
      withStateLock(root, async () => "both", { retries: 0 }),
      busy,
    ),
  );
  assert.match(await readFile(lock, "utf8"), new RegExp(`^${process.pid} `));
  await other!.end();
  assert.deepEqual(await readdir(path.dirname(lock)), []);
});

test("a claim left by a process that died names the lock to delete; deleting it is enough", async () => {
  const { root, lock } = await newRoot();
  await oldLock(lock);
  const key = createHash("sha256").update("123 old\n").digest("hex").slice(0, 16);
  await writeFile(`${lock}.${key}`, "");
  await assert.rejects(
    withStateLock(root, async () => "never", { retries: 2, intervalMs: 1 }),
    (e: unknown) => busy(e) && (e as WorkflowError).fix.includes(`delete ${lock} by hand`),
  );
  await unlink(lock);
  assert.equal(await withStateLock(root, async () => "free", { retries: 0 }), "free");
});

test("a write that outlives its withStateLock is refused and told so, not that the lock was taken", async () => {
  const { root } = await newRoot();
  const end = signal();
  let late!: Promise<unknown>;
  await withStateLock(root, async () => {
    late = end.fired.then(() => saveState(root, state("LATE")));
    await saveState(root, state("A"));
  });
  end.fire();
  await assert.rejects(late, (e) => {
    assert.ok(e instanceof WorkflowError);
    assert.equal(e.code, "invalid-input");
    assert.match(e.message, /had already ended/);
    assert.doesNotMatch(e.message + e.fix, /took the lock over|staleMs|deleted/);
    assert.match(e.fix, /await the write/);
    return true;
  });
  assert.deepEqual(await itemsOf(root), ["A"]);
});
