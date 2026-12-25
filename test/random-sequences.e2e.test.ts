// Seeded random walks through Investigation and Experimentation: whatever order the calls come in,
// the state stays valid, no run is hidden, and there is always a way on (design spec section 33.11).
import { test } from "node:test";
import assert from "node:assert/strict";
import { deepFreeze } from "../src/common/deep-freeze.ts";
import { assertValid, workflowStateSchema } from "../src/schema/index.ts";
import {
  WorkflowError,
  addItem,
  clearBlocker,
  complete,
  dropItem,
  init,
  next,
  preview,
  raiseBlocker,
  releaseItem,
} from "../src/index.ts";
import { experimentation } from "../src/methodologies/experimentation/index.ts";
import { investigation } from "../src/methodologies/investigation/index.ts";
import type { Handoff, Methodology, Verdict, WorkflowState } from "../src/index.ts";

const T0 = "2026-12-25T00:00:00.000Z";
const SEEDS = 150;
const STEPS = 80;

/** mulberry32: the same seed walks the same way on every machine. */
function random(seed: number) {
  let a = seed;
  const roll = () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    below: (n: number) => Math.floor(roll() * n),
    of: <T>(list: readonly T[]): T => list[Math.floor(roll() * list.length)]!,
    chance: (p: number) => roll() < p,
  };
}
type Dice = ReturnType<typeof random>;
type Step = (s: WorkflowState) => WorkflowState;

/** One step on a frozen state. A refusal is a WorkflowError with a way out and leaves no trace. */
function attempt(s: WorkflowState, step: Step): WorkflowState | undefined {
  try {
    return deepFreeze(step(s));
  } catch (e) {
    if (!(e instanceof WorkflowError)) throw e;
    assert.ok(e.fix.length > 0);
    return undefined;
  }
}

const handoff = (item: string, role: string, verdict: Verdict, produced: Handoff["produced"]) => ({
  item,
  role,
  verdict,
  produced,
  notes: "n",
  do_not: [],
  open_questions: [],
});
const usage = (item: string, role: string) => ({
  item,
  role,
  model: "m",
  tokensIn: 6,
  tokensOut: 4,
  durationMs: 1,
  startedAt: T0,
  endedAt: T0,
});
const open = (s: WorkflowState) =>
  Object.values(s.items).filter((i) => i.status !== "done" && i.status !== "dropped");

/** The calls of the core that end, stop or drop an item, on a random open item. */
function coreStep(m: Methodology, dice: Dice, produced: (id: string) => Handoff["produced"]): Step {
  return (s) => {
    const item = dice.of(open(s));
    if (!item) return s;
    const { id } = item;
    const why = { item: id, by: "human", reason: "r" };
    const blocker = item.blockers.find((b) => !b.clearedAt);
    if (blocker && dice.chance(0.6))
      return clearBlocker(s, id, blocker.id, "human", T0, undefined, m);
    const kind = dice.below(10);
    if (kind === 0) return dropItem(s, m, why, T0).state;
    if (item.status !== "in_progress") return next(s, m, { now: T0 }).state;
    if (kind <= 2) return releaseItem(s, m, why, T0).state;
    if (kind === 3) return raiseBlocker(s, id, "b", "human", "human", T0);
    const verdicts = [
      "done",
      "done",
      "done",
      "needs-review",
      "partial",
      "rework",
      "blocked",
    ] as const;
    const work = handoff(id, item.role!, dice.of(verdicts), produced(id));
    return complete(s, m, work, usage(id, item.role!), T0).state;
  };
}

/** What holds after every step in both methodologies. */
function checkAlways(s: WorkflowState, m: Methodology, at: string) {
  const r = next(s, m, { now: T0 });
  const started = r.briefs.map((b) => b.item.id);
  assert.deepEqual(preview(s, m, { now: T0 }).ready, started, at);
  const loaded = next(JSON.parse(JSON.stringify(s)) as WorkflowState, m, { now: T0 });
  assert.deepEqual(
    loaded.briefs.map((b) => b.item.id),
    started,
    at,
  );
  for (const i of Object.values(s.items))
    if (i.status === "blocked")
      assert.ok(
        i.blockers.some((b) => !b.clearedAt),
        at,
      );
  // a turn for every run that ended, and for nothing else
  const ended = s.events.filter((e) => ["item.completed", "item.released"].includes(e.type));
  const it = s.iterations[0];
  if (it) assert.equal(it.spent.turns, ended.length, at);
  return started;
}

