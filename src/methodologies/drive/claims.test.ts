// The rules of `claims` (spec 33.4): paths, slots, the machine and the queue.
import { test } from "node:test";
import assert from "node:assert/strict";
import { next } from "../../core/brief.ts";
import { WorkflowError } from "../../core/errors.ts";
import { moveItem } from "../../core/items/move.ts";
import { addItem } from "../../core/items/record.ts";
import { raiseBlocker } from "../../core/items/blockers.ts";
import { releaseItem } from "../../core/items/release.ts";
import type { PlanOptions } from "../../core/planner.ts";
import { preview } from "../../core/preview.ts";
import { DRIVE_DEFINITIONS } from "../../schema/generated.ts";
import { validate } from "../../schema/index.ts";
import type { ClaimsConfig, ClaimsUnit } from "./claims.ts";
import { call, finish, openJob, T0 } from "./fixtures.ts";
import type { DriveFacts, DriveWorkflow } from "./hooks.ts";
import { drive, validateDriveConfig } from "./index.ts";
import type { NewDriveUnit } from "./units.ts";

const unit = (
  id: string,
  claims: ClaimsUnit = {},
  item: Partial<NewDriveUnit["item"]> = {},
): NewDriveUnit => ({ item: { id, title: id, ...item }, unit: claims });
const at = (minutes: number) => new Date(Date.parse(T0) + minutes * 60_000).toISOString();

/** One `next()` with facts: the ids that start, and `id: detail` of those that do not. */
function go(state: DriveWorkflow, facts: DriveFacts = {}, opts: PlanOptions = {}) {
  const r = next(state, drive(facts), { now: facts.now ?? T0, ...opts });
  return {
    state: r.state,
    ids: r.briefs.map((b) => b.item.id),
    why: r.skipped.map((s) => `${s.id}: ${s.detail}`),
    briefs: r.briefs,
  };
}
const job = (units: NewDriveUnit[], claims: ClaimsConfig = {}, more: object = {}) =>
  openJob(units, { config: { claims, ...more } });
const add = (s: DriveWorkflow, minutes: number, ...units: NewDriveUnit[]) =>
  drive().ceremonies["add"]!(s, { by: "planner", now: at(minutes), units }).state;

test("two units of one call do not share a path; the answer names who holds it", () => {
  const s = job([
    unit("A", { touches: ["src/a", "./src/a/"] }),
    unit("B", { touches: ["docs", "src/a/b.ts"] }),
    unit("C", { touches: ["src/ab.ts"] }),
  ]);
  const r = go(s);
  assert.deepEqual(r.ids, ["A", "C"]);
  assert.deepEqual(r.why, ['B: it wants "src/a/b.ts", and "src/a" is claimed (held by "A")']);
  assert.deepEqual(go(finish(r.state, "A").state).ids, ["B"]);
});

test("two named units that clash: one starts, the other is refused by name", () => {
  const s = job([unit("A", { touches: ["src"] }), unit("B", { touches: ["src"] }), unit("C")]);
  const r = go(s, {}, { items: ["B", "A"] });
  assert.deepEqual(r.ids, ["A"]);
  assert.match(r.why.join(), /^B: .*held by "A"/);
});

test("preview shows the held unit and who holds it, and changes nothing", () => {
  const s = job([unit("A", { touches: ["src/a.ts"] }), unit("B", { touches: ["src/a.ts"] })]);
  const before = structuredClone(s);
  const p = preview(s, drive(), { now: T0 });
  assert.deepEqual(p.ready, ["A"]);
  assert.deepEqual(
    p.skipped.map((x) => [x.id, x.reason, /held by "A"/.test(x.detail)]),
    [["B", "entry-policy", true]],
  );
  assert.deepEqual(s, before);
});

test("units on the job's branch share paths with each other, not with the others", () => {
  const shared: ClaimsUnit = { touches: ["src/a"], touches_scope: "job" };
  const s = job([
    unit("A", shared),
    unit("B", { ...shared, touches: ["src/a/b.ts"] }),
    unit("C", { touches: ["src/a"] }),
  ]);
  const r = go(s);
  assert.deepEqual(r.ids, ["A", "B"]);
  assert.match(r.why.join(), /^C: .*held by "A"/);
  assert.deepEqual(r.briefs[0]!.invariants.slice(-2), [
    "This unit claims: src/a. Ask the planner before you change another path.",
    'Unit "B" works on the same paths of the job\'s branch now: src/a/b.ts',
  ]);
  // the other way round: a unit of its own keeps the shared ones out
  assert.deepEqual(go(s, {}, { items: ["C"] }).ids, ["C"]);
  assert.deepEqual(go(go(s, {}, { items: ["C"] }).state).ids, []);
});

