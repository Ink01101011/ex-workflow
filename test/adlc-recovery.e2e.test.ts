// ADLC C3 (ex-workflow #62, docs/adlc/specs/C3-spec.md sections 3, 9 and 11): a runner dies before or
// after a port call or save, and the next runner ends the job as a run without a death does.
// Default: `one` dies at every call, the other sweeps at each call that writes (`fileStore`: each save).
// ADLC_SWEEP=full: every sweep dies at EVERY call and save, the unsealable host on kanban. Minutes of CPU.
// Then the rows of section 11 that name these cases, through the functions of section 14 and the fake
// host. NOT proven here: a power loss (no test of the fsync), and anything about a real host; a fake host
// is no evidence of enforcement.
import { after, afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { decide } from "../src/core/gates.ts";
import { editItem } from "../src/core/items/record.ts";
import type { Methodology } from "../src/core/types.ts";
import { authorizationsOf } from "../src/interface/authorization-current.ts";
import { answerPending } from "../src/integration/answer.ts";
import { cancelAttempt } from "../src/integration/cancel.ts";
import { authorizeEffect, requestEffect } from "../src/integration/effect.ts";
import { verifyAgain } from "../src/integration/verify.ts";
import { kanban } from "../src/methodologies/kanban/index.ts";
import { scrum } from "../src/methodologies/scrum/index.ts";
import {
  approve,
  attempts,
  bench,
  byHand,
  change,
  stop,
  unsure,
  cleanRun,
  gates,
  JOBS,
  load,
  mortal,
  receiptOf,
  run,
  settled,
  work,
  type Bench,
  type Call,
  type Job,
  type Recorded,
  type Setup,
  summary,
  type State,
} from "./support/adlc-recovery.ts";

const MODE = process.env["ADLC_SWEEP"];
assert.ok(MODE === undefined || MODE === "full", `ADLC_SWEEP=${MODE}: only "full" is known`);
const FULL = MODE === "full";
let points = 0;
let earlier = 0;
beforeEach(() => void (earlier = points));
afterEach((t) => {
  if (points > earlier) console.log(`adlc-recovery: ${points - earlier} deaths: ${t.name}`);
});
const cpu = process.cpuUsage();
after(() => {
  const { user, system } = process.cpuUsage(cpu);
  const seconds = ((user + system) / 1e6).toFixed(1);
  console.log(`adlc-recovery: ${points} kill points, ${seconds} s of CPU without the children`);
});

// ---- every kill point

/**
 * The calls that write: the store, or the table of the host. A death at any other call leaves the next
 * runner nothing else to go by than the death after the write before it; ADLC_SWEEP=full shows it.
 */
const WRITES = ["store.save", "runner.start", "runner.cancel", "receipts.acknowledge"];
const writes = (c: Call) => WRITES.includes(c.name);
const everyCall = () => true;
const chosen = FULL ? everyCall : writes;

/** A death before and after each chosen call of a clean run; each job ends as the clean one did. */
async function sweep(job: Job, setup: Setup = {}, only: (call: Call) => boolean = chosen) {
  const clean = await cleanRun(job, setup);
  const calls = clean.worked.calls.filter(only);
  assert.ok(calls.length > 0);
  for (const { n, name, when } of calls) {
    const note = `death ${when} call ${n}, ${name}`;
    const b = bench(job, setup);
    const worked = await work(b, (c) => c.n === n);
    assert.ok(worked.died, note);
    assert.equal(worked.calls[n]!.name, name, note);
    assert.deepEqual([worked.result.status, worked.result.problems], ["done", []], note);
    const s = await settled(b, note);
    assert.deepEqual(summary(b, s), clean.summary, note);
    // nothing was lost, so nobody is asked about a run; a gate is asked as before
    assert.ok(!worked.asked.includes("decision"), note);
    assert.deepEqual(gates(worked), gates(clean.worked), note);
    points++;
  }
}

test("R7: one item: a death before and after every port call and save", async () => {
  await sweep(JOBS.one, {}, everyCall);
});

for (const name of ["kanban", "scrum", "drive"] as const)
  test(`R7: ${name}: deaths around its calls`, async () => {
    await sweep(JOBS[name]);
  });

test("R7: kanban with runs that are alive at the restart: the next runner supervises them", async () => {
  const acts = { "T-1": [{ after: 400 }, {}], "T-2": [{ after: 400 }, {}] };
  await sweep(JOBS.kanban, { acts, options: { pollMs: 40_000 } });
});

/** The attempts that ended and that nobody saw stop, as `problems` has to name them. */
const neverSeen = (s: State) =>
  attempts(s)
    .filter((a) => ["unknown", "left", "cancelled"].includes(a.outcome!) && a.startedAt)
    .filter((a) => !a.receipt && !a.late && !a.sealed)
    .map((a) => `/attempts/${a.ref.attemptId}`);

test("R7: a host that cannot seal: what is not known waits for a person, and only then runs", async () => {
  const setup = { host: { facts: { seals: false } } };
  const job = FULL ? JOBS.kanban : JOBS.one;
  const clean = await cleanRun(job, setup);
  let unknown = 0;
  for (const { n, name, when } of clean.worked.calls.filter(chosen)) {
    const note = `death ${when} call ${n}, ${name}`;
    const b = bench(job, setup);
    const worked = await work(b, (c) => c.n === n);
    const s = await settled(b, note);
    const named = worked.result.problems.map((p) => p.path);
    assert.deepEqual([worked.result.status, named], ["done", neverSeen(s)], note);
    assert.deepEqual(summary(b, s).items, clean.summary.items, note);
    const own = attempts(s).filter((a) => a.purpose === "work");
    for (const [i, a] of own.entries()) {
      if (a.outcome !== "unknown") continue;
      unknown++;
      // a run that the host did start has a receipt: unknown is only for one it never got
      const ran = b.h.starts.some((o) => o.envelope.identity.attemptId === a.ref.attemptId);
      assert.ok(!ran, `${note}: the receipt of ${a.ref.attemptId} was not committed`);
      const again = own.slice(i + 1).find((x) => x.ref.itemId === a.ref.itemId);
      assert.ok(again && a.answer?.decision === "approve", `${note}: ran again on its own`);
      assert.ok(a.answer.at <= again.at, `${note}: ran before the word`);
      assert.equal(s.accounting.filter((l) => l.item === a.ref.itemId).length > 1, true, note);
    }
    points++;
  }
  assert.ok(unknown > 0, "no point left a run unknown");
});

test("X14: a save that throws after it wrote, at each save of the job", async () => {
  for (const name of ["kanban", "scrum", "drive"] as const) {
    const clean = await cleanRun(JOBS[name], {});
    for (let k = 0, hit = true; hit; k++) {
      const b = bench(JOBS[name]);
      let saves = 0;
      hit = false;
      const { save } = b.store;
      b.ports = {
        ...b.ports,
        store: {
          load: b.store.load,
          save: (state, revision) => {
            if (saves++ === k) {
              hit = true;
              b.store.failNext("after");
            }
            return save(state, revision);
          },
        },
      };
      const worked = await work(b);
      const note = `${name}, save ${k}`;
      assert.deepEqual([worked.result.status, worked.result.problems], ["done", []], note);
      assert.deepEqual(summary(b, await settled(b, note)), clean.summary, note);
      if (hit) points++;
      else assert.ok(k > 5, note);
    }
  }
});

// ---- the file store

const roots: string[] = [];
const newRoot = async () => {
  const root = await mkdtemp(path.join(tmpdir(), "adlc-recovery-"));
  roots.push(root);
  return root;
};
after(() => Promise.all(roots.map((r) => rm(r, { recursive: true, force: true }))));

test("R7: fileStore: deaths around the saves of a job", async () => {
  const clean = await cleanRun(JOBS.one, { root: await newRoot() });
  const saves = clean.worked.calls.filter((c) => FULL || c.name === "store.save");
  assert.ok(saves.length > 2);
  for (const { n, name, when } of saves) {
    const note = `death ${when} call ${n}, ${name}`;
    const b = bench(JOBS.one, { root: await newRoot() });
    const worked = await work(b, (c) => c.n === n);
    assert.ok(worked.died, note);
    assert.equal(worked.calls[n]!.name, name, note);
    assert.deepEqual([worked.result.status, worked.result.problems], ["done", []], note);
    assert.deepEqual(summary(b, await settled(b, note)), clean.summary, note);
    points++;
  }
});

const SUPPORT = fileURLToPath(new URL("./support/adlc-recovery.ts", import.meta.url));

/** A runner in its own process, killed around the rename of a write; gives the state it left. */
async function killed(write: "launch" | "commit", when: "before" | "after") {
  const root = await newRoot();
  const out = path.join(root, "started.json");
  const args = ["--import", "tsx", SUPPORT, root, write, when, out];
  const child = spawnSync(process.execPath, args, { encoding: "utf8", timeout: 60_000 });
  assert.equal(child.signal, "SIGKILL", child.stderr);
  const started: Recorded = existsSync(out) ? JSON.parse(await readFile(out, "utf8")) : [];
  // the parent's runner is later; its host gets the runs that the dead one had
  const b = bench(JOBS.one, { root, from: 600 });
  const { ids } = b.ports;
  b.ports = { ...b.ports, ids: { next: (kind) => `${ids.next(kind)}-b` } };
  for (const order of started) {
    const ended = new Date(Date.parse(order.envelope.issuedAt) + 5000).toISOString();
    b.h.script(order.envelope.identity.itemId, receiptOf(order, ended));
    await b.h.runner.start(order);
    b.h.script(order.envelope.identity.itemId, "hang");
  }
  points++;
  return { b, left: await load(b) };
}

async function ends(b: Bench, outcomes: string[], note: string): Promise<void> {
  const worked = await work(b);
  assert.deepEqual([worked.result.status, worked.result.problems], ["done", []], note);
  const s = await settled(b, note);
  assert.deepEqual(
    attempts(s).map((a) => a.outcome),
    outcomes,
    note,
  );
  // the worker and then the reviewer of its work, one line each
  assert.deepEqual(total(s), [500, 500], note);
}

test("X3: killed in the rename of the launch: the old state or the new one, whole", async () => {
  const old = await killed("launch", "before");
  assert.deepEqual(attempts(old.left), []);
  await ends(old.b, ["accepted", "accepted"], "before");

  const next = await killed("launch", "after");
  const [a] = attempts(next.left);
  assert.deepEqual(
    [a!.state, a!.lease !== undefined, next.b.h.starts.length],
    ["running", true, 0],
  );
  await ends(next.b, ["never-started", "accepted", "accepted"], "after");
});

test("X12: killed in the rename of the commit: all of it or nothing, then one commit", async () => {
  const old = await killed("commit", "before");
  const [a] = attempts(old.left);
  assert.deepEqual([a!.state, old.left.accounting, old.b.h.starts.length], ["running", [], 1]);
  await ends(old.b, ["accepted", "accepted"], "before");

  const next = await killed("commit", "after");
  const [c] = attempts(next.left);
  assert.deepEqual([c!.outcome, next.left.accounting.length], ["accepted", 1]);
  await ends(next.b, ["accepted", "accepted"], "after");
});

// ---- the rows of section 11

/** Runs until the first call that `at` picks; the runner dies there. The state as it was left. */
async function dieAt(b: Bench, at: (call: Call) => boolean): Promise<State> {
  const m = mortal(b.ports, at);
  const r = await b.clock.until(Promise.race([run(b, m.ports), m.died]));
  assert.equal(r, "died");
  points++;
  return load(b);
}
const before = (name: string) => (c: Call) => c.name === name && c.when === "before";
const done = (name: string) => (c: Call) => c.name === name && c.when === "after";
const outcomes = (s: State) => attempts(s).map((a) => a.outcome ?? a.state);
const total = (s: State) => s.accounting.map((a) => a.tokensIn + a.tokensOut);
const spent = (s: State) => s.iterations[0]!.spent.tokens;
const HANG = { "T-1": ["hang" as const, {}] };
const attemptOf = async (b: Bench) => attempts(await load(b))[0]!;
const isLaunch = (c: Call) =>
  c.name === "store.save" && attempts(c.state!).some((a) => a.startedAt !== undefined);

const waiting = async (b: Bench) => {
  const r = await run(b);
  assert.equal(r.status, "waiting", JSON.stringify(r));
  return r.pending[0]!;
};

test("P1: kanban, scrum and drive with a rework and an approval: done, each run charged once", async () => {
  for (const name of ["kanban", "scrum", "drive"] as const) {
    const { worked, summary: s } = await cleanRun(JOBS[name], {});
    assert.ok(worked.asked.includes("grant"), name);
    assert.ok(s.runs.length > s.items.length, `${name}: the rework is a run of its own`);
    assert.equal(s.lines.length, s.runs.length, name);
    assert.ok(
      s.items.every((i) => i.endsWith(" done")),
      name,
    );
  }
});

test("X1: dies before the launch is saved: no attempt and no start", async () => {
  const b = bench(JOBS.one);
  const s = await dieAt(b, (c) => c.when === "before" && isLaunch(c));
  assert.deepEqual([attempts(s), s.accounting, b.h.starts.length], [[], [], 0]);
  await ends(b, ["accepted", "accepted"], "X1");
});

test("X2: dies while queued, the spec unchanged: launched once, after a fresh consume", async () => {
  const b = bench(JOBS.one, {
    options: {
      startGrant: () => ({ action: "run.start", resource: "repo:o/r" }),
      policy: { actions: { "run.start": { issuer: "human", use: "once", maxTtlMs: 3_600_000 } } },
    },
  });
  const s = await dieAt(b, (c) => c.name === "store.save" && c.when === "after");
  assert.deepEqual([outcomes(s), b.h.starts.length], [["issued"], 0]);
  assert.equal((await approve(b, s.pending[0]!.id)).ok, true);
  await ends(b, ["accepted", "accepted"], "X2");
  const end = await load(b);
  const book = authorizationsOf(end);
  assert.ok(book.ok);
  // one grant for each of the two runs, each used once
  assert.deepEqual(
    book.value.map((g) => [g.status, g.uses]),
    [
      ["consumed", 1],
      ["consumed", 1],
    ],
  );
  assert.equal(b.h.starts.length, 2);
});

test("X4: dies after the launch, before the start: sealed, nothing charged, planned again", async () => {
  const b = bench(JOBS.one);
  const s = await dieAt(b, before("runner.start"));
  assert.deepEqual([outcomes(s), b.h.starts.length], [["running"], 0]);
  await ends(b, ["never-started", "accepted", "accepted"], "X4");
});

test("X5: the same with a host that does not seal: unknown, asked, the reservation charged", async () => {
  const b = bench(JOBS.one, { host: { facts: { seals: false } } });
  await dieAt(b, before("runner.start"));
  const question = await waiting(b);
  const s = await load(b);
  assert.deepEqual([outcomes(s), b.h.starts.length], [["unknown"], 0]);
  const [reserved] = total(s);
  assert.ok(reserved! > 0 && s.accounting[0]!.estimate === true);
  assert.equal((await approve(b, question.id)).ok, true);
  assert.equal((await run(b)).status, "done");
  assert.deepEqual(total(await load(b)), [reserved, 500, 500]);
});

test("X8: the answer to the start is lost while the run is alive: supervised, one start", async () => {
  const acts = { "T-1": [{ after: 400 }] };
  const b = bench(JOBS.one, { acts, options: { pollMs: 20_000 } });
  await dieAt(b, done("runner.start"));
  await ends(b, ["accepted", "accepted"], "death");
  assert.equal(b.h.starts.length, 2);

  const c = bench(JOBS.one, { acts, options: { pollMs: 20_000 } });
  c.h.failNext("start", "after");
  await ends(c, ["accepted", "accepted"], "answer lost");
  assert.equal(c.h.starts.length, 2);
});

test("X9: dies during the run and the host says lost or unknown: asked, charged once", async () => {
  for (const how of ["lost", "unknown"] as const) {
    const b = bench(JOBS.one, { acts: HANG });
    await dieAt(b, done("runner.start"));
    if (how === "lost") b.h.finish((await attemptOf(b)).ref.attemptId, "lose");
    else b.h.restart();
    const question = await waiting(b);
    const s = await load(b);
    assert.deepEqual([outcomes(s), total(s).length], [["unknown"], 1], how);
    assert.ok(total(s)[0]! > 0, how);
    assert.equal((await approve(b, question.id)).ok, true);
    assert.equal((await run(b)).status, "done");
    assert.deepEqual(total(await load(b)).slice(1), [500, 500], how);
    assert.equal(b.h.starts.length, 3, how);
  }
});

test("X11: dies after the receipt: committed once", async () => {
  const b = bench(JOBS.one);
  const s = await dieAt(b, before("receipts.read"));
  const [a] = attempts(s);
  assert.equal((await b.h.receipts.pending(a!.ref.runId)).length, 1);
  await ends(b, ["accepted", "accepted"], "X11");
  assert.equal(b.h.starts.length, 2);
});

test("X13: dies after the commit: acknowledged, and the state stays as it is", async () => {
  const b = bench(JOBS.one);
  const s = await dieAt(b, before("receipts.acknowledge"));
  const { runId } = (await attemptOf(b)).ref;
  assert.equal((await b.h.receipts.pending(runId)).length, 1);
  await ends(b, ["accepted", "accepted"], "X13");
  const end = await load(b);
  assert.deepEqual(await b.h.receipts.pending(runId), []);
  // the committed run is as it was: the job only went on after it
  assert.deepEqual(end.accounting.slice(0, 1), s.accounting);
  assert.deepEqual(attempts(end)[0], attempts(s)[0]);
});

/** A Scrum job of one item whose first run hangs and nobody can say what became of it. */
async function unknownInSprint() {
  const b = bench(JOBS.scrum, { options: { startGrant: () => undefined }, acts: HANG });
  await dieAt(b, done("runner.start"));
  const plain = b.ports;
  unsure(b);
  const question = await waiting(b);
  const s = await load(b);
  assert.deepEqual(outcomes(s), ["unknown"]);
  return { b, question, s, plain };
}

test("X25: the usage arrives after unknown: the line is corrected once, the item is not moved", async () => {
  const { b, s } = await unknownInSprint();
  assert.equal(spent(s), 700);
  const [order] = b.h.starts;
  const { attemptId } = order!.envelope.identity;
  b.h.finish(attemptId, receiptOf(order!, b.clock.now()));
  await waiting(b);
  await waiting(b);
  const end = await load(b);
  assert.deepEqual(
    [total(end), spent(end), end.items["T-1"]!.status],
    [[500], 500, "awaiting_human"],
  );
  assert.deepEqual([outcomes(end), b.h.starts.length, b.wrong], [["unknown"], 1, []]);
});

const cancels = (b: Bench) => b.h.calls.filter((c) => c.method === "cancel").length;

test("X32: a cancel after real work: charged and asked, also over a death", async () => {
  const b = bench(JOBS.one, { acts: HANG });
  await dieAt(b, done("runner.start"));
  const { attemptId } = (await attemptOf(b)).ref;
  assert.equal((await cancelAttempt(b.ports, b.options, attemptId, byHand)).ok, true);
  stop(b);
  await dieAt(b, before("receipts.read"));
  const question = await waiting(b);
  const s = await load(b);
  assert.deepEqual([outcomes(s), total(s), question.item], [["cancelled"], [500], "T-1"]);
  assert.deepEqual([b.h.starts.length, b.wrong], [1, []]);
});

test("X33: dies after a cancel was asked: the next runner cancels", async () => {
  const b = bench(JOBS.one, { acts: HANG });
  await dieAt(b, done("runner.start"));
  b.h.failNext("cancel", "before");
  const { attemptId } = (await attemptOf(b)).ref;
  assert.equal((await cancelAttempt(b.ports, b.options, attemptId, byHand)).ok, true);
  assert.equal(cancels(b), 1);
  b.clock.later(180_000, () => stop(b));
  await waiting(b);
  assert.deepEqual([cancels(b), outcomes(await load(b))], [2, ["cancelled"]]);
});

test("X34: a sprint cancel drops the question: asked again, not started", async () => {
  for (const when of ["before", "after"] as const) {
    const { b, question, plain } = await unknownInSprint();
    const m = scrum();
    const by = "product-owner";
    const input = { by, now: b.clock.now(), reason: "r" };
    await change(b, (s) => m.ceremonies["cancel"]!(s as never, input).state as State);
    b.ports = plain;
    await dieAt(b, (c) => c.name === "store.save" && c.when === when);
    const again = await waiting(b);
    assert.notEqual(again.id, question.id, when);
    assert.deepEqual([b.h.starts.length, outcomes(await load(b))], [1, ["unknown"]], when);
  }
});

test("X36: a person rejects with decide() alone: blocked before the next plan", async () => {
  const { b, question, plain } = await unknownInSprint();
  const m = kanban() as unknown as Methodology<unknown, string>;
  const scrumM = scrum() as unknown as typeof m;
  const now = b.clock.now();
  await change(b, (s) => decide(s, question.id, "reject", "human", "no", now, scrumM));
  b.ports = plain;
  await dieAt(b, (c) => c.name === "store.save" && c.when === "before");
  await run(b);
  const s = await load(b);
  assert.deepEqual([s.items["T-1"]!.status, b.h.starts.length], ["blocked", 1]);
  assert.deepEqual(outcomes(s), ["unknown"]);
});

test("X41: an interrupt with a run that goes on: stopped, and the next runner takes over at once", async () => {
  const b = bench(JOBS.one, { acts: { "T-1": [{ after: 20 }] } });
  const abort = new AbortController();
  b.clock.later(5000, () => abort.abort());
  const { runIntegrated } = await import("../src/integration/run.ts");
  const r = await b.clock.until(runIntegrated(b.ports, b.options, abort.signal));
  const [a] = attempts(await load(b));
  assert.deepEqual([r.status, a!.state, cancels(b)], ["stopped", "running", 0]);
  const from = Date.parse(b.clock.now());
  await ends(b, ["accepted", "accepted"], "X41");
  // no wait for a lease of 120 s
  assert.ok(Date.parse(b.clock.now()) - from < 60_000);
  points++;
});

test("X44: an effect was permitted and the receipt does not say what became of it", async () => {
  const push = { action: "git.push", resource: "git:o/r#main" };
  const rule = { issuer: "human" as const, use: "once" as const, maxTtlMs: 3_600_000 };
  const b = bench(JOBS.one, { acts: HANG, options: { policy: { actions: { "git.push": rule } } } });
  await dieAt(b, done("runner.start"));
  const a = await attemptOf(b);
  const { attemptId } = a.ref;
  const asked = await requestEffect(b.ports, b.options, { attemptId, ...push, by: "host" });
  assert.ok(asked.ok, JSON.stringify(asked));
  assert.equal((await approve(b, asked.value.pending)).ok, true);
  const { actor, inputDigest, profileRevision, lease } = await attemptOf(b);
  const request = { ...push, actor, attempt: a.ref, inputDigest, profileRevision };
  const permit = await authorizeEffect(b.ports, b.options, {
    grantId: asked.value.grantId,
    request,
    effectKey: "push-1",
    fence: lease!.token,
  });
  assert.ok(permit.ok, JSON.stringify(permit));
  const [order] = b.h.starts;
  b.h.finish(attemptId, receiptOf(order!, b.clock.now()));
  const question = await waiting(b);
  const s = await load(b);
  assert.deepEqual([outcomes(s), total(s), question.item], [["not-accepted"], [500], "T-1"]);
  assert.deepEqual([b.h.starts.length, b.wrong], [1, []]);
});

test("X45: the evidence is stale while the gate is open: verified again, each run charged once", async () => {
  const b = bench(JOBS.scrum, {
    options: { startGrant: () => undefined },
    acts: { "T-1": [{ kinds: ["test-run", "test-output", "review"] }] },
  });
  const gate = await waiting(b);
  assert.equal(gate.gate, "release");
  const edit = { acceptance: ["B"] };
  await change(b, (s) => editItem(s, "T-1", edit, "product-owner", b.clock.now()));
  const human = { by: "human", note: "", pendingId: gate.id, decision: "approve" as const };
  assert.equal((await answerPending(b.ports, b.options, human)).ok, false);
  const again = await verifyAgain(b.ports, b.options, { item: "T-1", role: "qa", by: "human" });
  assert.ok(again.ok, JSON.stringify(again));
  await dieAt(b, before("receipts.read"));
  await waiting(b);
  assert.equal((await approve(b, gate.id)).ok, true);
  assert.equal((await run(b)).status, "done");
  const s = await load(b);
  assert.deepEqual(outcomes(s), ["accepted", "verified", "accepted"]);
  assert.deepEqual([total(s), spent(s), b.wrong], [[500, 500, 500], 1500, []]);
  assert.equal(s.events.filter((e) => e.type === "gate.passed").length, 1);
});

const WARNING = /may still be running/;

test("X51: the question warns of a run that nobody saw end, and not of a known end", async () => {
  const { question } = await unknownInSprint();
  assert.match(question.question, WARNING);
  const b = bench(JOBS.one, { acts: HANG });
  await dieAt(b, done("runner.start"));
  await cancelAttempt(b.ports, b.options, (await attemptOf(b)).ref.attemptId, byHand);
  stop(b);
  assert.doesNotMatch((await waiting(b)).question, WARNING);
});

test("X53: the host lost its table while an attempt runs: unknown, charged, not planned again", async () => {
  const b = bench(JOBS.one, { acts: HANG });
  await dieAt(b, done("runner.start"));
  b.h.wipe();
  const question = await waiting(b);
  await waiting(b);
  const s = await load(b);
  assert.deepEqual([outcomes(s), total(s).length, b.h.starts.length], [["unknown"], 1, 1]);
  assert.ok(total(s)[0]! > 0);
  assert.match(question.question, WARNING);
});

test("X57: charged as unknown and then sealed: the line goes to 0 and the budget comes back; not in drive", async () => {
  for (const name of ["scrum", "drive"] as const) {
    const b = bench(JOBS[name], { options: { startGrant: () => undefined } });
    await dieAt(b, before("runner.start"));
    unsure(b);
    await waiting(b);
    const s = await load(b);
    const [a] = attempts(s);
    assert.deepEqual([a!.outcome, a!.sealed, b.h.starts.length], ["unknown", true, 0], name);
    if (name === "scrum") assert.deepEqual([total(s), spent(s)], [[0], 0]);
    else assert.ok(total(s)[0]! > 0);
    assert.equal(s.items[a!.ref.itemId]!.status, "awaiting_human", name);
    assert.deepEqual(b.wrong, [], name);
  }
});

test("X58: the save of a launch throws after it wrote: supervised, sealed, planned again", async () => {
  const b = bench(JOBS.one);
  b.store.failNext("after");
  await ends(b, ["never-started", "accepted", "accepted"], "X58");
  assert.equal(b.h.starts.length, 2);
});
