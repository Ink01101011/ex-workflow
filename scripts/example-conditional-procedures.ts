/**
 * Synthetic, in-memory pilot of the mechanics in issue #50 (docs/research/trace-driven-procedures.md).
 * Task: document completeness checking. No model is called: the "always-model" baseline and the
 * fallback are a deterministic stand-in that answers with the reference label, so the baseline is
 * accurate by construction. Model calls are counted; token figures are fixed synthetic constants,
 * and latency, runtime cost, evolution cost and human review time are not measured. Every number
 * printed here is synthetic and proves nothing about real benefit.
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { addEvidence, addItem, applyAgreement, init } from "../src/index.ts";
import type { WorkflowState } from "../src/index.ts";
import { kanban } from "../src/methodologies/kanban/index.ts";
import { compareRuns, type RunRecord } from "../src/policies/index.ts";

const T0 = "2026-12-01T00:00:00.000Z";
const T1 = "2026-12-01T01:00:00.000Z";
const T2 = "2026-12-01T02:00:00.000Z";
const T3 = "2026-12-01T03:00:00.000Z";

// ---- frozen data --------------------------------------------------------------------------
interface Doc {
  id: string;
  kind: "rfc" | "runbook" | "changelog" | "memo";
  sections: string[];
  words: number;
}
const freeze = <T>(x: T): T => {
  if (typeof x === "object" && x !== null) {
    for (const v of Object.values(x)) freeze(v);
    Object.freeze(x);
  }
  return x;
};
const doc = (id: string, kind: Doc["kind"], sections: string[], words: number): Doc => ({
  id,
  kind,
  sections,
  words,
});
const FULL_RFC = ["summary", "motivation", "design", "risks"];
const FULL_RUNBOOK = ["purpose", "steps", "rollback"];

/** Replay (training) set: the only cases diagnosis and revision may read. */
const REPLAY: readonly Doc[] = freeze([
  doc("r01", "rfc", FULL_RFC, 800),
  doc("r02", "rfc", ["summary", "motivation", "design"], 700),
  doc("r03", "rfc", ["summary", "design", "risks"], 650),
  doc("r04", "rfc", ["summary", "motivation", "design"], 900),
  doc("r05", "changelog", ["version", "changes"], 120),
  doc("r06", "changelog", ["version"], 40),
  doc("r07", "runbook", FULL_RUNBOOK, 400),
  doc("r08", "runbook", ["purpose"], 150),
  doc("r09", "memo", ["summary"], 90),
  doc("r10", "rfc", FULL_RFC, 1200),
]);
/** Held-out suite: read only by independent validation, never by diagnosis or revision. */
const HELD_OUT: readonly Doc[] = freeze([
  doc("h01", "rfc", FULL_RFC, 500),
  doc("h02", "rfc", ["summary", "motivation", "design"], 600),
  doc("h03", "changelog", ["version", "changes"], 80),
  doc("h04", "changelog", ["changes"], 30),
  doc("h05", "runbook", ["purpose", "rollback"], 300),
  doc("h06", "runbook", FULL_RUNBOOK, 350),
  doc("h07", "memo", ["summary"], 60),
  doc("h08", "memo", [], 20),
]);
const heldOutIds = new Set(HELD_OUT.map((d) => d.id));
const replayIds = new Set(REPLAY.map((d) => d.id));

/** Reference labels (the host's frozen ground truth; in a real pilot, human-reviewed). */
const REQUIRED: Readonly<Record<Doc["kind"], readonly string[]>> = freeze({
  rfc: FULL_RFC,
  runbook: FULL_RUNBOOK,
  changelog: ["version", "changes"],
  memo: ["summary"],
});
const label = (d: Doc): boolean =>
  REQUIRED[d.kind].every((s) => d.sections.includes(s)) && (d.kind !== "rfc" || d.words >= 300);

// ---- the model stand-in -------------------------------------------------------------------
let modelCalls = 0;
const MODEL_TOKENS = { tokensIn: 800, tokensOut: 200 }; // synthetic constants, not measured
/** Deterministic stand-in for a model call: answers with the reference label and counts the call. */
const standIn = (d: Doc): boolean => {
  modelCalls++;
  return label(d);
};

