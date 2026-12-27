// The `ingest` cases: `decideIngest` on a launched kanban attempt "a" of item T-1 (C3-spec section 6).
// The state is built by the functions of the product, so neither runtime gets it written by hand.
import { sampleReport } from "../../src/common/adlc/fixtures.ts";
import { canonicalJson } from "../../src/common/adlc/canonical.ts";
import type { Rejection } from "../../src/common/adlc/types.ts";
import { next } from "../../src/core/brief.ts";
import { releaseItem } from "../../src/core/items/release.ts";
import type { Methodology, WorkflowState } from "../../src/core/types.ts";
import { recordDispatch } from "../../src/interface/evidence-state.ts";
import { issueRecordedAttempt, launchAttempt } from "../../src/integration/attempts.ts";
import { endRun } from "../../src/integration/end-run.ts";
import { decideIngest } from "../../src/integration/ingest.ts";
import type { IntegratedOptions } from "../../src/integration/options.ts";
import type { Receipt } from "../../src/integration/ports.ts";
import { writeRecord, type Attempt, type Hold } from "../../src/integration/record.ts";
import { kanban } from "../../src/methodologies/kanban/index.ts";
import { caseBoard, caseDigest, caseView, instant } from "./adlc-flow-view.ts";

export type IngestStep =
  | {
      op: "ingest";
      at: number;
      /** fields that replace those of the good report */
      report?: Record<string, unknown>;
      /** fields that replace those of the good receipt; `null` takes one away */
      receipt?: Record<string, unknown>;
      /** `null`: this process supervises nothing */
      hold?: Hold | null;
      attemptId?: string;
      digest?: string;
    }
  /** a person takes the item out of its run */
  | { op: "release"; at: number }
  /** the stored record is damaged */
  | { op: "damage" }
  /** the host lost the run: it ends as unknown */
  | { op: "lose"; at: number };

const HOLD: Hold = { attemptId: "a", holder: "h-1", token: 1 };
const REF = { runId: "run-1", dispatchId: "d-a", itemId: "T-1", attemptId: "a" };
const COMMIT = "1111111111111111111111111111111111111111";
const ARTIFACT = `sha256:${"d".repeat(64)}`;

function options(): IntegratedOptions {
  return {
    methodologyAt: () => kanban() as unknown as Methodology<unknown, string>,
    trustedHosts: ["host-1"],
    evidence: "none",
    policy: { actions: {} },
    facts: () => ({}),
    startGrant: () => undefined,
    actorFor: () => "agent-7",
    modelFor: () => "model-x",
  };
}

function bench(launched: boolean): { state: WorkflowState<string>; attempt: Attempt } {
  const m = kanban() as unknown as Methodology<unknown, string>;
  const board = caseBoard(["T-1"]);
  const seq = board.events[board.events.length - 1]!.seq;
  let s = next(board, m, { now: instant(1), max: 1 }).state;
  const digest = `sha256:${"a".repeat(64)}`;
  const queued: Attempt = {
    ref: { ...REF },
    purpose: "work",
    role: s.items["T-1"]!.role!,
    actor: "agent-7",
    model: "model-x",
    state: "issued",
    at: instant(1),
    inputDigest: digest,
    profileRevision: digest,
    workflowRevision: `seq:${seq}`,
    run: 1,
    lane: "enforced",
  };
  const empty = { v: 1 as const, runId: "run-1", fence: 0, attempts: {}, ledger: { lines: {} } };
  const reservation = { key: "run-1/d-a/a", tokens: 700, wallclockMs: 3_600_000 };
  const issued = issueRecordedAttempt(empty, queued, reservation);
  if (!issued.ok) throw new Error("the case bench cannot issue its attempt");
  if (!launched) return { state: writeRecord(s, issued.value), attempt: queued };
  const started = launchAttempt(issued.value, {
    attemptId: "a",
    holder: "h-1",
    tableId: "table-1",
    now: instant(2),
    times: { leaseMs: 120_000, skewMs: 30_000 },
    attemptMs: 3_600_000,
  });
  if (!started.ok) throw new Error("the case bench cannot launch its attempt");
  s = writeRecord(s, started.value);
  const worker = { actor: queued.actor, role: queued.role };
  const sent = recordDispatch(s, { attempt: queued.ref, worker }, instant(2));
  if (!sent.ok) throw new Error("the case bench cannot record its dispatch");
  return { state: sent.value, attempt: queued };
}

