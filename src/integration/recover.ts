// ADLC C3 (ex-workflow #62, docs/adlc/specs/C3-spec.md sections 3, 4 and 7): what a new runner does before
// anything else. It takes over what nobody supervises, commits the receipts that wait, and finds out
// what became of the rest. It never starts a run.
import type { AttemptRef, ContractId } from "../common/adlc/types.ts";
import { boundPorts } from "./bounded.ts";
import { recordSeal } from "./charge.ts";
import { nextSeal } from "./fence.ts";
import { badHolder, takeOver } from "./lease.ts";
import { ATTEMPT_MS } from "./limits.ts";
import { askCancel, isLetGo, observeAttempt, readAndIngest, shareWaits } from "./observe.ts";
import type { IntegratedOptions } from "./options.ts";
import type { HostPorts } from "./ports.ts";
import {
  readRecord,
  refused,
  writeRecord,
  type Answer,
  type Attempt,
  type Hold,
  type IntegratedRecord,
  type Refusal,
} from "./record.ts";
import { updateState } from "./update.ts";

const LEASE_MS = 120_000;
const SKEW_MS = 30_000;

/** The attempts of the record that this holder supervises. */
const holdsOf = (record: IntegratedRecord, holder: ContractId): Hold[] =>
  Object.values(record.attempts).flatMap(({ lease, ref }) =>
    lease?.holder === holder ? [{ attemptId: ref.attemptId, holder, token: lease.token }] : [],
  );

/**
 * Takes over what nobody supervises; no record when the state has none. Nothing is remembered from call
 * to call, so a lease of a clock ahead stays: the problems name it.
 */
async function takeOverAll<N extends string>(
  { store, clock }: HostPorts<N>,
  { leaseMs = LEASE_MS, skewMs = SKEW_MS, attemptMs = ATTEMPT_MS }: IntegratedOptions<N>,
  holder: ContractId,
): Promise<Answer<{ record?: IntegratedRecord; problems: Refusal[] }>> {
  return updateState<{ record?: IntegratedRecord; problems: Refusal[] }, N>(store, (state) => {
    const read = readRecord(state);
    if (!read.ok) return { answer: read };
    if (!read.value) return { answer: { ok: true, value: { problems: [] } } };
    const times = { leaseMs, skewMs };
    const { record, problems } = takeOver(read.value, holder, clock.now(), times, { attemptMs });
    const answer = { ok: true as const, value: { record, problems } };
    return record === read.value ? { answer } : { state: writeRecord(state, record), answer };
  });
}

/** Asks the host to seal an attempt that nobody saw end, under a fence that is stored before. */
async function sealEnded<N extends string>(
  ports: HostPorts<N>,
  attempt: Attempt,
): Promise<Answer<unknown>> {
  const { store, clock } = ports;
  const { attemptId } = attempt.ref;
  const fenced = await updateState<number | undefined, N>(store, (state) => {
    const read = readRecord(state);
    if (!read.ok) return { answer: read };
    const next = nextSeal(read.value!, attemptId);
    // a receipt came, or another runner has sealed it
    if (!next.ok) return { answer: { ok: true, value: undefined } };
    const { record, fence } = next.value;
    return { state: writeRecord(state, record), answer: { ok: true, value: fence } };
  });
  if (!fenced.ok || fenced.value === undefined) return fenced;
  const fence = fenced.value;
  const reason = "its attempt has ended, and nobody saw the run stop";
  const { answer, host } = await askCancel(ports, attempt, fence, reason);
  if (answer.kind === "unreachable")
    return refused("unsupported-host", "/cancel", "the host could not be reached");
  if (answer.kind !== "never-started" || !host.seals || !host.sameTable) return fenced;
  return updateState<unknown, N>(store, (state) => {
    const read = readRecord(state);
    if (!read.ok) return { answer: read };
    const now = clock.now();
    const open = nextSeal(read.value!, attemptId);
    return open.ok ? recordSeal(state, attemptId, fence, now) : { answer: fenced };
  });
}

