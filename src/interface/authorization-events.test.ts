// ADLC C5 (ex-workflow #61, spec C5 D11 and table 3.2): a text that changed and is the old one again.
// Each red case first proves that the digests are equal, so that only the event can deny.
import { test } from "node:test";
import assert from "node:assert/strict";
import { recordRepoChange } from "../common/context/repo-change.ts";
import { recordContextSnapshot } from "../common/context/snapshot.ts";
import { deepFreeze } from "../common/deep-freeze.ts";
import { applyAgreement, retireAgreement } from "../core/agreements.ts";
import { addEvidence } from "../core/items/evidence.ts";
import { moveItem } from "../core/items/move.ts";
import { addItem, editItem } from "../core/items/record.ts";
import { registerRole, retireRole } from "../core/roles/registry.ts";
import { appendEvent } from "../core/state.ts";
import type { Event, MethodologyName, WorkItem, WorkflowState } from "../core/types.ts";
import { drive } from "../methodologies/drive/index.ts";
import { call as ceremony, openJob, start } from "../methodologies/drive/fixtures.ts";
import { kanban } from "../methodologies/kanban/index.ts";
import type { AuthorizationSetup } from "./authorization-current.ts";
import { relevantEvent } from "./authorization-events.ts";
import {
  approve,
  at,
  board,
  consume,
  currentOf,
  edit,
  makeSetup,
  refused,
  request,
  seqOf,
} from "./authorization.fixtures.ts";
import { withContextGrounding } from "./policies.ts";

type State = WorkflowState;
type Setup = AuthorizationSetup<MethodologyName>;

const m = kanban();
const setup = makeSetup(m);
const s0 = board(setup);
const DEAD = ["grant-denied /revision"];
const by = "service-request-manager";

const granted = (s: State, using: Setup) => approve(request(s, using), using);
const use = (s: State, using: Setup) => consume(deepFreeze(s), using, currentOf(s, using, 5));
const digests = (s: State, using: Setup) => {
  const { brief, profile } = currentOf(s, using, 5);
  return [brief.digest, profile.digest];
};
/** `b` changes a text, `again` brings the old one back, and the approval stays dead. */
function assertDead(old: State, b: State, again: State, using: Setup, what = ""): void {
  assert.notDeepEqual(digests(b, using), digests(old, using), `${what}: B is another text`);
  assert.deepEqual(digests(again, using), digests(old, using), `${what}: A again`);
  assert.deepEqual(refused(use(again, using)), DEAD, what);
}

test("N73: the item goes to another stage and back in the same run", () => {
  const a = granted(s0, setup);
  const { stage } = a.items["T-1"]!;
  const to = (s: State, where: string) =>
    moveItem(s, "T-1", { stage: where, status: "in_progress" }, "x", at(4));
  assertDead(a, to(a, "review"), to(to(a, "review"), stage), setup, "moved");
  // `editItem` does not refuse the field, though its type does
  const set = (s: State, where: string) =>
    editItem(s, "T-1", { stage: where } as object, "x", at(4));
  assertDead(a, set(a, "review"), set(set(a, "review"), stage), setup, "edited");
});

test("N74: an agreement comes and is retired again", () => {
  const a = granted(s0, setup);
  const text = "no pushes on Friday";
  const b = applyAgreement(a, { text }, "human", at(4));
  assertDead(a, b, retireAgreement(b, text, "human", at(4)), setup);
});

// ---- the context snapshot ----------------------------------------------

const ground = withContextGrounding(m, { entry: ["dev"] });
const own = makeSetup(ground);
const snapshot = (s: State, over: object = {}): State =>
  recordContextSnapshot(s, m, {
    item: "T-1",
    revision: "r1",
    assumptions: [{ claim: "c", required: true, source: { path: "src/a.ts", hash: "h" } }],
    ref: "ctx.json",
    by: "gatekeeper",
    now: at(4),
    ...over,
  }).state;
const change = (s: State, path: string): State =>
  recordRepoChange(s, ground, { revision: "r2", paths: [path], by: "ci", now: at(4) }).state;
const grounded = granted(snapshot(s0), own);

test("N75: a cited path changes and the same snapshot is recorded again", () => {
  const b = change(grounded, "src/a.ts");
  assertDead(grounded, b, snapshot(b), own);
});

test("N76: another snapshot, then the first one again", () => {
  for (const over of [{ revision: "r9" }, { ref: "other.json" }]) {
    const b = snapshot(grounded, over);
    assertDead(grounded, b, snapshot(b), own, JSON.stringify(over));
  }
});

test("N77: the recorder of the snapshot is retired and registered again", () => {
  const b = retireRole(grounded, "gatekeeper", "human", at(4));
  assertDead(grounded, b, registerRole(b, grounded.roles["gatekeeper"]!, "human", at(4)), own);
});

