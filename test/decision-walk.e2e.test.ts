// Seeded walks with gates, plain decisions, blockers and rejections through each methodology, and on
// from a state that release 1.4.2 left behind (design spec 33.15): nothing waits for a decision that
// nobody was asked for, no stage is skipped by an old answer, and what is finished stays as it is.
// EXWF_SEED=<n> runs one seed, EXWF_SEED=<from>-<to> a range.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { deepFreeze } from "../src/common/deep-freeze.ts";
import {
  WorkflowError,
  addItem,
  clearBlocker,
  complete,
  decide,
  init,
  moveItem,
  next,
  raiseBlocker,
  raisePending,
} from "../src/index.ts";
import type { Methodology, Verdict, WorkItem, WorkflowState } from "../src/index.ts";
import { drive } from "../src/methodologies/drive/index.ts";
import { experimentation } from "../src/methodologies/experimentation/index.ts";
import { investigation } from "../src/methodologies/investigation/index.ts";
import { kanban } from "../src/methodologies/kanban/index.ts";
import { scrum } from "../src/methodologies/scrum/index.ts";
import { waterfall } from "../src/methodologies/waterfall/index.ts";
import { assertValid, workflowStateSchema } from "../src/schema/index.ts";

const T0 = "2026-12-25T00:00:00.000Z";
const SEEDS = 60;
const STEPS = 70;
const IDS = ["A", "B", "C"];
type State = WorkflowState<string>;
type AnyMethodology = Methodology<unknown, string>;

/** mulberry32: the same seed walks the same way on every machine. */
function randomOf(seed: number) {
  let a = seed;
  const roll = () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return { of: <T>(list: readonly T[]): T => list[Math.floor(roll() * list.length)]! };
}

const open = (i: WorkItem) => i.status !== "done" && i.status !== "dropped";
const waiting = (i: WorkItem) => i.status === "awaiting_human" || i.status === "blocked";

/** A project of the methodology with work that can start. */
function begin(
  m: AnyMethodology,
  config: object,
  by: string,
  item: object,
  calls: Array<[string, object, string?]>,
): State {
  let s = init({ methodology: m, config, now: T0 }).state;
  if (m.name !== "drive")
    for (const id of IDS)
      s = addItem(s, { id, title: id, weight: 1, acceptance: ["ok"], ...item }, by, T0);
  for (const [name, input, who = by] of calls)
    s = m.ceremonies[name]!(s, { by: who, now: T0, ...input }).state;
  return s;
}

const sha = "1".repeat(40);
const hypotheses = ["a", "b"].map((id) => ({ id, claim: id, falsifiedBy: `not ${id}` }));
const predictions = ["a", "b"].map((id) => ({ hypothesis: id, prediction: id }));
const old = JSON.parse(
  await readFile(new URL("fixtures/two-gates/scrum.json", import.meta.url), "utf8"),
) as State;
const STARTS: Record<string, [unknown, (m: AnyMethodology) => State]> = {
  scrum: [
    scrum(),
    (m) =>
      begin(
        m,
        { sprintBudget: { turns: 900 }, productGoal: "g", definitionOfDone: [] },
        "human",
        {},
        [["plan", { goal: "g", items: IDS }, "scrum-master"]],
      ),
  ],
  "scrum, left by 1.4.2": [scrum(), () => old],
  kanban: [
    kanban(),
    (m) => begin(m, {}, "service-request-manager", {}, [["replenishment", { items: IDS }]]),
  ],
  waterfall: [
    waterfall(),
    (m) =>
      begin(
        m,
        { phases: [{ id: "requirements" }, { id: "verification" }] },
        "project-manager",
        { phase: "requirements" },
        [["kickoff", { phase: "requirements" }]],
      ),
  ],
  investigation: [
    investigation(),
    (m) =>
      begin(m, { question: "why", maxRounds: 2, budget: { turns: 900 } }, "investigator", {}, [
        ["intake", { item: "q" }],
        ["hypotheses", { hypotheses }],
        ["preregister", { experiment: { id: "e1", procedureRef: "p", predictions } }],
      ]),
  ],
  experimentation: [
    experimentation(),
    (m) =>
      begin(
        m,
        {
          objective: "latency",
          direction: "minimize",
          tieBreak: "candidate-id",
          concurrencyCap: 2,
          maxCandidates: 2,
          candidateBudget: { turns: 900 },
          totalBudget: { turns: 900 },
        },
        "coordinator",
        {},
        [
          [
            "freeze",
            {
              baseSha: sha,
              harness: "h",
              candidates: ["A", "B"].map((id) => ({ id, item: id, author: "builder" })),
            },
          ],
          ["provision", { candidate: "A", workspace: "w", baseSha: sha, isolated: true }],
          ["start", { candidate: "A" }, "builder"],
        ],
      ),
  ],
  drive: [
    drive(),
    (m) =>
      begin(m, {}, "planner", {}, [
        [
          "open",
          { job: { id: "j", goal: "g" }, units: IDS.map((id) => ({ item: { id, title: id } })) },
        ],
      ]),
  ],
};