/** A receipt of attempt "a": 500 tokens measured, its evidence of the commit the host found. */
function receiptOf(attempt: Attempt, step: Extract<IngestStep, { op: "ingest" }>): Receipt {
  const { role, actor, inputDigest, ref } = attempt;
  const sample = sampleReport();
  const report: Record<string, unknown> = {
    ...sample,
    identity: { ...ref, role, actor },
    inputDigest,
    startedAt: instant(3),
    endedAt: instant(9),
    observedAt: instant(10),
    evidence: sample.evidence.map((e) => ({
      kind: "test-output",
      ref: e.ref,
      by: e.by,
      at: instant(9),
      attemptId: "a",
      commit: COMMIT,
      artifactDigest: ARTIFACT,
      result: e.result,
      provenance: e.provenance,
    })),
    usage: {
      kind: "actual",
      tokensIn: 300,
      tokensOut: 200,
      durationMs: 9000,
      model: "model-x",
      provenance: { source: "host", hostId: "host-1" },
    },
    handoff: {
      item: "T-1",
      role,
      produced: [{ kind: "code", ref: "a.ts" }],
      notes: "finished",
      do_not: [],
      open_questions: [],
    },
  };
  for (const [key, value] of Object.entries(step.report ?? {})) {
    if (value === null) delete report[key];
    else report[key] = value;
  }
  const receipt: Record<string, unknown> = {
    report,
    artifact: { hostId: "host-1", commit: COMMIT, artifactDigest: ARTIFACT },
  };
  for (const [key, value] of Object.entries(step.receipt ?? {})) {
    if (value === null) delete receipt[key];
    else receipt[key] = value;
  }
  return JSON.parse(JSON.stringify(receipt)) as Receipt;
}

export function ingestCheck(input: { launched?: boolean; steps: IngestStep[] }) {
  const made = bench(input.launched !== false);
  const { attempt } = made;
  let state = made.state;
  const done: Record<string, unknown>[] = [];
  let refusals: Rejection[] = [];
  for (const step of input.steps) {
    if (step.op === "release") {
      const m = kanban() as unknown as Methodology<unknown, string>;
      const by = { item: "T-1", by: "human", reason: "stop" };
      state = releaseItem(state, m, by, instant(step.at)).state;
    } else if (step.op === "damage") {
      state = { ...state, ext: { ...state.ext, integrated: { v: 2 } } };
    } else if (step.op === "lose") {
      const m = options().methodologyAt(instant(step.at));
      const end = { kind: "unknown" as const, why: "was lost by its host" };
      state = endRun(state, m, HOLD, end, instant(step.at)).state!;
    } else if (step.op === "ingest") {
      const receipt = receiptOf(attempt, step);
      const text = canonicalJson(receipt);
      if (!text.ok) throw new Error("the case receipt has no canonical text");
      const hold = step.hold === undefined ? HOLD : step.hold;
      const decision = decideIngest(state, {
        options: options(),
        ...(hold ? { hold } : {}),
        ref: { ...REF, attemptId: step.attemptId ?? "a" },
        receipt,
        digest: step.digest ?? caseDigest(text.value),
        sha256: caseDigest,
        now: instant(step.at),
      });
      const { answer } = decision;
      refusals = answer.ok ? [] : (answer.refusals as Rejection[]);
      done.push({
        answer: answer.ok ? answer.value.kind : refusals.map((r) => `${r.code} ${r.path}`),
        wrote: decision.state !== undefined,
      });
      state = decision.state ?? state;
    } else throw new Error("unknown ingest op in case");
  }
  const result = refusals.length
    ? { ok: false as const, rejections: refusals }
    : { ok: true as const, value: state };
  return { result, extra: { totals: { steps: done, after: caseView(state) }, state } };
}
