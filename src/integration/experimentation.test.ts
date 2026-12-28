// `experimentation` on the runtime (C3-spec section 17, case X83): the methodology takes no `partial`
// completion, so a run that ended badly waits for the ceremony that ends its candidate.
import { test } from "node:test";
import assert from "node:assert/strict";
import { sampleReport } from "../common/adlc/fixtures.ts";
import { addItem } from "../core/items/record.ts";
import { init } from "../core/methodology.ts";
import type { Methodology, WorkflowState } from "../core/types.ts";
import { experimentation } from "../methodologies/experimentation/index.ts";
import { heldTokens } from "./admission.ts";
import { experimentationFacts } from "./facts.ts";
import { fakeHost, memoryStore } from "./fake-host.ts";
import { at, D, optionsFixture } from "./fixtures.ts";
import type { HostPorts, Receipt, StartOrder } from "./ports.ts";
import { readRecord } from "./record.ts";
import { runIntegrated } from "./run.ts";

type State = WorkflowState<string>;
const m = experimentation() as unknown as Methodology<unknown, string>;
const [BASE, HEAD] = ["1".repeat(40), "2".repeat(40)];
const A1 = `sha256:${"d".repeat(64)}`;
const spent = { tokens: 0, turns: 1, wallclockMs: 0 };

/** One candidate, provisioned, with the guarded gate on the stage of its author. */
function frozen(): State {
  const config = {
    objective: "faster",
    direction: "maximize",
    tieBreak: "candidate-id",
    concurrencyCap: 1,
    maxCandidates: 1,
    candidateBudget: { turns: 10 },
    totalBudget: { turns: 20 },
  };
  let s: State = init({ methodology: m, config, now: at(0) }).state;
  s = addItem(s, { id: "T-1", title: "one", acceptance: ["A"] }, "coordinator", at(0));
  const by = { by: "coordinator", now: at(0) };
  const candidates = [{ id: "c", item: "T-1", author: "builder" }];
  s = m.ceremonies["freeze"]!(s, { ...by, baseSha: BASE, harness: "h", candidates }).state;
  const place = { candidate: "c", workspace: "w", baseSha: BASE, isolated: true };
  s = m.ceremonies["provision"]!(s, { ...by, ...place }).state;
  const gate = { id: "release", requires: [], evidence: [], onFail: { action: "block" as const } };
  return { ...s, stages: s.stages.map((x) => (x.id === "building" ? { ...x, gate } : x)) };
}

/** The builder submits and reports; nobody reviewed. */
const brings =
  (failed: boolean) =>
  (order: StartOrder): Receipt => {
    const { identity, revisions, issuedAt } = order.envelope;
    const { handoff: _h, ...base } = sampleReport();
    const [{ verifier: _v, ...sample }] = base.evidence as [(typeof base.evidence)[number]];
    const { attemptId, itemId: item, role } = identity;
    const entry = { ...sample, kind: "test-run", ref: "ci", attemptId, at: issuedAt };
    const handoff = {
      item,
      role,
      produced: [{ kind: "candidate-sha", ref: HEAD }],
      notes: "finished",
      do_not: [],
      open_questions: [],
    };
    const report = {
      ...base,
      identity,
      inputDigest: revisions.inputDigest,
      startedAt: issuedAt,
      endedAt: issuedAt,
      observedAt: issuedAt,
      evidence: [{ ...entry, commit: HEAD, artifactDigest: A1, harnessDigest: D }],
      usage: { ...base.usage, tokensIn: 300, tokensOut: 200, durationMs: 1000 },
      ...(failed ? { result: "failed" as const } : { handoff }),
    };
    return { report, artifact: { hostId: "host-1", commit: HEAD, artifactDigest: A1 } };
  };

for (const [what, failed] of [
  ["a run that failed", true],
  ["a run that the gate refuses", false],
] as const)
  test(`X83: experimentation: ${what} waits for terminate, and is charged once`, async () => {
    const h = fakeHost({ now: at(1) });
    const store = memoryStore(frozen());
    const change = async (name: string, by: string, input: object) => {
      const { state, revision } = await store.load();
      const now = h.clock.now();
      const next = m.ceremonies[name]!(state, { by, now, candidate: "c", ...input }).state;
      assert.equal((await store.save(next, revision)).kind, "saved");
    };
    const submission = { sha: HEAD, baseSha: BASE, workspace: "w", harness: "h", score: 1 };
    const start: HostPorts["runner"]["start"] = async (order) => {
      await change("submit", "builder", { ...submission, command: "bench", log: "l", spent });
      return h.runner.start(order);
    };
    const ports: HostPorts = { ...h, store, runner: { ...h.runner, start } };
    h.script("T-1", brings(failed));
    const options = optionsFixture({
      methodologyAt: () => m as never,
      facts: experimentationFacts,
      evidence: {
        gates: ["release"],
        checks: [{ kind: "test-run", harness: [D] }],
        review: { kind: "review" },
      },
    });
    const seen = async () => {
      const { state } = await store.load();
      const read = readRecord(state);
      assert.ok(read.ok);
      const [attempt] = Object.values(read.value!.attempts);
      const charged = Object.values(read.value!.ledger.lines).map((l) => l.charged);
      const { status } = state.items["T-1"]!;
      const { outcome } = attempt!;
      const held = heldTokens(read.value) > 0;
      return { status, outcome, held, charged, lines: state.accounting.length };
    };
    for (let n = 0; n < 3; n++) {
      const result = await runIntegrated(ports, options);
      assert.equal(result.status, "idle");
      assert.deepEqual(
        result.problems.map((p) => [p.code, p.path.replace(/attempts\/[^/]+/, "attempts/*")]),
        [["engine-refused", "/attempts/*/handoff"]],
      );
      assert.match(result.problems[0]!.message, /terminate this attempt with final usage and log/);
      const waits = { status: "in_progress", outcome: undefined, held: true, charged: [0] };
      assert.deepEqual(await seen(), { ...waits, lines: 0 });
      h.clock.advance(4_000_000);
    }
    const end = { status: "failed", reason: "refused", log: "l", spent };
    await change("terminate", "coordinator", end);
    for (let n = 0; n < 2; n++) {
      assert.equal((await runIntegrated(ports, options)).status, "done");
      const left = { status: "dropped", outcome: "left", held: false, charged: [500], lines: 1 };
      assert.deepEqual(await seen(), left);
    }
    assert.equal(h.starts.length, 1);
  });
