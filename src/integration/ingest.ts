// ADLC C3 (ex-workflow #62, docs/adlc/specs/C3-spec.md section 6, "decideIngest"): a receipt of the
// host becomes state once. It is acknowledged only after the save that holds it (I10).
import { canonicalJson } from "../common/adlc/canonical.ts";
import { plainCopy } from "../common/adlc/evidence-book.ts";
import type { AttemptRef, ContractId, Digest, Timestamp } from "../common/adlc/types.ts";
import { fail } from "../core/errors.ts";
import type { WorkflowState } from "../core/types.ts";
import { readExt, writeExt } from "../interface/ext.ts";
import { untrustedPasses } from "../interface/untrusted-passes.ts";
import { noteRefused } from "./attempts.ts";
import { chargeLate, settleLeft } from "./charge.ts";
import { setupOf } from "./current.ts";
import { endRun, endVerify } from "./end-run.ts";
import { checkLease } from "./lease.ts";
import type { IntegratedOptions, UseInput } from "./options.ts";
import type { DigestPort, HostPorts, Receipt } from "./ports.ts";
import {
  readRecord,
  refused,
  writeRecord,
  type Answer,
  type Attempt,
  type Decision,
  type Hold,
} from "./record.ts";
import { readLateUsage, readReport } from "./report-check.ts";
import { updateState } from "./update.ts";

export type Ingested = {
  /**
   * `committed`: this call ended the attempt. `already`: the state has this receipt. `late`: usage
   * booked after the end. `seen`: read after the end, nothing booked. `ignored`: not a receipt of an
   * attempt of this state, or no report of it; never acknowledged.
   */
  kind: "committed" | "already" | "late" | "seen" | "ignored";
  attemptId: ContractId;
};
export interface IngestInput<N extends string> {
  options: IntegratedOptions<N>;
  /** absent for an ended attempt */
  hold?: Hold;
  ref: AttemptRef;
  receipt: Receipt;
  /** of C5's canonicalJson of the receipt */
  digest: Digest;
  sha256: DigestPort["sha256"];
  now: Timestamp;
}

const DIGEST = /^sha256:[0-9a-f]{64}$/;
const TRUST_KEY = "integrated-trust";
const REF_KEYS = ["runId", "dispatchId", "itemId", "attemptId"] as const;

function attemptAt(state: WorkflowState<string>, ref: AttemptRef): Attempt | undefined {
  const read = readRecord(state);
  const attempts = read.ok && read.value ? read.value.attempts : {};
  const attempt =
    typeof ref?.attemptId === "string" && Object.hasOwn(attempts, ref.attemptId)
      ? attempts[ref.attemptId]!
      : undefined;
  return attempt && REF_KEYS.every((k) => attempt.ref[k] === ref[k]) ? attempt : undefined;
}

/** Throws when the record cannot be read, before or after: such a state must never be saved. */
function store<N extends string>(state: WorkflowState<N>, attempt: Attempt): WorkflowState<N> {
  const read = readRecord(state);
  if (!read.ok || !read.value) throw unreadable(read);
  const { attempts } = read.value;
  const next = writeRecord(state, {
    ...read.value,
    attempts: { ...attempts, [attempt.ref.attemptId]: attempt },
  });
  const after = readRecord(next);
  if (!after.ok) throw unreadable(after);
  return next;
}
const unreadable = (read: Answer<unknown>) =>
  new TypeError(`the record cannot be read: ${read.ok ? "none" : JSON.stringify(read.refusals)}`);

/** Which guard the stored position belongs to: another guard has to look at the whole log again. */
function guardOf<N extends string>(
  { evidence, trustedHosts }: IntegratedOptions<N>,
  sha256: DigestPort["sha256"],
): Digest | undefined {
  const text = canonicalJson({ evidence, trustedHosts });
  return text.ok ? sha256(text.value) : undefined;
}

const lastSeq = (state: WorkflowState<string>) => state.events.at(-1)?.seq ?? 0;
/** A position that is still to come would hide every pass until then. */
const isAhead = (state: WorkflowState<string>, { trustSince = 0 }: { trustSince?: number }) =>
  !(trustSince <= lastSeq(state));

/**
 * The event position from which `untrustedPasses` has to look: the operator's `trustSince`, or the
 * end of the last commit after which there was none. Throws for a `trustSince` after the last event.
 */
export function trustStart<N extends string>(
  state: WorkflowState<N>,
  options: IntegratedOptions<N>,
  sha256: DigestPort["sha256"],
): number {
  const own = options.trustSince ?? 0;
  const last = lastSeq(state);
  if (isAhead(state, options))
    fail(
      "config-invalid",
      `trustSince ${own} is after the last event (seq:${last})`,
      "set it to the last position that a person has looked at",
    );
  const stored = readExt<{ upTo?: unknown; guard?: unknown } | null>(state, TRUST_KEY);
  const upTo = stored?.upTo;
  if (typeof upTo !== "number" || !Number.isSafeInteger(upTo) || upTo < 0 || upTo > last)
    return own;
  return stored?.guard === guardOf(options, sha256) ? Math.max(own, upTo) : own;
}

/** After a clean answer the next question starts here; after another one the plan has to stop (D10). */
function moveTrust<N extends string>(
  state: WorkflowState<N>,
  options: IntegratedOptions<N>,
  sha256: DigestPort["sha256"],
): WorkflowState<N> {
  const { evidence, trustedHosts } = options;
  if (evidence === "none" || isAhead(state, options)) return state;
  const since = trustStart(state, options, sha256);
  if (untrustedPasses(state, { ...evidence, trustedHosts }, since).length) return state;
  const guard = guardOf(options, sha256);
  const upTo = lastSeq(state);
  return guard === undefined ? state : writeExt(state, TRUST_KEY, { upTo, guard });
}

