// ADLC C3 (ex-workflow #62, docs/adlc/specs/C3-spec.md section 3, W4 to W8): asks the host what became of
// one running attempt, and ends it when that is known, or known to stay unknown. It never starts a run.
import { accountingKey } from "../common/adlc/ledger.ts";
import type { AttemptRef, ContractId, Timestamp } from "../common/adlc/types.ts";
import type { WorkflowState } from "../core/types.ts";
import { settleLeft } from "./charge.ts";
import { setupOf } from "./current.ts";
import { endRun, endVerify } from "./end-run.ts";
import { ingestReceipt } from "./ingest.ts";
import { checkLease } from "./fence.ts";
import type { IntegratedOptions } from "./options.ts";
import type { CancelAnswer, HostPorts, ReceiptAnswer, RunStatus } from "./ports.ts";
import {
  readRecord,
  type Answer,
  type Attempt,
  type Decision,
  type Hold,
  type Refusal,
} from "./record.ts";
import { recoverStep, type Seen } from "./recover-rules.ts";
import { endUnstarted } from "./unstarted.ts";
import { updateState } from "./update.ts";

const UNREACHABLE_MS = 900_000;
const RECEIPT_GRACE_MS = 60_000;
const UNREACHABLE = { kind: "unreachable" } as const;
type Unreachable = typeof UNREACHABLE;

const STATUS = ["running", "finished", "absent", "fenced", "unknown"];
const CANCEL = ["never-started", "stopping", "finished", "fenced", "unknown"];

/** The answer of the host; `unknown` for one that is no answer, `unreachable` for none. */
async function ask<T extends { kind: string }>(
  call: () => Promise<T>,
  kinds: string[],
): Promise<T | Unreachable | { kind: "unknown"; message: string }> {
  try {
    const answer = await call();
    const kind: unknown = answer?.kind;
    if (typeof kind === "string" && kinds.includes(kind)) return { ...answer, kind };
    return { kind: "unknown", message: "the host gave an answer that has no meaning" };
  } catch {
    return UNREACHABLE;
  }
}

/** What the facts of the host prove now about the table of an attempt; undefined when it gives none. */
async function factsFor(
  ports: Pick<HostPorts, "facts">,
  tableId: ContractId | undefined,
): Promise<{ seals: boolean; sameTable: boolean } | undefined> {
  try {
    const facts = await ports.facts();
    const same = typeof facts?.tableId === "string" && facts.tableId === tableId;
    return { seals: facts?.seals === true, sameTable: same };
  } catch {
    return undefined;
  }
}

const NOTHING_PROVEN = { seals: false, sameTable: false };
type Asked<T> = { answer: T | Unreachable; host: typeof NOTHING_PROVEN };

/** The facts are read after the answer that they vouch for, and only for one that needs them. */
async function proven<T extends { kind: string }>(
  ports: Pick<HostPorts, "facts">,
  attempt: Attempt,
  answer: T | Unreachable,
): Promise<Asked<T>> {
  if (answer.kind !== "absent" && answer.kind !== "never-started")
    return { answer, host: NOTHING_PROVEN };
  const host = await factsFor(ports, attempt.tableId);
  return host ? { answer, host } : { answer: UNREACHABLE, host: NOTHING_PROVEN };
}

/** Asks for a cancel, which seals an attempt that never started. */
export async function askCancel(
  ports: Pick<HostPorts, "runner" | "facts">,
  attempt: Attempt,
  fence: number,
  reason: string,
): Promise<Asked<CancelAnswer>> {
  const cancel = () => ports.runner.cancel(attempt.ref, fence, reason);
  return proven(ports, attempt, await ask<CancelAnswer>(cancel, CANCEL));
}

/**
 * `ingestReceipt` for a host that may answer anything: an answer without a meaning is `lost`, and
 * one that cannot be had is `unreachable`. Errors of the store go to the caller.
 */
