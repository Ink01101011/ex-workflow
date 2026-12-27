// The Node ports (C3-spec section 1; cases X3, X12, X19). A crash is a real SIGKILL of a child process
// at a chosen step of a save; nothing here waits for wall-clock time or uses chance.
import { mock, test } from "node:test";
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import fsp, {
  cp,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  symlink,
  writeFile,
} from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { loadState, saveState } from "../adapters/file.ts";
import { assertId, WorkflowError } from "../core/errors.ts";
import { addItem } from "../core/items/record.ts";
import { createState } from "../core/state.ts";
import type { WorkflowState } from "../core/types.ts";
import { withoutLegacyMirrors, writeExt } from "../interface/ext.ts";
import { openJob, T0 } from "../methodologies/drive/fixtures.ts";
import { fileStore, nodeClock, nodeDigest, nodeIds } from "./node-ports.ts";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const MODULE = pathToFileURL(path.join(ROOT, "src", "integration", "node-ports.ts")).href;
const run = promisify(execFile);
const nodeArgs = (code: string) => ["--import", "tsx", "--input-type=module", "-e", code];

const stages = [{ id: "todo", name: "t", entryPolicy: [], exitPolicy: [] }];
/** Large enough that a torn write cannot look like a whole file. */
const scrumState = () => {
  let s = createState({ methodology: "scrum", config: {}, stages, roles: [], now: T0 });
  for (let i = 0; i < 20; i++) s = addItem(s, { id: `I-${i}`, title: "x".repeat(200) }, "po", T0);
  return s as WorkflowState<string>;
};
const driveState = () =>
  openJob([{ item: { id: "A", title: "a".repeat(200) }, unit: { touches: ["src"] } }]);

const newRoot = async () => {
  const root = await mkdtemp(path.join(tmpdir(), "exwf-ports-"));
  await mkdir(path.join(root, ".workflow"));
  return { root, file: path.join(root, ".workflow", "state.json") };
};
const put = async (state: object) => {
  const at = await newRoot();
  await writeFile(at.file, JSON.stringify(state, null, 2) + "\n");
  return at;
};
// no Array#toSorted: the tests run on Node 18
// oxlint-disable-next-line unicorn/no-array-sort
const sorted = (xs: string[]) => [...xs].sort();
const change = (state: WorkflowState<string>, n: number) =>
  writeExt(state, "probe", { n, text: "y".repeat(2000) });
const refusal = (pattern: RegExp) => (e: unknown) =>
  e instanceof WorkflowError && pattern.test(e.message);

async function mocked(name: "open" | "rename", fn: unknown, body: () => Promise<void>) {
  mock.method(fsp, name, fn as never);
  syncBuiltinESMExports();
  try {
    await body();
  } finally {
    mock.restoreAll();
    syncBuiltinESMExports();
  }
}

test("the revision is the sha256 of the loaded state and stays over save and load", async () => {
  const { root } = await put(scrumState());
  const store = fileStore(root);
  const first = await store.load();
  const text = JSON.stringify(withoutLegacyMirrors(await loadState(root)));
  assert.equal(first.revision, `sha256:${createHash("sha256").update(text).digest("hex")}`);
  const saved = await store.save(first.state, first.revision);
  assert.deepEqual(saved, { kind: "saved", revision: first.revision });
  assert.equal((await store.load()).revision, first.revision);
});

test("the revision leaves out the legacy mirror that only memory has", async () => {
  const { root } = await newRoot();
  const fixture = path.join(ROOT, "test", "fixtures", "compat", "1.4.0", "investigation");
  await cp(fixture, path.join(root, ".workflow"), { recursive: true });
  const { state, revision } = await fileStore(root).load();
  assert.ok(Object.hasOwn(state, "investigation"));
  assert.equal(revision, nodeDigest().sha256(JSON.stringify(withoutLegacyMirrors(state))));
});