class Walk {
  s: State;
  readonly m: AnyMethodology;
  readonly dice: ReturnType<typeof randomOf>;
  readonly seen: Set<string>;
  /** The open gate decisions whose item has waited ever since, as a host would remember them. */
  readonly current = new Set<string>();
  constructor(m: AnyMethodology, s: State, seed: number, seen: Set<string>) {
    this.m = m;
    this.s = deepFreeze(structuredClone(s));
    this.dice = randomOf(seed);
    this.seen = seen;
  }

  /** Takes a step on a frozen state and checks what follows; a refusal leaves no trace. */
  step(what: string, change: (s: State) => State, mayAdvance?: string): boolean {
    const before = this.s;
    try {
      this.s = deepFreeze(change(before));
    } catch (e) {
      if (!(e instanceof WorkflowError)) throw e;
      return false;
    }
    const at = `${what}, after ${this.s.events.at(-1)!.type}`;
    const rank = (i: WorkItem) => this.s.stages.findIndex((x) => x.id === i.stage);
    for (const i of Object.values(this.s.items)) {
      const was = before.items[i.id];
      const asked = this.s.pending.filter((p) => p.item === i.id);
      if (i.status === "awaiting_human") assert.ok(asked.length, `${at}: ${i.id} waits for nobody`);
      if (i.status === "blocked")
        assert.ok(
          i.blockers.some((b) => !b.clearedAt),
          `${at}: ${i.id} is blocked by nothing`,
        );
      if (was && !open(was)) assert.deepEqual(i, was, `${at}: finished ${i.id} changed`);
      if (was && open(was) && mayAdvance !== "*") {
        const steps = rank(i) - rank(was);
        // back where its last run was started from is no step forward, wherever that run was
        const back = i.transitions.filter((x) => x.to.status === "in_progress").at(-1)?.from.stage;
        assert.ok(
          steps <= (mayAdvance === i.id ? 1 : 0) || i.stage === back,
          `${at}: ${i.id} skipped ${was.stage}`,
        );
        if (i.status === "done") assert.equal(mayAdvance, i.id, `${at}: ${i.id} is done`);
        if (i.blockers.some((b) => !b.clearedAt))
          assert.ok(steps <= 0 || i.stage === back, `${at}: ${i.id} went on with an open blocker`);
      }
      if (!waiting(i)) for (const p of asked) this.current.delete(p.id);
    }
    this.seen.add(what);
    return true;
  }

  decide() {
    const { id, item, kind } = this.dice.of(this.s.pending);
    const decision = this.dice.of(["approve", "approve", "reject"] as const);
    const isCurrent = this.current.has(id);
    const others = this.s.pending.some(
      (p) => p.id !== id && p.item === item && p.kind === "gate" && this.current.has(p.id),
    );
    const moves = kind === "gate" && decision === "approve" && isCurrent && !others;
    const was = this.s.items[item!]!;
    const what = kind === "gate" && !isCurrent ? `late ${decision}` : `${decision} ${kind}`;
    // an approval waits for the open blockers: the person clears them first, as the refusal says
    if (kind === "gate" && decision === "approve" && isCurrent)
      for (const b of was.blockers.filter((x) => !x.clearedAt)) {
        assert.ok(
          !this.step(what, (s) => decide(s, id, decision, "human", "n", T0, this.m)),
          `${what}: ${item} went on with an open blocker`,
        );
        this.step("unblock", (s) => clearBlocker(s, item!, b.id, "human", T0, undefined, this.m));
      }
    if (
      !this.step(
        what,
        (s) => decide(s, id, decision, "human", "n", T0, this.m),
        moves ? item : undefined,
      )
    )
      return;
    const { stage, status } = this.s.items[item!]!;
    if (
      decision === "reject" &&
      kind === "gate" &&
      isCurrent &&
      was.blockers.some((b) => !b.clearedAt)
    )
      assert.equal(status, "blocked", `${what}: ${item} may start with an open blocker`);
    if (moves) assert.notEqual(stage, was.stage, `${what}: ${item} did not move`);
    // an answer that comes too late moves nothing that goes on
    if (kind === "gate" && !isCurrent && was.status !== "awaiting_human")
      assert.deepEqual([stage, status], [was.stage, was.status], what);
  }

