// The durable record (C3-spec section 2; case X39): what the reader takes, and that anything else is a
// refusal and never a throw.
import { test } from "node:test";
import assert from "node:assert/strict";
import { cp, mkdtemp, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadState, saveState } from "../adapters/file.ts";
import type { Usage } from "../common/adlc/types.ts";
import { addItem } from "../core/items/record.ts";
import { createState } from "../core/state.ts";
import type { WorkflowState } from "../core/types.ts";
import { writeExt } from "../interface/ext.ts";
import { memoryStore } from "./fake-host.ts";
import { fileStore } from "./node-ports.ts";
import {
  attemptProblems,
  instantAfter,
  readRecord,
  writeRecord,
  type Answer,
  type Attempt,
  type AttemptOutcome,
  type IntegratedRecord,
} from "./record.ts";

const T0 = "2026-12-27T09:00:00.000Z";
const T1 = "2026-12-27T10:00:00.000Z";
const D = `sha256:${"a".repeat(64)}`;
const host = { source: "host" as const, hostId: "host-1" };
const unknown: Usage = { kind: "unknown", reason: "lost", provenance: host };
type Loose = Record<string, any>;

const stages = [{ id: "todo", name: "t", entryPolicy: [], exitPolicy: [] }];
const base = (): WorkflowState<string> => {
  const s = createState({ methodology: "scrum", config: {}, stages, roles: [], now: T0 });
  return addItem(s, { id: "T-1", title: "one" }, "po", T0) as WorkflowState<string>;
};

const issued = (id: string, over: Partial<Attempt> = {}): Attempt => ({
  ref: { runId: "run-1", dispatchId: `d-${id}`, itemId: "T-1", attemptId: id },
  purpose: "work",
  role: "dev",
  actor: "agent-7",
  model: "model-x",
  state: "issued",
  at: T0,
  inputDigest: D,
  profileRevision: D,
  workflowRevision: "seq:1",
  run: 1,
  lane: "enforced",
  ...over,
});
const launch = { startedAt: T0, tableId: "table-1", deadlineAt: T1 };
const running = (id: string, token: number): Attempt =>
  issued(id, { ...launch, state: "running", lease: { holder: "holder-1", token, until: T1 } });
const ended = (id: string, outcome: AttemptOutcome, over: Partial<Attempt> = {}): Attempt =>
  issued(id, { ...launch, state: "crashed", outcome, ...over });
const completed = { state: "completed", result: "succeeded" } as const;

const lineOf = (a: Attempt) => {
  const key = `run-1/${a.ref.dispatchId}/${a.ref.attemptId}`;
  const line = { key, reserved: 700, charged: 0, at: T0 };
  if (!a.outcome) return { ...line, status: "reserved" as const };
  if (!a.startedAt || a.sealed) return { ...line, status: "released" as const };
  return { ...line, status: "reconciled" as const, charged: 700, usage: unknown };
};
const recordOf = (attempts: Attempt[], fence = 9): IntegratedRecord => ({
  v: 1,
  runId: "run-1",
  fence,
  attempts: Object.fromEntries(attempts.map((a) => [a.ref.attemptId, a])),
  ledger: { lines: Object.fromEntries(attempts.map((a) => [lineOf(a).key, lineOf(a)])) },
});
/** One attempt in every state the runtime writes, with every optional field in use. */
const full = () =>
  recordOf([
    issued("a-1", { startGrant: "g-1", refused: { count: 9, digests: [D] } }),
    {
      ...running("a-2", 3),
      effects: {
        "push/main": { grantId: "g-2", at: T0 },
        tag: { grantId: "g-3", at: T0, result: "done" },
      },
      cancel: { by: "human", reason: "", at: T0 },
    },
    ended("a-3", "accepted", { ...completed, receipt: D, line: 1 }),
    ended("a-4", "not-accepted", { ...completed, result: "failed", receipt: D, why: "failed" }),
    ended("a-5", "unknown", {
      sealToken: 4,
      late: D,
      pending: "p1",
      answer: { decision: "approve", by: "human", at: T1 },
    }),
    ended("a-6", "cancelled", { state: "cancelled", receipt: D }),
    ended("a-7", "never-started", { sealed: true }),
    issued("a-8", { state: "cancelled", outcome: "denied" }),
    ended("a-9", "verified", { ...completed, purpose: "verify", receipt: D }),
    ended("a-10", "left", { state: "timed-out" }),
    issued("a-11", { state: "cancelled", outcome: "left" }),
  ]);
