// The rule about open blockers (C3-spec section 6; case X68): the core may move an item on while one is
// open, and no way of that lets the runtime start it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { next } from "../core/brief.ts";
import { complete } from "../core/complete.ts";
import { decide, raisePending } from "../core/gates.ts";
import { clearBlocker, raiseBlocker } from "../core/items/blockers.ts";
import { moveItem } from "../core/items/move.ts";
import { addItem } from "../core/items/record.ts";
import { init } from "../core/methodology.ts";
import type { Gate, Methodology, WorkflowState } from "../core/types.ts";
import { authorizationsOf } from "../interface/authorization-current.ts";
import { openJob } from "../methodologies/drive/fixtures.ts";
import { drive } from "../methodologies/drive/index.ts";
import { kanban } from "../methodologies/kanban/index.ts";
import { scrum } from "../methodologies/scrum/index.ts";
import { blockerProblems, openBlockers } from "./blocked.ts";
import { driveFacts } from "./facts.ts";
import { fakeHost } from "./fake-host.ts";
import { at, optionsFixture } from "./fixtures.ts";
import { planLaunch, type LaunchPlan, type PlanInput } from "./launch.ts";
import { nodeDigest } from "./node-ports.ts";
import type { IntegratedOptions } from "./options.ts";
import { readRecord, type Attempt } from "./record.ts";

type State = WorkflowState<string>;
type Method = Methodology<unknown, string>;
const SRM = "service-request-manager";
const PO = "product-owner";
const { sha256 } = nodeDigest();
const facts = await fakeHost().facts();

const kanbanOf = kanban() as unknown as Method;
const scrumOf = scrum() as unknown as Method;
const driveOf = drive() as unknown as Method;

function cards(ids = ["T-1", "T-2"], ready = ids): State {
  let s = init({ methodology: kanbanOf, config: {}, now: at(0) }).state;
  for (const id of ids) s = addItem(s, { id, title: id, acceptance: ["A"] }, SRM, at(0));
  if (!ready.length) return s;
  const input = { by: SRM, now: at(0), items: ready };
  return kanbanOf.ceremonies["replenishment"]!(s, input).state;
}
function sprint(items = ["T-1", "T-2"]): State {
  const config = {
    sprintBudget: { tokens: 100_000 },
    productGoal: "v1",
    definitionOfDone: [{ kind: "evidence", evidenceKind: "test-output" }],
    fallbackTokensPerWeight: 700,
  };
  let s = init({ methodology: scrumOf, config, now: at(0) }).state;
  for (const id of ["T-1", "T-2"])
    s = addItem(s, { id, title: id, weight: 1, acceptance: ["A"] }, PO, at(0));
  const input = { by: "scrum-master", now: at(0), goal: "g", items };
  return scrumOf.ceremonies["plan"]!(s, input).state;
}
const units = (): State =>
  openJob(
    ["T-1", "T-2"].map((id, i) => ({
      item: { id, title: id, priority: 9 - i, acceptance: ["ok"] },
      unit: { touches: [`src/${i}`] },
    })),
  ) as unknown as State;
const block = (s: State, id = "T-1") => raiseBlocker(s, id, "keep it stopped", "human", SRM, at(1));
const byHand = (s: State) => moveItem(s, "T-1", { status: "todo" }, "human", at(2));

let ids = 0;
/** What is saved is what a load reads: a state of an older release is only data too. */
const plan = (
  state: State,
  over: Partial<IntegratedOptions> = {},
  input: Partial<PlanInput<string>> = {},
): { state?: State; plan: LaunchPlan } => {
  const made = planLaunch(JSON.parse(JSON.stringify(state)) as State, {
    options: optionsFixture(over),
    facts,
    holder: "h-1",
    places: 1,
    capacity: 8,
    now: at(10),
    newId: (kind) => `${kind}-${++ids}`,
    sha256,
    ...input,
  });
  assert.ok(made.answer.ok, JSON.stringify(made.answer));
  return { ...(made.state ? { state: made.state } : {}), plan: made.answer.value };
};
const started = (p: LaunchPlan) => p.orders.map((o) => o.envelope.identity.itemId);
const told = (p: LaunchPlan) =>
  p.refused.map((r) => [r.item, ...r.refusals.map((x) => `${x.code} ${x.path}`)]);
const HELD = ["T-1", "unsupported-transition /blockers/T-1-b1"];
const attempts = (s: State): Attempt[] => {
  const read = readRecord(s);
  return read.ok ? Object.values(read.value?.attempts ?? {}) : [];
};
const grant: Partial<IntegratedOptions> = {
  startGrant: () => ({ action: "run.start", resource: "repo:o/r" }),
  policy: { actions: { "run.start": { issuer: "human", use: "once", maxTtlMs: 3_600_000 } } },
};