/**
 * Recovers the run of the state and gives the attempts that the holder supervises now. Everything is
 * tried, whatever goes wrong with one attempt; then all problems together are the answer, and the holds
 * are to be read from the record. Thrown is only an error of the store outside the work on one attempt.
 */
export async function recoverIntegrated<N extends string>(
  given: HostPorts<N>,
  options: IntegratedOptions<N>,
  holder: ContractId,
): Promise<Answer<Hold[]>> {
  const bad = badHolder(holder);
  if (bad) return bad;
  // a host that hangs is one that cannot be reached
  const { ports } = boundPorts(given, (options.leaseMs ?? LEASE_MS) / 3);
  shareWaits(given.runner, ports.runner);
  const taken = await takeOverAll(ports, options, holder);
  if (!taken.ok) return taken;
  const { record, problems } = taken.value;
  if (!record) return { ok: true, value: [] };
  const attempt = async (id: string, work: () => Promise<Answer<unknown>>): Promise<void> => {
    let answer: Answer<unknown>;
    try {
      answer = await work();
    } catch (error) {
      answer = refused("engine-refused", "", error instanceof Error ? error.message : "it threw");
    }
    if (answer.ok || isLetGo(answer.refusals)) return;
    const at = (r: Refusal): Refusal => ({ ...r, path: `/attempts/${id}${r.path}` });
    problems.push(...answer.refusals.map(at));
  };

  let waiting: AttemptRef[] = [];
  try {
    const refs: unknown = await ports.receipts.pending(record.runId);
    if (!Array.isArray(refs)) throw new TypeError("no list");
    waiting = refs;
  } catch {
    problems.push(...missing("/receipts", "the host did not say which receipts wait"));
  }
  const mine = new Map(holdsOf(record, holder).map((h) => [h.attemptId, h]));
  for (const ref of waiting) {
    // one that this state does not know is not ours to touch
    if (typeof ref?.attemptId !== "string" || !Object.hasOwn(record.attempts, ref.attemptId))
      continue;
    await attempt(ref.attemptId, async () => {
      const read = await readAndIngest(ports, options, mine.get(ref.attemptId), ref);
      return read.ok && read.value.kind === "unreachable"
        ? refused("unsupported-host", "/receipt", "the host could not be reached")
        : read;
    });
  }

  const gone = new Set<string>();
  for (const hold of mine.values())
    await attempt(hold.attemptId, async () => {
      const seen = await observeAttempt(ports, options, hold);
      if (seen.ok && seen.value === "let-go") gone.add(hold.attemptId);
      return seen;
    });

  const ended = await current(ports);
  if (!ended.ok) return ended;
  const lost = Object.values(ended.value.attempts).filter(
    (a) => nextSeal(ended.value, a.ref.attemptId).ok,
  );
  if (lost.length) {
    // before a fence is spent on it: a new table cannot seal what was started for another one
    let tableId: unknown;
    try {
      tableId = (await ports.facts())?.tableId;
    } catch {
      problems.push(...missing("/facts", "the host gave no facts"));
    }
    for (const a of lost)
      if (a.tableId === tableId) await attempt(a.ref.attemptId, () => sealEnded(ports, a));
  }

  if (problems.length) return { ok: false, refusals: problems };
  const last = await current(ports);
  if (!last.ok) return last;
  return { ok: true, value: holdsOf(last.value, holder).filter((h) => !gone.has(h.attemptId)) };
}

const missing = (path: string, message: string): Refusal[] => [
  { code: "unsupported-host", path, message },
];

async function current<N extends string>({
  store,
}: HostPorts<N>): Promise<Answer<IntegratedRecord>> {
  const read = readRecord((await store.load()).state);
  if (!read.ok) return read;
  return read.value
    ? { ok: true, value: read.value }
    : refused("invalid-record", "/ext/integrated", "the record is gone");
}