test("every way to end a run gives the claim back", () => {
  const running = go(job([unit("A", { touches: ["src"] }), unit("B", { touches: ["src"] })])).state;
  assert.deepEqual(go(running, {}, { items: ["B"] }).ids, []);
  const m = drive();
  const released = call(running, m, "release", { item: "A", reason: "died" });
  const ends: Record<string, DriveWorkflow> = {
    done: finish(running, "A").state,
    partial: finish(running, "A", { verdict: "partial" }).state,
    escalate: finish(running, "A", { verdict: "escalate", open_questions: ["q?"] }).state,
    released,
    "released by the core": releaseItem(running, m, { item: "A", by: "human", reason: "x" }, T0)
      .state,
    dropped: call(released, m, "drop", { item: "A", reason: "x" }),
  };
  for (const [how, s] of Object.entries(ends))
    assert.deepEqual(go(s, {}, { items: ["B"] }).ids, ["B"], how);
});

test("slot classes have their own limits; a unit without a slot has none", () => {
  const s = job(
    [
      ...["H1", "H2", "H3"].map((id) => unit(id, { slot: "heavy" })),
      ...["L1", "L2"].map((id) => unit(id, { slot: "light" })),
      ...["N1", "N2"].map((id) => unit(id)),
    ],
    { heavySlots: 2, lightSlots: 1 },
  );
  const r = go(s);
  assert.deepEqual(r.ids, ["H1", "H2", "L1", "N1", "N2"]);
  assert.deepEqual(r.why, [
    'H3: all 2 heavy slot(s) are taken (held by "H1")',
    'L2: all 1 light slot(s) are taken (held by "L1")',
  ]);
  assert.deepEqual(go(finish(r.state, "H2").state).ids, ["H3"]);
  assert.equal(go(job([1, 2, 3].map((i) => unit(`H${i}`, { slot: "heavy" })))).ids.length, 3);
});

test("within a class the unit that came first starts first, whatever its priority", () => {
  let s = go(job([unit("R", { slot: "heavy" })], { heavySlots: 1 })).state;
  s = add(s, 1, unit("old", { slot: "heavy" }));
  s = add(
    s,
    2,
    unit("new", { slot: "heavy" }, { priority: 9 }),
    unit("other", {}, { priority: 5 }),
  );
  assert.deepEqual(go(finish(s, "R").state).ids, ["old", "other"]);
  // units that came together stand by priority
  const same = job([unit("A", { slot: "heavy" }), unit("B", { slot: "heavy" }, { priority: 1 })], {
    heavySlots: 1,
  });
  assert.deepEqual(go(same).ids, ["B"]);
});

test("a unit comes to the queue when its last dependency is done, or when it is put back", () => {
  const m = drive();
  const heavy: ClaimsUnit = { slot: "heavy" };
  let s = job([unit("D"), unit("late", heavy, { dependsOn: ["D"] })], { heavySlots: 1 });
  s = add(go(s).state, 1, unit("early", heavy));
  const done = finish(s, "D").state;
  // `finish` ends at T0; this is the same end two minutes later
  const d = done.items["D"]!;
  const D = { ...d, transitions: d.transitions.map((t) => ({ ...t, at: at(2) })) };
  const later = { ...done, items: { ...done.items, D } };
  assert.deepEqual(go(done).ids, ["late"]);
  assert.deepEqual(go(later).ids, ["early"]);

  s = go(job([unit("A", heavy), unit("B", heavy)], { heavySlots: 1 })).state;
  s = m.ceremonies["release"]!(s, { by: "human", now: at(1), item: "A", reason: "died" }).state;
  assert.deepEqual(go(s).ids, ["B"]);
});