// ---- procedure versions -------------------------------------------------------------------
/** A versioned applicability condition with its code procedure (a required-section rule). */
interface Condition {
  id: string;
  version: number;
  when: { kind: Doc["kind"] };
  required: string[];
}
interface ProcedureVersion {
  name: string;
  conditions: Condition[];
  fallback: "model";
  /** sha256 of the canonical JSON of conditions + fallback; 64 hex, the shape Experimentation accepts as a candidate SHA. */
  identity: string;
}
const canonical = (x: unknown): string =>
  Array.isArray(x)
    ? `[${x.map(canonical).join(",")}]`
    : typeof x === "object" && x !== null
      ? `{${Object.keys(x)
          .sort()
          .map((k) => `${JSON.stringify(k)}:${canonical((x as Record<string, unknown>)[k])}`)
          .join(",")}}`
      : JSON.stringify(x);
const version = (name: string, conditions: Condition[]): ProcedureVersion => {
  const body = { interpreter: "required-sections/1", conditions, fallback: "model" as const };
  const identity = createHash("sha256").update(canonical(body)).digest("hex");
  return freeze({ name, conditions, fallback: "model", identity });
};

interface Trace {
  case: string;
  identity: string;
  condition: string | null; // "<id>@<version>" or null when the fallback answered
  route: "code" | "fallback";
  decision: boolean;
}
interface Run {
  identity: string;
  traces: Trace[];
  calls: number;
}
/** One run of one fixed version over a set; the version object is frozen, so it cannot change mid-run. */
function run(v: ProcedureVersion, cases: readonly Doc[]): Run {
  assert.ok(Object.isFrozen(v) && Object.isFrozen(v.conditions));
  const before = modelCalls;
  const traces = cases.map((d): Trace => {
    const c = v.conditions.find((x) => x.when.kind === d.kind);
    return c
      ? {
          case: d.id,
          identity: v.identity,
          condition: `${c.id}@${c.version}`,
          route: "code",
          decision: c.required.every((s) => d.sections.includes(s)),
        }
      : {
          case: d.id,
          identity: v.identity,
          condition: null,
          route: "fallback",
          decision: standIn(d),
        };
  });
  return { identity: v.identity, traces, calls: modelCalls - before };
}
const failures = (r: Run, cases: readonly Doc[]): string[] =>
  r.traces
    .filter((t) => t.decision !== label(cases.find((d) => d.id === t.case)!))
    .map((t) => t.case);

// ---- diagnosis and revision (replay only) ----------------------------------------------------
/** Everything diagnosis and revision are given; checked below to hold no held-out id. */
const revisionInputs: unknown[] = [];
function replayOnly(cases: readonly Doc[], traces: readonly Trace[]): void {
  for (const id of [...cases.map((d) => d.id), ...traces.map((t) => t.case)])
    if (!replayIds.has(id)) throw new Error(`diagnosis may read replay cases only, got ${id}`);
}
interface Diagnosis {
  condition: string;
  addRequired: string[];
  from: string[];
}
/** Code-routed false positives on replay: sections every complete doc of the condition has and no false positive has. */
function diagnose(v: ProcedureVersion, r: Run, cases: readonly Doc[]): Diagnosis[] {
  replayOnly(cases, r.traces);
  revisionInputs.push({ identity: v.identity, traces: r.traces, cases: cases.map((d) => d.id) });
  const out: Diagnosis[] = [];
  for (const c of v.conditions) {
    const routed = cases.filter((d) => d.kind === c.when.kind);
    const fp = routed.filter((d) => {
      const t = r.traces.find((x) => x.case === d.id)!;
      return t.route === "code" && t.decision && !label(d);
    });
    if (fp.length === 0) continue;
    const complete = routed.filter(label);
    const add = complete[0]!.sections.filter(
      (s) =>
        complete.every((d) => d.sections.includes(s)) && !fp.some((d) => d.sections.includes(s)),
    );
    out.push({ condition: c.id, addRequired: add.sort(), from: fp.map((d) => d.id) });
  }
  return out;
}
/** The smallest required-section rule that separates the replay docs of one kind (overfits by design). */
function learnRule(kind: Doc["kind"], cases: readonly Doc[]): string[] {
  replayOnly(cases, []);
  const routed = cases.filter((d) => d.kind === kind);
  revisionInputs.push({ learn: kind, cases: routed.map((d) => d.id) });
  const complete = routed.filter(label);
  const incomplete = routed.filter((d) => !label(d));
  const common = complete[0]!.sections.filter((s) => complete.every((d) => d.sections.includes(s)));
  const seen = common.filter((s) => incomplete.some((d) => d.sections.includes(s)));
  const cut = common.filter((s) => incomplete.every((d) => !d.sections.includes(s))).sort()[0]!;
  return [...seen, cut].sort();
}