function walk(
  seed: number,
  m: Methodology,
  begin: (dice: Dice) => WorkflowState,
  stepOf: (s: WorkflowState, dice: Dice) => Step,
  check: (s: WorkflowState, started: string[], at: string) => void,
): WorkflowState {
  const dice = random(seed);
  let s = deepFreeze(begin(dice));
  for (let n = 0; n < STEPS; n++) {
    const after = attempt(s, stepOf(s, dice));
    if (!after || after === s) continue;
    s = after;
    const at = `seed ${seed}, step ${n}, after ${s.events.at(-1)!.type}`;
    check(s, checkAlways(s, m, at), at);
  }
  assertValid(workflowStateSchema, s, `seed ${seed}`);
  return s;
}

test("investigation: random calls never leave it open without a next step", () => {
  const m = investigation();
  const ids = ["a", "b"];
  const ended = new Map<string, number>();
  for (let seed = 1; seed <= SEEDS; seed++) {
    let outputs = 0;
    const produced = () => [{ kind: "experiment-output", ref: `out${++outputs}` }];
    const call =
      (name: string, input: object, by = "investigator"): Step =>
      (s) =>
        m.ceremonies[name]!(s, { by, now: T0, ...input }).state;
    const begin = (dice: Dice) => {
      const budget = { turns: 1 + dice.below(12) };
      const config = { question: "why", maxRounds: 1 + dice.below(6), budget };
      let s = init({ methodology: m, config, now: T0 }).state;
      s = addItem(s, { id: "note", title: "n" }, "investigator", T0);
      return call("intake", { item: "q" })(s);
    };
    const ceremony = (s: WorkflowState, dice: Dice): Step => {
      const x = s.investigation!;
      const round = x.rounds.at(-1);
      const prior = x.rounds.find((r) => r.result?.valid);
      switch (x.phase) {
        case "hypotheses":
          return call("hypotheses", {
            hypotheses: ids.map((id) => ({ id, claim: id, falsifiedBy: `not ${id}` })),
          });
        case "preregister":
          return call("preregister", {
            experiment: {
              id: `e${x.rounds.length + 1}`,
              procedureRef: "p",
              predictions: ids.map((id) => ({ hypothesis: id, prediction: id })),
              ...(prior && dice.chance(0.7) ? { replayOf: prior.experiment.id } : {}),
            },
          });
        case "observe":
          return call("observe", {
            experiment: round!.experiment.id,
            result: {
              id: `r${x.rounds.length}`,
              valid: true,
              summary: "s",
              provenanceRefs: [`out${outputs}`],
            },
          });
        case "update-belief":
          return call("update-belief", {
            result: round!.result!.id,
            assessments: ids.map((id) => ({
              hypothesis: id,
              assessment: id === "a" ? "supported" : "refuted",
              reason: "x",
            })),
            next: x.rounds.length > 1 ? dice.of(["round", "conclusion"]) : "round",
          });
        case "conclusion":
          return call("conclude", {
            outcome: dice.of(["resolved", "inconclusive"]),
            summary: "s",
            evidenceRefs: round!.result!.provenanceRefs,
            supportedHypothesis: "a",
          });
        case "review":
          return call(
            "review-conclusion",
            {
              approve: dice.chance(0.8),
              reason: "x",
              next: dice.of(["round", "conclusion"]),
              replayRefs: x.rounds.filter((r) => r.experiment.replayOf).map((r) => r.result!.id),
            },
            "conclusion-reviewer",
          );
        default:
          return call("stop", { reason: "again" });
      }
    };
    const end = walk(
      seed,
      m,
      begin,
      (s, dice) => (dice.chance(0.4) ? ceremony(s, dice) : coreStep(m, dice, produced)),
      (s, started, at) => {
        const x = s.investigation!;
        const mine = [x.item, ...x.rounds.map((r) => r.item)].map((id) => s.items[id]!);
        const isOpen = mine.filter((i) => i.status !== "done" && i.status !== "dropped");
        if (x.phase === "closed") {
          assert.deepEqual([isOpen, started], [[], []], at);
          assert.ok(s.iterations[0]!.endedAt, at);
          return;
        }
        assert.ok(
          isOpen.some((i) => i.id === x.item),
          `${at}: the question is gone`,
        );
        if (x.phase !== "observe") return;
        const run = mine.at(-1)!;
        assert.notEqual(run.status, "dropped", at);
        if (run.status === "todo") assert.deepEqual(started, [run.id], at);
      },
    );
    const x = end.investigation!;
    const how = x.phase === "closed" ? x.outcome! : "open";
    ended.set(how, (ended.get(how) ?? 0) + 1);
  }
  // the walks reach the ends that matter, so the checks above have seen them
  assert.ok(
    (ended.get("stopped") ?? 0) >= 5 && (ended.get("resolved") ?? 0) >= 2,
    String([...ended]),
  );
});

