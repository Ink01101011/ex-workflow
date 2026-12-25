import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { saveState } from "../src/adapters/file.ts";
import { complete, init, next, WorkflowError } from "../src/index.ts";
import type { Handoff } from "../src/index.ts";
import { finish, T0 } from "../src/methodologies/drive/fixtures.ts";
import { drive, validateDriveConfig } from "../src/methodologies/drive/index.ts";
import type {
  DriveAccounting,
  DriveFacts,
  DriveWorkflow,
  RunFacts,
} from "../src/methodologies/drive/index.ts";
import { MODULES } from "../src/methodologies/drive/modules.ts";
import { driveReader } from "../src/methodologies/drive/record.ts";
import { methodologyFactory, registerMethodology } from "../src/registry.ts";
import { DRIVE_DEFINITIONS } from "../src/schema/generated.ts";
import { driveStateSchema, validate } from "../src/schema/index.ts";
import type { JsonSchema } from "../src/schema/types.ts";

const store = (s: DriveWorkflow): DriveWorkflow => {
  assert.deepEqual(validate(driveStateSchema, s), []);
  const back = JSON.parse(JSON.stringify(s)) as DriveWorkflow;
  assert.deepEqual(back, s);
  return back;
};

test("a registered drive runs a job through a host that stores JSON", () => {
  registerMethodology("drive", drive);
  const m = methodologyFactory("drive")() as ReturnType<typeof drive>;
  let s = store(init({ methodology: m, config: { concurrency: 2 }, now: T0 }).state);
  s = store(
    m.ceremonies["open"]!(s, {
      by: "planner",
      now: T0,
      job: { id: "job1", goal: "Ship it" },
      units: [
        { item: { id: "B", title: "second", dependsOn: ["A"] } },
        { item: { id: "A", title: "first" }, unit: { verify: "run A" } },
      ],
    }).state,
  );
  for (const id of ["A", "B"]) {
    const r = next(s, m, { now: T0 });
    assert.deepEqual(
      r.briefs.map((b) => b.item.id),
      [id],
    );
    s = finish(store(r.state), id).state;
    s = store(s);
  }
  s = store(m.ceremonies["close"]!(s, { by: "planner", now: T0 }).state);
  assert.equal(m.metrics(s)["done"], 2);
  assert.equal(s.iterations[0]!.outcome, "completed");
});