// ---- held-out validation through compareRuns ----------------------------------------------
const kanbanMethod = kanban();
const emptyState = init({ methodology: kanbanMethod, config: {}, now: T0 }).state;
const variantOf = (v: ProcedureVersion) => `${v.name}-${v.identity.slice(0, 12)}`;
/** One finished run state per decision: the trace as evidence, one accounting line per decision. */
function runState(t: Trace): WorkflowState {
  let s = addItem(emptyState, { id: t.case, title: `check ${t.case}` }, "human", T0);
  s = addEvidence(
    s,
    t.case,
    { kind: "procedure-trace", ref: `trace:${t.identity}:${t.case}`, by: "worker", data: { ...t } },
    T0,
  );
  // A real host records accounting through complete(); the figures here are synthetic.
  const tokens = t.route === "fallback" ? MODEL_TOKENS : { tokensIn: 0, tokensOut: 0 };
  return {
    ...s,
    accounting: [
      {
        item: t.case,
        role: "worker",
        model: t.route === "fallback" ? "model-stand-in" : `code:${t.condition}`,
        ...tokens,
        durationMs: 0, // latency is not measured in this pilot
        startedAt: T0,
        endedAt: T0,
      },
    ],
  };
}
const records = (v: ProcedureVersion, r: Run): RunRecord[] =>
  r.traces.map((t) => ({
    variant: variantOf(v),
    scenario: t.case,
    passed: t.decision === label(HELD_OUT.find((d) => d.id === t.case)!),
    state: runState(t),
  }));
/** Independent validation: the incumbent and the candidate on the whole held-out suite; every held-out case is must-pass. */
function validate(incumbent: ProcedureVersion, candidate: ProcedureVersion) {
  const a = run(incumbent, HELD_OUT);
  const b = run(candidate, HELD_OUT);
  return {
    calls: { incumbent: a.calls, candidate: b.calls },
    result: compareRuns([...records(incumbent, a), ...records(candidate, b)], {
      baseline: variantOf(incumbent),
      mustPass: [...heldOutIds],
    }),
  };
}

// ---- the pilot ------------------------------------------------------------------------------
// 1. Baseline: every case goes to the model stand-in.
const v0 = version("v0", []);
const baselineReplay = run(v0, REPLAY);
assert.equal(baselineReplay.calls, REPLAY.length);
assert.deepEqual(failures(baselineReplay, REPLAY), []);

// 2. First conditional version: rfc and changelog in code, everything else falls back.
const v1 = version("v1", [
  { id: "rfc", version: 1, when: { kind: "rfc" }, required: ["design", "motivation", "summary"] },
  { id: "changelog", version: 1, when: { kind: "changelog" }, required: ["changes", "version"] },
]);
assert.notEqual(v1.identity, v0.identity);
assert.equal(version("v1", v1.conditions).identity, v1.identity); // deterministic identity
const r1 = run(v1, REPLAY);
assert.ok(r1.traces.every((t) => t.identity === v1.identity)); // fixed within the run
assert.equal(r1.traces.length, REPLAY.length); // one trace per decision
assert.equal(r1.calls, 3); // r07, r08 (runbook) and r09 (memo) are unsupported: fallback
assert.deepEqual(failures(r1, REPLAY), ["r02", "r04"]);

// 3. Diagnosis from replay failures only.
const diagnosis = diagnose(v1, r1, REPLAY);
assert.deepEqual(diagnosis, [{ condition: "rfc", addRequired: ["risks"], from: ["r02", "r04"] }]);

