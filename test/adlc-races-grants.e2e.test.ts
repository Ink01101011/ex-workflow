// ADLC C3 (ex-workflow #62, docs/adlc/specs/C3-spec.md sections 8 and 11; N28 and N67 of C5): a grant that
// is revoked, outdated or used twice, against the one state write that uses it: in memory in every
// order, and with two real processes on one file. After every order the invariants I1 to I12 hold.
// S7, a tool that is reached without a grant, cannot be proven on a fake host: it is left to C3-H.
//
// Every row runs in both modes. By default: every order with at most 2 switches, and each pair of processes
// once with either of them first (N67), or with the first one first and both at once (N28).
// ADLC_SWEEP=full: at most 3 switches, and each pair in all three ways, both at once two times.
import { mock, test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fsp, { mkdtemp, rm } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { saveState } from "../src/adapters/file.ts";
import type { WorkflowState } from "../src/core/types.ts";
import { revokeGrant } from "../src/integration/cancel.ts";
import { authorizeEffect, requestEffect, type EffectRequest } from "../src/integration/effect.ts";
import { fileStore } from "../src/integration/node-ports.ts";
import type { IntegratedOptions } from "../src/integration/options.ts";
import type { Answer, Attempt } from "../src/integration/record.ts";
import {
  LEASE_OVER,
  SRM,
  at,
  attempts,
  chargeOf,
  closed,
  count,
  edits,
  later,
  load,
  loop,
  permitted,
  push,
  pushes,
  queued,
  revokes,
  running,
  said,
  say,
  sorted,
  stop,
  value,
} from "./support/adlc-races-jobs.ts";
import {
  approve,
  FULL,
  everyOrder,
  type Actor,
  openWorld,
  optionsFor,
  race,
  type State,
} from "./support/adlc-races.ts";

const MANY = { issuer: "human" as const, use: "attempt" as const, maxTtlMs: 3_600_000 };

/** As `permitted`, with a grant that is good for every use of the attempt. */
async function permittedMany(options: IntegratedOptions) {
  const w = await openWorld((await running(undefined, options)).sent, { options, acts: ["hang"] });
  const [{ ref, actor, inputDigest, profileRevision, lease }] = attempts(await load(w)) as [
    Attempt,
  ];
  const ask = { attemptId: ref.attemptId, ...push, by: "host" };
  const { grantId, pending } = value(await requestEffect(w.portsOf("host"), options, ask));
  value(await approve(w, pending));
  const request = { ...push, actor, attempt: ref, inputDigest, profileRevision };
  const use: EffectRequest = { grantId, request, effectKey: "push-1", fence: lease!.token };
  return { from: await w.snapshot(), request: use };
}

// ---- a person against the launch

/** How the queued attempt ends, and whether it was started. */
const SEEN = {
  A: ["cancelled true", "denied false", "never-started true"],
  // a grant that is spent does not follow the text: what the run brings is judged as evidence
  B: ["accepted true", "denied false"],
};

for (const [name, change, first] of [
  ["X27, S1: the spec is changed while the run is queued", () => edits, "B"],
  ["X28, S2: the grant is revoked while the run is queued", revokes, "A"],
] as const)
  test(`${name}: denied and free, or launched before`, async (t) => {
    const options = optionsFor(true);
    const from = await queued();
    const { startGrant } = attempts(from.state)[0]!;
    const seen = new Set<string>();
    const orders = await everyOrder(async (order) => {
      const w = await openWorld(from, { options });
      await race(w, [change(startGrant!), loop("A", options)], order);
      const s = await closed(w);
      const [old, next] = attempts(s);
      const started = w.sent.some(
        (x) => x.order.envelope.identity.attemptId === old!.ref.attemptId,
      );
      seen.add(`${old!.outcome} ${started}`);
      assert.equal(s.items["T-1"]!.acceptance[0], first);
      if (started) return;
      // asked again, approved, and run with the text of now
      assert.equal(chargeOf(s, old!), 0);
      assert.deepEqual([next!.role, next!.outcome], ["worker", "accepted"]);
      assert.notEqual(next!.startGrant, startGrant);
      assert.equal(next!.inputDigest === old!.inputDigest, first === "A");
      assert.equal(count(s, "authorization.denied"), 1);
    });
    assert.deepEqual(sorted(seen), SEEN[first]);
    say(t, orders);
  });

// ---- a person against the effect

for (const [name, change, refusal] of [
  ["X29, N67, S3, S4: a revoke", revokes, "grant-denied /status"],
  ["X29, N67, S3, S4: a change of the spec", () => edits, "grant-denied /inputDigest"],
] as const)
  test(`${name} against the effect: the state write decides`, async (t) => {
    const options = optionsFor(false);
    const { from, request } = await permitted();
    const seen = new Set<string>();
    const orders = await everyOrder(async (order) => {
      const w = await openWorld(from, { options, acts: ["hang", { after: 5000 }] });
      const answers = (await race(w, [pushes(request), change(request.grantId)], order)) as [
        Answer<unknown>,
        Answer<{ started: boolean }> | undefined,
      ];
      const [permit, revoked] = answers;
      if (revoked) assert.equal(value(revoked).started, permit.ok);
      seen.add(said(permit));
      assert.equal(w.h.effects.length, permit.ok ? 1 : 0);
      const { attemptId } = request.request.attempt;
      // only a revoke that came too late stops the run; every other one ends by itself
      const stopped = permit.ok && revoked !== undefined;
      if (!stopped) w.after(LEASE_OVER, () => w.end(attemptId));
      const s = await closed(w);
      const [first] = attempts(s);
      assert.equal(first!.outcome, stopped ? "cancelled" : "accepted");
      assert.equal(first!.cancel?.by, stopped ? "human" : undefined);
      assert.equal(chargeOf(s, first!), 500);
      const effects = permit.ok ? { "push-1": "done" } : {};
      const results = Object.entries(first!.effects ?? {}).map(([key, e]) => [key, e.result]);
      assert.deepEqual(Object.fromEntries(results), effects);
    });
    assert.deepEqual(sorted(seen), [refusal, "ok"]);
    say(t, orders);
  });

for (const [name, key, code] of [
  ["X30, S6: one effect key", "push-1", "effect-replayed /effectKey"],
  ["X30, N28, S6: one grant that is good for one use", "push-2", "grant-denied /status"],
] as const)
  test(`${name}, asked for twice at the same time: one permit, and one effect`, async (t) => {
    const options = optionsFor(false);
    const { from, request } = await permitted();
    const second = { ...request, effectKey: key };
    const orders = await everyOrder(async (order) => {
      const w = await openWorld(from, { options, acts: ["hang", { after: 5000 }] });
      const actors = [pushes(request), pushes(second, { name: "host2" })];
      const answers = (await race(w, actors, order)) as Answer<unknown>[];
      assert.deepEqual(sorted(answers.map(said)), [code, "ok"]);
      assert.equal(w.h.effects.length, 1);
      assert.equal(count(await load(w), "authorization.denied"), 1);
      w.after(LEASE_OVER, () => w.end(request.request.attempt.attemptId));
      await closed(w);
    });
    say(t, orders);
  });

test("S5, S6: an old credential: expired, of a lost lease, or of a run that has ended", async (t) => {
  const options = optionsFor(false);
  const { from, request } = await permitted();
  const seen = new Set<string>();
  let orders = 0;
  // before and after the grant has run out; the lease of the old runner is over in both cases
  for (const [ms, after] of [
    [LEASE_OVER, 0],
    [LEASE_OVER, 50_000],
    [1_000_000, 50_000],
  ] as const)
    orders += await everyOrder(async (order) => {
      const w = await openWorld(later(from, ms), { options, acts: [{ after }, { after: 5000 }] });
      const [answer] = await race(w, [pushes(request), loop("B", options)], order);
      seen.add(said(answer as Answer<unknown>));
      if (ms > LEASE_OVER) assert.equal((answer as Answer<unknown>).ok, false);
      await closed(w);
    });
  assert.deepEqual(sorted(seen), [
    "grant-denied /attempt/state",
    "grant-denied /expiresAt",
    "ok",
    "stale-lease /fence",
  ]);
  say(t, orders);
});

test("X62: a grant for the attempt that runs out after its use, against the end of the run: no cancel", async (t) => {
  const options = optionsFor(false, { policy: { actions: { "git.push": MANY } } });
  const { from, request } = await permittedMany(options);
  const pushesWith = (use: EffectRequest): Actor => ({
    name: "host",
    run: (ports) => authorizeEffect(ports, options, use),
  });
  const seen = new Set<string>();
  const orders = await everyOrder(async (order) => {
    // used at once, and used again when it has run out
    const w = await openWorld(from, { options, acts: ["hang", { after: 5000 }] });
    assert.ok((await authorizeEffect(w.portsOf("host"), options, request)).ok);
    const old = later(await w.snapshot(), 1_000_000);
    const x = await openWorld(old, { options, acts: [{ after: 50_000 }, { after: 5000 }] });
    const again = { ...request, effectKey: "push-2" };
    const [answer] = await race(x, [pushesWith(again), loop("B", options)], order);
    seen.add(said(answer as Answer<unknown>));
    const s = await closed(x);
    const [first] = attempts(s);
    assert.equal(first!.cancel, undefined);
    assert.deepEqual(Object.keys(first!.effects!), ["push-1"]);
  });
  assert.ok(!seen.has("ok"), sorted(seen).join());
  say(t, orders);
});

// ---- on one file

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const url = (file: string) => JSON.stringify(pathToFileURL(path.join(ROOT, file)).href);

/** Gives a folder with the state to `body`, and takes it away. */
async function onFile(state: State, body: (root: string) => Promise<void>): Promise<void> {
  const root = await mkdtemp(path.join(tmpdir(), "exw-races-"));
  try {
    await saveState(root, state as WorkflowState);
    await body(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

/** A process that has decided on the state of the file, and saves when it is told to go. */
function otherProcess(root: string, now: number, call: string) {
  const code = `
    import { cancelAttempt, revokeGrant } from ${url("src/integration/cancel.ts")};
    import { authorizeEffect } from ${url("src/integration/effect.ts")};
    import { fakeHost } from ${url("src/integration/fake-host.ts")};
    import { fileStore } from ${url("src/integration/node-ports.ts")};
    import { loadState, saveState, withStateLock } from ${url("src/adapters/file.ts")};
    import { editItem } from ${url("src/core/items/record.ts")};
    import { optionsFor } from ${url("test/support/adlc-races.ts")};
    const root = ${JSON.stringify(root)};
    const options = optionsFor(false);
    let wait = async () => {
      wait = async () => {};
      console.log("ready");
      await new Promise((go) => process.stdin.once("data", go));
    };
    const file = fileStore(root);
    const store = { load: file.load, save: async (...a) => (await wait(), file.save(...a)) };
    const ports = { ...fakeHost({ now: ${JSON.stringify(new Date(now).toISOString())} }), store };
    console.log("answer " + JSON.stringify(await (${call})));
    process.exit(0);
  `;
  const args = ["--import", "tsx", "--input-type=module", "-e", code];
  const child = spawn(process.execPath, args, { cwd: ROOT, stdio: ["pipe", "pipe", "inherit"] });
  let out = "";
  const ended = new Promise<Answer<{ started?: boolean }>>((resolve, reject) =>
    child.on("close", () => {
      const line = out.split("\n").find((l) => l.startsWith("answer "));
      if (line) resolve(JSON.parse(line.slice("answer ".length)));
      else reject(new Error("the process gave no answer"));
    }),
  );
  const ready = new Promise<void>((resolve) =>
    child.stdout.on("data", (d: Buffer) => {
      out += d.toString();
      if (out.includes("ready")) resolve();
    }),
  );
  return { ready: Promise.race([ready, ended]), go: () => child.stdin.write("go\n"), ended };
}
type Two = [Answer<{ started?: boolean }>, Answer<{ started?: boolean }>];
/** Two processes that have both loaded the state: the first one saves first, the second one, or both. */
async function twoProcesses(
  root: string,
  now: number,
  calls: readonly [string, string],
  first: 0 | 1 | "both",
): Promise<Two> {
  const both = calls.map((call) => otherProcess(root, now, call));
  await Promise.all(both.map((p) => p.ready));
  const turns = first === 1 ? [both[1]!, both[0]!] : both;
  for (const p of turns) {
    p.go();
    if (first !== "both") await p.ended;
  }
  return (await Promise.all(both.map((p) => p.ended))) as Two;
}
const TURNS = [0, 1, "both", "both"] as const;
const FIRST = FULL ? TURNS : ([0, 1] as const);
const TWICE = FULL ? TURNS : ([0, "both"] as const);
const asks = (request: EffectRequest) =>
  `authorizeEffect(ports, options, ${JSON.stringify(request)})`;

for (const [name, other, refusal] of [
  [
    "a revoke",
    (id: string) => `revokeGrant(ports, options, ${JSON.stringify(id)}, ${JSON.stringify(stop)})`,
    "grant-denied /status",
  ],
  [
    "a change of the spec by exwf",
    () => `(async () => {
      await wait();
      await withStateLock(root, async () => {
        const edit = { acceptance: ["B"] };
        await saveState(root, editItem(await loadState(root), "T-1", edit, "${SRM}", "${at}"));
      });
      return { ok: true, value: {} };
    })()`,
    "grant-denied /inputDigest",
  ],
] as const)
  test(`X29, N67: two processes on one file: ${name} against the effect, one order and never both`, async () => {
    const { from, request } = await permitted();
    for (const first of FIRST)
      await onFile(from.state, async (root) => {
        const calls = [asks(request), other(request.grantId)] as const;
        const [permit, change] = await twoProcesses(root, from.now, calls, first);
        if (first !== "both") assert.equal(permit.ok, first === 0);
        assert.equal(said(permit), permit.ok ? "ok" : refusal);
        if (name === "a revoke") assert.equal(value(change).started, permit.ok);
        const s = await load({ store: fileStore(root) });
        // both writes are there, whichever came first
        assert.equal(Object.keys(attempts(s)[0]!.effects ?? {}).length, permit.ok ? 1 : 0);
        assert.equal(count(s, "authorization.consumed"), permit.ok ? 1 : 0);
        assert.equal(count(s, "authorization.denied"), permit.ok ? 0 : 1);
        assert.equal(
          name === "a revoke" ? count(s, "authorization.revoked") : s.items["T-1"]!.acceptance[0],
          name === "a revoke" ? 1 : "B",
        );
        // the next runner finds one of the two orders, and brings the job to its end
        const w = await openWorld(
          { ...later(from), state: s },
          { options: optionsFor(false), open: async () => fileStore(root) },
        );
        const [ended] = attempts(await closed(w));
        // the process that had the permit is gone, and nobody knows what became of the effect
        const used = name === "a revoke" ? "cancelled" : "not-accepted";
        assert.equal(ended!.outcome, permit.ok ? used : "accepted");
      });
  });

test("X30, N28, S6: two processes on one file: two uses of one loaded grant, one permit", async () => {
  const { from, request } = await permitted();
  for (const first of TWICE)
    for (const [effectKey, code] of [
      ["push-1", "effect-replayed /effectKey"],
      ["push-2", "grant-denied /status"],
    ] as const)
      await onFile(from.state, async (root) => {
        const calls = [asks(request), asks({ ...request, effectKey })] as const;
        const answers = await twoProcesses(root, from.now, calls, first);
        assert.deepEqual(sorted(answers.map(said)), [code, "ok"]);
        if (first !== "both") assert.ok(answers[first].ok);
        const s = await load({ store: fileStore(root) });
        assert.equal(Object.keys(attempts(s)[0]!.effects!).length, 1);
        assert.equal(count(s, "authorization.consumed"), 1);
        assert.equal(count(s, "authorization.denied"), 1);
      });
});

test("X19: the state lock is taken over while a permit is saved: the old holder writes nothing", async () => {
  const { from, request } = await permitted();
  await onFile(from.state, async (root) => {
    const options = optionsFor(false);
    const open = async () => fileStore(root);
    const w = await openWorld(from, { options, open, acts: ["hang"] });
    const lock = path.join(root, ".workflow", "state.lock");
    const real = fsp.open;
    let taken = 0;
    mock.method(fsp, "open", (async (...args: Parameters<typeof real>) => {
      if (!taken && path.basename(String(args[0])).startsWith("new.tmp-")) {
        taken++;
        // the holder is slow: its lock counts as stale, and a person revokes meanwhile
        await rm(lock);
        const revoked = await revokeGrant(w.portsOf("person"), options, request.grantId, stop);
        assert.deepEqual(value(revoked), { started: false });
      }
      return real(...args);
    }) as never);
    syncBuiltinESMExports();
    try {
      const permit = await authorizeEffect(w.portsOf("host"), options, request);
      assert.equal(said(permit), "grant-denied /status");
    } finally {
      mock.restoreAll();
      syncBuiltinESMExports();
    }
    assert.equal(taken, 1);
    const s = await load(w);
    assert.deepEqual([attempts(s)[0]!.effects, count(s, "authorization.revoked")], [undefined, 1]);
    assert.deepEqual(await w.check(), []);
  });
});