test("P14: what leaves the context as it is does not deny", () => {
  assert.ok(use(snapshot(grounded), own).ok, "an equal snapshot");
  assert.ok(use(change(grounded, "src/b.ts"), own).ok, "a path nobody cites");
  const seen = granted(
    snapshot(addEvidence(s0, "T-1", { kind: "note", ref: "n", by: "clerk" }, at(1))),
    own,
  );
  assert.ok(use(retireRole(seen, "clerk", "human", at(4)), own).ok, "who recorded a note");
  // an entry without an event of its own is older than every event
  const card = s0.items["T-1"]!;
  const early = { kind: "note", ref: "n", by: "clerk", at: at(0) };
  const items = { ...s0.items, "T-1": { ...card, evidence: [early] } };
  const older = granted(snapshot({ ...s0, items }), own);
  assert.ok(use(snapshot(older), own).ok, "an equal snapshot after an entry without an event");
  const note = { kind: "note", ref: "n", by: "worker" };
  assert.ok(use(addEvidence(grounded, "T-1", note, at(4)), own).ok, "other evidence");
  const second = { ...note, kind: "context-snapshot" };
  assert.ok(use(addEvidence(grounded, "T-2", second, at(4)), own).ok, "another item");
  // without grounding a brief has no context
  const bare = granted(snapshot(s0), setup);
  assert.ok(use(change(snapshot(bare, { revision: "r9" }), "src/a.ts"), setup).ok, "no context");
  assert.ok(use(retireRole(bare, "gatekeeper", "human", at(4)), setup).ok, "no recorder");
});

// ---- the results of other items ----------------------------------------

const done = (s: State, id: string, over: object = {}): State =>
  appendEvent(
    s,
    "item.completed",
    "worker",
    {
      id,
      role: "worker",
      verdict: "done",
      produced: [],
      notes: "n",
      do_not: [],
      open_questions: [],
      ...over,
    },
    at(4),
  );

/** T-1 waits for T-2, affects T-3 and has the parent T-4; each has a result. */
function related(over: object): State {
  let s: State = s0;
  for (const id of ["T-3", "T-4"]) s = addItem(s, { id, title: id }, by, at(1));
  s = editItem(
    s,
    "T-1",
    { dependsOn: ["T-2"], affects: ["T-3"], parent: "T-4", ...over },
    by,
    at(1),
  );
  for (const id of ["T-2", "T-3", "T-4"]) s = done(s, id);
  return deepFreeze(s);
}

test("N78: an item the brief takes a result from completes anew, and then as before", () => {
  const cases: [string, object, object][] = [
    ["T-2", {}, { notes: "other" }],
    ["T-2", {}, { do_not: ["x"] }],
    ["T-2", {}, { produced: [{ kind: "k", ref: "r" }] }],
    ["T-2", {}, { role: "lead" }],
    ["T-3", { type: "bug" }, { notes: "other" }],
    ["T-3", { type: "change-request" }, { notes: "other" }],
    ["T-4", { type: "question" }, { open_questions: ["why?"] }],
  ];
  for (const [id, item, result] of cases) {
    const a = granted(related(item), setup);
    const b = done(a, id, result);
    assertDead(a, b, done(b, id), setup, `${id} ${JSON.stringify(result)}`);
  }
});

test("P15: a completion that says the same, or that no brief takes, does not deny", () => {
  const a = granted(related({}), setup);
  assert.ok(use(done(a, "T-2"), setup).ok, "the same result");
  assert.ok(use(done(a, "T-2", { open_questions: ["why?"] }), setup).ok, "only a parent's count");
  const question = granted(related({ type: "question" }), setup);
  assert.ok(use(done(question, "T-4"), setup).ok, "the same result of the parent");
  // a task takes nothing from what it affects, nor from its parent
  for (const id of ["T-3", "T-4"])
    assert.ok(use(done(a, id, { notes: "other" }), setup).ok, `${id} is no source`);
});

test("the first result of a source counts", () => {
  const s = granted(edit(s0, { dependsOn: ["T-2"] }), setup);
  const since = Number(seqOf(s).slice(4));
  const b = done(s, "T-2");
  assert.equal(relevantEvent(b, setup, b.items["T-1"]!, since), b.events.at(-1));
});

// ---- facts outside the brief -------------------------------------------