export async function readAndIngest<N extends string>(
  ports: HostPorts<N>,
  options: IntegratedOptions<N>,
  hold: Hold | undefined,
  ref: AttemptRef,
): Promise<Awaited<ReturnType<typeof ingestReceipt>> | { ok: true; value: Unreachable }> {
  const answer = await ask<ReceiptAnswer>(
    () => ports.receipts.read(ref),
    ["none", "receipt", "lost"],
  );
  if (answer.kind === "unreachable") return { ok: true, value: UNREACHABLE };
  const junk = answer.kind === "unknown" || (answer.kind === "receipt" && !answer.receipt);
  const given: ReceiptAnswer = junk
    ? { kind: "lost", message: "the host gave no receipt" }
    : (answer as ReceiptAnswer);
  const receipts = {
    pending: (runId: ContractId) => ports.receipts.pending(runId),
    read: async () => given,
    acknowledge: (of: AttemptRef, digest: string) => ports.receipts.acknowledge(of, digest),
  };
  return ingestReceipt({ ...ports, receipts }, options, hold, ref);
}

type Bad = "unreachable" | "none";
/**
 * When a supervisor in this process first saw a bad answer that has not been put right since. By
 * runner port, which has to be the same object from call to call; it is not stored.
 */
const firstSeen = new WeakMap<object, Map<string, Partial<Record<Bad, Timestamp>>>>();

/** Makes the waits of one runner port those of another one: the same host, with other limits. */
export function shareWaits(from: object, to: object): void {
  const all = firstSeen.get(from) ?? new Map<string, Partial<Record<Bad, Timestamp>>>();
  firstSeen.set(from, all);
  firstSeen.set(to, all);
}

/** The waits of one supervisor for one attempt, during one call of `observeAttempt`. */
function waitsOf(runner: object, hold: Hold, ref: AttemptRef) {
  const all = firstSeen.get(runner) ?? new Map<string, Partial<Record<Bad, Timestamp>>>();
  firstSeen.set(runner, all);
  const key = JSON.stringify([hold.holder, accountingKey(ref)]);
  const before = all.get(key) ?? {};
  const met: Partial<Record<Bad, Timestamp>> = {};
  return {
    since(kind: string, now: Timestamp): Timestamp {
      if (kind !== "unreachable" && kind !== "none") return now;
      const first = before[kind];
      // a clock that went back starts the wait again: not too early, and not without an end
      met[kind] = first === undefined || Date.parse(first) > Date.parse(now) ? now : first;
      return met[kind];
    },
    /** An answer that did not come says nothing about a receipt that was missing. */
    keep(): void {
      if (met.unreachable && !met.none && before.none) met.none = before.none;
      all.set(key, met);
    },
    drop: () => void all.delete(key),
  };
}

const orDefault = (ms: number | undefined, otherwise: number): number =>
  typeof ms === "number" && ms >= 0 ? ms : otherwise;

const OUTDATED =
  "is out of reach: its host has seen a newer lease, so this state is an older copy, and what it says of other work may be old too";
const whyUnknown = ({ from, answer }: Seen): string => {
  if (answer.kind === "unreachable") return "was out of reach for too long";
  if (answer.kind === "none") return "ended without a receipt";
  if (answer.kind === "absent" || answer.kind === "never-started")
    return "is not known to its host, which cannot prove that it never ran";
  return from === "receipt" ? "ended, and its host lost the result" : "was lost by its host";
};

/** Ends the attempt as `unknown`; as `left` when another hand has ended the run of its item. */
function endAsUnknown<N extends string>(
  state: WorkflowState<N>,
  options: IntegratedOptions<N>,
  hold: Hold,
  why: string,
  now: Timestamp,
): Decision<Attempt, N> {
  const held = heldBy(state, hold);
  if (!held.ok) return { answer: held };
  const settled = settleLeft(state, now);
  const read = readRecord(settled);
  if (!read.ok) return { answer: read };
  const attempt = read.value!.attempts[hold.attemptId]!;
  if (attempt.outcome) return { state: settled, answer: { ok: true, value: attempt } };
  const end = { kind: "unknown" as const, why };
  return attempt.purpose === "verify"
    ? endVerify(settled, hold, end, now)
    : endRun(settled, setupOf(options, now).methodology, hold, end, now);
}

