// How an attempt ends (sections 3, 5 and 6 of the spec). Pure: each function changes the copy of the
// state it is given.
import { attemptOf, byHand, completeRun } from "./state.ts";
import type { Attempt, Job, Outcome, State } from "./state.ts";
import type { Variant } from "./variants.ts";

export interface Rules {
  job: Job;
  variant: Variant;
  now: number;
  newId: (kind: string) => string;
  count: (what: string) => void;
}
export interface Hold {
  attempt: string;
  holder: string;
  token: number;
}
export interface Receipt {
  digest: string;
  /** a report that is not one of this attempt, or cannot be read */
  foreign: boolean;
  status: "completed" | "crashed" | "cancelled";
  verdict: "pass" | "rework" | "none";
  usage: number | undefined;
  effects: Record<string, "done" | "failed" | "unknown">;
}

/** The attempt, when it runs and the caller still holds its lease. */
export function heldAttempt(s: State, hold: Hold, r: Rules): Attempt | undefined {
  const a = attemptOf(s, hold.attempt);
  if (a?.state !== "running") return undefined;
  if (r.variant === "no-fencing") return a;
  return a.lease?.token === hold.token && a.lease.holder === hold.holder ? a : undefined;
}

export function askPerson(s: State, a: Attempt, r: Rules): void {
  a.pending = r.newId("q");
  a.settled = false;
  // it is asked when the run of the other hand has ended: `settleAnswers` finds no question then
  if (byHand(s.items[a.item]!) && r.variant !== "left-stops-hand") return;
  s.pendings.push({ id: a.pending, kind: "question", item: a.item, about: a.id });
  s.items[a.item]!.status = "awaiting_human";
}

function close(s: State, a: Attempt, outcome: Outcome): void {
  a.state = "ended";
  a.outcome = outcome;
  a.lease = undefined;
  for (const g of s.grants)
    if (g.attempt === a.id && (g.state === "asked" || g.state === "approved")) {
      g.state = "closed";
      s.pendings = s.pendings.filter((p) => p.id !== g.pending);
    }
}

function charge(s: State, a: Attempt, usage: number | undefined, r: Rules): void {
  const guess = r.variant === "free-unknown" ? 0 : r.job.items[a.item]!.tokens;
  const tokens = usage ?? guess;
  s.lines.push({ attempt: a.id, iteration: a.iteration, tokens, estimate: usage === undefined });
  s.iterations[a.iteration]!.spent += tokens;
  s.iterations[a.iteration]!.turns++;
}

const left = (s: State, a: Attempt) => a.purpose === "work" && s.items[a.item]!.current !== a.id;

/** The run is over or lost: one line, one step of the item, one question when it needs one. */
function endRun(
  s: State,
  a: Attempt,
  end: { outcome: Outcome; usage: number | undefined; verdict: "pass" | "rework" | "partial" },
  r: Rules,
): void {
  const gone = left(s, a);
  close(s, a, gone ? "left" : end.outcome);
  s.ledger[a.id] = "spent";
  if (r.variant !== "two-writes") charge(s, a, end.usage, r);
  if (a.purpose === "verify") return;
  if (gone) {
    // a closed item has nothing to plan again
    if (r.variant !== "left-not-asked" && s.items[a.item]!.status !== "done") askPerson(s, a, r);
    return;
  }
  completeRun(s, r.job, a, end.verdict, r.newId);
  if (end.outcome === "accepted") return;
  if (r.variant === "retry-unknown" && end.outcome === "unknown") return;
  askPerson(s, a, r);
}

/** The second write of the variant `two-writes`. */
export function chargeAfter(s: State, id: string, usage: number | undefined, r: Rules): boolean {
  const a = attemptOf(s, id);
  if (!a || s.lines.some((l) => l.attempt === id)) return false;
  charge(s, a, usage, r);
  return true;
}

/** The host sealed it after its end: it never ran, so the guessed line goes down to 0. */
export function recordSeal(s: State, id: string, token: number, r: Rules): boolean {
  const a = attemptOf(s, id);
  if (a?.state !== "ended" || a.sealed || a.sealToken !== token) return false;
  a.sealed = true;
  const line = s.lines.find((l) => l.attempt === id);
  if (!line || r.variant === "sealed-stays-charged") return true;
  s.iterations[line.iteration]!.spent -= line.tokens;
  line.tokens = 0;
  return true;
}

export type Ingested = "committed" | "already" | "late" | "seen" | "ignored" | "foreign" | "stale";

