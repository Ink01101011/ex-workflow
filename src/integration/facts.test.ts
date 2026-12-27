// The facts of `drive` and `experimentation` (C5 D10, C3-spec section 6): read from the state, part of
// what is approved, and required of a caller of these two methodologies.
import { test } from "node:test";
import assert from "node:assert/strict";
import { next } from "../core/brief.ts";
import { addItem } from "../core/items/record.ts";
import { init } from "../core/methodology.ts";
import type { Methodology, WorkflowState } from "../core/types.ts";
import { currentTexts } from "../interface/authorization-current.ts";
import { call, openJob } from "../methodologies/drive/fixtures.ts";
import { drive } from "../methodologies/drive/index.ts";
import { experimentation } from "../methodologies/experimentation/index.ts";
import { setupOf } from "./current.ts";
import { experimentationFacts, driveFacts } from "./facts.ts";
import { at, optionsFixture } from "./fixtures.ts";
import type { IntegratedOptions } from "./options.ts";

type State = WorkflowState<string>;
type Method = Methodology<unknown, string>;
type Facts = IntegratedOptions["facts"];

const item = { id: "T-1", title: "one", acceptance: ["ok"] };

function driveBoard(job: object = {}): { m: Method; s: State } {
  const m = drive();
  const s = openJob([{ item, unit: { touches: ["src/a"], verify: "pnpm test" } }], {
    m,
    job: { id: "job1", goal: "Ship it", do_not: ["publish"], ...job },
  });
  return { m: m as unknown as Method, s: next(s, m, { now: at(1) }).state as unknown as State };
}

function experimentBoard(harness = "harness-v1"): { m: Method; s: State } {
  const m = experimentation() as unknown as Method;
  const config = {
    objective: "faster",
    direction: "maximize",
    tieBreak: "candidate-id",
    concurrencyCap: 1,
    maxCandidates: 1,
    candidateBudget: { tokens: 1000, turns: 10, wallclockMs: 1000 },
    totalBudget: { tokens: 2000, turns: 20, wallclockMs: 2000 },
  };
  let s = init({ methodology: m, config, now: at(0) }).state;
  s = addItem(
    s,
    { id: "a", title: "a", role: "builder", acceptance: ["ok"] },
    "coordinator",
    at(0),
  );
  const candidates = [{ id: "a", item: "a", author: "builder" }];
  const input = { by: "coordinator", now: at(0), baseSha: "1".repeat(40), harness, candidates };
  return { m, s: m.ceremonies["freeze"]!(s, input).state };
}

/** The brief text of the item, with `facts` as the caller of these options gave them. */
function textOf({ m, s }: { m: Method; s: State }, facts: Facts, id = "T-1") {
  const setup = setupOf(optionsFixture({ methodologyAt: () => m, facts }), at(2));
  return currentTexts(s, setup, id);
}
const refusals = (r: ReturnType<typeof textOf>) =>
  r.ok ? [] : r.rejections.map((x) => `${x.code} ${x.path}`);

test("driveFacts are the job and the unit, and they are part of the brief text", () => {
  const board = driveBoard();
  const facts = driveFacts(board.s, board.s.items["T-1"]!) as { job: any; unit: any };
  assert.equal(facts.job.goal, "Ship it");
  assert.deepEqual(facts.job.do_not, ["publish"]);
  assert.equal(facts.unit.verify, "pnpm test");
  const text = textOf(board, driveFacts);
  assert.ok(text.ok && text.value.brief.includes('"goal":"Ship it"'));
  for (const other of [{ goal: "Another" }, { do_not: ["merge"] }]) {
    const changed = textOf(driveBoard(other), driveFacts);
    assert.ok(changed.ok && changed.value.brief !== text.value.brief);
  }
  assert.throws(() => driveFacts({ ...board.s, ext: {} }, board.s.items["T-1"]!), /no job is open/);
  // a later change of the job is seen
  const m = drive();
  const later = call(board.s as never, m, "update", { job: { goal: "Ship less" } });
  assert.equal((driveFacts(later as never, board.s.items["T-1"]!) as any).job.goal, "Ship less");
});

test("experimentationFacts are the frozen base SHA and harness", () => {
  const board = experimentBoard();
  assert.deepEqual(experimentationFacts(board.s), {
    baseSha: "1".repeat(40),
    harness: "harness-v1",
  });
  const text = textOf(board, experimentationFacts, "a");
  assert.ok(text.ok && text.value.brief.includes('"harness":"harness-v1"'));
  const other = textOf(experimentBoard("harness-v2"), experimentationFacts, "a");
  assert.ok(other.ok && other.value.brief !== text.value.brief);
  const record = board.s.ext!["experimentation"] as object;
  for (const [over, why] of [
    [{ baseSha: "" }, /no base SHA/],
    [{ baseSha: 1 }, /no base SHA/],
    [{ harness: "" }, /no harness/],
    [{ harness: undefined }, /no harness/],
  ] as const) {
    const s = { ...board.s, ext: { experimentation: { ...record, ...over } } } as State;
    assert.throws(() => experimentationFacts(s), why);
  }
  const bare = { ...board.s, ext: {}, experimentation: undefined } as unknown as State;
  assert.throws(() => experimentationFacts(bare), /no base SHA/);
});

for (const [name, make, ready, id] of [
  ["drive", driveBoard, driveFacts, "T-1"],
  ["experimentation", experimentBoard, experimentationFacts, "a"],
] as const)
  test(`${name}: a caller that does not give the facts of the state is refused`, () => {
    const board = make();
    const mine = ready(board.s, board.s.items[id]!);
    const first = Object.keys(mine)[0]!;
    const cases: unknown[] = [
      undefined,
      () => ({}),
      () => undefined,
      () => ({ ...mine, [first]: "from an agent" }),
      () => Object.fromEntries(Object.entries(mine).slice(1)),
      () => {
        throw new Error("no");
      },
    ];
    for (const facts of cases)
      assert.ok(refusals(textOf(board, facts as Facts, id)).length, String(facts));
    // more than the needed ones is the caller's choice
    const more = textOf(board, (s, i) => ({ ...ready(s, i), extra: 1 }), id);
    assert.ok(more.ok && more.value.brief.includes('"extra":1'));
  });

test("another methodology may have no facts of its own", () => {
  const board = driveBoard();
  const m = { ...board.m, name: "constructor" };
  const s = { ...board.s, methodology: "constructor" };
  assert.deepEqual(refusals(textOf({ m, s }, () => ({}))), []);
});
