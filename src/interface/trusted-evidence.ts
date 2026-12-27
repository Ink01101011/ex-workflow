// Policy `withTrustedEvidence` (ADLC C5, ex-workflow #61, docs/adlc/specs/C5-spec.md section 7): a
// guarded gate opens only on accepted, fresh evidence of the evidence book, at high risk also on an
// independent review. It only adds: what the wrapped methodology refuses stays refused.
import { EVIDENCE_ITEM_FIELDS, failsKind } from "../common/adlc/acceptance.ts";
import { readEvidenceBook, type ArtifactSubject } from "../common/adlc/evidence-book.ts";
import { isRiskData, riskEscalation, type RiskLevel } from "../common/risk/escalation.ts";
import { RISK_LEVELS } from "../common/risk/options.ts";
import { fail } from "../core/errors.ts";
import { eventIndex } from "../core/event-index.ts";
import { checkGate } from "../core/gates.ts";
import { appendEvent } from "../core/state.ts";
import type {
  Action,
  GateEscalation,
  Handoff,
  Methodology,
  PendingHuman,
  Violation,
  WorkItem,
  WorkflowState,
} from "../core/types.ts";
import { violation } from "../core/violation.ts";
import { changesConfig, changesPlan } from "./config-events.ts";
import { assessorIn, independentIn } from "./evidence-independence.ts";
import {
  EVIDENCE_KEY,
  trustedEvidence,
  type FailedRun,
  type TrustedItem,
} from "./evidence-state.ts";
import { readExt } from "./ext.ts";
import {
  gateSettings,
  trustedOptions,
  type TrustedEvidenceOptions,
  type TrustedEvidenceSettings,
} from "./trusted-evidence-options.ts";
import { always, guardedGateOf, itemOf, payloadOf } from "./untrusted-passes.ts";

export type { TrustedEvidenceOptions } from "./trusted-evidence-options.ts";

type State = WorkflowState<string>;
/** What a gate was judged on: `problems` is empty exactly when the evidence is good. */
interface Judgement {
  gate: string;
  problems: Violation[];
  reports: string[];
  subject?: ArtifactSubject;
}

const RULE = "trusted-evidence";
const ASSESSMENT = "risk-assessment";
/** The verdicts that do not ask to pass a gate; every other one is judged. */
const STAYS: readonly unknown[] = ["rework", "blocked", "escalate", "partial"];

const isObj = (x: unknown): x is Record<string, unknown> =>
  typeof x === "object" && x !== null && !Array.isArray(x);
const stageIn = (x: unknown): unknown => (isObj(x) ? x.stage : undefined);

function missingGates(state: State, o: TrustedEvidenceSettings): Violation[] {
  return o.gates
    .filter((id) => !state.stages.some((s) => s.gate?.id === id))
    .map((id) =>
      violation(
        RULE,
        `no stage has the guarded gate "${id}"`,
        "guard a gate that a stage has; the gate of a phase cannot be guarded here",
      ),
    );
}

/**
 * Position of the last change after which an assessment of the item may be out of date (spec 3.2).
 * The caller has read the book, which refuses an event of these kinds that cannot be read.
 */
function lastChange(state: State, id: string, subject: ArtifactSubject): number {
  let last = subject.seq;
  for (const e of state.events) {
    const { type, seq, payload } = e;
    const p = payloadOf(e);
    if (
      changesConfig({ type, payload }) ||
      changesPlan({ type, payload }, id) ||
      (type === "item.rework" && p.id === id) ||
      (type === "gate.failed" && p.item === id) ||
      (type === "item.edited" &&
        p.id === id &&
        (p.changed as string[]).some((k) => EVIDENCE_ITEM_FIELDS.includes(k))) ||
      (type === "repo.changed" && p.revision !== subject.commit)
    )
      last = Math.max(last, seq);
  }
  return last;
}

/** Does an assessment that names what was assessed name another thing than the subject? */
const ofAnother = (data: unknown, { commit, artifactDigest }: ArtifactSubject): boolean =>
  isObj(data) &&
  data.subject !== undefined &&
  data.subject !== commit &&
  data.subject !== artifactDigest;

/**
 * The risk assessments made of the item as it is now, by a role that made nothing of it: only these
 * may lower the level (D41, D41a).
 */