test("the revision sees a change that adds no event", async () => {
  const { root } = await put(scrumState());
  const store = fileStore(root);
  const first = await store.load();
  const next = change(first.state, 1);
  assert.equal(next.events.length, first.state.events.length);
  const saved = await store.save(next, first.revision);
  assert.equal(saved.kind, "saved");
  assert.ok(saved.kind === "saved" && saved.revision !== first.revision);
  assert.equal((await store.load()).revision, saved.kind === "saved" && saved.revision);
});

test("the revision is stable for the state of each older release", async () => {
  const compat = path.join(ROOT, "test", "fixtures", "compat");
  let states = 0;
  for (const version of await readdir(compat))
    for (const name of await readdir(path.join(compat, version))) {
      const { root } = await newRoot();
      await cp(path.join(compat, version, name), path.join(root, ".workflow"), { recursive: true });
      const store = fileStore(root);
      const first = await store.load();
      const saved = await store.save(first.state, first.revision);
      assert.deepEqual(saved, { kind: "saved", revision: first.revision }, `${version}/${name}`);
      assert.deepEqual(await store.load(), first, `${version}/${name}`);
      states++;
    }
  assert.equal(states, 40);
});

test("a save from an old revision is a conflict and writes nothing", async () => {
  const { root, file } = await put(scrumState());
  const store = fileStore(root);
  const old = await store.load();
  await saveState(root, change(old.state, 1) as WorkflowState); // another writer, as exwf is
  const before = await readFile(file, "utf8");
  const stat = await lstat(file);
  assert.deepEqual(await store.save(change(old.state, 2), old.revision), { kind: "conflict" });
  assert.equal(await readFile(file, "utf8"), before);
  assert.equal((await lstat(file)).ino, stat.ino);
});

test("two saves from one revision at once: one is written, one is a conflict", async () => {
  const { root } = await put(scrumState());
  const first = await fileStore(root).load();
  const answers = await Promise.all(
    [1, 2].map((n) => fileStore(root).save(change(first.state, n), first.revision)),
  );
  assert.deepEqual(sorted(answers.map((a) => a.kind)), ["conflict", "saved"]);
});

test("two processes that save from one revision: one is written, one is a conflict", async () => {
  for (let round = 0; round < 3; round++) {
    const { root } = await put(scrumState());
    const writers = [1, 2].map((n) => {
      const child = spawn(
        process.execPath,
        nodeArgs(`
          import { fileStore } from ${JSON.stringify(MODULE)};
          const store = fileStore(${JSON.stringify(root)});
          const { state, revision } = await store.load();
          console.log("loaded");
          await new Promise((go) => process.stdin.once("data", go));
          const answer = await store.save({ ...state, ext: { probe: ${n} } }, revision);
          console.log(answer.kind);
          process.exit(0);
        `),
        { cwd: ROOT, stdio: ["pipe", "pipe", "inherit"] },
      );
      let out = "";
      const loaded = new Promise<void>((resolve) =>
        child.stdout.on("data", (d: Buffer) => {
          out += d.toString();
          if (out.includes("loaded")) resolve();
        }),
      );
      const ended = new Promise<string>((resolve) =>
        child.on("close", () => resolve(out.trim().split("\n").at(-1)!)),
      );
      return { child, loaded, ended };
    });
    await Promise.all(writers.map((w) => w.loaded));
    for (const w of writers) w.child.stdin.write("go\n");
    const kinds = await Promise.all(writers.map((w) => w.ended));
    assert.deepEqual(sorted(kinds), ["conflict", "saved"]);
  }
});

/**
 * One save in a child that kills itself at the file system step `at`: before and after each open,
 * link, rename and unlink, and before (half written), and after, each write and sync of a file.
 */
