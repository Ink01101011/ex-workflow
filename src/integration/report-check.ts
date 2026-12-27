// ADLC C3 (ex-workflow #62, docs/adlc/specs/C3-spec.md section 6, "decideIngest" steps 2 to 4): what a
// receipt says about an attempt. The report is untrusted; only a report of exactly this attempt may
// end it, and only the commit and artifact that the host itself found may vouch for it (D11).
import { rejection } from "../common/adlc/checked.ts";
import { plainCopy, readEvidenceBook } from "../common/adlc/evidence-book.ts";
import { checkReport } from "../common/adlc/report.ts";
import type {
  Checked,
  DispatchEnvelope,
  ExecutionReport,
  Rejection,
  Usage,
} from "../common/adlc/types.ts";
import type { WorkflowState } from "../core/types.ts";
import { acceptExecution, EVIDENCE_KEY, recordSubject } from "../interface/evidence-state.ts";
import { readExt } from "../interface/ext.ts";
import { readContractDocument } from "../schema/adlc.ts";
import { envelopeOf, setupOf } from "./current.ts";
import type { UseInput } from "./options.ts";
import type { Receipt } from "./ports.ts";
import type { Attempt, Refusal } from "./record.ts";

export type ReportReading =
  /** the evidence book took it; how the run ended is in the report */
  | { kind: "accepted"; report: ExecutionReport }
  /** a report of this attempt, whose evidence does not count */
  | { kind: "not-accepted"; report: ExecutionReport; usage: Usage; refusals: Refusal[] }
  /** no report of this attempt */
  | { kind: "foreign"; refusals: Refusal[] };

interface Document {
  receipt: Receipt;
  report: ExecutionReport;
  dispatch: DispatchEnvelope;
}
type Expected = Parameters<typeof checkReport>[1]["expected"];

/** Stands for "no subject": no evidence can match it, and the run is not accepted then anyway. */
const NO_SUBJECT: Expected = {
  commit: "0".repeat(40),
  artifactDigest: `sha256:${"0".repeat(64)}`,
};

/** The run is over, but its evidence does not count. Any other refusal: no report of this attempt. */
function aboutEvidence({ code, path }: Rejection): boolean {
  return (
    code === "stale-evidence" ||
    code === "wrong-artifact" ||
    // a closed item takes no evidence any more; the report is still one of this attempt
    path === "/item/status" ||
    /^\/(evidence|scope|subject)(\/|$)/.test(path)
  );
}

/**
 * Figures count only when the reporting trusted host stands for them, also estimated ones, and when
 * the book can hold their sum.
 */
function attested({ usage, reportedBy }: ExecutionReport, trusted: readonly string[]): Usage {
  const { hostId } = reportedBy;
  const from = usage.provenance;
  if (usage.kind === "unknown") return usage;
  const attests = from.source === "host" && from.hostId === hostId && trusted.includes(hostId);
  if (attests && Number.isSafeInteger(usage.tokensIn + usage.tokensOut)) return usage;
  const reason = attests
    ? "the sum of the tokens is too large to be true"
    : "the figures are not attested by the reporting host";
  return { kind: "unknown", reason, provenance: { source: "host", hostId } };
}

/** Reads the document and rebuilds the dispatch it has to answer. */
function documentOf<N extends string>(
  state: WorkflowState<N>,
  given: Receipt,
  attempt: Attempt,
  { options, now }: UseInput<N>,
): Checked<Document> {
  const copy = plainCopy(given);
  if (!copy.ok) return copy;
  const receipt = (copy.value ?? {}) as Receipt;
  const read = readContractDocument("ExecutionReport", receipt.report);
  if (!read.ok) return read;
  const { itemId } = attempt.ref;
  const item = state.items[itemId]!;
  // an item that went on has another role or none; the run was briefed for the role of the attempt
  const then = { ...state, items: { ...state.items, [itemId]: { ...item, role: attempt.role } } };
  try {
    const dispatch = envelopeOf(then, setupOf(options, now), attempt);
    const report = { ...read.value, usage: attested(read.value, options.trustedHosts) };
    return { ok: true, value: { receipt, report, dispatch } };
  } catch (error) {
    const why = `the dispatch cannot be rebuilt: ${error instanceof Error ? error.message : "?"}`;
    return { ok: false, rejections: [rejection("invalid-shape", "/dispatch", why)] };
  }
}

/** Why this is no report of the attempt; empty when it is one, whatever its evidence is worth. */
function foreignTo(
  { report, dispatch }: Document,
  attempt: Pick<Attempt, "ref" | "state" | "at">,
  trustedHosts: string[],
): Rejection[] {
  if (report.state === "issued" || report.state === "running")
    return [rejection("unsupported-transition", "/state", `a ${report.state} run has not ended`)];
  const { ref, state, at } = attempt;
  const checked = checkReport(report, {
    dispatch,
    attempt: { ref, state, at },
    trustedHosts,
    // what this makes of the evidence is not looked at
    expected: NO_SUBJECT,
  });
  if (checked.ok || checked.rejections.every(aboutEvidence)) return [];
  return checked.rejections;
}

