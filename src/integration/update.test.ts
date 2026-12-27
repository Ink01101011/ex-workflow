// Load, decide, save (C3-spec sections 1 and 3; cases X14, X15, X17), on the store in memory and on
// the file. Two runners meet at a barrier: both have loaded before one of them saves.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { saveState } from "../adapters/file.ts";
import type { Usage } from "../common/adlc/types.ts";
import { addItem } from "../core/items/record.ts";
import { appendEvent, createState } from "../core/state.ts";
import type { WorkflowState } from "../core/types.ts";
import { endAttempt, issueRecordedAttempt, launchAttempt } from "./attempts.ts";
import { memoryStore } from "./fake-host.ts";
import { renewLeases, takeOver } from "./lease.ts";
import { fileStore } from "./node-ports.ts";
import type { StateStorePort } from "./ports.ts";
import {
  readRecord,
  writeRecord,
  type Answer,
  type Attempt,
  type Decision,
  type IntegratedRecord,
} from "./record.ts";
import { updateState } from "./update.ts";

type State = WorkflowState<string>;
const T0 = Date.parse("2026-12-27T09:00:00.000Z");
const at = (seconds: number) => new Date(T0 + seconds * 1000).toISOString();
const D = `sha256:${"a".repeat(64)}`;
const times = { leaseMs: 120_000, skewMs: 30_000 };
const unknown: Usage = {
  kind: "unknown",
  reason: "lost",
  provenance: { source: "host", hostId: "host-1" },
};
const empty: IntegratedRecord = {
  v: 1,
  runId: "run-1",
  fence: 0,
  attempts: {},
  ledger: { lines: {} },
};

const stages = [{ id: "todo", name: "t", entryPolicy: [], exitPolicy: [] }];
const base = (): State => {
  const s = createState({ methodology: "scrum", config: {}, stages, roles: [], now: at(0) });
  return addItem(s, { id: "T-1", title: "one" }, "po", at(0)) as State;
};
const attempt = (id: string): Attempt => ({
  ref: { runId: "run-1", dispatchId: `d-${id}`, itemId: "T-1", attemptId: id },
  purpose: "work",
  role: "dev",
  actor: "agent-7",
  model: "model-x",
  state: "issued",
  at: at(0),
  inputDigest: D,
  profileRevision: D,
  workflowRevision: "seq:1",
  run: 1,
  lane: "enforced",
});

/** A decision on the record: writes what `change` returns, and answers with it. */
const onRecord =
  (change: (record: IntegratedRecord) => Answer<IntegratedRecord>) =>
  (state: State): Decision<IntegratedRecord> => {
    const read = readRecord(state);
    if (!read.ok) return { answer: read };
    const answer = change(read.value ?? empty);
    return answer.ok ? { state: writeRecord(state, answer.value), answer } : { answer };
  };
const reserve = (id: string) =>
  onRecord((r) =>
    issueRecordedAttempt(r, attempt(id), {
      key: `run-1/d-${id}/${id}`,
      tokens: 700,
      wallclockMs: 1000,
    }),
  );
const launch = (holder: string, id = "a", now = at(0)) =>
  onRecord((r) =>
    launchAttempt(r, { attemptId: id, holder, tableId: "t-1", now, times, attemptMs: 3_600_000 }),
  );
const take = (holder: string, now: string) =>
  onRecord((r) => ({ ok: true, value: takeOver(r, holder, now, times).record }));
const renew = (holder: string, now: string) =>
  onRecord((r) => ({ ok: true, value: renewLeases(r, holder, now, times) }));

const refusals = (r: Answer<unknown>) => (r.ok ? ["ok"] : r.refusals.map((x) => x.code));
const recordIn = async (store: StateStorePort) => {
  const read = readRecord((await store.load()).state);
  assert.ok(read.ok && read.value);
  return read.value;
};
const apply = (state: State, ...steps: Array<(s: State) => Decision<IntegratedRecord>>): State =>
  steps.reduce((s, step) => {
    const decision = step(s);
    assert.ok(decision.answer.ok);
    return decision.state!;
  }, state);

/** One state behind two stores, as two processes have it. */
const kinds: Record<string, (s: State) => Promise<[StateStorePort, StateStorePort]>> = {
  async memory(state) {
    const store = memoryStore(state);
    return [store, store];
  },
  async file(state) {
    const root = await mkdtemp(path.join(tmpdir(), "exwf-update-"));
    await saveState(root, state as WorkflowState);
    return [fileStore(root), fileStore(root)];
  },
};

/** The first save of each waits until both have loaded; the saves then run in the given order. */
function meet(first: StateStorePort, second: StateStorePort): [StateStorePort, StateStorePort] {
  let loaded = 0;
  let bothLoaded = () => {};
  const both = new Promise<void>((resolve) => (bothLoaded = resolve));
  let firstSaved = () => {};
  const saved = new Promise<void>((resolve) => (firstSaved = resolve));
  const side = (store: StateStorePort, wait: Promise<void>, done: () => void): StateStorePort => {
    let loads = 0;
    return {
      async load() {
        const found = await store.load();
        if (loads++ === 0 && ++loaded === 2) bothLoaded();
        return found;
      },
      async save(state, expected) {
        await both;
        await wait;
        try {
          return await store.save(state, expected);
        } finally {
          done();
        }
      },
    };
  };
  return [side(first, both, firstSaved), side(second, saved, () => {})];
}