/** Each permitted effect gets what the receipt says of it; no clear word is `unknown`. */
function withEffects(attempt: Attempt, said: unknown): Attempt {
  if (!attempt.effects) return attempt;
  const results = (typeof said === "object" && said !== null ? said : {}) as Record<string, string>;
  const effects = Object.entries(attempt.effects).map(([key, effect]) => {
    const word = Object.hasOwn(results, key) ? results[key] : undefined;
    const result = word === "done" || word === "failed" ? word : ("unknown" as const);
    return [key, { ...effect, result }];
  });
  return { ...attempt, effects: Object.fromEntries(effects) as NonNullable<Attempt["effects"]> };
}

/** What one receipt does to the state. No `state` in the decision: there is nothing to write. */
export function decideIngest<N extends string>(
  state: WorkflowState<N>,
  input: IngestInput<N>,
): Decision<Ingested, N> {
  const { options, hold, ref, digest, sha256, now } = input;
  const attemptId = ref?.attemptId;
  const answer = (kind: Ingested["kind"], s = state): Decision<Ingested, N> => ({
    ...(s === state ? {} : { state: s }),
    answer: { ok: true, value: { kind, attemptId } },
  });
  const read = readRecord(state);
  if (!read.ok) return { answer: read };
  const before = attemptAt(state, ref);
  if (!before) return answer("ignored");
  if (typeof digest !== "string" || !DIGEST.test(digest))
    return { answer: refused("invalid-shape", "/digest", "not a sha256 digest") };
  if (before.receipt === digest || before.late === digest) return answer("already");
  const copy = plainCopy(input.receipt);
  const receipt = (copy.ok ? (copy.value ?? {}) : {}) as Receipt;
  const use: UseInput<N> = { options, now, sha256 };
  const { methodology } = setupOf(options, now);

  const settled = settleLeft(state, now);
  const attempt = attemptAt(settled, ref)!;
  if (attempt.outcome) {
    const usage = attempt.startedAt ? readLateUsage(settled, receipt, attempt, use) : undefined;
    if (!before.outcome && usage) {
      // its item left, and this receipt tells how the run ended: one commit, no open end
      const left = settleLeft(state, now, { attemptId, receipt: digest });
      return answer("committed", chargeLate(left, methodology, attemptId, usage, now));
    }
    if (attempt.late !== undefined) {
      const note = { type: "attempt.refused" as const, digest, codes: ["duplicate-usage"] };
      return answer("seen", noteRefused(settled, attemptId, note, now));
    }
    const booked =
      usage && attempt.receipt === undefined
        ? chargeLate(settled, methodology, attemptId, usage, now)
        : settled;
    const kind = booked === settled ? "seen" : "late";
    return answer(kind, store(booked, { ...attemptAt(booked, ref)!, late: digest }));
  }

  if (!hold || hold.attemptId !== attemptId || !checkLease(read.value!, hold).ok) {
    const { lease } = attempt;
    const who = lease
      ? `"${lease.holder}" supervises "${attemptId}" until ${lease.until}`
      : `nobody supervises "${attemptId}"`;
    return { answer: refused("stale-lease", "/hold", `a receipt waits, and ${who}`) };
  }
  const { state: judged, reading } = readReport(settled, receipt, attempt, use);
  if (reading.kind === "foreign") {
    const codes = reading.refusals.map((r) => r.code);
    const note = { type: "attempt.refused" as const, digest, codes };
    return answer("ignored", noteRefused(settled, attemptId, note, now));
  }
  const ready = store(judged, withEffects(attempt, receipt.effects));
  const end = { kind: "report" as const, reading, receipt: digest };
  const done =
    attempt.purpose === "verify"
      ? endVerify(ready, hold, end, now)
      : endRun(ready, methodology, hold, end, now);
  if (!done.answer.ok) return { answer: done.answer };
  return answer("committed", moveTrust(done.state!, options, sha256));
}

/** Reads the receipt of the attempt, commits it and then lets the host forget it. */
export async function ingestReceipt<N extends string>(
  ports: HostPorts<N>,
  options: IntegratedOptions<N>,
  hold: Hold | undefined,
  ref: AttemptRef,
): Promise<Answer<Ingested | { kind: "none" | "lost" }>> {
  const read = await ports.receipts.read(ref);
  if (read.kind !== "receipt") return { ok: true, value: { kind: read.kind } };
  const { receipt } = read;
  const { sha256 } = ports.digest;
  const text = canonicalJson(receipt);
  // it has no digest, so it can neither be stored nor acknowledged
  if (!text.ok) return { ok: true, value: { kind: "ignored", attemptId: ref.attemptId } };
  const digest = sha256(text.value);
  const done = await updateState(ports.store, (state) =>
    decideIngest(state, {
      options,
      ...(hold ? { hold } : {}),
      ref,
      receipt,
      digest,
      sha256,
      now: ports.clock.now(),
    }),
  );
  if (done.ok && done.value.kind !== "ignored")
    try {
      await ports.receipts.acknowledge(ref, digest);
    } catch {
      // the commit stands; the receipt stays in `pending` and is `already` the next time
    }
  return done;
}