/** A stage with a gate for a person, and the item at that gate with a blocker of before. */
function atGate(onFail: Gate["onFail"]): State {
  const s = cards(["T-1"]);
  const gate: Gate = { id: "release", requires: ["human"], evidence: [], onFail };
  const { stage } = s.items["T-1"]!;
  const stages = s.stages.map((x) => (x.id === stage ? { ...x, gate } : x));
  const waits = raisePending(
    { ...s, stages },
    { kind: "gate", item: "T-1", gate: "release", question: "ok?" },
    at(1),
  );
  return block(waits);
}

const kanbanSetup = { methodologyAt: () => kanban() };
const scrumSetup = { methodologyAt: () => scrum() };
/** Every way of the core that puts an item with an open blocker in front of the planner. */
const WAYS: Array<[string, () => State, Partial<IntegratedOptions>]> = [
  ["a move by hand, kanban", () => byHand(block(cards(["T-1"]))), kanbanSetup],
  ["a move by hand, scrum", () => byHand(block(sprint(["T-1"]))), scrumSetup],
  [
    "a gate that release 1.5.1 let the item pass",
    () => {
      // what that release stored: the item past its gate, the blocker open, no question left
      const s = atGate({ action: "block" });
      const free = clearBlocker(s, "T-1", "T-1-b1", "human", at(2));
      const passed = decide(free, "p1", "approve", "human", "", at(3), kanbanOf);
      const { blockers } = s.items["T-1"]!;
      const item = { ...passed.items["T-1"]!, blockers };
      return { ...passed, items: { ...passed.items, "T-1": item } };
    },
    kanbanSetup,
  ],
  [
    "a replenishment",
    () => {
      const input = { by: SRM, now: at(3), items: ["T-1"] };
      // it refuses a card that is still `blocked`
      return kanbanOf.ceremonies["replenishment"]!(byHand(block(cards(["T-1"], []))), input).state;
    },
    kanbanSetup,
  ],
  [
    "a run of another hand that ends well",
    () => {
      // `exwf next` knows nothing of this rule
      const run = next(byHand(block(cards(["T-1"]))), kanbanOf, { max: 1, now: at(2) }).state;
      const handoff = {
        item: "T-1",
        role: "worker",
        produced: [{ kind: "test-output", ref: "a" }],
        notes: "x",
        do_not: [],
        open_questions: [],
      };
      const line = {
        item: "T-1",
        role: "worker",
        model: "m",
        tokensIn: 1,
        tokensOut: 1,
        durationMs: 0,
        startedAt: at(2),
        endedAt: at(3),
      };
      return complete(run, kanbanOf, handoff, line, at(3)).state;
    },
    kanbanSetup,
  ],
];

for (const [way, make, options] of WAYS)
  test(`X68: ${way}: nothing starts while a blocker is open, and it starts when that is cleared`, () => {
    const s = make();
    const item = s.items["T-1"]!;
    assert.ok(["todo", "review"].includes(item.status), item.status);
    assert.equal(openBlockers(item).length, 1);
    for (const over of [options, { ...options, ...grant }]) {
      const held = plan(s, over);
      assert.deepEqual([held.state, held.plan.orders, held.plan.asked], [undefined, [], []]);
      assert.deepEqual(told(held.plan), [HELD]);
    }
    const free = clearBlocker(s, "T-1", "T-1-b1", "human", at(5));
    const again = plan(free, options);
    assert.deepEqual([started(again.plan), again.plan.refused], [["T-1"], []]);
  });

test("X68: a gate that sends the item back leaves it blocked there, and it starts when that is cleared", () => {
  const { stage } = cards(["T-1"]).items["T-1"]!;
  const gate = atGate({ action: "return-to", stage });
  const s = decide(gate, "p1", "reject", "human", "again", at(3), kanbanOf);
  assert.equal(s.items["T-1"]!.status, "blocked");
  assert.deepEqual(told(plan(s, kanbanSetup).plan), [HELD]);
  const free = clearBlocker(s, "T-1", "T-1-b1", "human", at(5));
  assert.deepEqual(started(plan(free, kanbanSetup).plan), ["T-1"]);
});

