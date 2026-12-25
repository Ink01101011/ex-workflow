// The hook points, shown with modules made here: what each hook receives, when it is called and what
// its answer does (spec 33.3). The real modules bring their own tests.
import { test } from "node:test";
import assert from "node:assert/strict";
import { WorkflowError } from "../../core/errors.ts";
import { moveItem } from "../../core/items/move.ts";
import { addItem, editItem } from "../../core/items/record.ts";
import { releaseItem } from "../../core/items/release.ts";
import type { Violation } from "../../core/types.ts";
import { is } from "./fields.ts";
import { call, finish, openJob, start, T0 } from "./fixtures.ts";
import type { DriveContext, DriveModule } from "./hooks.ts";
import { composeDrive } from "./methodology.ts";
import { MODULES } from "./modules.ts";
import { writeDrive } from "./record.ts";

const make = (id: DriveModule["id"], hooks: Partial<DriveModule>): DriveModule => ({
  id,
  unit: {},
  job: {},
  record: {},
  config: {},
  ...hooks,
});
const unit = (id: string, ...dependsOn: string[]) => ({ item: { id, title: id, dependsOn } });
const error = (message: string): Violation => ({ rule: "r", severity: "error", message, fix: "f" });
const refused = (code: string, message: RegExp) => (e: unknown) =>
  e instanceof WorkflowError && e.code === code && message.test(e.message);
const running = (ctx: DriveContext) =>
  Object.values(ctx.state.items).filter((i) => i.status === "in_progress");

test("the real modules share no field and no ceremony name", () => {
  const own = {
    unit: ["brief_path", "verify", "irreversible", "prove"],
    job: ["id", "goal", "done", "constraints", "repo", "files", "next", "notes", "do_not"],
    record: ["job", "units"],
    ceremonies: ["open", "add", "update", "agree", "release", "drop", "close"],
  };
  for (const slot of ["unit", "job", "record", "ceremonies"] as const) {
    const keys = [...own[slot], ...MODULES.flatMap((m) => Object.keys(m[slot] ?? {}))];
    assert.deepEqual(keys, [...new Set(keys)], slot);
  }
  assert.deepEqual(
    MODULES.map((m) => m.id),
    ["claims", "usage", "workspace", "checks", "review"],
  );
});

test("hold keeps an item back with its reason, and lets it start when the answer changes", () => {
  const claims = make("claims", {
    hold(ctx, item) {
      const other = running(ctx).find((i) => i.id !== item.id);
      return other && { reason: "one at a time", fix: "wait", by: other.id };
    },
  });
  const m = composeDrive([claims]);
  const r = start(openJob([unit("A"), unit("B")], { m }), m, 1);
  const blocked = start(r.state, m);
  assert.deepEqual(blocked.briefs, []);
  assert.deepEqual(blocked.skipped, [
    { id: "B", reason: "entry-policy", detail: 'one at a time (held by "A")' },
  ]);
  assert.equal(start(finish(r.state, "A", {}, m).state, m).briefs[0]!.item.id, "B");
});

test("hold sees a sibling that the same plan has started", () => {
  const claims = make("claims", {
    hold: (ctx, item) =>
      running(ctx).some((i) => i.id !== item.id) ? { reason: "busy", fix: "wait" } : undefined,
  });
  const m = composeDrive([claims]);
  assert.equal(start(openJob([unit("A"), unit("B")], { m }), m).briefs.length, 1);
});

test("hold receives the facts of the call; a missing fact arrives as missing", () => {
  const workspace = make("workspace", {
    hold: ({ facts }) =>
      (facts.freeDiskBytes ?? 0) < 10 ? { reason: "disk", fix: "free some" } : undefined,
  });
  const s = openJob([unit("A")], { m: composeDrive([workspace]) });
  assert.equal(start(s, composeDrive([workspace])).skipped[0]!.detail, "disk");
  assert.equal(start(s, composeDrive([workspace], { freeDiskBytes: 5 })).briefs.length, 0);
  assert.equal(start(s, composeDrive([workspace], { freeDiskBytes: 50 })).briefs.length, 1);
});

