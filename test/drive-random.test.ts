// Random legal calls on a job with all five modules on, then a finisher that takes only legal steps:
// the job must keep its books at every step, and there must always be a way to close it. Every fifth
// seed is cancelled instead, after what still ran has ended. The calls are the ceremonies and the
// core functions a host may use past them.
// EXWF_SEED=<n> runs one seed, EXWF_SEED=<from>-<to> a range.
import { test } from "node:test";
import assert from "node:assert/strict";
import { posix } from "node:path";
import {
  clearBlocker,
  complete,
  decide,
  editItem,
  init,
  next,
  preview,
  raiseBlocker,
  raisePending,
  registerRole,
  releaseItem,
  synthesizeBrief,
  WorkflowError,
} from "../src/index.ts";
import type { DependentsChoice, Handoff, NewItem, Verdict } from "../src/index.ts";
import { T0 } from "../src/methodologies/drive/fixtures.ts";
import { drive } from "../src/methodologies/drive/index.ts";
import type { DriveState, DriveUnit, DriveWorkflow } from "../src/methodologies/drive/index.ts";
import type { DriveAccounting } from "../src/methodologies/drive/usage-runs.ts";

const SEEDS = 35;
const STEPS = 60;

/** mulberry32: a small generator, so that a seed names a run. */
function randomOf(seed: number) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const clock = (n: number) => new Date(Date.parse(T0) + n * 1000).toISOString();
const extOf = (s: DriveWorkflow) => s.ext!["drive"] as DriveState;
const isOpen = (i: { status: string }) => i.status !== "done" && i.status !== "dropped";
const CHOICES: readonly DependentsChoice[] = ["release", "drop", "keep"];

interface Report {
  workspace: { remove: { item: string; path: string }[] };
  claims: { clashes: unknown[]; slots: Record<string, { used: number }> };
  checks: { unanswered: string[] };
}

class Host {
  s: DriveWorkflow;
  time = 0;
  /** Number of the last event of a job that was cancelled. */
  cancelledAt = Infinity;
  spentAtCancel = 0;
  made = 0;
  refused = 0;
  answered = 0;
  /** Decisions taken while two gate decisions about the item were open. */
  doubled = 0;
  readonly random: () => number;
  constructor(seed: number) {
    this.random = randomOf(seed);
    const config = {
      concurrency: 4,
      claims: { heavySlots: 1, minFreeMemoryBytes: 5, maxWaitMs: 20_000 },
      workspace: { minFreeDiskBytes: 5 },
      checks: { feedback: true },
      review: { everyMerges: 2, everyMs: 30_000 },
    };
    this.s = init({ methodology: drive(), config, now: T0 }).state;
    this.call(
      "open",
      {
        job: {
          id: "job1",
          goal: "g",
          workspace_root: "/w/job",
          repo: this.pick(["/w/job//repo", "/w/job/x/../repo", "file:///w/job/./repo", "/w/repo"]),
          checks: { unit: { command: "u" }, probe: { command: "p", checker: true } },
          close_checks: ["probe"],
        },
        budget: { tokens: 1e9 },
        units: Array.from({ length: 5 }, () => this.unit()),
      },
      true,
    );
  }
  int = (n: number) => Math.floor(this.random() * n);
  pick = <T>(from: readonly T[]): T => from[this.int(from.length)]!;
  some = <T>(from: readonly T[], share = 0.4) => from.filter(() => this.random() < share);
  m = () =>
    drive({
      now: clock(this.time),
      tree: `t${this.made}`,
      freeDiskBytes: 9,
      freeMemoryBytes: 9,
      idleCpuPercent: 90,
    });
  items = (...status: string[]) =>
    Object.values(this.s.items).filter((i) => status.includes(i.status));
  report = () => this.m().report!(this.s) as unknown as Report;

