import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { saveState } from "../src/adapters/file.ts";
import { init, next } from "../src/index.ts";
import { finish, T0 } from "../src/methodologies/drive/fixtures.ts";
import { drive, validateDriveConfig } from "../src/methodologies/drive/index.ts";
import type { DriveWorkflow } from "../src/methodologies/drive/index.ts";
import { MODULES } from "../src/methodologies/drive/modules.ts";
import { driveReader } from "../src/methodologies/drive/record.ts";
import { methodologyFactory, registerMethodology } from "../src/registry.ts";
import { DRIVE_DEFINITIONS } from "../src/schema/generated.ts";
import { validate, workflowStateSchema } from "../src/schema/index.ts";

// The state schema names the five built-ins (spec 26, "Custom methodology state"). A host that keeps
// a drive state itself replaces that one definition.
const stateSchema = {
  ...workflowStateSchema,
  definitions: {
    ...workflowStateSchema.definitions,
    MethodologyName: { type: "string", const: "drive" },
  },
};

const store = (s: DriveWorkflow): DriveWorkflow => {
  assert.deepEqual(validate(stateSchema, s), []);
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
  },
  settled: 0,
  units: {
    A: {
      brief_path: "a.md",
      verify: "v",
      irreversible: true,
      prove: "p",
      touches: ["src"],
      estimate: { tokens: 1, durationMs: 1 },
      workspace: [{ path: "/w", kind: "worktree" }],
      checks: ["lint"],
      reviews: ["B"],
    },
  },
};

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