test("brief lines, roles and reserved tokens reach the plan", () => {
  const usage = make("usage", {
    brief: (_ctx, item) => [`usage of ${item.id}`],
    roleFor: (_ctx, item) => (item.id === "A" ? "reviewer" : undefined),
    reservedTokens: (ctx) => running(ctx).length * 25_000,
  });
  const review = make("review", { roleFor: () => "planner", reservedTokens: () => 1_000 });
  const m = composeDrive([usage, review]);
  // 20000 per unit without history: 44000 - 1000 covers two, not three
  const s = openJob([unit("A"), unit("B"), unit("C")], { m, budget: { tokens: 44_000 } });
  const r = start(s, m);
  assert.deepEqual(
    r.briefs.map((b) => [b.item.id, b.role.id, b.invariants.at(-1)]),
    [
      ["A", "reviewer", "usage of A"],
      ["B", "planner", "usage of B"],
    ],
  );
  assert.equal(r.skipped[0]!.id, "C");
  // both running: 44000 - 50000 - 1000 leaves nothing
  assert.match(start(r.state, m).skipped[0]!.detail, / 0 left/);
});

test("complete refuses with an error and passes a warning on", () => {
  const checks = make("checks", {
    complete: (_ctx, item, handoff) => [
      handoff.notes === "bad"
        ? error(`${item.id} failed`)
        : { ...error("look"), severity: "warning" },
    ],
  });
  const m = composeDrive([checks]);
  const s = start(openJob([unit("A")], { m }), m).state;
  assert.throws(() => finish(s, "A", { notes: "bad" }, m), refused("rule-violation", /A failed/));
  assert.deepEqual(
    finish(s, "A", {}, m).warnings.map((w) => w.message),
    ["look"],
  );
});

test("settle runs after completions and ceremonies and may add work", () => {
  const seen: string[] = [];
  const review = make("review", {
    record: { opened: is.count },
    settle({ state, drive }, { at, exits }) {
      seen.push(exits.map((e) => e.item).join());
      const done = Object.values(state.items).filter((i) => i.status === "done").length;
      if (done < 2 || Object.hasOwn(state.items, "R")) return state;
      const s = addItem(state, { id: "R", title: "review", iteration: "job1" }, "drive", at);
      return writeDrive(s, { ...drive, opened: 1 } as typeof drive);
    },
  });
  const m = composeDrive([review]);
  let s = start(openJob([unit("A"), unit("B")], { m }), m).state;
  s = finish(s, "A", {}, m).state;
  assert.ok(!Object.hasOwn(s.items, "R"));
  s = finish(s, "B", {}, m).state;
  assert.deepEqual(seen, ["", "A", "B"]);
  assert.equal((s.ext!["drive"] as { opened?: number }).opened, 1);
  assert.equal(start(s, m).briefs[0]!.item.id, "R");
});

test("beforeDrop may clear the way for the ceremony drop, or refuse it", () => {
  const seen: string[] = [];
  const review = make("review", {
    beforeDrop({ state }, item, { at }) {
      seen.push(`${item.id} ${item.status}`);
      if (item.id === "B") throw new WorkflowError("invalid-transition", "B stays", "keep it");
      return editItem(state, "B", { dependsOn: [] }, "drive", at);
    },
  });
  const m = composeDrive([review]);
  const s = openJob([unit("A"), unit("B", "A")], { m });
  const dropped = call(s, m, "drop", { item: "A", reason: "x" });
  assert.equal(dropped.items["A"]!.status, "dropped");
  assert.throws(
    () => call(s, m, "drop", { item: "B", reason: "x" }),
    refused("invalid-transition", /B stays/),
  );
  assert.deepEqual(seen, ["A todo", "B todo"]);
});

/** A workspace and a usage module that write down every exit they are given. */
function watched() {
  const seen: Record<string, string[]> = { workspace: [], usage: [] };
  const watch = (id: "workspace" | "usage") =>
    make(id, {
      settle({ state }, { exits }) {
        for (const e of exits) seen[id]!.push(`${e.item} ${e.how} by ${e.by}`);
        return state;
      },
    });
  return { seen, m: composeDrive([watch("usage"), watch("workspace")]) };
}

test("a partial, a released, a dropped and a done item each reach the workspace and usage hooks once", () => {
  const { seen, m } = watched();
  let s = start(openJob([unit("A"), unit("B"), unit("C")], { m }), m).state;
  s = finish(s, "A", { verdict: "partial", notes: "half" }, m).state;
  s = call(s, m, "release", { item: "B", reason: "worker died" });
  assert.equal(s.items["B"]!.status, "todo");
  s = call(s, m, "drop", { item: "B", reason: "not needed" });
  s = finish(s, "C", {}, m).state;
  // the same item stops again
  s = finish(start(s, m).state, "A", {}, m).state;
  s = call(s, m, "close");
  const expected = [
    "A partial by implementer",
    "B released by planner",
    "B dropped by planner",
    "C done by implementer",
    "A done by implementer",
  ];
  assert.deepEqual(seen, { workspace: expected, usage: expected });
  // three completions, one released run: the released one costs a turn and no tokens
  assert.deepEqual(s.iterations[0]!.spent, { tokens: 300, turns: 4, wallclockMs: 3000 });
});