export function decideIngest(
  s: State,
  id: string,
  hold: Hold | undefined,
  receipt: Receipt,
  r: Rules,
): Ingested {
  const known = attemptOf(s, id);
  if (!known) return "ignored";
  if (known.receipt === receipt.digest || known.late === receipt.digest) return "already";
  if (known.state === "ended") return bookLate(s, known, receipt, r);
  if (receipt.foreign) return "foreign";
  const a = hold && heldAttempt(s, hold, r);
  if (!a) return "stale";
  a.receipt = receipt.digest;
  a.effects = Object.fromEntries(
    Object.keys(a.effects).map((key) => [key, receipt.effects[key] ?? "unknown"]),
  );
  const { usage } = receipt;
  const clear = !Object.values(a.effects).includes("unknown");
  if (receipt.status === "completed" && receipt.verdict === "pass" && clear) {
    if (a.purpose === "verify") {
      endRun(s, a, { outcome: "verified", usage, verdict: "pass" }, r);
      const item = s.items[a.item]!;
      item.evidence = Math.max(item.evidence, a.spec);
    } else endRun(s, a, { outcome: "accepted", usage, verdict: "pass" }, r);
  } else if (receipt.status === "completed" && receipt.verdict === "rework") {
    const outcome = a.purpose === "verify" ? "not-accepted" : "accepted";
    endRun(s, a, { outcome, usage, verdict: "rework" }, r);
  } else {
    const outcome = receipt.status === "cancelled" ? "cancelled" : "not-accepted";
    endRun(s, a, { outcome, usage, verdict: "partial" }, r);
  }
  return "committed";
}

/**
 * Section 5, late usage: the guessed line is corrected once, and the item stays where it is. Any other
 * receipt of an ended attempt is only marked as seen, so that it can be acknowledged.
 */
function bookLate(s: State, a: Attempt, receipt: Receipt, r: Rules): Ingested {
  const line = s.lines.find((l) => l.attempt === a.id);
  if (a.late !== "") return "ignored";
  a.late = receipt.digest;
  const open = a.outcome === "unknown" || a.outcome === "left";
  if (receipt.foreign || receipt.usage === undefined || !open || !line?.estimate) return "seen";
  if (r.variant === "late-adds") {
    charge(s, a, receipt.usage, r);
    return "late";
  }
  s.iterations[line.iteration]!.spent += receipt.usage - line.tokens;
  line.tokens = receipt.usage;
  line.estimate = false;
  return "late";
}

export function decideUnknown(s: State, hold: Hold, r: Rules): boolean {
  const a = heldAttempt(s, hold, r);
  if (!a) return false;
  endRun(s, a, { outcome: "unknown", usage: undefined, verdict: "partial" }, r);
  return true;
}

/** Unstarted attempts of the item since the last one that ran or was asked about. */
function unstartedInRow(s: State, item: number): number {
  let n = 0;
  for (const a of s.attempts) {
    if (a.item !== item || a.purpose !== "work" || a.state !== "ended") continue;
    const unstarted = a.outcome === "never-started" || a.outcome === "denied";
    n = unstarted && a.pending === "" ? n + 1 : 0;
  }
  return n;
}

/** It never ran: nothing is charged. A person is asked after a cancel, and at the fourth in a row. */
export function endUnstarted(
  s: State,
  a: Attempt,
  end: { outcome: "never-started" | "denied" | "cancelled"; block?: boolean },
  r: Rules,
): void {
  const gone = left(s, a);
  close(s, a, gone ? "left" : end.outcome);
  a.sealed = true;
  s.ledger[a.id] = "released";
  if (gone || a.purpose === "verify") return;
  const item = s.items[a.item]!;
  item.current = "";
  item.status = end.block ? "blocked" : "todo";
  if (!end.block && (a.cancel || unstartedInRow(s, a.item) > 3)) askPerson(s, a, r);
}

/** Another writer ended the runs of these items (section 5, "Item left"). */
export function settleLeft(s: State, r: Rules): boolean {
  let changed = false;
  for (const a of s.attempts) {
    if (a.state === "ended" || !left(s, a)) continue;
    changed = true;
    if (a.state === "issued") endUnstarted(s, a, { outcome: "cancelled" }, r);
    else endRun(s, a, { outcome: "left", usage: undefined, verdict: "partial" }, r);
    if (r.variant === "two-writes") charge(s, a, undefined, r);
  }
  return changed;
}
