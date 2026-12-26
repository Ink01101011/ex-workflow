import { test } from "node:test";
import assert from "node:assert/strict";
import { next } from "../../core/brief.ts";
import { complete } from "../../core/complete.ts";
import { WorkflowError } from "../../core/errors.ts";
import { clearBlocker } from "../../core/items/blockers.ts";
import { init } from "../../core/methodology.ts";
import type { Handoff } from "../../core/types.ts";
import { driveStateSchema, validate } from "../../schema/index.ts";
import { call, finish, type Drive } from "./fixtures.ts";
import { importDrive } from "./import.ts";
import type { DriveImport, ImportedHandoff, ImportedRun, ImportedUnit } from "./import.ts";
import { drive } from "./index.ts";
import type { DriveAccounting, DriveState, DriveWorkflow } from "./index.ts";

const m: Drive = drive();
/** Minute `n` of the old job. */
const t = (n: number) => new Date(Date.UTC(2026, 11, 25, 0, n)).toISOString();
const NOW = t(600);
const record = (s: DriveWorkflow) => s.ext!["drive"] as DriveState;
const unit = (
  id: string,
  status: ImportedUnit["status"] = "todo",
  dependsOn: string[] = [],
  more: Partial<ImportedUnit> = {},
): ImportedUnit => ({ item: { id, title: id, dependsOn }, status, ...more });
const run = (
  item: string,
  from: number,
  to: number,
  more: Partial<ImportedRun> = {},
): ImportedRun => ({
  item,
  startedAt: t(from),
  endedAt: t(to),
  model: "m",
  tokensIn: 100,
  durationMs: 10,
  ...more,
});
const base = (units: ImportedUnit[], more: Partial<DriveImport> = {}): DriveImport => ({
  job: { id: "old", goal: "Ship it" },
  units,
  now: NOW,
  ...more,
});
/** Imports as a host does, and holds what is true of every import. */
function take(input: DriveImport) {
  const before = JSON.stringify(input);
  const r = importDrive(input);
  assert.equal(JSON.stringify(input), before, "the input is the caller's");
  assert.equal(JSON.stringify(importDrive(input)), JSON.stringify(r), "same input, same bytes");
  const stored = JSON.parse(JSON.stringify(r.state)) as DriveWorkflow;
  assert.deepEqual(validate(driveStateSchema, stored), []);
  assert.deepEqual(stored, r.state);
  assert.deepEqual(
    r.state.events.map((e) => e.seq),
    r.state.events.map((_, i) => i + 1),
  );
  return { s: stored, notes: r.notes };
}
const refused = (code: string, message: RegExp) => (e: unknown) =>
  e instanceof WorkflowError && e.code === code && message.test(e.message) && e.fix !== "";
const noted = (notes: string[], text: RegExp) =>
  assert.ok(
    notes.some((n) => text.test(n)),
    `${text} in ${JSON.stringify(notes)}`,
  );

/** A walk by normal calls that writes down what an import of it would be given. */
function walker(units: ImportedUnit[], more: Partial<DriveImport> = {}) {
  const input = base(units, { runs: [], handoffs: [], ...more });
  const { job, config = {}, budget, agreements } = input;
  let s = init({ methodology: m, config, now: t(0) }).state;
  s = call(s, m, "open", {
    now: t(0),
    job,
    ...(budget && { budget }),
    ...(agreements && { agreements }),
    units: units.map(({ item, unit: u }) => ({ item, ...(u && { unit: u }) })),
  });
  const since = new Map<string, number>();
  return {
    input,
    state: () => s,
    start(at: number, ...items: string[]) {
      const r = next(s, m, { now: t(at), items });
      assert.deepEqual(r.briefs.map((b) => b.item.id).toString(), items.toString());
      for (const id of items) since.set(id, at);
      s = r.state;
    },
    end(
      at: number,
      item: string,
      line: Partial<ImportedRun>,
      { follow_ups, ...given }: Partial<Handoff> = {},
    ) {
      const role = s.items[item]!.role!;
      const own = { ...run(item, since.get(item)!, at, line), role };
      const { model, tokensIn = 0, tokensOut = 0, durationMs = 0, ...rest } = own;
      const { role: _r, item: _i, startedAt, endedAt, ...facts } = rest;
      const h: ImportedHandoff = { item, notes: `${item} at ${at}`, ...given };
      input.runs!.push(own);
      input.handoffs!.push(h);
      const acc: DriveAccounting = {
        item,
        role,
        model: model!,
        tokensIn,
        tokensOut,
        durationMs,
        startedAt: startedAt!,
        endedAt,
        run: facts,
      };
      const full = { role, produced: [], do_not: [], open_questions: [], notes: "", ...h };
      s = complete(s, m, { ...full, ...(follow_ups && { follow_ups }) }, acc, t(at)).state;
    },
    apply(f: (state: DriveWorkflow) => DriveWorkflow) {
      s = f(s);
    },
    ceremony(at: number, name: string, given: Record<string, unknown>) {
      s = call(s, m, name, { now: t(at), ...given });
    },
  };
}
/** What an import leaves out: the planner's and the ceremonies' own events, and so the numbers. */
function comparable(s: DriveWorkflow) {
  const { settled: _settled, ...rest } = record(s);
  return {
    ...s,
    ext: rest,
    events: s.events
      .filter((e) => e.type !== "planner.resolved" && e.type !== "drive.changed")
      .map(({ seq: _seq, ...e }) => e),
  };
}