test("a unit that runs alone waits for the running ones, and nothing starts behind it", () => {
  let s = go(job([unit("R1"), unit("R2")])).state;
  s = add(s, 1, unit("before"));
  s = add(s, 2, unit("X", { slot: "alone" }));
  s = add(s, 3, unit("behind", {}, { priority: 9 }), unit("light", { slot: "light" }));
  let r = go(s);
  assert.deepEqual(r.ids, ["before"]);
  assert.deepEqual(
    new Set(r.why),
    new Set([
      'X: it runs alone, and 3 unit(s) still run (held by "R1")',
      'behind: a unit that runs alone came first (held by "X")',
      'light: a unit that runs alone came first (held by "X")',
    ]),
  );
  // naming a unit does not pass it by
  assert.deepEqual(go(r.state, {}, { items: ["behind"] }).ids, []);
  s = finish(finish(r.state, "R1").state, "R2").state;
  assert.deepEqual(go(s).ids, []);
  r = go(finish(s, "before").state);
  assert.deepEqual(r.ids, ["X"]);
  assert.match(r.why.join(), /behind: a unit runs alone \(held by "X"\)/);
  assert.deepEqual(go(r.state).ids, []);
  assert.deepEqual(go(finish(r.state, "X").state).ids, ["behind", "light"]);
});

test("a question runs beside a unit that runs alone", () => {
  let s = go(job([unit("X", { slot: "alone" })])).state;
  s = addItem(s, { id: "Q", title: "which?", type: "question", role: "planner" }, "human", T0);
  const r = go(s);
  assert.deepEqual(r.ids, ["Q"]);
  // and a running question does not keep it waiting
  s = call(r.state, drive(), "release", { item: "X", reason: "died" });
  assert.deepEqual(go(s).ids, ["X"]);
  // a limit does not hide it behind units that cannot start
  s = go(job([unit("X", { slot: "alone" })], {}, { concurrency: 2 })).state;
  s = add(s, 1, unit("L", {}, { priority: 9 }));
  s = addItem(s, { id: "Q", title: "which?", type: "question", role: "planner" }, "human", at(2));
  assert.deepEqual(go(s).ids, ["Q"]);
  // nor does a unit that came first and runs alone
  s = job([unit("X", { slot: "alone" })]);
  s = addItem(
    s,
    { id: "Q", title: "which?", type: "question", role: "planner", priority: 1 },
    "human",
    at(2),
  );
  assert.deepEqual(go(s, {}, { max: 1 }).ids, ["Q"]);
});

test("a unit that waits for something else keeps nobody behind it", () => {
  const X = (item = {}) => unit("X", { slot: "alone" }, { priority: 9, ...item });
  // for a dependency
  let s = go(job([unit("R"), X({ dependsOn: ["R"] })])).state;
  s = add(s, 1, unit("L"));
  assert.deepEqual(go(s).ids, ["L"]);
  // for a blocker
  s = go(job([unit("R"), X()]), {}, { items: ["R"] }).state;
  s = raiseBlocker(s, "X", "no key", "human", "human", T0);
  assert.deepEqual(go(add(s, 1, unit("L"))).ids, ["L"]);
  // also when a host moved it back with the blocker still open
  s = moveItem(s, "X", { status: "todo" }, "human", T0);
  assert.deepEqual(go(add(s, 1, unit("L"))).ids, ["L"]);
});

test("the machine holds heavy units only; a missing fact holds and does not pass", () => {
  const s = job([unit("H", { slot: "heavy" }), unit("L", { slot: "light" }), unit("N")], {
    minFreeMemoryBytes: 100,
    minIdleCpuPercent: 40,
  });
  const free = { freeMemoryBytes: 100, idleCpuPercent: 40 };
  assert.deepEqual(go(s, free).ids, ["H", "L", "N"]);
  const held: Array<[DriveFacts, RegExp]> = [
    [{}, /needs the fact freeMemoryBytes, which was not measured/],
    [{ freeMemoryBytes: 100 }, /needs the fact idleCpuPercent/],
    [{ ...free, freeMemoryBytes: NaN }, /fact freeMemoryBytes/],
    [{ ...free, freeMemoryBytes: 99 }, /freeMemoryBytes of at least 100, measured 99/],
    [{ ...free, idleCpuPercent: 0 }, /idleCpuPercent of at least 40, measured 0/],
  ];
  for (const [facts, why] of held) {
    const r = go(s, facts);
    assert.deepEqual(r.ids, ["L", "N"]);
    assert.match(r.why.join(), why);
  }
  // no minimum, no fact needed
  assert.deepEqual(go(job([unit("H", { slot: "heavy" })])).ids, ["H"]);
});