// 4. Two candidate revisions, made between runs.
const rfc2: Condition = {
  ...v1.conditions[0]!,
  version: 2,
  required: [...v1.conditions[0]!.required, ...diagnosis[0]!.addRequired].sort(),
};
const v2a = version("v2a", [rfc2, v1.conditions[1]!]); // targeted: the diagnosed condition only
const v2b = version("v2b", [
  rfc2,
  v1.conditions[1]!,
  { id: "runbook", version: 1, when: { kind: "runbook" }, required: learnRule("runbook", REPLAY) },
]); // broader: also moves runbooks from the model to a rule learned from two replay runbooks
assert.deepEqual(v2b.conditions[2]!.required, ["purpose", "rollback"]);
assert.deepEqual(failures(run(v2a, REPLAY), REPLAY), []);
assert.deepEqual(failures(run(v2b, REPLAY), REPLAY), []); // both look perfect on replay

// No held-out case id reached diagnosis or revision.
const seen = JSON.stringify([revisionInputs, diagnosis, v2a, v2b]);
for (const id of heldOutIds) assert.ok(!seen.includes(`"${id}"`), `held-out ${id} leaked`);

// 5. Independent held-out validation with compareRuns; the incumbent is v0.
const rejected = validate(v0, v2b);
assert.equal(rejected.result.winner, null);
const b = rejected.result.variants.find((x) => x.variant === variantOf(v2b))!;
assert.equal(b.eligible, false);
assert.deepEqual(b.regressions, ["h05"]); // runbook without steps judged complete
assert.match(rejected.result.reason, /^must-pass regression: v2b-/);

const promoted = validate(v0, v2a);
assert.equal(promoted.result.winner, variantOf(v2a));
const a = promoted.result.variants.find((x) => x.variant === variantOf(v2a))!;
assert.equal(a.passRate, 1);
assert.deepEqual(a.regressions, []);
assert.deepEqual(promoted.calls, { incumbent: 8, candidate: 4 }); // runbooks and memos fall back
assert.equal(a.mean.tokens, 500); // synthetic: 4 of 8 decisions at 1,000 tokens

// The active version is a working agreement (carried into every brief's invariants); promotion and
// rollback replace it, and the engine records each replacement as an agreement.retired event.
const active = (v: ProcedureVersion) => `procedure-version ${v.identity}`;
let registry = applyAgreement(emptyState, { text: active(v0) }, "human", T1);
registry = applyAgreement(registry, { text: active(v2a), replaces: active(v0) }, "human", T2);
assert.deepEqual(registry.agreements, [active(v2a)]);

// 6. Rollback: a later reviewed case shows v2a wrong where the model is right (a short rfc).
const live = freeze(doc("l01", "rfc", FULL_RFC, 120));
const liveRun = run(v2a, [live]);
assert.equal(liveRun.traces[0]!.decision, true);
assert.equal(label(live), false);
const retired = registry.events.filter((e) => e.type === "agreement.retired");
const previous = (retired.at(-1)!.payload as { text: string }).text;
assert.equal(previous, active(v0));
registry = applyAgreement(registry, { text: previous, replaces: active(v2a) }, "human", T3);
assert.deepEqual(registry.agreements, [active(v0)]);
const restored = [v0, v1, v2a, v2b].find((v) => registry.agreements.includes(active(v)))!;
assert.equal(restored.identity, v0.identity);
const afterRollback = run(restored, [live]);
assert.equal(afterRollback.traces[0]!.route, "fallback");
assert.equal(afterRollback.traces[0]!.decision, label(live));
// Every stand-in call of the whole pilot, evolution and validation runs included.
assert.equal(modelCalls, 40);

console.log(
  JSON.stringify({
    synthetic: true,
    versions: Object.fromEntries([v0, v1, v2a, v2b].map((v) => [v.name, v.identity.slice(0, 12)])),
    replayFailures: { v1: failures(r1, REPLAY) },
    diagnosis,
    rejected: { variant: variantOf(v2b), reason: rejected.result.reason },
    promoted: { variant: variantOf(v2a), modelCalls: promoted.calls },
    rolledBackTo: restored.name,
    totalStandInCalls: modelCalls,
  }),
);
