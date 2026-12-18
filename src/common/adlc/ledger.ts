import { accept, refuse, rejection } from "./checked.ts";
import type { AttemptRef, BudgetReservation, Checked, Timestamp, Usage } from "./types.ts";

/** One attempt's budget line. */
export interface LedgerLine {
  key: string;
  /** tokens held by `reserve` */
  reserved: number;
  status: "reserved" | "reconciled" | "released";
  /**
   * Tokens charged: 0 while reserved or released; the usage total once reconciled, except
   * `unknown` usage, which charges the whole reservation (never 0).
   */
  charged: number;
  /** the usage the line was reconciled with */
  usage?: Usage;
  at: Timestamp;
}
/** Budget lines keyed by `accountingKey`. */
export interface Ledger {
  lines: Record<string, LedgerLine>;
}

/** The unique accounting key of an attempt: `<runId>/<dispatchId>/<attemptId>` (ids never contain `/`). */
export const accountingKey = (ref: AttemptRef): string =>
  `${ref.runId}/${ref.dispatchId}/${ref.attemptId}`;

const lineOf = (ledger: Ledger, key: string): LedgerLine | undefined =>
  Object.hasOwn(ledger.lines, key) ? ledger.lines[key] : undefined;
const put = (ledger: Ledger, line: LedgerLine): Ledger => ({
  lines: { ...ledger.lines, [line.key]: line },
});
const counts = (n: number) => Number.isSafeInteger(n) && n >= 0;

/** Holds tokens for an attempt before it runs. A key is reserved once, ever. */
export function reserve(
  ledger: Ledger,
  reservation: BudgetReservation,
  at: Timestamp,
): Checked<Ledger> {
  if (!counts(reservation.tokens) || !counts(reservation.wallclockMs))
    return refuse([
      rejection("invalid-shape", "/reservation", "reserved tokens and wallclockMs must be >= 0"),
    ]);
  if (lineOf(ledger, reservation.key))
    return refuse([
      rejection(
        "duplicate-usage",
        "/reservation/key",
        `accounting key "${reservation.key}" is already in the ledger`,
      ),
    ]);
  return accept(
    put(ledger, {
      key: reservation.key,
      reserved: reservation.tokens,
      status: "reserved",
      charged: 0,
      at,
    }),
  );
}

/**
 * Charges the usage the host observed for an attempt, once. A released line may still be
 * reconciled: a receipt of real consumption outranks a release (a cancel never hides cost).
 */
export function reconcile(
  ledger: Ledger,
  key: string,
  usage: Usage,
  at: Timestamp,
): Checked<Ledger> {
  const line = lineOf(ledger, key);
  if (!line) return refuse([rejection("unknown-key", "/key", `no reservation for "${key}"`)]);
  if (line.status === "reconciled")
    return refuse([
      rejection("duplicate-usage", "/key", `usage for "${key}" is already reconciled`),
    ]);
  if (usage.kind !== "unknown" && (!counts(usage.tokensIn) || !counts(usage.tokensOut)))
    return refuse([rejection("invalid-shape", "/usage", "token counts must be >= 0")]);
  const charged = usage.kind === "unknown" ? line.reserved : usage.tokensIn + usage.tokensOut;
  return accept(put(ledger, { ...line, status: "reconciled", charged, usage, at }));
}

/** Returns a reservation unused: for an attempt that never ran. A reconciled line cannot be released. */
export function release(ledger: Ledger, key: string, at: Timestamp): Checked<Ledger> {
  const line = lineOf(ledger, key);
  if (!line) return refuse([rejection("unknown-key", "/key", `no reservation for "${key}"`)]);
  if (line.status !== "reserved")
    return refuse([
      rejection(
        "unsupported-transition",
        "/key",
        `"${key}" is ${line.status}; only a reserved line is released`,
      ),
    ]);
  return accept(put(ledger, { ...line, status: "released", charged: 0, at }));
}

/** Tokens still held, tokens charged, and how many charged lines rest on unknown usage. */
export function ledgerTotals(ledger: Ledger): { held: number; charged: number; unknown: number } {
  let held = 0;
  let charged = 0;
  let unknown = 0;
  for (const line of Object.values(ledger.lines)) {
    if (line.status === "reserved") held += line.reserved;
    charged += line.charged;
    if (line.usage?.kind === "unknown") unknown++;
  }
  return { held, charged, unknown };
}