test("a unit that runs alone needs the machine too, and holds nobody when the fact is missing", () => {
  let s = go(job([unit("R")], { minFreeMemoryBytes: 100 })).state;
  s = add(s, 1, unit("X", { slot: "alone" }));
  s = add(s, 2, unit("L"));
  assert.deepEqual(go(s).ids, ["L"]);
  // low now, but the running unit may be the cause: wait for it
  assert.deepEqual(go(s, { freeMemoryBytes: 1 }).ids, []);
  s = finish(s, "R").state;
  assert.deepEqual(go(s, { freeMemoryBytes: 1 }).ids, ["L"]);
  assert.deepEqual(go(s, { freeMemoryBytes: 100 }).ids, ["X"]);
});

test("a held unit does not take the place of one that can start", () => {
  const s = job(
    [
      unit("H1", { slot: "heavy" }, { priority: 9 }),
      unit("H2", { slot: "heavy" }, { priority: 9 }),
      unit("L"),
    ],
    { minFreeMemoryBytes: 100 },
    { concurrency: 1 },
  );
  assert.deepEqual(go(s).ids, ["L"]);
});

test("a wide claim is passed only until it has waited too long", () => {
  const limit: ClaimsConfig = { maxWaitMs: 10 * 60_000 };
  const build = (config: ClaimsConfig) => {
    let s = go(job([unit("A", { touches: ["src/a"] })], config)).state;
    s = add(s, 1, unit("wide", { touches: ["src"] }));
    return add(
      s,
      2,
      unit("B", { touches: ["src/b"] }, { priority: 9 }),
      unit("D", { touches: ["docs"] }),
    );
  };
  const s = build(limit);
  assert.deepEqual(go(s, { now: at(11) }).ids, ["B", "D"]);
  const r = go(s, { now: at(12) });
  assert.deepEqual(r.ids, ["D"]);
  assert.ok(
    r.why.includes(
      'B: it wants "src/b", and an earlier unit has waited too long for "src" (held by "wide")',
    ),
  );
  // the time is not known: nobody passes
  assert.deepEqual(go(s).ids, ["D"]);
  assert.deepEqual(go(build({})).ids, ["B", "D"]);
  // its turn comes before a higher priority
  assert.deepEqual(go(finish(s, "A").state, { now: at(12) }).ids, ["wide", "D"]);
  assert.deepEqual(go(finish(s, "A").state, { now: at(11) }).ids, ["B", "D"]);
});

test("a unit that waited too long holds only later units, and only while it is held itself", () => {
  const limit: ClaimsConfig = { maxWaitMs: 60_000, minFreeMemoryBytes: 100 };
  const wide = (claims: ClaimsUnit = {}) => unit("wide", { touches: ["src"], ...claims });
  const B = unit("B", { touches: ["src/b"] });
  const A = go(job([unit("A", { touches: ["src/a"] })], limit)).state;
  const now = { now: at(60) };
  // the one that came before it is not held
  assert.deepEqual(go(add(add(A, 1, B), 2, wide()), now).ids, ["B"]);
  assert.deepEqual(go(add(add(A, 1, wide()), 2, B), now).ids, []);
  // it cannot start for a missing fact, whoever ends: nobody waits for it
  assert.deepEqual(go(add(add(A, 1, wide({ slot: "heavy" })), 2, B), now).ids, ["B"]);
  // it could start: the host that names another one decides
  const other = go(job([unit("R")], limit)).state;
  assert.deepEqual(go(add(add(other, 1, wide()), 2, B), now, { items: ["B"] }).ids, ["B"]);
});