for (const [kind, open] of Object.entries(kinds)) {
  test(`X15: ${kind}: two runners reserve the same item, one attempt is made`, async () => {
    const [a, b] = meet(...(await open(base())));
    const answers = await Promise.all([updateState(a, reserve("a")), updateState(b, reserve("b"))]);
    assert.deepEqual(answers.map(refusals), [["ok"], ["unsupported-transition"]]);
    const record = await recordIn(a);
    assert.deepEqual(Object.keys(record.attempts), ["a"]);
    assert.deepEqual(
      Object.values(record.ledger.lines).map((l) => [l.status, l.reserved]),
      [["reserved", 700]],
    );
  });

  test(`X15: ${kind}: two runners launch the same attempt, one lease is given`, async () => {
    const [a, b] = meet(...(await open(apply(base(), reserve("a")))));
    const answers = await Promise.all([
      updateState(a, launch("h-1")),
      updateState(b, launch("h-2")),
    ]);
    assert.deepEqual(answers.map(refusals), [["ok"], ["unsupported-transition"]]);
    const record = await recordIn(a);
    assert.equal(record.fence, 1);
    assert.deepEqual(record.attempts.a!.lease, { holder: "h-1", token: 1, until: at(120) });
  });

  test(`${kind}: two runners take over the same lease, one gets it`, async () => {
    const [a, b] = meet(...(await open(apply(base(), reserve("a"), launch("h-0")))));
    await Promise.all([updateState(a, take("h-1", at(150))), updateState(b, take("h-2", at(150)))]);
    const record = await recordIn(a);
    assert.deepEqual([record.attempts.a!.lease!.holder, record.fence], ["h-1", 2]);
  });

  test(`X17: ${kind}: a renewal meets a takeover, and only the first counts`, async () => {
    const running = apply(base(), reserve("a"), launch("h-0"));
    const race = async (renewalFirst: boolean) => {
      const [first, second] = meet(...(await open(running)));
      const [r, t] = renewalFirst ? [first, second] : [second, first];
      await Promise.all([
        updateState(r, renew("h-0", at(150))),
        updateState(t, take("h-1", at(150))),
      ]);
      const { attempts, fence } = await recordIn(first);
      return [attempts.a!.lease!.holder, attempts.a!.lease!.token, fence];
    };
    assert.deepEqual(await race(true), ["h-0", 1, 1]);
    assert.deepEqual(await race(false), ["h-1", 2, 2]);
  });

  test(`X17: ${kind}: a stalled holder commits after a takeover and is refused`, async () => {
    const running = apply(base(), reserve("a"), launch("h-0"));
    const [taker, old] = meet(...(await open(running)));
    const commit = onRecord((r) =>
      endAttempt(r, "a", {
        hold: { attemptId: "a", holder: "h-0", token: 1 },
        state: "crashed",
        outcome: "unknown",
        usage: unknown,
        now: at(150),
      }),
    );
    const [, answer] = await Promise.all([
      updateState(taker, take("h-1", at(150))),
      updateState(old, commit),
    ]);
    assert.deepEqual(refusals(answer), ["stale-lease"]);
    const record = await recordIn(taker);
    assert.equal(record.attempts.a!.state, "running");
    assert.equal(record.ledger.lines["run-1/d-a/a"]!.status, "reserved");
  });

  test(`${kind}: the change of another writer is kept`, async () => {
    const [a, b] = meet(...(await open(base())));
    const note = (state: State): Decision<number> => ({
      state: appendEvent(state, "probe", "exwf", {}, at(1)),
      answer: { ok: true, value: state.events.length },
    });
    const [, answer] = await Promise.all([updateState(a, note), updateState(b, reserve("a"))]);
    assert.ok(answer.ok);
    const { state } = await a.load();
    assert.equal(state.events.at(-1)!.type, "probe");
    assert.deepEqual(Object.keys((await recordIn(a)).attempts), ["a"]);
  });
}