/**
 * Records what the host found as the subject, lets #61 check the report against it, and sorts the
 * refusals. The state has the books of #61 updated; for a foreign report it is the given one.
 */
export function readReport<N extends string>(
  state: WorkflowState<N>,
  receipt: Receipt,
  attempt: Attempt,
  input: UseInput<N>,
): { state: WorkflowState<N>; reading: ReportReading } {
  const foreign = (refusals: Refusal[]) => ({
    state,
    reading: { kind: "foreign" as const, refusals },
  });
  const read = documentOf(state, receipt, attempt, input);
  if (!read.ok) return foreign(read.rejections);
  const { report, dispatch } = read.value;
  const { artifact, scope } = read.value.receipt;
  const { trustedHosts } = input.options;
  const { ref, actor, role, state: attemptState, at } = attempt;

  const subject: Checked<WorkflowState<N>> = artifact
    ? recordSubject(
        state,
        {
          item: ref.itemId,
          commit: artifact.commit,
          artifactDigest: artifact.artifactDigest,
          hostId: artifact.hostId,
          stage: stageOf(state, ref.itemId, artifact),
          by: { actor, role },
        },
        trustedHosts,
        input.now,
      )
    : {
        ok: false,
        rejections: [
          rejection("invalid-shape", "/subject", "the host did not say what the run left behind"),
        ],
      };
  const strange = foreignTo(read.value, attempt, trustedHosts);
  if (strange.length) return foreign(strange);
  const notAccepted = (s: WorkflowState<N>, refusals: Refusal[]) => ({
    state: s,
    reading: { kind: "not-accepted" as const, report, usage: report.usage, refusals },
  });
  // an older subject must not vouch for this run
  if (!subject.ok) return notAccepted(state, subject.rejections);

  const accepted = acceptExecution(
    subject.value,
    report,
    {
      dispatch,
      attempt: { ref, state: attemptState, at },
      trustedHosts,
      ...(scope === undefined ? {} : { scope }),
    },
    input.now,
  );
  if (accepted.ok) return { state: accepted.value.state, reading: { kind: "accepted", report } };
  return accepted.rejections.every(aboutEvidence)
    ? notAccepted(subject.value, accepted.rejections)
    : foreign(accepted.rejections);
}

/** A check after the merge must not take `integrated` back. */
function stageOf(
  state: WorkflowState<string>,
  itemId: string,
  { commit, artifactDigest }: NonNullable<Receipt["artifact"]>,
): "delivered" | "integrated" {
  const book = readEvidenceBook(readExt(state, EVIDENCE_KEY), state.events);
  const items = book.ok ? book.value.items : {};
  const current = Object.hasOwn(items, itemId) ? items[itemId]!.subjects.at(-1) : undefined;
  if (!current || current.commit !== commit || current.artifactDigest !== artifactDigest)
    return "delivered";
  return current.stage;
}

/**
 * What a run used, by a receipt that came after its attempt had ended. Nothing else of the report is
 * looked at; undefined when it is no report of this attempt.
 */
export function readLateUsage<N extends string>(
  state: WorkflowState<N>,
  receipt: Receipt,
  attempt: Attempt,
  input: UseInput<N>,
): Usage | undefined {
  const read = documentOf(state, receipt, attempt, input);
  if (!read.ok) return undefined;
  // as it was before somebody gave it up
  const then = { ref: attempt.ref, state: "running" as const, at: attempt.startedAt! };
  return foreignTo(read.value, then, input.options.trustedHosts).length
    ? undefined
    : read.value.report.usage;
}

const isClear = (word: unknown): word is "done" | "failed" => word === "done" || word === "failed";

/**
 * Each permitted effect of a run that is over gets what `said` (`receipt.effects`) says of it; no clear
 * word is `unknown`. The first clear word stays.
 */
export function withEffects(attempt: Attempt, said?: unknown): Attempt {
  if (!attempt.effects) return attempt;
  const words = (typeof said === "object" && said !== null ? said : {}) as Record<string, unknown>;
  const effects = Object.entries(attempt.effects).map(([key, effect]) => {
    const word = Object.hasOwn(words, key) ? words[key] : undefined;
    const known = [effect.result, word].find(isClear);
    return [key, { ...effect, result: known ?? ("unknown" as const) }];
  });
  return { ...attempt, effects: Object.fromEntries(effects) as NonNullable<Attempt["effects"]> };
}

/** The keys of the effects that nobody knows the end of. */
export const openEffects = ({ effects = {} }: Attempt): string[] =>
  Object.keys(effects).filter((key) => !isClear(effects[key]!.result));