function currentAssessments(
  state: State,
  item: WorkItem,
  o: TrustedEvidenceSettings,
  subject: ArtifactSubject | undefined,
) {
  if (!subject || !item.evidence.some((e) => e.kind === ASSESSMENT)) return [];
  const book = readEvidenceBook(readExt(state, EVIDENCE_KEY), state.events);
  // a subject comes from the entry of the item
  if (!book.ok) return [];
  // a further review of the settings frees nobody here, or adding one would let a helper say low
  const mayLower = assessorIn(state, item, book.value.items[item.id]!, o.review.kind);
  const after = lastChange(state, item.id, subject);
  const at = eventIndex(state).evidence.get(item.id) ?? [];
  // entries and events have the same order; an entry without its event has no position
  const first = item.evidence.length - at.length;
  return item.evidence.filter((e, i) => {
    const event = state.events[at[i - first] ?? -1];
    const { kind, ref } = payloadOf(event);
    const own = e.kind === ASSESSMENT && kind === e.kind && ref === e.ref;
    return own && event!.seq > after && !ofAnother(e.data, subject) && mayLower(e.by);
  });
}

/** Why the item counts as high risk at the gate, and the level found (D41). */
function riskOf(
  state: State,
  item: WorkItem,
  gate: string,
  o: TrustedEvidenceSettings,
  subject: ArtifactSubject | undefined,
) {
  const asked = { id: gate, requires: [], evidence: [], onFail: { action: "block" as const } };
  const evidence = currentAssessments(state, item, o, subject);
  // without an assessment that counts this says critical
  const found = riskEscalation(state, { ...item, evidence }, asked, { gates: [gate] });
  // whoever names a danger or a higher level is heard, however old and whoever it is
  const all: unknown[] = item.evidence.filter((e) => e.kind === ASSESSMENT).map((e) => e.data);
  const named = all.filter(isRiskData).map((d) => d.level);
  const levels = [found!.reason.level as RiskLevel, ...named];
  const level = RISK_LEVELS.filter((l) => levels.includes(l)).at(-1)!;
  const factor = all
    .flatMap((d) => (isObj(d) && Array.isArray(d.factors) ? d.factors : []))
    .find((f) => o.highRisk.irreversibleFactors.includes(f as string)) as string | undefined;
  const high = factor !== undefined || o.highRisk.levels.includes(level);
  return { level, factor: factor ?? null, high };
}

/**
 * Whose review of a further kind is independent. A run sent into the author's run for this kind alone
 * makes nobody an author here; for every other review and for the risk it does, or one more review in
 * the settings would make a helper independent (D34b).
 */
function reviewerOf(state: State, item: WorkItem, kind: string) {
  const book = readEvidenceBook(readExt(state, EVIDENCE_KEY), state.events);
  // the caller has read the evidence of the item from it
  if (!book.ok) return () => false;
  return independentIn(state, item, book.value.items[item.id]!, kind);
}

const rankOf = (level: RiskLevel) => RISK_LEVELS.indexOf(level);

/** Does a requirement hold that is asked from this level on? High risk by a factor is at least high. */
const askedFrom = (from: RiskLevel, risk: { level: RiskLevel; high: boolean }): boolean =>
  rankOf(from) <= rankOf(risk.level) || (risk.high && rankOf(from) <= rankOf("high"));

/** One run that speaks for or against a kind; without `item` it ended badly and brought none of it. */
type Voice = Pick<FailedRun, "report" | "dispatched" | "stale"> & { item?: TrustedItem };

/**
 * Did a run that was sent for this review end against the item? A crash, a timeout or a cancel says
 * nothing of it. When nobody knows what the run was sent for, the evidence it brought tells (D35c).
 */
const failedLook = ({ report, kinds }: FailedRun, kind: string): boolean =>
  (report.outcome === "failed" || report.outcome === "inconclusive") &&
  (kinds ? kinds.includes(kind) : report.evidence.some((e) => e.kind === kind));

/** What is wrong with the evidence that decides for its kind; undefined when it is good. */
function flaw(x: TrustedItem, o: TrustedEvidenceSettings): string | undefined {
  const { report, evidence } = x;
  const host = [report.hostId, evidence.hostId, evidence.verifier.hostId].find(
    (h) => !o.trustedHosts.includes(h),
  );
  if (host !== undefined) return `comes from host "${host}", which is not trusted`;
  if (evidence.result !== "succeeded") return `says ${evidence.result}`;
  // evidence can say succeeded inside a run that failed or timed out
  return report.outcome === "succeeded" ? undefined : `is of a run that ended ${report.outcome}`;
}