const killedSave = (root: string, at: number, options: object) => `
  import fsp from "node:fs/promises";
  import { syncBuiltinESMExports } from "node:module";
  let step = 0, armed = false;
  const die = () => process.kill(process.pid, "SIGKILL");
  const hit = () => { if (armed && ++step === ${at}) die(); };
  for (const name of ["open", "link", "rename", "unlink"]) {
    const real = fsp[name];
    fsp[name] = async (...args) => {
      hit();
      const result = await real(...args);
      hit();
      if (name === "open") {
        const write = result.writeFile.bind(result), sync = result.sync.bind(result);
        result.writeFile = async (text, ...rest) => {
          if (armed && ++step === ${at}) { await write(String(text).slice(0, text.length >> 1)); die(); }
          await write(text, ...rest);
          hit();
        };
        result.sync = async () => { hit(); await sync(); hit(); };
      }
      return result;
    };
  }
  // a write that goes around the handles above, straight to a file, is torn here too
  const whole = fsp.writeFile;
  fsp.writeFile = async (file, text, ...rest) => {
    if (armed && ++step === ${at}) { await whole(file, String(text).slice(0, text.length >> 1)); die(); }
    await whole(file, text, ...rest);
    hit();
  };
  syncBuiltinESMExports();
  const { fileStore } = await import(${JSON.stringify(MODULE)});
  const store = fileStore(${JSON.stringify(root)}, ${JSON.stringify(options)});
  const { state, revision } = await store.load();
  armed = true;
  const next = { ...state, ext: { ...state.ext, probe: { n: 1, text: "y".repeat(2000) } } };
  console.log((await store.save(next, revision)).kind);
`;

async function killEveryStep(
  state: () => WorkflowState<string>,
  options: { methodology?: "drive" },
) {
  const seen = new Set<"old" | "new">();
  let kills = 0;
  for (let at = 1; ; at++) {
    assert.ok(at < 100, "the save never finished");
    const { root } = await put(state());
    const store = fileStore(root, options);
    const before = await store.load();
    const next = {
      ...before.state,
      ext: { ...before.state.ext, probe: { n: 1, text: "y".repeat(2000) } },
    };
    const written = nodeDigest().sha256(JSON.stringify(withoutLegacyMirrors(next)));
    const killed = await run(process.execPath, nodeArgs(killedSave(root, at, options)), {
      cwd: ROOT,
    }).then(
      (done) => {
        assert.equal(done.stdout.trim(), "saved");
        return false;
      },
      (e: { signal?: string; stderr?: string }) => {
        assert.equal(e.signal, "SIGKILL", e.stderr);
        return true;
      },
    );
    const after = await store.load(); // throws on a half written file
    assert.ok([before.revision, written].includes(after.revision), `step ${at}: a third state`);
    seen.add(after.revision === before.revision ? "old" : "new");
    // the dead process's lock holds nobody up
    assert.equal((await store.save(change(after.state, 2), after.revision)).kind, "saved");
    if (!killed) return { kills, seen };
    kills++;
  }
}

test("X3: a save killed at each step leaves the old state or the new one, whole", async () => {
  const { kills, seen } = await killEveryStep(scrumState, {});
  assert.ok(kills > 10, `only ${kills} steps were reached`);
  assert.deepEqual(sorted([...seen]), ["new", "old"]);
});

test("X12: the same for the commit of a drive state", async () => {
  const { kills, seen } = await killEveryStep(driveState, { methodology: "drive" });
  assert.ok(kills > 10, `only ${kills} steps were reached`);
  assert.deepEqual(sorted([...seen]), ["new", "old"]);
});

for (const [name, state, options] of [
  ["scrum", scrumState, {}],
  ["drive", driveState, { methodology: "drive" as const }],
] as const)
  test(`X19: an old holder of a lock that was taken over writes nothing (${name})`, async () => {
    const { root, file } = await put(state());
    const store = fileStore(root, options);
    const first = await store.load();
    const before = await readFile(file, "utf8");
    const lock = path.join(root, ".workflow", "state.lock");
    const open = fsp.open;
    await mocked(
      "open",
      async (...args: Parameters<typeof open>) => {
        // the save is about to fill its temp file: another process takes the lock over
        if (path.basename(String(args[0])).startsWith("new.tmp-"))
          await writeFile(lock, "123 another holder\n");
        return open(...args);
      },
      () =>
        assert.rejects(
          store.save(change(first.state, 1), first.revision),
          refusal(/no longer holds/),
        ),
    );
    assert.equal(await readFile(file, "utf8"), before);
    assert.equal(await readFile(lock, "utf8"), "123 another holder\n");
  });