test("one job with all five modules on, from open to close", () => {
  // a new drive(facts) for each call and a state that was stored, as a host does it
  let s: DriveWorkflow;
  const room = { freeDiskBytes: 100, freeMemoryBytes: 100, idleCpuPercent: 100 };
  const ceremony = (name: string, input: Record<string, unknown> = {}, facts: DriveFacts = {}) => {
    s = store(
      drive({ ...room, ...facts }).ceremonies[name]!(s, { by: "planner", now: T0, ...input }).state,
    );
  };
  const begin = (facts: DriveFacts = {}) => {
    const r = next(s, drive({ ...room, ...facts }), { now: T0 });
    s = store(r.state);
    return r;
  };
  const end = (
    id: string,
    tokensIn: number,
    run: RunFacts,
    handoff: Partial<Handoff> = {},
    tree = "t1",
  ) => {
    const role = s.items[id]!.role!;
    const line: DriveAccounting = {
      item: id,
      role,
      model: "large-1",
      tokensIn,
      tokensOut: 0,
      durationMs: 10,
      startedAt: T0,
      endedAt: T0,
      run,
    };
    const h: Handoff = {
      item: id,
      role,
      produced: [{ kind: "code", ref: `src/${id}.ts` }],
      notes: `${id} ended`,
      do_not: [],
      open_questions: [],
      ...handoff,
    };
    s = store(complete(s, drive({ ...room, tree }), h, line, T0).state);
  };
  const no = (message: RegExp) => (e: unknown) =>
    e instanceof WorkflowError && message.test(e.message);
  const report = () =>
    drive({ ...room, tree: "t1" }).report!(s) as Record<string, Record<string, unknown>>;
  const removable = () =>
    (report()["workspace"]!["remove"] as { path: string }[]).map((r) => r.path);
  const ids = (r: ReturnType<typeof begin>) => r.briefs.map((b) => b.item.id);
  const temp = (id: string) => ({ path: `/w/job/${id}`, kind: "temp" });

  const config = {
    concurrency: 3,
    claims: { heavySlots: 1, minFreeMemoryBytes: 50, minIdleCpuPercent: 10, maxWaitMs: 1000 },
    usage: { overEstimate: 2 },
    workspace: { minFreeDiskBytes: 50 },
    checks: { feedback: true },
    review: { everyMerges: 3 },
  };
  s = store(init({ methodology: drive(), config, now: T0 }).state);
  ceremony("open", {
    job: {
      id: "job1",
      goal: "Ship it",
      workspace_root: "/w/job",
      models: { implementer: ["large-1"] },
      checks: { unit: { command: "run unit" }, probe: { command: "run probe", checker: true } },
      close_checks: ["probe"],
      done_rows: { R1: { text: "units done", n: 0, of: 1, closes: "C" } },
    },
    budget: { tokens: 1_000_000 },
    units: [
      {
        item: { id: "A", title: "A" },
        unit: {
          touches: ["src/a"],
          slot: "heavy",
          estimate: { tokens: 40_000 },
          workspace: [temp("a"), { path: "/w/job/a-proof", kind: "evidence" }],
          checks: ["unit"],
        },
      },
      {
        item: { id: "B", title: "B" },
        unit: { touches: ["src/a/b.ts"], estimate: { tokens: 1000 }, workspace: [temp("b")] },
      },
      { item: { id: "C", title: "C" }, unit: { slot: "heavy", estimate: { tokens: 1000 } } },
      { item: { id: "D", title: "D" }, unit: { workspace: [temp("d")] } },
    ],
  });

  // no room on the disk starts nothing; then the claims leave A and D
  assert.deepEqual(ids(begin({ freeDiskBytes: 10 })), []);
  const first = begin();
  assert.deepEqual(ids(first), ["A", "D"]);
  assert.deepEqual(
    first.skipped.map((x) => x.id),
    ["B", "C"],
  );
  ceremony("assign", { item: "A", agent_id: "ada" });

  // partial with a cumulative reading: the temp path may go
  end("A", 30_000, { agent_id: "ada", scope: "cumulative" }, { verdict: "partial", notes: "half" });
  assert.deepEqual(removable(), ["/w/job/a"]);
  ceremony("cleanup", {
    results: [{ item: "A", path: "/w/job/a", outcome: "removed", bytes: 7 }],
  });
  // released: charged as unknown; then dropped
  ceremony("release", { item: "D", reason: "worker died" });
  ceremony("drop", { item: "D", reason: "not needed" });
  assert.deepEqual(removable(), ["/w/job/d"]);
  ceremony("cleanup", {
    results: [{ item: "D", path: "/w/job/d", outcome: "kept", reason: "log to read" }],
  });
  const spent = () => s.iterations[0]!.spent.tokens;
  const lost = spent() - 30_000;
  assert.ok(lost > 0);

  // a check that fails, and passes when it is repeated; the resumed agent is charged for the rest
  assert.deepEqual(ids(begin()), ["A"]);
  ceremony("check", { check: "unit", tree: "t1", passed: false });
  const again = () => end("A", 50_000, { agent_id: "ada", scope: "cumulative" });
  assert.throws(again, no(/check "unit" failed on tree t1/));
  ceremony("check", { check: "unit", tree: "t1", passed: true });
  again();
  assert.equal(spent(), 50_000 + lost);
  assert.deepEqual((report()["checks"]!["unstable"] as unknown[]).length, 1);
  assert.deepEqual(removable(), ["/w/job/a"]);

  assert.deepEqual(ids(begin()), ["B", "C"]);
  end("B", 5000, { agent_id: "bo" });
  assert.deepEqual(report()["usage"]!["overEstimate"], ["B"]);
  end("C", 1000, { agent_id: "bo" });
  ceremony("measure", { row: "R1", n: 1 });

  // the third merge opened the review; nobody who worked on a unit may do it
  const r = begin();
  assert.deepEqual(ids(r), ["review-1"]);
  assert.deepEqual(s.items["review-1"]!.dependsOn, ["A", "B", "C"]);
  assert.throws(
    () => ceremony("assign", { item: "review-1", agent_id: "ada" }),
    no(/agent "ada" may not do "review-1": it worked on A/),
  );
  assert.throws(() => end("review-1", 10, { agent_id: "bo" }), no(/it worked on B, C/));
  const finding = { id: "F", title: "fix B", type: "bug" as const, affects: ["B"] };
  end("review-1", 2000, { agent_id: "rey" }, { follow_ups: [finding] });
  assert.deepEqual(ids(begin()), ["F"]);
  end("F", 3000, { agent_id: "bo" });
  assert.equal(spent(), 50_000 + lost + 5000 + 1000 + 2000 + 3000);

  // each module names what it still misses
  const close = () => ceremony("close", {}, { tree: "t1" });
  for (const open of [
    /\/w\/job\/a" of "A"/,
    /not reviewed: F/,
    /check "probe" has not run/,
    /"A" has not answered lessons/,
  ])
    assert.throws(close, no(open));
  ceremony("cleanup", {
    results: ["A", "B"].map((id) => ({
      item: id,
      path: `/w/job/${id.toLowerCase()}`,
      outcome: "removed",
      bytes: 1,
    })),
  });
  ceremony("review");
  assert.deepEqual(ids(begin()), ["review-2"]);
  end("review-2", 100, { agent_id: "rey" });
  ceremony("check", {
    check: "probe",
    tree: "t1",
    passed: true,
    mutants: { made: 4, caught: 3 },
  });
  for (const item of ["A", "B", "C", "F", "review-1", "review-2"])
    ceremony("feedback", {
      item,
      lessons: item === "A" ? [{ text: "split it", scope: "skill" }] : [],
      brought_nothing: item === "B" ? ["the second run"] : [],
    });
  assert.throws(close, no(/lesson L1 .* is not answered.*N1/));
  ceremony("answer", {
    dismiss: ["L1"],
    brought_nothing: [{ id: "N1", answer: "no", because: "it found a fault" }],
  });
  close();
  assert.equal(s.iterations[0]!.outcome, "completed");
  assert.equal(report()["workspace"]!["removedBytes"], 9);
  assert.deepEqual(removable(), []);
});