  /** Takes a step, and checks the books after it. A refusal must be one by name. */
  step(change: (s: DriveWorkflow) => DriveWorkflow, must = false): boolean {
    this.time++;
    const before = JSON.stringify(this.s);
    try {
      this.s = change(this.s);
    } catch (e) {
      if (!(e instanceof WorkflowError) || must) throw e;
      assert.equal(JSON.stringify(this.s), before, "a refused call changed the state");
      this.refused++;
      return false;
    }
    this.assertBooks();
    return true;
  }
  call(name: string, input: Record<string, unknown> = {}, must = false) {
    return this.step(
      (s) =>
        this.m().ceremonies[name]!(s, { by: "planner", now: clock(this.time), ...input }).state,
      must,
    );
  }
  unit(): { item: NewItem; unit: DriveUnit } {
    const id = `U${++this.made}`;
    const known = this.s ? Object.values(this.s.items) : [];
    const live = known.filter((i) => i.status !== "dropped").map((i) => i.id);
    const question = known.length > 0 && this.random() < 0.15;
    const reviews = !question && this.random() < 0.2 ? this.some(live, 0.3) : [];
    return {
      item: {
        id,
        title: id,
        dependsOn: this.some(live, 0.15),
        ...(this.random() < 0.15 && { role: "reviewer" }),
        ...(question && { type: "question" as const, role: "planner" }),
      },
      unit: {
        ...(this.random() < 0.5 && { touches: [this.pick(["src/a", "src/a/b.ts", "src/c"])] }),
        ...(this.random() < 0.4 && { slot: this.pick(["heavy", "light", "alone"] as const) }),
        ...(this.random() < 0.4 && {
          workspace: [
            {
              // the repository of most jobs, which no unit may declare
              path: known.length > 0 && this.random() < 0.2 ? "/w/job/repo" : `/w/job/${id}`,
              kind: "temp" as const,
            },
          ],
        }),
        ...(this.random() < 0.3 && { checks: ["unit"] }),
        ...(this.random() < 0.3 && { estimate: { tokens: 500 } }),
        ...(reviews.length && { reviews }),
      },
    };
  }
  next = () =>
    this.step((s) => next(s, this.m(), { now: clock(this.time), max: 1 + this.int(3) }).state);

  complete(id: string, verdict: Verdict, agent_id: string, must = false) {
    const { role = "" } = this.s.items[id]!;
    const members = extOf(this.s).units[id]?.reviews ?? [];
    const finding = verdict === "done" && this.random() < 0.3 && !must;
    const handoff: Handoff = {
      item: id,
      role,
      produced: [],
      notes: "n",
      do_not: [],
      open_questions: verdict === "escalate" ? ["which?"] : [],
      verdict,
      ...(finding && {
        follow_ups: [
          {
            id: `F${++this.made}`,
            title: "f",
            ...(members.length && { affects: [this.pick(members)] }),
          },
        ],
      }),
    };
    const unknown = this.random() < 0.15;
    const line: DriveAccounting = {
      item: id,
      role,
      model: "m",
      tokensIn: unknown ? 0 : 1 + this.int(1000),
      tokensOut: 0,
      durationMs: 5,
      startedAt: T0,
      endedAt: T0,
      ...(unknown && { estimate: true }),
      run: { agent_id, scope: this.pick(["segment", "cumulative"] as const) },
    };
    return this.step((s) => complete(s, this.m(), handoff, line, clock(this.time)).state, must);
  }