test("experimentation: random calls never lose a candidate's item or a run", () => {
  const m = experimentation();
  const sha = (n: number) => String(n).repeat(40);
  const ended = new Map<string, number>();
  for (let seed = 1; seed <= SEEDS; seed++) {
    const nothing = { tokens: 0, turns: 0, wallclockMs: 0 };
    const call =
      (name: string, input: object, by = "coordinator"): Step =>
      (s) =>
        m.ceremonies[name]!(s, { by, now: T0, spent: nothing, log: "l", ...input }).state;
    const begin = (dice: Dice) => {
      const config = {
        objective: "latency",
        direction: "minimize",
        tieBreak: "candidate-id",
        concurrencyCap: 1 + dice.below(2),
        maxCandidates: 2,
        candidateBudget: { turns: 5 },
        totalBudget: { turns: 2 + dice.below(8) },
      };
      let s = init({ methodology: m, config, now: T0 }).state;
      for (const id of ["a", "b", "note"])
        s = addItem(s, { id, title: id, acceptance: ["ok"] }, "coordinator", T0);
      const candidates = ["a", "b"].map((id) => ({ id, item: id, author: "builder" }));
      return call("freeze", { baseSha: sha(1), harness: "h", candidates })(s);
    };
    const ceremony = (s: WorkflowState, dice: Dice): Step => {
      const e = s.experimentation!;
      const c = e.candidates[dice.of(["a", "b"])]!;
      const own = { candidate: c.id, workspace: `w-${c.id}`, baseSha: sha(1), harness: "h" };
      const commit = sha(c.id === "a" ? 2 : 3);
      if (dice.chance(0.05)) return call("stop", { reason: "enough" });
      if (dice.chance(0.05)) return call("terminate", { ...own, status: "failed", reason: "x" });
      if (e.status === "selected")
        return call(
          "integrate",
          {
            selectedSha: e.candidates[e.selected!]!.sha,
            targetSha: sha(4),
            integrationSha: sha(5),
          },
          "integrator",
        );
      if (e.status === "integrating")
        return call(
          "validate-integration",
          { sha: sha(5), targetSha: sha(4), harness: "h", passed: dice.chance(0.8), evidence: "x" },
          "validator",
        );
      switch (c.status) {
        case "pending":
          return call("provision", { ...own, isolated: true });
        case "ready":
          if (s.items[c.item]!.status !== "in_progress") return call("start", own, "builder");
        // falls through: the planner started it
        case "running":
          return call("submit", { ...own, sha: commit, score: 1, command: "c" }, "builder");
        case "submitted":
          return call(
            "validate",
            { ...own, sha: commit, passed: dice.chance(0.8), reproducible: true, evidence: "x" },
            "validator",
          );
        default:
          return call("compare", {});
      }
    };
    const produced = (id: string) => [{ kind: "candidate-sha", ref: sha(id === "a" ? 2 : 3) }];
    const end = walk(
      seed,
      m,
      begin,
      (s, dice) => (dice.chance(0.6) ? ceremony(s, dice) : coreStep(m, dice, produced)),
      (s, started, at) => {
        const e = s.experimentation!;
        const over = ["stopped", "integrated"].includes(e.status);
        if (over) assert.deepEqual(started, [], at);
        for (const c of Object.values(e.candidates)) {
          const { status } = s.items[c.item]!;
          const gone = ["failed", "timed-out", "cancelled"].includes(c.status);
          assert.equal(status === "dropped", gone, `${at}: ${c.id} is ${c.status}, ${status}`);
          if (over) assert.ok(gone || status === "done", at);
        }
      },
    );
    const how = end.experimentation!.status;
    ended.set(how, (ended.get(how) ?? 0) + 1);
  }
  assert.ok(
    (ended.get("stopped") ?? 0) >= 5 && (ended.get("integrated") ?? 0) >= 2,
    String([...ended]),
  );
});