test("a heavy unit that waited too long for the machine lets it run empty", () => {
  let s = job([unit("L1", { slot: "light" })], { minFreeMemoryBytes: 100, maxWaitMs: 60_000 });
  s = go(s).state;
  s = add(s, 1, unit("H", { slot: "heavy" }));
  s = add(s, 2, unit("L2", { slot: "light" }), unit("N"));
  const low = { freeMemoryBytes: 1 };
  assert.deepEqual(go(s, { ...low, now: at(2) }).ids, ["L2", "N"]);
  const r = go(s, { ...low, now: at(3) });
  assert.deepEqual(r.ids, ["N"]);
  assert.match(r.why.join(), /L2: an earlier heavy unit .*held by "H"/);
  // never measured: H cannot start at all, so nobody waits for it
  assert.deepEqual(go(s, { now: at(3) }).ids, ["L2", "N"]);
  // what still runs claims no slot, so its end frees no room
  const unloaded = finish(go(s, { ...low, now: at(3) }).state, "L1").state;
  assert.deepEqual(go(unloaded, { ...low, now: at(3) }).ids, ["L2"]);
  // empty and still low: the job is not the cause
  assert.deepEqual(go(finish(s, "L1").state, { ...low, now: at(3) }).ids, ["L2", "N"]);
});

test("the report shows slots, held units with their holder, and running units that clash", () => {
  const m = drive();
  let s = go(
    job(
      [
        unit("A", { touches: ["src/a"], slot: "heavy" }),
        unit("B", { touches: ["src/b"] }),
        unit("C", { slot: "heavy" }),
      ],
      { heavySlots: 1 },
    ),
  ).state;
  const report = () => m.report!(s)["claims"];
  const slots = {
    heavy: { used: 1, limit: 1 },
    light: { used: 0, limit: null },
    alone: { used: 0, limit: 1 },
  };
  const held = [{ id: "C", by: "A", reason: "all 1 heavy slot(s) are taken" }];
  assert.deepEqual(report(), { slots, held, clashes: [] });
  s = call(s, m, "update", { units: { B: { touches: ["src"] } } });
  assert.deepEqual(report(), { slots, held, clashes: [{ items: ["A", "B"], path: "src/a" }] });
});

test("wrong claims and limits are refused, and the schema agrees", () => {
  const refused = (code: string, message: RegExp) => (e: unknown) =>
    e instanceof WorkflowError && e.code === code && message.test(e.message);
  const bad = (u: object) => () => job([unit("A", u as ClaimsUnit)]);
  assert.throws(bad({ slot: "huge" }), refused("invalid-input", /slot must be one of: heavy/));
  assert.throws(bad({ touches_scope: "repo" }), refused("invalid-input", /touches_scope/));
  assert.throws(bad({ touches: ["a", " "] }), refused("invalid-input", /touches\[1\]/));
  for (const [key, value] of Object.entries({
    heavySlots: 0,
    lightSlots: 1.5,
    minFreeMemoryBytes: -1,
    minIdleCpuPercent: 101,
    maxWaitMs: "1",
  }))
    assert.throws(
      () => validateDriveConfig({ claims: { [key]: value } }),
      refused("config-invalid", new RegExp(`claims\\.${key}`)),
    );
  const bySchema = (name: string, value: unknown) =>
    validate({ $ref: `#/definitions/${name}`, definitions: DRIVE_DEFINITIONS }, value).length === 0;
  const full = { touches: ["src"], touches_scope: "job", slot: "alone" };
  assert.ok(bySchema("DriveUnit", full));
  assert.ok(!bySchema("DriveUnit", { ...full, slot: "huge" }));
  assert.ok(!bySchema("DriveUnit", { ...full, touches_scope: "repo" }));
  const limits = { heavySlots: 1, lightSlots: 1, minFreeMemoryBytes: 1, minIdleCpuPercent: 100 };
  const config = { claims: { ...limits, maxWaitMs: 1 } };
  assert.deepEqual(validateDriveConfig(config).claims, config.claims);
  assert.ok(bySchema("DriveConfig", config));
});