  assertBooks() {
    const { s } = this;
    if (!s.iterations[0]) return;
    const { runs = [], units } = extOf(s);
    const sum = (list: number[]) => list.reduce((a, b) => a + b, 0);
    const reserved = runs.filter((r) => r.line === undefined && r.coveredBy === undefined);
    assert.equal(
      s.iterations[0].spent.tokens,
      sum(s.accounting.map((a) => a.tokensIn + a.tokensOut)) +
        sum(reserved.map((r) => r.reserved ?? 0)),
      "the job is charged its lines and its reservations",
    );
    const ended = s.events.filter(
      (e) =>
        (e.type === "item.completed" || e.type === "item.released") && e.seq <= this.cancelledAt,
    );
    assert.equal(s.iterations[0].spent.turns, ended.length, "one turn for each run");
    // only a reservation that a later reading covers is given back
    if (!runs.some((r) => r.coveredBy !== undefined))
      assert.ok(s.iterations[0].spent.tokens >= this.spentAtCancel, "a cancel keeps the spend");
    const report = this.report();
    assert.deepEqual(report.claims.clashes, []);
    assert.ok(report.claims.slots["heavy"]!.used <= 1);
    assert.ok(this.items("in_progress").length <= 4);
    const repo = posix.normalize(extOf(s).job.repo!.replace("file://", ""));
    for (const { item, path } of report.workspace.remove) {
      assert.notEqual(s.items[item]!.status, "in_progress", "a running unit keeps its paths");
      assert.ok(!`${repo}/`.startsWith(`${path}/`), `the plan offers the repository ${repo}`);
    }
    for (const [id, { reviews = [] }] of Object.entries(units)) {
      if (!reviews.length || s.items[id]!.status !== "done") continue;
      const last = (item: string) => runs.filter((r) => r.item === item);
      const agent = last(id).at(-1)?.agent_id;
      const role = s.items[id]!.role;
      for (const unit of reviews) {
        assert.ok(!isOpen(s.items[unit]!), `${id} is done before ${unit}`);
        assert.ok(
          !last(unit).some((r) => agent && r.agent_id === agent),
          `${agent} reviewed itself`,
        );
        const by = s.items[unit]!.transitions.filter((t) => t.to.status === "in_progress");
        assert.ok(!by.some((t) => t.by === role), `${role} reviewed itself`);
      }
    }
    const loaded = JSON.parse(JSON.stringify(s)) as DriveWorkflow;
    assert.deepEqual(this.m().report!(loaded), this.m().report!(s));
    assert.deepEqual(preview(loaded, this.m()), preview(s, this.m()));
  }

  /** Drops an item; what waits for it gets one choice, one each, or none. */
  drop(item: string) {
    const waiting = this.items("todo", "blocked", "awaiting_human").filter((i) =>
      i.dependsOn.includes(item),
    );
    const each = Object.fromEntries(waiting.map((i) => [i.id, this.pick(CHOICES)]));
    const dependents = this.pick([undefined, each, each, ...CHOICES]);
    this.call("drop", { item, reason: "r", ...(dependents !== undefined && { dependents }) });
  }
  /** A person answers: nothing is charged, and whoever waits for the question reads the text. */
  resolve(item: string, must = false) {
    const { accounting } = this.s;
    const text = `answer ${this.time}`;
    if (!this.call("resolve", { item, text, by: "Ada" }, must)) return;
    this.answered++;
    assert.equal(this.s.accounting.length, accounting.length, "an answer is no run");
    for (const i of Object.values(this.s.items))
      if (isOpen(i) && i.dependsOn.includes(item)) {
        const { upstream } = synthesizeBrief(this.s, this.m(), { ...i, role: "implementer" });
        assert.equal(upstream.find((u) => u.item === item)?.notes, text);
      }
  }
  unblock(must = false) {
    for (const i of Object.values(this.s.items).filter(isOpen))
      for (const b of i.blockers.filter((x) => !x.clearedAt))
        this.step(
          (s) => clearBlocker(s, i.id, b.id, "human", clock(this.time), undefined, this.m()),
          must,
        );
  }
  decide() {
    for (const { id, item } of this.s.pending) {
      // a rejection closes the other gate decisions about the item
      if (!this.s.pending.some((p) => p.id === id)) continue;
      const say = (decision: "approve" | "reject", sure: boolean) =>
        this.step((s) => decide(s, id, decision, "human", "n", clock(this.time), this.m()), sure);
      if (this.s.pending.filter((p) => p.item === item && p.kind === "gate").length > 1)
        this.doubled++;
      const review = item !== undefined && extOf(this.s).units[item]?.reviews?.length;
      // the approval of a review may be refused: units not finished, or a reviewer who did them;
      // that of a gate waits for the open blockers of the item
      const held =
        item !== undefined && this.s.items[item]!.blockers.some((b) => b.clearedAt === undefined);
      if (this.random() < 0.3 || !say("approve", !review && !held)) say("reject", true);
    }
  }
  release = (item: string) =>
    this.step(
      (s) =>
        releaseItem(s, this.m(), { item, by: "human", reason: "died" }, clock(this.time)).state,
      true,
    );