test("an imported state equals the one that normal calls made", () => {
  const w = walker(
    [
      unit("A", "done", [], {
        unit: {
          workspace: [{ path: "/w/job/a", kind: "temp" }],
          estimate: { tokens: 500 },
          touches: ["src/a"],
        },
      }),
      unit("B", "done", ["A"]),
      unit("C", "done"),
      unit("R", "done", [], { unit: { reviews: ["A", "B"] } }),
      unit("D", "todo", ["B"]),
      unit("Y", "dropped", ["X"], { reason: "not needed" }),
      unit("X", "dropped", [], { reason: "not needed" }),
    ],
    {
      job: {
        id: "old",
        goal: "Ship it",
        workspace_root: "/w/job",
        models: { implementer: ["m", "m2"] },
      },
      budget: { tokens: 1_000_000 },
      agreements: ["review in a fresh worker"],
      config: { concurrency: 3 },
    },
  );
  const whole = { agent_id: "ada", scope: "cumulative" as const };
  w.start(0, "A", "C");
  w.end(5, "A", { ...whole, tokensIn: 200, tokensOut: 50 }, { verdict: "partial" });
  w.start(6, "A");
  w.end(
    9,
    "C",
    { tokensIn: 700, split: "unknown", toolUses: 4, waitedMs: 3 },
    {
      produced: [{ kind: "commit", ref: "1a2b" }],
      do_not: ["touch src/c"],
      lessons: [{ text: "cut it smaller", scope: "skill" }],
    },
  );
  w.end(12, "A", { ...whole, tokensIn: 300, tokensOut: 60, durationMs: 40 });
  w.start(13, "B");
  w.end(14, "B", { model: "m2" }, { verdict: "rework", notes: "again" });
  w.start(15, "B");
  w.end(16, "B", { basis: "estimated" }, { verdict: "blocked", notes: "no access" });
  w.apply((s) => clearBlocker(s, "B", "B-b1", "planner", t(17), "over before the import"));
  w.start(17, "B");
  w.end(19, "B", { note: "third try" });
  w.start(20, "R");
  w.end(22, "R", { agent_id: "rey" });
  w.ceremony(600, "drop", { item: "Y", reason: "not needed" });
  w.ceremony(600, "drop", { item: "X", reason: "not needed" });

  const { s, notes } = take(w.input);
  assert.deepEqual(comparable(s), comparable(w.state()));
  assert.deepEqual(notes, []);
  assert.deepEqual(m.report!(s), m.report!(w.state()));
  assert.equal(s.iterations[0]!.spent.tokens, 360 + 700 + 300 + 100);
  // the order in which the runs are listed does not matter, their ends do
  const { runs, handoffs } = w.input;
  const mixed = [...runs!.filter((r) => r.item !== "A"), ...runs!.filter((r) => r.item === "A")];
  assert.deepEqual(importDrive({ ...w.input, runs: mixed, handoffs: handoffs! }).state, s);
});