test("X68: a blocked question that the planning of a sprint takes along is not started either", () => {
  const before = scrumOf.ceremonies["cancel"]!(sprint(["T-2"]), {
    by: PO,
    now: at(1),
    reason: "r",
  }).state;
  const question = {
    id: "T-1-q1",
    type: "question" as const,
    parent: "T-1",
    title: "q",
    role: "scrum-master",
  };
  const asked = block(addItem(before, question, PO, at(1)), "T-1-q1");
  const input = { by: "scrum-master", now: at(2), goal: "g", items: ["T-1"] };
  const s = scrumOf.ceremonies["plan"]!(asked, input).state;
  assert.equal(s.items["T-1-q1"]!.status, "todo");
  const all = plan(s, scrumSetup, { places: 4 });
  assert.deepEqual(started(all.plan), ["T-1"]);
  assert.deepEqual(told(all.plan), [["T-1-q1", "unsupported-transition /blockers/T-1-q1-b1"]]);
});

test("X68: drive: a unit with an open blocker is held, and starts when that is cleared", () => {
  const options = { methodologyAt: () => drive(), facts: driveFacts as never };
  const s = byHand(block(units()));
  const held = plan(s, options, { places: 2 });
  assert.deepEqual([started(held.plan), told(held.plan)], [["T-2"], [HELD]]);
  const free = clearBlocker(s, "T-1", "T-1-b1", "human", at(5), "", driveOf);
  assert.deepEqual(started(plan(free, options, { places: 2 }).plan), ["T-1", "T-2"]);
});

test("X68: the item takes no place, no reservation and no write; the message says what clears it", () => {
  for (const s of [byHand(block(cards())), byHand(block(sprint()))]) {
    const options = { methodologyAt: () => (s.methodology === "scrum" ? scrum() : kanban()) };
    const made = plan(s, options);
    assert.deepEqual([started(made.plan), told(made.plan)], [["T-2"], [HELD]]);
    assert.deepEqual(
      attempts(made.state!).map((a) => a.ref.itemId),
      ["T-2"],
    );
    assert.deepEqual(made.state!.items["T-1"], s.items["T-1"]);
    const { message } = made.plan.refused[0]!.refusals[0]!;
    assert.equal(
      message,
      '"T-1" is blocked: keep it stopped; clear it with clearBlocker (exwf unblock T-1 --blocker T-1-b1)',
    );
  }
});

test("X68: named whatever its status and with no free place, but not when it is closed or at work", () => {
  const s = block(cards(["T-1"]));
  const at0 = { places: 0 };
  assert.deepEqual(told(plan(s, {}, at0).plan), [HELD]);
  assert.deepEqual(told(plan(byHand(s), {}, at0).plan), [HELD]);
  assert.deepEqual(told(plan(atGate({ action: "block" }), {}, at0).plan), [HELD]);
  for (const status of ["in_progress", "done"] as const)
    assert.deepEqual(told(plan(moveItem(s, "T-1", { status }, "human", at(2)), {}, at0).plan), []);
  const two = raiseBlocker(s, "T-1", "and this", "human", SRM, at(2));
  assert.equal(blockerProblems(two.items["T-1"]!).length, 2);
});

test("X68: a blocker raised while the start is queued: released, not charged, asked again when cleared", () => {
  const asked = plan(cards(["T-1"]), grant).state!;
  assert.equal(attempts(asked)[0]!.state, "issued");
  const s = plan(block(asked), grant).state!;
  const [attempt] = attempts(s);
  assert.deepEqual([attempt!.outcome, attempt!.startedAt, s.accounting], ["left", undefined, []]);
  assert.deepEqual([told(plan(s, grant).plan), plan(s, grant).state], [[HELD], undefined]);
  const free = clearBlocker(s, "T-1", "T-1-b1", "human", at(5));
  assert.equal(plan(free, grant).plan.asked.length, 1);
});

test("X68: a queued attempt that was dispatched with the blocker open is denied, whatever its grant says", () => {
  // as a runtime without this rule left it
  const asked = plan(cards(["T-1"]), grant).state!;
  const { items } = asked;
  const blockers = block(asked).items["T-1"]!.blockers;
  const old: State = { ...asked, items: { ...items, "T-1": { ...items["T-1"]!, blockers } } };
  const made = plan(old, grant);
  const s = made.state!;
  assert.deepEqual(
    made.plan.denied.map((d) => d.refusals.map((r) => r.path)),
    [["/blockers/T-1-b1"]],
  );
  const [attempt] = attempts(s);
  assert.deepEqual([attempt!.outcome, s.items["T-1"]!.status], ["denied", "todo"]);
  assert.deepEqual([s.pending, s.accounting, made.plan.orders], [[], [], []]);
  assert.ok(
    (authorizationsOf(s) as { value: { status: string }[] }).value.every(
      (g) => g.status === "revoked" || g.status === "superseded",
    ),
  );
  assert.deepEqual(plan(s, grant).state, undefined);
  assert.equal(plan(clearBlocker(s, "T-1", "T-1-b1", "human", at(5)), grant).plan.asked.length, 1);
});