  cleanUp() {
    const removed = this.report().workspace.remove.map(({ item, path }) =>
      this.random() < 0.8
        ? { item, path, outcome: "removed", bytes: 1 }
        : { item, path, outcome: "kept", reason: "r" },
    );
    if (removed.length) this.call("cleanup", { results: removed }, true);
  }
  passChecks() {
    const tree = `t${this.made}`;
    this.call("check", { check: "unit", tree, passed: true }, true);
    const mutants = { made: 1, caught: 1 };
    this.call("check", { check: "probe", tree, passed: true, mutants }, true);
  }

  /** One call a host may make; it may be refused. */
  randomStep() {
    const running = this.items("in_progress");
    const open = Object.values(this.s.items).filter(isOpen);
    const questions = open.filter((i) => i.type === "question");
    const ids = Object.keys(this.s.items);
    const agent = () => `agent${this.int(5)}`;
    const actions: Array<() => unknown> = [
      this.next,
      this.next,
      this.next,
      () => this.call("add", { units: [this.unit()] }),
      () => this.drop(this.pick(ids)),
      () => this.call("review"),
      () => this.cleanUp(),
      () =>
        this.call("check", { check: "unit", tree: `t${this.made}`, passed: this.random() < 0.7 }),
      () => this.call("update", { units: { [this.pick(ids)]: { reviews: this.some(ids, 0.2) } } }),
      () => this.call("update", { job: { repo: `/w/job//x/../${this.pick(ids)}/r` } }),
      () => this.resolve(this.pick(ids)),
      () => this.unblock(true),
      () => this.decide(),
    ];
    const answer = () => this.resolve(this.pick(questions).id);
    if (questions.length) actions.push(answer, answer, answer);
    if (open.length) {
      const { id } = this.pick(open);
      actions.push(() =>
        this.step((s) => raiseBlocker(s, id, "x", "human", "human", clock(this.time)), true),
      );
      const ask = (item: string) => () =>
        this.step((s) =>
          raisePending(
            s,
            { kind: this.pick(["gate", "gate", "decision"] as const), item, question: "?" },
            clock(this.time),
          ),
        );
      const about = (item: string) => this.s.pending.filter((p) => p.item === item).length;
      if (about(id) === 0) actions.push(ask(id));
      // a second decision about an item that waits for one
      const waits = open.filter((i) => about(i.id) === 1);
      if (waits.length) {
        const again = ask(this.pick(waits).id);
        actions.push(again, again, again);
      }
    }
    if (running.length) {
      const { id } = this.pick(running);
      const verdicts = [
        "done",
        "done",
        "done",
        "partial",
        "rework",
        "blocked",
        "escalate",
      ] as const;
      const end = () => this.complete(id, this.pick(verdicts), agent());
      actions.push(end, end, end, end);
      actions.push(() => this.call("assign", { item: id, agent_id: agent() }));
      actions.push(() => this.call("release", { item: id, reason: "died" }));
      actions.push(() => this.release(id));
    }
    this.pick(actions)();
  }