test("a lost run comes out as the ceremonies assign and release leave it, but is charged nothing", () => {
  const w = walker([unit("A", "done")]);
  w.start(0, "A");
  w.ceremony(0, "assign", { item: "A", agent_id: "ada", model: "m", note: "it died" });
  w.ceremony(5, "release", { item: "A", reason: "it died" });
  w.input.runs!.push({
    item: "A",
    startedAt: t(0),
    endedAt: t(5),
    agent_id: "ada",
    model: "m",
    note: "it died",
  });
  w.start(6, "A");
  w.end(8, "A", { agent_id: "bo" });
  const { s, notes } = take(w.input);
  const lost = record(w.state()).runs![0]!;
  assert.equal(lost.reserved, 20_000);
  assert.deepEqual(record(s).runs, [{ ...lost, reserved: 0 }, record(w.state()).runs![1]!]);
  assert.deepEqual(s.items, w.state().items);
  assert.deepEqual(s.iterations[0]!.spent, { tokens: 100, turns: 2, wallclockMs: 10 });
  assert.deepEqual(notes, ["usage not known, so nothing is charged: A#1"]);
});

test("an imported job goes on like any other, to its close", () => {
  let { s, notes } = take(
    base(
      [unit("A", "done"), unit("B", "todo", ["A"]), unit("C", "blocked", [], { reason: "key" })],
      {
        config: { checks: { feedback: true } },
        runs: [run("A", 0, 5), run("B", 6, 9, { agent_id: "bo", scope: "cumulative" })],
        handoffs: [
          { item: "A", notes: "A is in", produced: [{ kind: "code", ref: "a.ts" }] },
          { item: "B", verdict: "partial", notes: "half" },
        ],
        lessons: [
          { text: "old one", scope: "policy", status: "adopted", at: t(3) },
          { text: "open one", scope: "skill", item: "A" },
        ],
        questions: [{ text: "which key?", item: "C" }, { text: "ship when?" }],
      },
    ),
  );
  noted(notes, /not asked for lessons and brought_nothing: A$/);
  assert.deepEqual(
    s.lessons.map((l) => [l.id, l.status, l.from, l.item, l.at]),
    [
      ["L1", "adopted", "planner", undefined, t(3)],
      ["L2", "raised", "implementer", "A", NOW],
    ],
  );
  assert.equal(s.items["C"]!.blockers[0]!.reason, "key");
  assert.deepEqual(s.items["C"]!.dependsOn, ["C-q1"]);
  assert.equal(s.items["C-q1"]!.parent, "C");

  const first = next(s, m, { now: NOW });
  s = first.state;
  assert.deepEqual(
    first.briefs.map((b) => [b.item.id, b.role.id]),
    [
      ["C-q1", "planner"],
      ["question-1", "planner"],
      ["B", "implementer"],
    ],
  );
  const brief = first.briefs[2]!;
  assert.deepEqual(brief.upstream, [
    { item: "A", by: "implementer", produced: [{ kind: "code", ref: "a.ts" }], notes: "A is in" },
  ]);
  assert.deepEqual(
    brief.priorHandoffs.map((h) => [h.verdict, h.notes, h.at]),
    [["partial", "half", t(9)]],
  );
  const end = (item: string, tokensIn: number, facts: DriveAccounting["run"] = {}) => {
    const role = s.items[item]!.role!;
    const h = { item, role, produced: [], notes: "ok", do_not: [], open_questions: [] };
    const acc = { item, role, model: "m", tokensIn, tokensOut: 0, durationMs: 1 };
    const line = { ...acc, startedAt: NOW, endedAt: t(601), run: facts };
    s = complete(s, m, h, line, t(601)).state;
  };
  end("C-q1", 10);
  end("question-1", 10);
  // the resumed agent is charged for the rest only
  end("B", 150, { agent_id: "bo", scope: "cumulative" });
  assert.deepEqual(
    record(s).runs!.map((r) => r.id),
    ["A#1", "B#1", "C-q1#1", "question-1#1", "B#2"],
  );
  s = clearBlocker(s, "C", "C-b1", "planner", t(602));
  s = next(s, m, { now: t(602) }).state;
  end("C", 40);
  assert.equal(s.iterations[0]!.spent.tokens, 100 + 100 + 10 + 10 + 50 + 40);
  assert.equal(s.iterations[0]!.spent.turns, 6);
  const close = () => call(s, m, "close", { now: t(603) });
  assert.throws(close, refused("rule-violation", /^(?!.*"A" has not).*"B" has not answered/));
  for (const item of ["B", "C"])
    s = call(s, m, "feedback", { item, lessons: [], brought_nothing: [] });
  assert.throws(close, refused("rule-violation", /lesson L2/));
  s = call(s, m, "answer", { dismiss: ["L2"] });
  assert.equal(close().iterations[0]!.outcome, "completed");
});