function heldBy(state: WorkflowState<string>, hold: Hold): Answer<Attempt> {
  const read = readRecord(state);
  if (!read.ok) return read;
  if (read.value) return checkLease(read.value, hold);
  const message = "the state has no integrated record";
  return { ok: false, refusals: [{ code: "unknown-attempt", path: "/attemptId", message }] };
}

/** Another runner is at work on it: nothing to report. */
export const isLetGo = (refusals: Refusal[]): boolean =>
  refusals.length > 0 && refusals.every((r) => r.code === "stale-lease" || r.code === "conflict");

/**
 * One look at an attempt that the caller holds. `running`: its host says that it runs; `waiting`: its
 * end is not known yet. Both times the caller asks again later. `let-go`: another one has it. A
 * refusal leaves it running and held.
 */
export async function observeAttempt<N extends string>(
  ports: HostPorts<N>,
  options: IntegratedOptions<N>,
  hold: Hold,
): Promise<Answer<"running" | "waiting" | "ended" | "let-go">> {
  const { runner, store, clock } = ports;
  const held = heldBy((await store.load()).state, hold);
  if (!held.ok) return isLetGo(held.refusals) ? { ok: true, value: "let-go" } : held;
  const attempt = held.value;
  const { ref, lease, cancel } = attempt;
  const waits = waitsOf(runner, hold, ref);
  const limits = {
    unreachableMs: orDefault(options.unreachableMs, UNREACHABLE_MS),
    receiptGraceMs: orDefault(options.receiptGraceMs, RECEIPT_GRACE_MS),
  };
  const step = (seen: Seen, host = NOTHING_PROVEN) => {
    const now = clock.now();
    const since = waits.since(seen.answer.kind, now);
    return recoverStep(attempt, seen, { now, since }, limits, host);
  };
  const over = (answer: Answer<unknown>): Answer<"ended" | "let-go"> => {
    if (!answer.ok && !isLetGo(answer.refusals)) return answer;
    waits.drop();
    return { ok: true, value: answer.ok ? "ended" : "let-go" };
  };

  const status = () => runner.status(ref, lease!.token);
  const first = await proven(ports, attempt, await ask<RunStatus>(status, STATUS));
  let seen: Seen = { from: "status", answer: first.answer };
  let action = step(seen, first.host);
  if (action === "seal") {
    const reason = cancel?.reason ?? "it was launched, and its host does not know it";
    const second = await askCancel(ports, attempt, lease!.token, reason);
    seen = { from: "cancel", answer: second.answer };
    action = step(seen, second.host);
  }
  // the lease is saved before the host hears of its fence: with a lease that is still ours, the state is
  // older than what the host has seen. Each write below loads the state again, and lets go otherwise
  const outdated = action === "let-go";
  if (outdated) action = "end-unknown";
  if (action === "end-unstarted") {
    const why = "never started: its host has sealed it";
    const end = { outcome: "never-started" as const, why, ask: cancel !== undefined };
    const { attemptId } = hold;
    return over(
      await updateState(store, (s) => endUnstarted(s, attemptId, hold, end, clock.now())),
    );
  }
  // a receipt that is there wins over whatever else the host says
  if (action === "read-receipt" || action === "end-unknown") {
    const read = await readAndIngest(ports, options, hold, ref);
    if (!read.ok) return over(read);
    const { kind } = read.value;
    const none = kind === "none" || kind === "ignored";
    if (!none && kind !== "lost" && kind !== "unreachable") return over(read);
    // "none" adds nothing to an answer that already ends the attempt
    if (action === "read-receipt" || kind === "unreachable") {
      seen = { from: "receipt", answer: { kind: none ? "none" : kind } };
      action = step(seen);
    }
  }
  if (action === "end-unknown") {
    const why = outdated ? OUTDATED : whyUnknown(seen);
    return over(await updateState(store, (s) => endAsUnknown(s, options, hold, why, clock.now())));
  }
  if (action !== "let-go") {
    waits.keep();
    return { ok: true, value: action === "supervise" ? "running" : "waiting" };
  }
  waits.drop();
  return { ok: true, value: "let-go" };
}