  random() {
    const { dice, s } = this;
    const item = dice.of(Object.values(s.items).filter(open));
    const kinds = ["next", "next", "complete", "complete", "complete", "ask", "ask", "block"];
    const kind = dice.of([
      ...kinds,
      "unblock",
      "unblock",
      "unblock",
      "decide",
      "decide",
      "decide",
      "resume",
    ]);
    if (kind === "decide" && s.pending.length) return this.decide();
    if (kind === "next" || !item)
      return this.step("next", (x) => next(x, this.m, { now: T0 }).state, "*");
    const { id, role, status } = item;
    if (kind === "ask") {
      const about = dice.of(["gate", "gate", "decision"] as const);
      const done = this.step(`ask ${about}`, (x) =>
        raisePending(x, { kind: about, item: id, question: "?" }, T0),
      );
      if (done && about === "gate") this.current.add(this.s.pending.at(-1)!.id);
    }
    if (kind === "block") this.step("block", (x) => raiseBlocker(x, id, "b", "human", "human", T0));
    const blocker = item.blockers.find((b) => !b.clearedAt);
    if (kind === "unblock" && blocker)
      this.step("unblock", (x) => clearBlocker(x, id, blocker.id, "human", T0, undefined, this.m));
    // a host that does not wait for the answer, as the ceremony uncommit does
    const queue = s.stages.find((x) => x.id === item.stage)!.review ? "review" : "todo";
    if (kind === "resume" && status === "awaiting_human")
      this.step("resume", (x) => moveItem(x, id, { status: queue }, "human", T0));
    if (kind === "complete" && status === "in_progress") {
      const verdicts = ["done", "done", "done", "needs-review", "partial", "rework", "blocked"];
      const verdict = dice.of(verdicts) as Verdict;
      const kindsOf = ["test-output", "srs", "candidate-sha", "experiment-output"];
      const produced = kindsOf.map((k) => ({ kind: k, ref: sha }));
      const handoff = { item: id, role: role!, verdict, produced, notes: "n" };
      const usage = { model: "m", tokensIn: 1, tokensOut: 1, durationMs: 1 };
      this.step(
        "complete",
        (x) =>
          complete(
            x,
            this.m,
            { ...handoff, do_not: [], open_questions: [] },
            { item: id, role: role!, ...usage, startedAt: T0, endedAt: T0 },
            T0,
          ).state,
        "*",
      );
      // a gate of the stage may have asked
      for (const p of this.s.pending)
        if (!s.pending.includes(p) && p.kind === "gate") this.current.add(p.id);
    }
  }
}

const only = process.env["EXWF_SEED"];
const [first, last = first] = only === undefined ? [1, SEEDS] : only.split("-").map(Number);
for (const [name, [methodology, start]] of Object.entries(STARTS))
  test(`${name}: random decisions leave nothing waiting for nobody and skip no stage`, (t) => {
    const m = methodology as AnyMethodology;
    const seen = new Set<string>();
    const from = start(m);
    let finished = 0;
    for (let seed = first!; seed <= last!; seed++) {
      const walk = new Walk(m, from, seed, seen);
      try {
        for (let n = 0; n < STEPS; n++) walk.random();
        if (m.name !== "drive") assertValid(workflowStateSchema, walk.s, name);
      } catch (e) {
        const { message } = e as Error;
        throw new Error(`${name}, seed ${seed} (run it alone with EXWF_SEED=${seed}): ${message}`, {
          cause: e,
        });
      }
      finished += Object.values(walk.s.items).filter((i) => i.status === "done").length;
    }
    t.diagnostic(`seeds ${first} to ${last}: ${finished} items done; ${[...seen].join(", ")}`);
    if (only !== undefined) return;
    assert.ok(finished >= SEEDS / 6, `only ${finished} items were finished`);
    for (const what of ["approve", "reject", "late approve", "late reject"])
      assert.ok(
        [...seen].some((x) => x.startsWith(what)),
        `no walk had: ${what}`,
      );
  });