const put = (record: unknown) => writeExt(base(), "integrated", record);
const refusals = (r: Answer<unknown>) => (r.ok ? [] : r.refusals.map((x) => `${x.code} ${x.path}`));
const at = (rest: string) => `invalid-record /ext/integrated${rest}`;

test("every state of an attempt is read back as it was written", () => {
  const read = readRecord(writeRecord(base(), full()));
  assert.deepEqual(read, { ok: true, value: full() });
});

test("the record is a copy: a later change of it does not reach the state", () => {
  const state = writeRecord(base(), full());
  const read = readRecord(state);
  assert.ok(read.ok && read.value);
  read.value.attempts["a-1"]!.actor = "other";
  assert.deepEqual(readRecord(state), { ok: true, value: full() });
});

test("the record survives a save and a load, in memory and in the file", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "exwf-record-"));
  await saveState(root, base() as WorkflowState);
  for (const store of [memoryStore(base()), fileStore(root)]) {
    const { state, revision } = await store.load();
    assert.deepEqual(readRecord(state), { ok: true, value: undefined });
    assert.equal((await store.save(writeRecord(state, full()), revision)).kind, "saved");
    assert.deepEqual(readRecord((await store.load()).state), { ok: true, value: full() });
  }
});

test("a state of an older release has no record and is no refusal", async () => {
  const compat = path.join(
    path.dirname(fileURLToPath(import.meta.url)),
    "../../test/fixtures/compat/1.4.0",
  );
  const kinds = await readdir(compat);
  assert.ok(kinds.length > 0);
  for (const kind of kinds) {
    const root = await mkdtemp(path.join(tmpdir(), "exwf-old-"));
    await cp(path.join(compat, kind), path.join(root, ".workflow"), { recursive: true });
    assert.deepEqual(readRecord(await loadState(root)), { ok: true, value: undefined }, kind);
  }
});