test("N79: the job or the unit of drive changes and changes back", () => {
  const dm = drive();
  const facts = (s: State, item: WorkItem) => {
    const { job, units } = (s.ext as { drive: { job: object; units: Record<string, object> } })
      .drive;
    return { job, unit: units[item.id] ?? {} };
  };
  const using = { ...makeSetup(dm as never), facts } as Setup;
  const unit = (id: string) => ({
    item: { id, title: id, acceptance: ["A"] },
    unit: { verify: "v" },
  });
  const s = start(openJob([unit("T-1"), unit("T-2")], { m: dm }), dm, 1).state as never as State;
  const { role } = s.items["T-1"]!;
  const identity = { runId: "run-1", dispatchId: "d-1", itemId: "T-1", attemptId: "a-1" };
  const workers = [{ actor: "agent-7", role: role! }];
  const asked = request(s, using, "g-1", { identity: { ...identity, role, actor: "agent-7" } });
  const a = approve(asked, using, "g-1", { workers });
  const used = (x: State) => consume(deepFreeze(x), using, currentOf(x, using, 5), { workers });
  const update = (x: State, input: Record<string, unknown>) =>
    ceremony(x as never, dm, "update", input) as never as State;
  const { goal } = (facts(a, a.items["T-1"]!) as { job: { goal: string } }).job;
  const pairs: [Record<string, unknown>, Record<string, unknown>][] = [
    [{ job: { goal: "other" } }, { job: { goal } }],
    [{ units: { "T-1": { verify: "w" } } }, { units: { "T-1": { verify: "v" } } }],
  ];
  for (const [there, back] of pairs) {
    const b = update(a, there);
    const again = update(b, back);
    assert.notDeepEqual(digests(b, using), digests(a, using));
    assert.deepEqual(digests(again, using), digests(a, using));
    assert.deepEqual(refused(used(again)), DEAD, JSON.stringify(there));
  }
  assert.ok(used(update(a, { units: { "T-2": { verify: "w" } } })).ok, "P16: another unit");
});

test("N80: the host tells which event may have changed its facts; only false says no", () => {
  const a = granted(s0, setup);
  const s = appendEvent(a, "protocol.changed", "host", {}, at(4));
  const told: unknown[] = [];
  const hook = (answer: () => unknown): Setup => ({
    ...setup,
    factsChanged: (e, item) => {
      told.push([e.type, item.id]);
      return answer() as boolean;
    },
  });
  assert.ok(use(s, setup).ok, "without the hook nobody knows the event");
  for (const answer of [true, undefined, "no", 0])
    assert.deepEqual(
      refused(
        use(
          s,
          hook(() => answer),
        ),
      ),
      DEAD,
      String(answer),
    );
  const fails = () => {
    throw new Error("no facts");
  };
  assert.deepEqual(refused(use(s, hook(fails))), DEAD);
  told.length = 0;
  assert.ok(
    use(
      s,
      hook(() => false),
    ).ok,
    "P16: the host says no",
  );
  assert.deepEqual(told.at(-1), ["protocol.changed", "T-1"]);
});

// ---- events that do not tell -------------------------------------------

test("an event that does not say what it changed counts; one of another item does not", () => {
  const item = grounded.items["T-1"]!;
  const since = Number(seqOf(grounded).slice(4));
  const hit = (type: string, payload: unknown, using = own): boolean => {
    const e: Event = { seq: since + 1, at: at(4), type, by: "x", payload };
    const s = { ...grounded, events: [...grounded.events, e] };
    return relevantEvent(s, using, item, since) === e;
  };
  const silent: [string, unknown[]][] = [
    ["item.edited", [null, { id: "T-1" }, { id: "T-1", changed: "title" }]],
    ["item.transition", [null, { id: "T-1" }, { id: "T-1", from: { stage: "dev" } }]],
    ["item.completed", [null]],
    ["role.retired", [null, { role: "gatekeeper" }, { role: "worker" }]],
    ["item.evidence", [null, { id: "T-1" }, { id: "T-1", kind: "context-snapshot" }]],
    ["repo.changed", [null, {}, { paths: "src/a.ts" }]],
    ["drive.changed", [null]],
  ];
  for (const [type, payloads] of silent)
    for (const payload of payloads)
      assert.equal(hit(type, payload), true, `${type} ${JSON.stringify(payload)}`);
  const stages = { from: { stage: "dev" }, to: { stage: "review" } };
  const quiet: [string, unknown][] = [
    ["item.edited", { id: "T-2" }],
    ["item.edited", { id: "T-1", changed: ["priority"] }],
    ["item.transition", { id: "T-2", ...stages }],
    ["item.transition", { id: "T-1", from: { stage: "dev" }, to: { stage: "dev" } }],
    ["item.completed", { id: "T-1" }],
    ["role.retired", { role: "clerk" }],
    ["item.evidence", { id: "T-2" }],
    ["repo.changed", { paths: ["src/b.ts"] }],
    ["lesson.raised", null],
  ];
  for (const [type, payload] of quiet)
    assert.equal(hit(type, payload), false, `${type} ${JSON.stringify(payload)}`);
  assert.equal(hit("role.retired", { role: "worker" }, setup), true, "the role of the item");
  // the position itself is not after the position
  const last = appendEvent(grounded, "agreement.retired", "x", {}, at(4));
  assert.equal(relevantEvent(last, own, item, since + 1), undefined);
});