/** The evidence of the item for a guarded gate, with the item placed in `stage`. */
function judge(
  state: State,
  item: WorkItem,
  stage: string,
  gate: string,
  o: TrustedEvidenceSettings,
): Judgement {
  const problems = missingGates(state, o);
  const reports = new Set<string>();
  const bad = (what: string, fix: string) =>
    problems.push(violation(RULE, `gate "${gate}" on "${item.id}": ${what}`, fix, item.id));
  const read = trustedEvidence(state, item, stage, o.review.kind);
  if (!read.ok) {
    const why = read.rejections.map((r) => `${r.path} ${r.message}`).join("; ");
    bad(`the evidence cannot be read: ${why}`, "repair the evidence book or the event it names");
    return { gate, problems, reports: [] };
  }
  const { subject, items, failed } = read.value;
  if (!subject) {
    bad("no commit and artifact are recorded", "record the subject, then verify it");
    return { gate, problems, reports: [] };
  }
  if (o.integratedGates.includes(gate) && subject.stage !== "integrated")
    bad("the artifact is not integrated", "integrate it, record the subject and verify it again");

  /** The run dispatched last decides for a kind; when it is stale no older one does (D35). */
  const deciding = (kind: string): TrustedItem | undefined => {
    const voices: Voice[] = [
      ...items.filter((x) => x.evidence.kind === kind).map((x) => ({ ...x, item: x })),
      ...failed.filter((f) => failsKind(f.report, f.kinds, kind)),
    ];
    // no two runs have one position; of two results of one run the last is taken
    const last = voices.reduce<Voice | undefined>(
      (a, b) => (a && a.dispatched > b.dispatched ? a : b),
      undefined,
    );
    let why: string | undefined;
    if (!last) why = "is missing";
    else if (last.stale.length) why = `is stale (${last.stale.join(", ")})`;
    else if (!last.item) why = `is missing: the last run ended ${last.report.outcome}`;
    else why = flaw(last.item, o);
    if (why !== undefined) {
      bad(`accepted evidence "${kind}" ${why}`, `run "${kind}" on the current artifact`);
      return undefined;
    }
    reports.add(last!.report.id);
    return last!.item;
  };
  /**
   * A kind this level does not ask for: a failure still counts, whatever artifact it was of and
   * whatever was recorded since, until a newer run on the present commit and artifact that is `good`
   * answers it (D35b). `ended`: runs that count as a failure whatever their evidence says.
   */
  const unanswered = (
    kind: string,
    good: (x: TrustedItem) => boolean,
    ended: readonly FailedRun[] = [],
  ): void => {
    const answers = (x: TrustedItem) =>
      x.report.commit === subject.commit &&
      x.report.artifactDigest === subject.artifactDigest &&
      flaw(x, o) === undefined &&
      good(x);
    const looks = [
      ...items
        .filter((x) => x.evidence.kind === kind)
        .map((x) => ({ ...x, against: x.evidence.result !== "succeeded" }))
        .filter((x) => x.against || answers(x)),
      ...ended.map((f) => ({ ...f, against: true })),
    ];
    const last = looks.reduce<(typeof looks)[number] | undefined>(
      (a, b) => (a && a.dispatched > b.dispatched ? a : b),
      undefined,
    );
    if (!last?.against) return;
    const { id, outcome, evidence } = last.report;
    const said = evidence.filter((e) => e.kind === kind).at(-1)?.result ?? "nothing";
    bad(
      `"${kind}" says ${said} in run "${id}", which ended ${outcome}, and no newer run answers it`,
      `run "${kind}" on the current artifact`,
    );
  };
  const risk = riskOf(state, { ...item, stage }, gate, o, subject);
  for (const { kind, harness, from } of o.checks) {
    if (!askedFrom(from ?? "low", risk)) {
      unanswered(kind, (x) => harness.includes(x.evidence.harnessDigest ?? ""));
      continue;
    }
    const x = deciding(kind);
    if (x && !harness.includes(x.evidence.harnessDigest ?? ""))
      bad(`"${kind}" ran on a harness that is not pinned`, "run it with a pinned harness");
  }
  const { review } = o;
  // the main review is asked at high risk whatever its level says
  const main = risk.high || (review.from !== undefined && askedFrom(review.from, risk));
  const further = (o.reviews ?? []).map(({ kind, from }) => {
    const mayReview = reviewerOf(state, { ...item, stage }, kind);
    const free = (x: TrustedItem) => mayReview(x.evidence.verifier);
    return { kind, asked: askedFrom(from, risk), free };
  });
  const reviews = [
    { kind: review.kind, asked: main, free: (x: TrustedItem) => x.independent },
    ...further,
  ];
  for (const { kind, asked, free } of reviews) {
    if (!asked) {
      const ended = failed.filter((f) => failedLook(f, kind));
      unanswered(kind, free, ended);
      continue;
    }
    const x = deciding(kind);
    if (x && !free(x))
      bad(
        `the review by "${x.evidence.verifier.role}" is not independent of the authors`,
        "let another role and another actor review it",
      );
  }
  return { gate, problems, reports: [...reports], subject };
}