test("X39: a malformed record is refused, with everything that is wrong", () => {
  const cases: Array<[string, (r: Loose) => void, string[]]> = [
    ["wrong v", (r) => (r.v = 2), ["/v"]],
    ["unknown key", (r) => (r.extra = 1), ["/extra"]],
    ["missing key", (r) => delete r.fence, ["/fence"]],
    ["unknown key of an attempt", (r) => (r.attempts["a-1"]["x/y"] = 1), ["/attempts/a-1/x~1y"]],
    ["unknown outcome", (r) => (r.attempts["a-3"].outcome = "toString"), ["/attempts/a-3/outcome"]],
    ["running without a lease", (r) => delete r.attempts["a-2"].lease, ["/attempts/a-2/lease"]],
    [
      "a lease after the end",
      (r) => (r.attempts["a-3"].lease = { holder: "h", token: 5, until: T1 }),
      ["/attempts/a-3/lease"],
    ],
    [
      "launched without tableId",
      (r) => delete r.attempts["a-2"].tableId,
      ["/attempts/a-2/tableId"],
    ],
    [
      "launched and ended without tableId",
      (r) => delete r.attempts["a-5"].tableId,
      ["/attempts/a-5/tableId"],
    ],
    [
      "running, never launched",
      (r) => delete r.attempts["a-2"].startedAt,
      [
        "/attempts/a-2/tableId",
        "/attempts/a-2/deadlineAt",
        "/attempts/a-2/lease",
        "/attempts/a-2/effects",
        "/attempts/a-2/state",
      ],
    ],
    [
      "issued, but launched",
      (r) => Object.assign(r.attempts["a-1"], launch),
      ["/attempts/a-1/state"],
    ],
    [
      "outcome before the end",
      (r) => (r.attempts["a-1"].outcome = "left"),
      ["/attempts/a-1/outcome"],
    ],
    [
      "ended without an outcome",
      (r) => delete r.attempts["a-5"].outcome,
      ["/attempts/a-5/outcome"],
    ],
    [
      "completed without a result",
      (r) => delete r.attempts["a-3"].result,
      ["/attempts/a-3/result"],
    ],
    [
      "crashed with a result",
      (r) => (r.attempts["a-5"].result = "failed"),
      ["/attempts/a-5/result"],
    ],
    [
      "an answer without a question",
      (r) => delete r.attempts["a-5"].pending,
      ["/attempts/a-5/answer"],
    ],
    [
      "a crash that was accepted",
      (r) => {
        r.attempts["a-3"].state = "crashed";
        delete r.attempts["a-3"].result;
      },
      ["/attempts/a-3/outcome"],
    ],
    [
      "never started, not sealed",
      (r) => delete r.attempts["a-7"].sealed,
      ["/attempts/a-7/outcome"],
    ],
    [
      "denied after the launch",
      (r) => Object.assign(r.attempts["a-8"], launch),
      ["/attempts/a-8/outcome"],
    ],
    [
      "stored under another id",
      (r) => (r.attempts["a-1"].ref.attemptId = "b-1"),
      ["/attempts/a-1/ref/attemptId", "/attempts/a-1/ref"],
    ],
    [
      "of another run",
      (r) => (r.attempts["a-1"].ref.runId = "run-2"),
      ["/attempts/a-1/ref/runId", "/attempts/a-1/ref"],
    ],
    ["of no item", (r) => (r.attempts["a-1"].ref.itemId = "T-9"), ["/attempts/a-1/ref/itemId"]],
    [
      "from the future",
      (r) => (r.attempts["a-1"].workflowRevision = "seq:99"),
      ["/attempts/a-1/workflowRevision"],
    ],
    [
      "a lease above the fence",
      (r) => (r.attempts["a-2"].lease.token = 10),
      ["/attempts/a-2/lease"],
    ],
    [
      "a seal token above the fence",
      (r) => (r.attempts["a-5"].sealToken = 10),
      ["/attempts/a-5/lease"],
    ],
    ["one token twice", (r) => (r.attempts["a-5"].sealToken = 3), ["/attempts/a-5/lease"]],
    ["no ledger line", (r) => delete r.ledger.lines["run-1/d-a-1/a-1"], ["/attempts/a-1/ref"]],
    [
      "a line without its attempt",
      (r) => delete r.attempts["a-1"],
      ["/ledger/lines/run-1~1d-a-1~1a-1"],
    ],
    [
      "nine digests of refusals",
      (r) => (r.attempts["a-1"].refused.digests = Array(9).fill(D)),
      ["/attempts/a-1/refused"],
    ],
    ["a long why", (r) => (r.attempts["a-4"].why = "x".repeat(301)), ["/attempts/a-4/why"]],
  ];
  for (const [name, change, expected] of cases) {
    const record = structuredClone(full()) as Loose;
    change(record);
    const state = put(record);
    assert.deepEqual(refusals(readRecord(state)), expected.map(at), name);
  }
});

test("an outcome fits only what the attempt went through", () => {
  const found: Record<string, string[]> = {};
  for (const outcome of [
    "accepted",
    "not-accepted",
    "unknown",
    "cancelled",
    "never-started",
    "denied",
    "verified",
    "left",
  ] as const) {
    found[outcome] = [];
    for (const purpose of ["work", "verify"] as const)
      for (const state of ["completed", "timed-out", "cancelled", "crashed", "queued"] as const)
        for (const sealed of [false, true]) {
          const a = issued("a-1", {
            purpose,
            outcome,
            state: state === "queued" ? "cancelled" : state,
            ...(state === "queued" ? {} : launch),
            ...(state === "completed" ? { result: "failed" as const } : {}),
            ...(sealed ? { sealed } : {}),
          });
          if (attemptProblems(a, "").length === 0)
            found[outcome].push(`${purpose} ${state}${sealed ? " sealed" : ""}`);
        }
  }
  const both = (...ends: string[]) =>
    ["work", "verify"].flatMap((p) => ends.map((e) => `${p} ${e}`));
  const each = (...ends: string[]) => ends.flatMap((e) => [e, `${e} sealed`]);
  assert.deepEqual(found, {
    accepted: each("work completed"),
    "not-accepted": both(...each("completed", "timed-out", "cancelled", "crashed")),
    unknown: both(...each("crashed")),
    cancelled: both(...each("cancelled"), "queued"),
    "never-started": both("crashed sealed"),
    denied: both("queued"),
    verified: each("verify completed"),
    left: [
      ...each("work completed", "work timed-out", "work cancelled", "work crashed"),
      "work queued",
    ],
  });
});