test("an item released or dropped past the ceremonies reaches the hooks at the next change", () => {
  const { seen, m } = watched();
  let s = start(openJob([unit("A"), unit("B")], { m }), m).state;
  s = releaseItem(s, m, { item: "A", by: "human", reason: "died" }, T0).state;
  s = moveItem(s, "A", { status: "dropped" }, "human", T0);
  assert.deepEqual(seen["usage"], []);
  // through JSON and a new drive(), as a host would
  s = finish(JSON.parse(JSON.stringify(s)), "B", {}, m).state;
  assert.deepEqual(seen["usage"], [
    "A released by human",
    "A dropped by human",
    "B done by implementer",
  ]);
});

test("an exit that a module causes is settled in the same call", () => {
  const seen: string[][] = [];
  const review = make("review", {
    settle({ state }, { at, exits }) {
      seen.push(exits.map((e) => `${e.item} ${e.how}`));
      return exits.some((e) => e.item === "A") && state.items["R"]!.status === "todo"
        ? moveItem(state, "R", { status: "dropped" }, "drive", at)
        : state;
    },
  });
  const m = composeDrive([review]);
  call(openJob([unit("A"), unit("R")], { m }), m, "drop", { item: "A", reason: "x" });
  assert.deepEqual(seen, [[], ["A dropped"], ["R dropped"]]);
});

test("a later module settles on what an earlier one wrote", () => {
  const notes: string[] = [];
  const write = make("claims", {
    settle: ({ state, drive }) =>
      writeDrive(state, { ...drive, job: { ...drive.job, notes: "n" } }),
  });
  const read = make("review", {
    settle({ state, drive }) {
      notes.push(drive.job.notes ?? "none");
      return state;
    },
  });
  openJob([], { m: composeDrive([write, read]) });
  openJob([], { m: composeDrive([read, write]) });
  assert.deepEqual(notes, ["n", "none"]);
});

test("a record a module writes is checked at once", () => {
  const usage = make("usage", {
    record: { runs: is.count },
    ceremonies: {
      record: {
        capability: "deliver",
        run: ({ state, drive }, input) => ({
          state: writeDrive(state, { ...drive, runs: input["runs"] } as typeof drive),
          data: { runs: input["runs"] },
        }),
      },
    },
  });
  const m = composeDrive([usage]);
  const s = openJob([], { m });
  assert.throws(
    () => call(s, m, "record", { runs: "3" }, "implementer"),
    refused("invalid-input", /ext\.drive\.runs/),
  );
  assert.throws(() => call(s, m, "record", { runs: 3 }), refused("missing-capability", /planner/));
  const s2 = call(s, m, "record", { runs: 3 }, "implementer");
  assert.deepEqual(s2.events.at(-1)!.payload, { ceremony: "record", data: { runs: 3 } });
});

test("close asks every module; a cancelled job does not ask", () => {
  const checks = make("checks", { close: () => [error("lesson L1 is not answered")] });
  const m = composeDrive([checks]);
  const s = openJob([], { m });
  assert.throws(() => call(s, m, "close"), refused("rule-violation", /L1 is not answered/));
  assert.equal(
    call(s, m, "close", { cancel: true, reason: "r" }).iterations[0]!.outcome,
    "cancelled",
  );
});

test("config sections and reports belong to their module", () => {
  const claims = make("claims", {
    config: { heavy: is.count },
    defaults: { heavy: 2 },
    report: ({ config }) => ({ ...config.claims }),
  });
  const m = composeDrive([claims]);
  assert.throws(
    () => m.validateConfig({ claims: { heavy: 0 } }),
    refused("config-invalid", /claims\.heavy/),
  );
  assert.deepEqual(m.report!(openJob([], { m }))["claims"], { heavy: 2 });
  const s = openJob([], { m, config: { claims: { heavy: 7 } } });
  assert.deepEqual(m.report!(s)["claims"], { heavy: 7 });
  // the defaults are not one state's to change
  (openJob([], { m }).config as { claims: { heavy: number } }).claims.heavy = 9;
  assert.deepEqual(m.validateConfig({}).claims, { heavy: 2 });
  assert.equal(s.events[0]!.at, T0);
});