/** Throws `gate-unmet` when a judgement has a problem: nothing of the call is stored then. */
function assertTrusted(judged: readonly Judgement[], item?: string): void {
  const all = judged.flatMap((j) => j.problems);
  if (all.length)
    fail("gate-unmet", all.map((v) => v.message).join("; "), all.map((v) => v.fix).join("; "), {
      ...(item !== undefined ? { items: [item] } : {}),
      rule: RULE,
    });
}

function recordTrusted<N extends string>(
  state: WorkflowState<N>,
  item: string,
  judged: readonly Judgement[],
  o: TrustedEvidenceSettings,
  now: string,
): WorkflowState<N> {
  let next = state;
  for (const { gate, reports, subject } of judged) {
    const payload = { item, gate, reports, subject, settings: gateSettings(o, gate) };
    next = appendEvent(next, "gate.trusted", "system", payload, now);
  }
  return next;
}

function checkAction(state: State, action: Action, o: TrustedEvidenceSettings): Violation[] {
  if (action.type === "init") return missingGates(state, o);
  if (action.type !== "item.complete") return [];
  const { handoff } = (action.payload ?? {}) as { handoff?: Handoff };
  if (STAYS.includes(handoff?.verdict)) return [];
  const item = itemOf(state, handoff?.item);
  if (!item)
    return [violation(RULE, "the completion names no item", "complete an item that exists")];
  const missing = missingGates(state, o);
  if (item.type === "question") {
    if (always(state, item, "question")) return missing;
    // its completion goes to the last stage and passes no gate on the way
    const here = Math.max(
      0,
      state.stages.findIndex((s) => s.id === item.stage),
    );
    return state.stages.slice(here).some((s) => guardedGateOf(state, s.id, o) !== undefined)
      ? [
          ...missing,
          violation(
            RULE,
            `"${item.id}" was made a question and would pass its gates unseen`,
            "give the item its former type back",
            item.id,
          ),
        ]
      : missing;
  }
  const gate = guardedGateOf(state, item.stage, o);
  return gate === undefined ? missing : judge(state, item, item.stage, gate, o).problems;
}

/** The guarded gate this completion passed, judged on what is stored now. */
function judgeCompletion(state: State, itemId: string, o: TrustedEvidenceSettings): Judgement[] {
  const { events } = state;
  let i = events.length - 1;
  while (i >= 0 && !(events[i]!.type === "item.completed" && payloadOf(events[i]).id === itemId))
    i--;
  // complete() writes item.transition, gate.passed, item.completed in this order
  const passed = events[i - 1];
  const { item: id, gate } = payloadOf(passed);
  const item = itemOf(state, itemId);
  if (passed?.type !== "gate.passed" || id !== itemId || !item) return [];
  if (!o.gates.includes(gate as string)) return [];
  const left = stageIn(payloadOf(events[i - 2]).from);
  return [judge(state, item, typeof left === "string" ? left : item.stage, gate as string, o)];
}

/**
 * The guarded gates an approval is about: the one the entry names, the one core recorded as passed
 * and the one of the stage the item left, because `raisePending` takes any gate name (N59).
 */