  /** Legal steps only, each of which must be accepted. */
  finish(): void {
    for (let round = 0; Object.values(this.s.items).some(isOpen); round++) {
      assert.ok(round < 200, `no way to end: ${JSON.stringify(preview(this.s, this.m()))}`);
      const before = this.items("done", "dropped").length;
      this.decide();
      this.unblock(true);
      for (const { id, type } of this.items("todo"))
        if (type === "question" && this.random() < 0.5) this.resolve(id, true);
      this.passChecks();
      this.cleanUp();
      this.step((s) => next(s, this.m(), { now: clock(this.time) }).state, true);
      for (const { id } of this.items("in_progress")) {
        const { reviews = [] } = extOf(this.s).units[id] ?? {};
        const { role } = this.s.items[id]!;
        const own = reviews.filter((u) => this.s.items[u]!.transitions.some((t) => t.by === role));
        const early = reviews.some((u) => isOpen(this.s.items[u]!));
        const able = !reviews.length || this.s.roles[role!]!.capabilities.includes("review");
        // what it reviews changed while it ran: it goes back and is started again
        if (early || own.length || !able)
          this.call("release", { item: id, reason: "not mine" }, true);
        else this.complete(id, "done", `fresh${this.time}`, true);
      }
      if (this.items("done", "dropped").length === before) this.unlock();
    }
    if ((this.m().report!(this.s)["review"] as { unreviewed: string[] }).unreviewed.length) {
      this.call("review", {}, true);
      return this.finish();
    }
  }
  /** What the fixes of the refusals offer when nothing can start. */
  unlock() {
    const { units } = extOf(this.s);
    for (const i of this.items("todo")) {
      const { reviews = [] } = units[i.id] ?? {};
      // it was kept when a unit it waits for was dropped
      const left = i.dependsOn.filter(
        (d) => this.s.items[d]!.status !== "dropped" || reviews.includes(d),
      );
      if (left.length < i.dependsOn.length)
        this.step((s) => editItem(s, i.id, { dependsOn: left }, "human", clock(this.time)), true);
      if (!reviews.length) continue;
      if (reviews.every((u) => this.s.items[u]!.status === "dropped")) {
        for (const d of this.items("todo", "blocked").filter((x) => x.dependsOn.includes(i.id)))
          this.step(
            (s) =>
              editItem(
                s,
                d.id,
                { dependsOn: d.dependsOn.filter((x) => x !== i.id) },
                "human",
                clock(this.time),
              ),
            true,
          );
        // the review goes with the next change
        this.call("agree", { text: `a${this.time}` }, true);
        this.call("agree", { retire: `a${this.time - 1}` }, true);
        return;
      }
      // a new one each time: the last may have done a review that this one covers
      const role = `reviewer-${this.time}`;
      const like = this.s.roles["reviewer"]!;
      this.step((s) => registerRole(s, { ...like, id: role }, "human", clock(this.time)), true);
      if (i.role !== undefined)
        this.step((s) => editItem(s, i.id, { role }, "human", clock(this.time)), true);
    }
  }
  /** Cancels the job; the runs that were still going end afterwards, each in its own way. */
  cancel() {
    const cancel = (must: boolean) => this.call("close", { cancel: true, reason: "r" }, must);
    if (this.items("in_progress").length)
      assert.ok(!cancel(false), "cancelled over a running unit");
    for (const { id } of this.items("in_progress"))
      if (this.random() < 0.3) this.release(id);
      else
        this.complete(
          id,
          this.pick(["done", "partial", "blocked"] as const),
          `agent${this.int(5)}`,
        );
    // a completion that was refused leaves its unit running
    for (const { id } of this.items("in_progress")) this.release(id);
    cancel(true);
    this.cancelledAt = this.s.events.at(-1)!.seq;
    this.spentAtCancel = this.s.iterations[0]!.spent.tokens;
    this.decide();
    this.unblock(true);
    assert.equal(this.s.iterations[0]!.outcome, "cancelled");
  }
  close() {
    this.cleanUp();
    for (const i of this.items("done"))
      if (i.type !== "question")
        this.call("feedback", { item: i.id, lessons: [], brought_nothing: [] }, true);
    this.passChecks();
    this.call("close", {}, true);
    assert.equal(this.s.iterations[0]!.outcome, "completed");
  }
}

test("random legal calls keep the books, and a job can always be closed", (t) => {
  const only = process.env["EXWF_SEED"];
  const [first, last = first] = only === undefined ? [1, SEEDS] : only.split("-").map(Number);
  const seeds = Array.from({ length: last! - first! + 1 }, (_, i) => first! + i);
  let reviews = 0;
  let refused = 0;
  let answered = 0;
  let doubled = 0;
  for (const seed of seeds) {
    try {
      const host = new Host(seed);
      for (let i = 0; i < STEPS; i++) host.randomStep();
      if (seed % 5 === 0) host.cancel();
      else {
        host.finish();
        host.close();
      }
      reviews += Object.values(extOf(host.s).units).filter((u) => u.reviews?.length).length;
      refused += host.refused;
      answered += host.answered;
      doubled += host.doubled;
    } catch (e) {
      throw new Error(`seed ${seed} (run it alone with EXWF_SEED=${seed})`, { cause: e });
    }
  }
  t.diagnostic(
    `seeds ${seeds[0]} to ${seeds.at(-1)}: ${reviews} reviews, ${refused} refusals, ${answered} answers, ${doubled} times two decisions`,
  );
  assert.ok(
    only !== undefined ||
      (reviews > SEEDS && refused > SEEDS && Math.min(answered, doubled) > SEEDS / 2),
    "the calls reach the rules",
  );
});