test("X15: two real processes on one file launch the same attempt, one wins", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "exwf-update-"));
  await saveState(root, apply(base(), reserve("a")) as WorkflowState);
  const here = path.dirname(fileURLToPath(import.meta.url));
  const url = (file: string) => JSON.stringify(pathToFileURL(path.join(here, file)).href);
  const code = (holder: string) => `
    const { fileStore } = await import(${url("node-ports.ts")});
    const { launchAttempt } = await import(${url("attempts.ts")});
    const { readRecord, writeRecord } = await import(${url("record.ts")});
    const { updateState } = await import(${url("update.ts")});
    const launch = ${JSON.stringify({ attemptId: "a", holder, tableId: "t-1", now: at(0), times, attemptMs: 1000 })};
    const answer = await updateState(fileStore(${JSON.stringify(root)}), (state) => {
      const next = launchAttempt(readRecord(state).value, launch);
      return next.ok ? { state: writeRecord(state, next.value), answer: next } : { answer: next };
    });
    console.log(answer.ok ? "ok" : answer.refusals[0].code);`;
  const run = promisify(execFile);
  const outs = await Promise.all(
    ["h-1", "h-2"].map((h) =>
      run(process.execPath, ["--import", "tsx", "--input-type=module", "-e", code(h)], {
        cwd: path.join(here, "..", ".."),
      }),
    ),
  );
  const said = outs.map((o) => o.stdout.trim());
  const winner = said.indexOf("ok");
  assert.equal(said[1 - winner], "unsupported-transition");
  const record = await recordIn(fileStore(root));
  assert.deepEqual([record.fence, record.attempts.a!.lease!.holder], [1, `h-${winner + 1}`]);
});

test("X14: a save that throws after it wrote is decided again from what is stored", async () => {
  const store = memoryStore(base());
  store.failNext("after");
  let decided = 0;
  const answer = await updateState(store, (state) => {
    decided++;
    return reserve("a")(state);
  });
  // the second decision sees the attempt and books nothing
  assert.deepEqual(refusals(answer), ["wrong-attempt"]);
  assert.deepEqual([decided, store.writes], [2, 1]);
  assert.equal(Object.keys((await recordIn(store)).ledger.lines).length, 1);
});

test("X14: a save that throws before it wrote is done by the next one, once", async () => {
  const store = memoryStore(base());
  store.failNext("before");
  assert.ok((await updateState(store, reserve("a"))).ok);
  assert.equal(store.writes, 1);
});

test("a save that throws again and again is tried 3 more times, then the error comes out", async () => {
  const error = /failed before it wrote/;
  const store = memoryStore(base());
  for (let i = 0; i < 3; i++) store.failNext("before");
  assert.ok((await updateState(store, reserve("a"))).ok);
  let decided = 0;
  for (let i = 0; i < 4; i++) store.failNext("before");
  const count = (state: State): Decision<number> => ({
    state: { ...state },
    answer: { ok: true, value: ++decided },
  });
  await assert.rejects(updateState(store, count), error);
  assert.equal(decided, 4);
});

/** Answers `conflict` to the first `n` saves. */
function contested(n: number) {
  const store = memoryStore(base());
  let saves = 0;
  const port: StateStorePort = {
    load: () => store.load(),
    save: async (state, expected) =>
      saves++ < n ? { kind: "conflict" } : store.save(state, expected),
  };
  return { port, store, saves: () => saves };
}

test("each save is compared with the revision of the state that was decided on", async () => {
  let loads = 0;
  const saves: Array<[string, unknown]> = [];
  const store: StateStorePort = {
    load: async () => ({ state: { ...base(), config: ++loads }, revision: `r${loads}` }),
    save: async (state, expected) => {
      saves.push([expected, state.config]);
      return saves.length < 3 ? { kind: "conflict" } : { kind: "saved", revision: "r9" };
    },
  };
  assert.ok((await updateState(store, reserve("a"))).ok);
  assert.deepEqual(saves, [
    ["r1", 1],
    ["r2", 2],
    ["r3", 3],
  ]);
});

test("after 20 repeats a conflict is the answer, and nothing is written", async () => {
  const last = contested(20);
  assert.ok((await updateState(last.port, reserve("a"))).ok);
  assert.equal(last.saves(), 21);
  const never = contested(99);
  assert.deepEqual(await updateState(never.port, reserve("a")), {
    ok: false,
    refusals: [
      {
        code: "conflict",
        path: "/state",
        message: "other writers changed the state each time",
      },
    ],
  });
  assert.deepEqual([never.saves(), never.store.writes], [21, 0]);
});

test("a decision without a state saves nothing; a refusal with one is saved first", async () => {
  const store = memoryStore(base());
  const no: Answer<never> = {
    ok: false,
    refusals: [{ code: "grant-denied", path: "/", message: "no" }],
  };
  assert.equal(await updateState(store, () => ({ answer: no })), no);
  assert.equal(store.writes, 0);
  const noted = (state: State): Decision<never> => ({
    state: appendEvent(state, "probe", "system", {}, at(1)),
    answer: no,
  });
  assert.equal(await updateState(store, noted), no);
  assert.equal(store.writes, 1);
});

test("an error of the load or of the decision comes out at once", async () => {
  const store = memoryStore(base());
  let loads = 0;
  const locked: StateStorePort = {
    ...store,
    load: async () => {
      loads++;
      throw new Error("locked");
    },
  };
  await assert.rejects(updateState(locked, reserve("a")), /locked/);
  assert.equal(loads, 1);
  let decided = 0;
  const broken = () => {
    decided++;
    throw new Error("broken configuration");
  };
  await assert.rejects(updateState(store, broken), /broken configuration/);
  assert.deepEqual([decided, store.writes], [1, 0]);
});