function judgeApproval(
  state: State,
  entry: PendingHuman,
  by: string,
  o: TrustedEvidenceSettings,
): { judged: Judgement[]; passed: boolean } {
  const { events } = state;
  let i = events.length - 1;
  while (i >= 0 && !(events[i]!.type === "pending.decided" && payloadOf(events[i]).id === entry.id))
    i--;
  const after = i < 0 ? [] : events.slice(i + 1);
  const move = after.find((e) => e.type === "item.transition" && payloadOf(e).id === entry.item);
  const { from, to } = payloadOf(move);
  const done = isObj(to) && to.status === "done";
  const left = stageIn(from) !== stageIn(to) || done ? stageIn(from) : undefined;
  const pass = after.find((e) => e.type === "gate.passed" && payloadOf(e).item === entry.item);
  const named = [guardedGateOf(state, left, o), entry.gate, payloadOf(pass).gate];
  const gates = [...new Set(named)].filter((g): g is string => o.gates.includes(g as string));
  const item = itemOf(state, entry.item);
  const judged = gates.map((gate): Judgement => {
    if (!item) {
      const why = `gate "${gate}" is guarded, but decision "${entry.id}" is about no item`;
      return {
        gate,
        problems: [violation(RULE, why, "ask about the item, or do not guard this gate")],
        reports: [],
      };
    }
    const stage = typeof left === "string" ? left : item.stage;
    const j = judge(state, item, stage, gate, o);
    const placed = { ...item, stage };
    // a question raised by hand carries no escalation, so what high risk asks is asked here too
    if (by !== "human" && riskOf(state, placed, gate, o, j.subject).high) {
      const asked = { id: gate, requires: o.highRisk.requires, evidence: [] };
      const res = checkGate(state, placed, { ...asked, onFail: { action: "block" } }, by);
      if (res.outcome !== "pass")
        j.problems.push(
          violation(
            RULE,
            `"${by}" may not approve gate "${gate}" on "${item.id}" at high risk`,
            "let a person decide",
            item.id,
          ),
        );
    }
    return j;
  });
  return { judged, passed: pass !== undefined };
}

/** A hook may return anything; core skips what is malformed, so it must not break the merge. */
const entries = <T>(x: T[] | undefined): T[] => (x === undefined || x === null ? [] : [x].flat());

/**
 * `methodology` with the policy: `complete()` and `decide()` pass a gate of `options.gates` only on
 * trusted, fresh evidence. The unwrapped methodology is not guarded; `untrustedPasses` finds what
 * went that way. Invalid options fail `invalid-input` here, once.
 */
export function withTrustedEvidence<C, N extends string>(
  methodology: Methodology<C, N>,
  options: TrustedEvidenceOptions,
): Methodology<C, N> {
  const o = trustedOptions(options, "withTrustedEvidence");
  const { afterComplete, afterDecide, escalateGate } = methodology;
  return {
    ...methodology,
    rules: [
      ...methodology.rules,
      { id: RULE, severity: "error", check: (state, action) => checkAction(state, action, o) },
    ],
    escalateGate(state, item, gate) {
      const prior = escalateGate?.call(methodology, state, item, gate);
      if (!o.gates.includes(gate.id)) return prior;
      const read = trustedEvidence(state, item, item.stage);
      const subject = read.ok ? read.value.subject : undefined;
      const { level, factor, high } = riskOf(state, item, gate.id, o, subject);
      return {
        requires: [...entries(prior?.requires), ...(high ? o.highRisk.requires : [])],
        evidence: entries(prior?.evidence),
        reason: { ...prior?.reason, "trusted-level": level, "trusted-factor": factor },
      } satisfies GateEscalation;
    },
    afterComplete(state, itemId, now) {
      const judged = judgeCompletion(state, itemId, o);
      assertTrusted(judged, itemId);
      const next = recordTrusted(state, itemId, judged, o, now);
      return afterComplete ? afterComplete.call(methodology, next, itemId, now) : next;
    },
    afterDecide(state, entry, decision, by, note, now) {
      let next = state;
      if (decision === "approve") {
        const { judged, passed } = judgeApproval(state, entry, by, o);
        assertTrusted(judged, entry.item);
        if (passed) next = recordTrusted(state, entry.item!, judged, o, now);
      }
      return afterDecide
        ? afterDecide.call(methodology, next, entry, decision, by, note, now)
        : next;
    },
  };
}