test("X39: a ledger line that contradicts its attempt is refused", () => {
  const cases: Array<[string, string, Loose, string]> = [
    ["another key", "a-1", { key: "k" }, "/key"],
    ["open, but free", "a-1", { status: "released" }, "/status"],
    ["ended, but held", "a-8", { status: "reserved" }, "/status"],
    [
      "a run that may have run is free",
      "a-5",
      { status: "released", charged: 0, usage: undefined },
      "/status",
    ],
    ["never launched, but charged", "a-8", { status: "reconciled", usage: unknown }, "/status"],
    ["charged without a usage", "a-5", { usage: undefined }, "/usage"],
    ["held with a usage", "a-1", { usage: unknown }, "/usage"],
    ["held and charged", "a-1", { charged: 1 }, "/charged"],
    ["a usage that says 0 for unknown", "a-5", { usage: { ...unknown, tokensIn: 0 } }, "/usage"],
    ["an unknown key", "a-1", { x: 1 }, "/x"],
  ];
  for (const [name, id, over, expected] of cases) {
    const record = full();
    const key = `run-1/d-${id}/${id}`;
    Object.assign(record.ledger.lines[key]!, over);
    const line = `/ledger/lines/${key.replaceAll("/", "~1")}`;
    assert.deepEqual(refusals(readRecord(put(record))), [at(line + expected)], name);
  }
});

/** Every place of a JSON value, as the path to it. */
const places = (v: unknown, to: string[] = []): string[][] =>
  typeof v === "object" && v !== null
    ? Object.entries(v).flatMap(([k, x]) => [[...to, k], ...places(x, [...to, k])])
    : [];

test("junk in any place of the record is refused and never thrown", () => {
  const junk = [null, [], {}, "", " ", -1, 1.5, Number.NaN, false, "__proto__", () => 1, 10n];
  const allowed = (p: string[], v: unknown) => {
    const key = p.at(-1)!;
    if (["reason", "why", "hostId"].includes(key)) return typeof v === "string";
    if (["actor", "model", "profileRevision", "by", "pending"].includes(key))
      return typeof v === "string" && v !== "";
    // no effect yet; denied uses without a digest
    if (typeof v !== "object" || v === null) return false;
    return (key === "digests" && Array.isArray(v)) || (key === "effects" && !Array.isArray(v));
  };
  let tried = 0;
  for (const place of places(full()))
    for (const value of junk) {
      if (allowed(place, value)) continue;
      const record = structuredClone(full()) as Loose;
      const parent = place.slice(0, -1).reduce((o, k) => o[k], record);
      parent[place.at(-1)!] = value;
      const read = readRecord(put(record));
      assert.equal(read.ok, false, `${place.join("/")} = ${String(value)}`);
      tried++;
    }
  assert.ok(tried > 1000);
  for (const value of [...junk, 7, "x", true])
    assert.equal(readRecord(put(value)).ok, false, String(value));
});

test("a record that throws when it is read is refused", () => {
  const trap = Object.defineProperty({}, "v", {
    enumerable: true,
    get: () => {
      throw new Error("trap");
    },
  });
  assert.deepEqual(readRecord(put(trap)), {
    ok: false,
    refusals: [
      {
        code: "invalid-record",
        path: "/ext/integrated",
        message: "the record is not plain JSON data",
      },
    ],
  });
});

test("an id that looks like a number or a built-in key is read", () => {
  for (const id of ["1", "constructor", "hasOwnProperty"])
    assert.equal(readRecord(put(recordOf([running(id, 1)]))).ok, true, id);
});

test("attemptProblems names the code it is asked for", () => {
  assert.deepEqual(attemptProblems(null, "/x", "invalid-shape"), [
    { code: "invalid-shape", path: "/x", message: "not an object" },
  ]);
  assert.deepEqual(attemptProblems(issued("a-1"), "/x"), []);
});

test("an instant moves by whole milliseconds, or there is none", () => {
  assert.equal(instantAfter(T0, 3_600_000), T1);
  assert.equal(instantAfter("9999-12-31T23:59:59.998Z", 1), "9999-12-31T23:59:59.999Z");
  for (const [from, ms] of [
    ["9999-12-31T23:59:59.999Z", 1],
    [T0, -1],
    [T0, 0.5],
    [T0, Number.NaN],
    ["2026-12-27", 1],
    ["2026-13-27T00:00:00.000Z", 1],
    [null as never, 1],
  ] as Array<[string, number]>)
    assert.equal(instantAfter(from, ms), undefined, `${from} + ${ms}`);
});