test("random jobs: no rule is broken, and every job comes to its end", () => {
  let seed = 7;
  const random = (n: number) => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return Math.floor((seed / 2147483648) * n);
  };
  const pick = <T>(xs: readonly T[]): T => xs[random(xs.length)]!;
  const paths = ["src", "src/a", "src/a/b.ts", "src/c", "docs", "test/x", "."];
  for (let round = 0; round < 150; round++) {
    const units = Array.from({ length: 12 }, (_, i) => {
      const slot = pick([undefined, undefined, "heavy", "light", "alone"] as const);
      const scope = pick([undefined, "job"] as const);
      const claims: ClaimsUnit = {
        touches: [pick(paths), pick(paths)].slice(random(3)),
        ...(slot && { slot }),
        ...(scope && { touches_scope: scope }),
      };
      return unit(`U${i}`, claims, {
        priority: random(3),
        dependsOn: i > 2 && random(3) === 0 ? [`U${random(i)}`] : [],
      });
    });
    const limits: ClaimsConfig = { heavySlots: 1 + random(2), lightSlots: 1 + random(2) };
    if (random(2)) limits.maxWaitMs = 1 + random(5) * 60_000;
    if (random(2)) limits.minFreeMemoryBytes = 100;
    let s = job(units.slice(0, 6), limits, random(2) ? { concurrency: 1 + random(3) } : {});
    s = add(s, 1, ...units.slice(6));
    const claimsOf = (id: string) => units.find((u) => u.item.id === id)!.unit!;
    let done = 0;
    for (let step = 0; done < units.length; step++) {
      assert.ok(step < 100, `round ${round} stands still after ${done}`);
      // the machine has room only when little runs
      const busy = Object.values(s.items).filter((i) => i.status === "in_progress").length;
      const facts = { now: at(2 + step), freeMemoryBytes: busy > 1 ? 1 : 100 };
      s = go(s, facts).state;
      const running = Object.values(s.items)
        .filter((i) => i.status === "in_progress")
        .map((i) => i.id);
      const count = (slot: string) => running.filter((id) => claimsOf(id).slot === slot).length;
      assert.ok(running.length > 0, `round ${round}: nothing runs`);
      assert.ok(count("heavy") <= limits.heavySlots! && count("light") <= limits.lightSlots!);
      assert.ok(count("alone") === 0 || running.length === 1);
      assert.deepEqual((drive().report!(s)["claims"] as { clashes: unknown[] }).clashes, []);
      s = finish(s, pick(running)).state;
      done += 1;
    }
  }
});

test("who may not be passed: the earliest of units that want the same, and each that wants something else", () => {
  const claims = { maxWaitMs: 1, minFreeMemoryBytes: 1 };
  const facts = { now: at(60), freeMemoryBytes: 5 };
  const waits = (units: NewDriveUnit[]) => {
    const s = go(job(units, claims), { now: T0, freeMemoryBytes: 5 }, { max: 2 }).state;
    return go(s, facts).why.find((w) => w.startsWith("last"));
  };
  const run = [
    unit("R1", { touches: ["a"] }, { priority: 9 }),
    unit("R2", { touches: ["b"] }, { priority: 9 }),
  ];
  const last = (touches: string[], more: ClaimsUnit = {}) =>
    unit("last", { touches, ...more }, { priority: 1 });
  // the earliest is the one with the higher priority, not the one added first
  assert.match(
    waits([
      ...run,
      unit("W1", { touches: ["a", "c"] }),
      unit("W2", { touches: ["a", "c"] }, { priority: 2 }),
      last(["c"]),
    ])!,
    /"c", and an earlier unit has waited too long for "c" \(held by "W2"\)/,
  );
  // other paths
  assert.match(
    waits([
      ...run,
      unit("W1", { touches: ["a", "c"] }, { priority: 2 }),
      unit("W2", { touches: ["b", "d"] }, { priority: 2 }),
      last(["d"]),
    ])!,
    /held by "W2"/,
  );
  // the same path, but the second runs alone
  assert.match(
    waits([
      ...run,
      unit("W1", { touches: ["a"] }, { priority: 2 }),
      unit("W2", { touches: ["a"], slot: "alone" }, { priority: 2 }),
      last(["e"]),
    ])!,
    /runs alone came first \(held by "W2"\)/,
  );
  // the same path: a unit on the job's branch keeps nobody of that branch waiting, the other one does
  assert.match(
    waits([
      ...run,
      unit("W1", { touches: ["a", "c"], touches_scope: "job" }, { priority: 2 }),
      unit("W2", { touches: ["a", "c"] }, { priority: 2 }),
      last(["c"], { touches_scope: "job" }),
    ])!,
    /held by "W2"/,
  );
});