test("the file adapter and the CLI refuse drive, as any custom methodology", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "exwf-drive-"));
  try {
    const s = init({ methodology: drive(), config: {}, now: T0 }).state;
    await assert.rejects(saveState(root, s as never), /methodology/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

const bySchema = (name: string, value: unknown) =>
  validate({ $ref: `#/definitions/${name}`, definitions: DRIVE_DEFINITIONS }, value).length === 0;
const accepts = (f: () => unknown) => {
  try {
    f();
    return true;
  } catch {
    return false;
  }
};
const read = (record: unknown) =>
  driveReader(MODULES)({
    items: { A: {} },
    ext: { drive: record },
  } as unknown as DriveWorkflow);
const full = {
  job: {
    id: "j",
    goal: "g",
    done: "d",
    constraints: ["c"],
    repo: "r",
    files: ["f"],
    next: "n",
    notes: "n",
    do_not: ["x"],
    models: { implementer: ["m"] },
    workspace_root: "/w/job",
    checks: { lint: { command: "c", checker: true } },
    close_checks: ["lint"],
    done_rows: { R1: { text: "t", n: 0, of: 1, value: "v", closes: "A" } },
  },
  settled: 0,
  review_links: { A: ["B"] },
  runs: [
    {
      id: "A#1",
      item: "A",
      line: 1,
      role: "r",
      model: "m",
      startedAt: T0,
      endedAt: T0,
      agent_id: "a",
      split: "unknown",
      toolUses: 1,
      waitedMs: 1,
      note: "n",
      total: { tokensIn: 1, tokensOut: 1, durationMs: 1 },
      reserved: 1,
      coveredBy: "A#2",
    },
  ],
  cleanup: {
    A: {
      run: 1,
      stopped: "partial",
      results: { "/w/job/a": { outcome: "kept", bytes: 1, reason: "r" } },
    },
  },
  check_results: [
    {
      check: "lint",
      tree: "t",
      command: "c",
      passed: true,
      runs: 1,
      failures: 0,
      mutants: { made: 1, caught: 1 },
      by: "planner",
      at: T0,
    },
  ],
  feedback: { A: { lessons: true, brought_nothing: true } },
  brought_nothing: [{ id: "N1", item: "A", text: "t", answer: "unit", because: "b", unit: "A" }],
  units: {
    A: {
      brief_path: "a.md",
      verify: "v",
      irreversible: true,
      prove: "p",
      touches: ["src"],
      touches_scope: "job",
      slot: "heavy",
      estimate: { tokens: 1, durationMs: 1 },
      workspace: [{ path: "/w", kind: "worktree" }],
      checks: ["lint"],
      reviews: ["B"],
    },
  },
};

/** The names of all fields that a state of drive can have, as the schema lists them. */
function fieldsOf(node: JsonSchema, seen = new Set<JsonSchema>()): string[] {
  if (seen.has(node)) return [];
  seen.add(node);
  if (node.$ref) return fieldsOf(DRIVE_DEFINITIONS[node.$ref.split("/").at(-1)!]!, seen);
  const below = [
    ...Object.values(node.properties ?? {}),
    node.items,
    node.additionalProperties,
  ].filter((x): x is JsonSchema => typeof x === "object");
  return [...Object.keys(node.properties ?? {}), ...below.flatMap((x) => fieldsOf(x, seen))];
}

test("the sample below holds every field of the state", () => {
  const text = JSON.stringify(full);
  const missing = fieldsOf(DRIVE_DEFINITIONS["DriveState"]!).filter(
    (k) => !text.includes(`"${k}":`),
  );
  assert.deepEqual(missing, []);
});

test("the generated schema and the record check agree on the shape", () => {
  assert.ok(bySchema("DriveState", full) && accepts(() => read(full)));
  const paths: string[][] = [];
  const walk = (v: unknown, at: string[]) => {
    if (typeof v !== "object" || v === null) return;
    for (const [k, x] of Object.entries(v)) {
      paths.push([...at, k]);
      walk(x, [...at, k]);
    }
  };
  walk(full, []);
  assert.ok(paths.length > 30);
  const edit = (p: string[], change: (parent: Record<string, unknown>, key: string) => void) => {
    const copy = structuredClone(full) as unknown as Record<string, unknown>;
    change(
      p.slice(0, -1).reduce((o, k) => o[k] as Record<string, unknown>, copy),
      p.at(-1)!,
    );
    return copy;
  };
  // each value in turn: of the wrong kind, gone, and with an unknown neighbour
  for (const p of paths)
    for (const value of [
      edit(p, (o, k) => (o[k] = null)),
      edit(p, (o, k) => (Array.isArray(o) ? o.splice(Number(k), 1) : delete o[k])),
      edit(p, (o) => (Array.isArray(o) ? o.push(7) : (o["zz"] = null))),
    ])
      assert.equal(
        accepts(() => read(value)),
        bySchema("DriveState", value),
        `${p.join(".")}: ${JSON.stringify(value)}`,
      );
});

test("the generated schema and the config check agree on the shape", () => {
  for (const value of [
    {},
    { concurrency: 3, maxAgreements: 5, claims: {}, review: {} },
    { concurrency: "3" },
    { claims: { x: 1 } },
    { claims: null },
    { other: 1 },
    [],
  ])
    assert.equal(
      accepts(() => validateDriveConfig(value)),
      bySchema("DriveConfig", value),
      JSON.stringify(value),
    );
});