test("save syncs the state file and its folder after the rename", async () => {
  const { root, file } = await put(scrumState());
  const store = fileStore(root);
  const first = await store.load();
  const log: string[] = [];
  const { open, rename } = fsp;
  mock.method(fsp, "rename", async (from: string, to: string) => {
    await rename(from, to);
    log.push(`rename ${path.basename(to)}`);
  });
  await mocked(
    "open",
    async (...args: Parameters<typeof open>) => {
      const handle = await open(...args);
      const sync = handle.sync.bind(handle);
      handle.sync = async () => {
        log.push(`sync ${path.basename(String(args[0]))}`);
        await sync();
      };
      return handle;
    },
    async () => void (await store.save(change(first.state, 1), first.revision)),
  );
  const folder = process.platform === "win32" ? [] : ["sync .workflow"];
  assert.deepEqual(log, ["rename state.json", `sync ${path.basename(file)}`, ...folder]);
});

test("an error after the rename is thrown, never answered as a conflict", async () => {
  const { root } = await put(scrumState());
  const store = fileStore(root);
  const first = await store.load();
  const next = change(first.state, 1);
  const open = fsp.open;
  await mocked(
    "open",
    async (...args: Parameters<typeof open>) => {
      const handle = await open(...args);
      handle.sync = async () => {
        throw new Error("EIO: the disk");
      };
      return handle;
    },
    () => assert.rejects(store.save(next, first.revision), /EIO/),
  );
  // it was written: the next load shows it
  assert.notEqual((await store.load()).revision, first.revision);
});

test("a state file that is half written, a folder or missing is an error", async () => {
  for (const options of [{}, { methodology: "drive" as const }]) {
    const half = await put(scrumState());
    await writeFile(half.file, (await readFile(half.file, "utf8")).slice(0, 100));
    await assert.rejects(fileStore(half.root, options).load(), refusal(/not valid JSON/));
    const folder = await newRoot();
    await mkdir(folder.file);
    await assert.rejects(fileStore(folder.root, options).load(), refusal(/not a regular file/));
    const none = await newRoot();
    await assert.rejects(fileStore(none.root, options).load(), WorkflowError);
  }
});

test("a save through a linked state file replaces the link and leaves its target", async () => {
  for (const [state, options] of [
    [scrumState, {}],
    [driveState, { methodology: "drive" as const }],
  ] as const) {
    const target = await put(state());
    const { root, file } = await newRoot();
    await symlink(target.file, file);
    const kept = await readFile(target.file, "utf8");
    const store = fileStore(root, options);
    const first = await store.load();
    assert.equal((await store.save(change(first.state, 1), first.revision)).kind, "saved");
    assert.equal(await readFile(target.file, "utf8"), kept);
    assert.ok((await lstat(file)).isFile());
  }
});

test("drive: the refusal of a linked file says nothing of its content", async () => {
  const outside = await newRoot();
  await writeFile(outside.file, '{"version": 1, "secret-word": 1}');
  const { root, file } = await newRoot();
  await symlink(outside.file, file);
  await assert.rejects(
    fileStore(root, { methodology: "drive" }).load(),
    (e: unknown) => e instanceof WorkflowError && /not shown/.test(e.message),
  );
});

test("drive states load and save here, and loadState still refuses them", async () => {
  const { root } = await put(driveState());
  const store = fileStore(root, { methodology: "drive" });
  const first = await store.load();
  assert.equal(first.state.methodology, "drive");
  const saved = await store.save(change(first.state, 1), first.revision);
  assert.equal(saved.kind, "saved");
  assert.equal((await store.load()).revision, saved.kind === "saved" && saved.revision);
  await assert.rejects(loadState(root), WorkflowError);
  await assert.rejects(fileStore(root).load(), WorkflowError);
});