test("history that breaks a rule of today is kept and noted", () => {
  const { s, notes } = take(
    base(
      [
        unit("A", "done", [], { unit: { checks: ["lint"] } }),
        unit("B", "todo"),
        unit("C", "done"),
        unit("R", "done", [], { unit: { reviews: ["A"] } }),
      ],
      {
        job: {
          id: "old",
          goal: "g",
          models: { implementer: ["m"] },
          checks: { lint: { command: "run lint" } },
        },
        config: { review: { everyMerges: 1 }, concurrency: 1 },
        runs: [
          // more at once than concurrency allows, the same agent and role as the unit it reviews
          run("A", 0, 5, { model: "other", agent_id: "ada" }),
          run("B", 0, 6, { startedAt: undefined as never }),
          run("R", 6, 8, { role: "implementer", agent_id: "ada" }),
        ].map((r) => JSON.parse(JSON.stringify(r)) as ImportedRun),
        handoffs: [{ item: "A", open_questions: ["why?"] }, { item: "B" }],
      },
    ),
  );
  assert.equal(s.items["A"]!.status, "done");
  assert.equal(s.items["B"]!.status, "todo");
  assert.equal(s.items["C"]!.status, "done");
  assert.equal(s.accounting[0]!.model, "other");
  noted(notes, /^ran on a model that job.models does not allow: A#1 \(other\)$/);
  noted(notes, /^finished without a result of its checks: A$/);
  noted(notes, /^kept, although a rule refuses it now: "A" is finished but asks: why\?/);
  noted(notes, /^recorded as partial.*: B#1 \(done\)$/);
  noted(notes, /^start not known.*: B#1$/);
  noted(notes, /^done, but no run says so: C$/);
  noted(notes, /^no handoff: R#1$/);
  noted(notes, /^finished without a review; close asks for one: C$/);
  // the rule opens no review in the past, but with the next unit that ends
  assert.equal(s.items["review-1"], undefined);
  const later = finish(next(s, m, { now: NOW, items: ["B"] }).state, "B", {}, m).state;
  assert.deepEqual(record(later).units["review-1"], { reviews: ["B", "C"] });
});

test("a run without usage is unknown and costs a turn, not a guess", () => {
  const { s, notes } = take(
    base([unit("A", "done")], {
      runs: [{ item: "A", endedAt: t(5), agent_id: "ada" }],
      handoffs: [{ item: "A" }],
    }),
  );
  assert.deepEqual(s.iterations[0]!.spent, { tokens: 0, turns: 1, wallclockMs: 0 });
  const usage = m.report!(s)["usage"] as { runs: object[]; tokens: object };
  assert.deepEqual(usage.tokens, { actual: 0, estimated: 0, unknownCharged: 0 });
  assert.equal(s.accounting[0]!.model, "unknown");
  noted(notes, /^usage not known, so nothing is charged: A#1$/);
  noted(notes, /^model not known: A#1$/);
  // late figures arrive as for any run
  const fixed = call(s, m, "usage", { run: "A#1", tokensIn: 70, model: "m" });
  assert.equal(fixed.iterations[0]!.spent.tokens, 70);
  // a known duration counts although the tokens are not known
  const half = take(base([unit("A")], { runs: [run("A", 0, 5, { tokensIn: 0 })] })).s;
  assert.deepEqual(half.iterations[0]!.spent, { tokens: 0, turns: 1, wallclockMs: 10 });
});

test("runs of one unit follow each other, whatever their clocks say", () => {
  const { s, notes } = take(
    base([unit("A", "done")], {
      runs: [run("A", 0, 5), run("A", 3, 9), run("A", 30, 20)],
      handoffs: [{ item: "A", notes: "the last" }],
    }),
  );
  assert.deepEqual(
    s.items["A"]!.transitions.map((x) => [x.to.status, x.at]),
    [
      ["in_progress", t(0)],
      ["todo", t(5)],
      ["in_progress", t(5)],
      ["todo", t(9)],
      ["in_progress", t(20)],
      ["done", t(20)],
    ],
  );
  noted(notes, /^start moved.*: A#2, A#3$/);
  noted(notes, /^no handoff: A#1, A#2$/);
  const said = s.events
    .filter((e) => e.type === "item.completed")
    .map((e) => (e.payload as { notes: string }).notes);
  assert.deepEqual(said, ["(no notes were recorded)", "(no notes were recorded)", "the last"]);
  // the job is as old as its first run, so a later correction finds the job of the line
  assert.equal(s.iterations[0]!.startedAt, t(0));
});

test("an escalation asks once: by itself when it is the last word, else as the units say", () => {
  const ends: ImportedHandoff[] = [{ item: "A", verdict: "escalate", open_questions: ["how?"] }];
  const runs = [run("A", 0, 5)];
  const open = take(base([unit("A")], { runs, handoffs: ends }));
  assert.equal(open.s.items["A-q1"]!.title, "how?");
  assert.deepEqual(open.s.items["A"]!.dependsOn, ["A-q1"]);
  assert.deepEqual(open.notes, []);
  const asked = take(
    base([unit("A")], { runs, handoffs: ends, questions: [{ text: "how?", item: "A" }] }),
  );
  assert.deepEqual(Object.keys(asked.s.items), ["A", "A-q1"]);
  noted(asked.notes, /^recorded as partial.*A#1 \(escalate\)$/);
  const question: ImportedUnit = {
    item: { id: "Q", title: "how?", type: "question", parent: "A" },
    status: "done",
  };
  const known = take(base([unit("A", "todo", ["Q"]), question], { runs, handoffs: ends }));
  assert.deepEqual(Object.keys(known.s.items), ["Q", "A"]);
  assert.equal(known.s.items["Q"]!.parent, "A");
  for (const status of ["done", "dropped"] as const)
    assert.deepEqual(
      Object.keys(take(base([unit("A", status)], { runs, handoffs: ends })).s.items),
      ["A"],
    );
});

test("each status stands as given, also after a blocked run", () => {
  const more = {
    runs: [run("A", 0, 5)],
    handoffs: [{ item: "A", verdict: "blocked" as const, notes: "no key" }],
  };
  for (const status of ["todo", "blocked", "done", "dropped"] as const) {
    const { s } = take(base([unit("A", status)], more));
    assert.equal(s.items["A"]!.status, status);
    assert.equal(s.items["A"]!.blockers.length, 1);
    assert.equal(s.items["A"]!.blockers[0]!.clearedAt === undefined, status === "blocked");
  }
});

test("dropped units go in any order, and a review of nothing but them goes too", () => {
  const { s } = take(
    base([
      unit("X", "dropped"),
      unit("Y", "dropped", ["X"]),
      unit("Z", "dropped", ["Y"]),
      unit("R", "todo", [], { unit: { reviews: ["X", "Y"] } }),
    ]),
  );
  assert.deepEqual(
    Object.values(s.items).map((i) => i.status),
    ["dropped", "dropped", "dropped", "dropped"],
  );
});

test("the job is as old as its oldest lesson, and shares nothing with the input", () => {
  const produced = [{ kind: "code", ref: "a.ts" }];
  const input = base([unit("A", "done")], {
    runs: [run("A", 10, 15)],
    handoffs: [{ item: "A", produced }],
    lessons: [{ text: "x", scope: "skill", at: t(5) }],
  });
  const { state } = importDrive(input);
  assert.equal(state.iterations[0]!.startedAt, t(5));
  const before = JSON.stringify(state);
  produced[0]!.ref = "b.ts";
  produced.push({ kind: "code", ref: "c.ts" });
  assert.equal(JSON.stringify(state), before);
});

test("what an import refuses, and by which name", () => {
  const A = unit("A", "done");
  const cases: Array<[DriveImport, string, RegExp]> = [
    [null as never, "invalid-input", /input must be an object/],
    [base([A], { zz: 1 } as never), "invalid-input", /unknown key "zz"/],
    [base([{ item: A.item } as never]), "invalid-input", /units\[0\]\.status is required/],
    [base([unit("A", "running" as never)]), "invalid-input", /units\[0\]\.status must be one of/],
    [base([A, A]), "duplicate-item", /"A" already exists/],
    [base([unit("A", "todo", ["Z"])]), "unknown-item", /unknown item\(s\) Z/],
    [base([unit("A", "todo", ["B"]), unit("B", "done", ["A"])]), "unknown-item", /each other/],
    [base([unit("a b")]), "invalid-input", /not a valid id/],
    [base([A], { config: { concurrency: 0 } }), "config-invalid", /concurrency/],
    [
      base([A], { agreements: ["a", "b"], config: { maxAgreements: 1 } }),
      "invalid-input",
      /limit is 1/,
    ],
    [
      base([A], { job: { id: "old", goal: "g", models: { cook: ["m"] } } }),
      "invalid-input",
      /"cook"/,
    ],
    [base([A], { runs: [run("Z", 0, 1)] }), "unknown-item", /a run names the unknown unit "Z"/],
    [
      base([A], { runs: [run("A", 0, 1, { role: "cook" })] }),
      "unknown-role",
      /unknown role "cook"/,
    ],
    [base([A], { runs: [run("A", 0, 601)] }), "invalid-input", /ends at .* after now/],
    [
      base([A], { runs: [run("A", 0, 1, { endedAt: "soon" })] }),
      "invalid-input",
      /runs\[0\]\.endedAt/,
    ],
    [
      base([A], { runs: [run("A", 0, 1, { tokensIn: -1 })] }),
      "invalid-input",
      /runs\[0\]\.tokensIn/,
    ],
    [
      base([A], { runs: [run("A", 0, 1, { basis: "unknown" })] }),
      "accounting-invalid",
      /100 tokens/,
    ],
    [
      base([A], { runs: [run("A", 0, 1, { tokensOut: 5, split: "unknown" })] }),
      "accounting-invalid",
      /unknown split/,
    ],
    [
      base([A], { runs: [run("A", 0, 1, { scope: "cumulative" })] }),
      "accounting-invalid",
      /needs an agent_id/,
    ],
    [base([A], { handoffs: [{ item: "A" }] }), "invalid-input", /1 handoff\(s\) and 0 run/],
    [base([A], { handoffs: [{ item: "Z" }] }), "unknown-item", /a handoff names/],
    [
      base([A], { runs: [run("A", 0, 1)], handoffs: [{ item: "A", verdict: "good" as never }] }),
      "handoff-invalid",
      /unknown verdict "good"/,
    ],
    [
      base([A], { runs: [run("A", 0, 1)], handoffs: [{ item: "A", follow_ups: [] } as never] }),
      "invalid-input",
      /follow_ups/,
    ],
    [base([A], { lessons: [{ text: "x", scope: "skill", item: "Z" }] }), "unknown-item", /"Z"/],
    [base([A], { questions: [{ text: "x", item: "Z" }] }), "unknown-item", /"Z"/],
    [
      base([unit("A", "dropped"), unit("B", "todo", ["A"])]),
      "invalid-transition",
      /"A" cannot be dropped: open item\(s\) B/,
    ],
    [
      base([{ item: { id: "Q", title: "q", type: "question", parent: "Z" }, status: "done" }]),
      "unknown-item",
      /"Z"/,
    ],
    [base([A], { by: "implementer" }), "missing-capability", /implementer/],
    [base([A], { job: { id: "old", goal: (() => "g") as never } }), "invalid-input", /not data/],
  ];
  for (const [input, code, message] of cases) {
    const before = JSON.stringify(input);
    assert.throws(() => importDrive(input), refused(code, message), String(message));
    assert.equal(JSON.stringify(input), before);
  }
});

test("the refusal of a dropped unit that an open one waits for names a way out that works", () => {
  const input = base([unit("A", "dropped"), unit("B", "todo", ["A"]), unit("C", "blocked", ["A"])]);
  assert.throws(
    () => importDrive(input),
    (e) =>
      refused("invalid-transition", /open item\(s\) B, C depend on it/)(e) &&
      (e as WorkflowError).fix ===
        'take "A" out of the dependsOn of B, C, or import them as dropped too',
  );
  const [A, B, C] = [unit("A", "dropped"), unit("B"), unit("C", "dropped", ["A"])];
  const { items } = importDrive(base([A, B, C])).state;
  assert.deepEqual(
    ["A", "B", "C"].map((id) => items[id]!.status),
    ["dropped", "todo", "dropped"],
  );
});