test("drive: a state of another methodology, or with a wrong item key, is refused", async () => {
  const other = await put(scrumState());
  await assert.rejects(
    fileStore(other.root, { methodology: "drive" }).load(),
    refusal(/does not match its schema/),
  );
  const job = driveState();
  const moved = await put({ ...job, items: { B: job.items["A"] } });
  await assert.rejects(
    fileStore(moved.root, { methodology: "drive" }).load(),
    refusal(/key that is not its id/),
  );
});

test("drive: a save of a state that does not match the schema writes nothing", async () => {
  const { root, file } = await put(driveState());
  const store = fileStore(root, { methodology: "drive" });
  const first = await store.load();
  const before = await readFile(file, "utf8");
  await assert.rejects(
    store.save({ ...first.state, config: { concurrency: "3" } }, first.revision),
    refusal(/does not match its schema/),
  );
  assert.equal(await readFile(file, "utf8"), before);
});

test("nodeDigest is the sha256 of the text as UTF-8, in the form of the contract", () => {
  const { sha256 } = nodeDigest();
  assert.equal(
    sha256("abc"),
    "sha256:ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
  );
  assert.equal(
    sha256("é"),
    `sha256:${createHash("sha256")
      .update(Buffer.from([0xc3, 0xa9]))
      .digest("hex")}`,
  );
});

test("nodeClock: now is a contract timestamp", () => {
  assert.match(nodeClock().now(), /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
});

/** Timers that never fire by themselves: what was asked for, and a way to fire it. */
async function timers(body: (asked: Array<{ ms: number; fire: () => void }>) => Promise<void>) {
  const asked: Array<{ ms: number; fire: () => void }> = [];
  const cleared: unknown[] = [];
  mock.method(globalThis, "setTimeout", ((fire: () => void, ms: number) =>
    asked.push({ ms, fire })) as never);
  mock.method(globalThis, "clearTimeout", ((id: unknown) => cleared.push(id)) as never);
  try {
    await body(asked);
  } finally {
    mock.restoreAll();
  }
  return cleared;
}

test("nodeClock: wait keeps its delay inside what a timer can hold", async () => {
  await timers(async (asked) => {
    for (const ms of [250, -5, Number.NaN, Number.POSITIVE_INFINITY]) {
      const wait = nodeClock().wait(ms);
      asked.at(-1)!.fire();
      await wait;
    }
    assert.deepEqual(
      asked.map((a) => a.ms),
      [250, 0, 0, 2_147_483_647],
    );
  });
});

test("nodeClock: an aborted signal ends a wait, before it starts or during it", async () => {
  const cleared = await timers(async (asked) => {
    await nodeClock().wait(1000, AbortSignal.abort());
    assert.equal(asked.length, 0);
    const stop = new AbortController();
    const wait = nodeClock().wait(1000, stop.signal);
    stop.abort();
    await wait;
  });
  assert.equal(cleared.length, 1);
});

test("ids of two processes started in the same millisecond are all different and valid", async () => {
  const code = `
    Date.now = () => 0;
    const { nodeIds } = await import(${JSON.stringify(MODULE)});
    const ids = nodeIds();
    console.log(JSON.stringify(["run", "dispatch", "attempt", "holder", "attempt"].map((k) => ids.next(k))));
  `;
  const all: string[] = [];
  for (const out of await Promise.all(
    [1, 2].map(() => run(process.execPath, nodeArgs(code), { cwd: ROOT })),
  ))
    all.push(...(JSON.parse(out.stdout) as string[]));
  assert.equal(new Set(all).size, 10);
  for (const id of all) assertId(id, "id");
  assert.ok(nodeIds().next("run").startsWith("run-"));
});
