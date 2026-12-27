// The invariants I1 to I12 of ADLC C3 (ex-workflow #62, docs/adlc/specs/C3-spec.md section 9), read from all
// that a race saved and sent. They look at the plain state, not through the rules they check.
import type { AuthorizationRecord } from "../../src/common/adlc/authorization.ts";
import { accountingKey, type LedgerLine } from "../../src/common/adlc/ledger.ts";
import { runOf } from "../../src/core/items/requeue.ts";
import { atWork } from "../../src/core/items/running.ts";
import { AUTHORIZATION_KEY } from "../../src/interface/authorization-current.ts";
import type { IntegratedOptions } from "../../src/integration/options.ts";
import type { StartOrder } from "../../src/integration/ports.ts";
import { readRecord, type Attempt, type IntegratedRecord } from "../../src/integration/record.ts";
import type { Snapshot, State } from "./adlc-races.ts";

/** What each run of a race reports. */
export const RUN_TOKENS = 500;

export const recordIn = (state: State) => state.ext?.["integrated"] as IntegratedRecord | undefined;
const attemptsIn = (state: State): Attempt[] => Object.values(recordIn(state)?.attempts ?? {});
const grantsIn = (state: State): AuthorizationRecord[] =>
  (state.ext?.[AUTHORIZATION_KEY] as { records: AuthorizationRecord[] } | undefined)?.records ?? [];
/** What a person reads before they approve, without the digests of the product. */
const specOf = (state: State, itemId: string) => {
  const { title, acceptance } = state.items[itemId]!;
  return JSON.stringify([title, acceptance]);
};
/** After these nothing starts again without the word of a person (D4). */
const BAD_ENDS: string[] = ["not-accepted", "unknown", "cancelled", "left"];
const isBy = (holder: string, actor: string) => holder.startsWith(`holder-${actor}-`);

/** Those that one write, or one start, can break. */
export function stepInvariants(
  { state: first, orders }: Snapshot,
  options: IntegratedOptions,
  broken: string[],
) {
  const began = orders.map((o) => o.envelope.identity.attemptId);
  const bad = (what: string) => void broken.push(what);
  /** what the person had read who approved a grant */
  const approved = new Map<string, string>();
  const tokens = new Map<number, string>();
  /** launches that were saved: attempt and fence */
  const launched = new Set<string>();
  const started = new Set(began);
  const permits = new Set<string>();
  const ended: string[] = [];

  const learn = (state: State) => {
    for (const g of grantsIn(state))
      if (g.status === "issued" && !approved.has(g.grantId))
        approved.set(g.grantId, specOf(state, g.attempt.itemId));
    for (const { ref, lease, sealToken, effects } of attemptsIn(state)) {
      for (const key of Object.keys(effects ?? {})) permits.add(`${ref.attemptId} ${key}`);
      for (const [token, owner] of [
        [lease?.token, `${ref.attemptId} ${lease?.holder}`],
        [sealToken, `${ref.attemptId} seal`],
      ] as const) {
        if (token === undefined) continue;
        if ((tokens.get(token) ?? owner) !== owner) bad(`I7: token ${token} was given twice`);
        tokens.set(token, owner);
      }
      if (lease) launched.add(`${ref.attemptId} ${lease.token}`);
    }
  };
  learn(first);

  /** The grant is spent in this write, and was good in the state that the write replaces. */
  const usedNow = (
    what: string,
    id: string | undefined,
    before: State,
    after: State,
    now: string,
  ) => {
    const was = grantsIn(before).find((g) => g.grantId === id);
    const is = grantsIn(after).find((g) => g.grantId === id);
    if (was?.status !== "issued" || is?.uses !== was.uses + 1)
      return bad(`I5: ${what} did not consume an approved grant in its own write`);
    if (specOf(before, was.attempt.itemId) !== approved.get(was.grantId))
      bad(`I5: ${what} with a grant for another text`);
    if (!(Date.parse(now) < Date.parse(was.expiresAt!))) bad(`I5: ${what} with an old grant`);
  };

  return {
    permits,
    ended,
    start(order: StartOrder) {
      const { attemptId } = order.envelope.identity;
      if (started.has(attemptId)) bad(`I3: ${attemptId} was started twice`);
      started.add(attemptId);
      if (!launched.has(`${attemptId} ${order.fence}`))
        bad(`I4: ${attemptId} was started before its launch was saved`);
    },
    saved(by: string, before: State, after: State) {
      const read = readRecord(after);
      if (!read.ok) return bad(`the record is not valid: ${read.refusals[0]!.message}`);
      learn(after);
      const [was, is] = [recordIn(before), recordIn(after)];
      if ((is?.fence ?? 0) < (was?.fence ?? 0)) bad("I7: the fence went down");
      if (was && !is) bad("I12: the record is gone");

      for (const a of attemptsIn(before)) {
        const { attemptId } = a.ref;
        const b = is?.attempts[attemptId];
        if (!b) {
          bad(`I12: ${attemptId} is gone`);
          continue;
        }
        if (a.outcome && b.outcome !== a.outcome) bad(`I1: ${attemptId} ended twice`);
        for (const key of Object.keys(a.effects ?? {}))
          if (!b.effects?.[key]) bad(`I5: the effect key ${key} is gone`);
        if (!a.lease) continue;
        // another hand can only end the run of the item, and then its attempt has `left`
        if (b.outcome && b.outcome !== "left" && !isBy(a.lease.holder, by))
          bad(`I7: ${by} ended ${attemptId} without its lease`);
        const same = b.lease?.token === a.lease.token;
        if (same && b.lease!.until !== a.lease.until && !isBy(a.lease.holder, by))
          bad(`I7: ${by} renewed a lease of another holder`);
        if (b.lease && !same && !(b.lease.token > was!.fence)) bad("I7: an old token came back");
      }

      for (const b of attemptsIn(after)) {
        const { attemptId, itemId } = b.ref;
        const a = was?.attempts[attemptId];
        if (b.outcome && !a?.outcome) ended.push(attemptId);
        if (b.state === "running" && a?.state !== "running") {
          const item = after.items[itemId]!;
          const needs = options.startGrant({ item, role: { id: b.role } } as never);
          if (needs) usedNow(`the launch of ${attemptId}`, b.startGrant, before, after, b.at);
        }
        const asks = b.purpose === "work" && b.startedAt && BAD_ENDS.includes(b.outcome!);
        const closed = ["done", "dropped"].includes(after.items[itemId]!.status);
        if (asks && !a?.outcome && !closed && !after.pending.some((p) => p.id === b.pending))
          bad(`I3: ${attemptId} is ${b.outcome}, and nobody was asked in the same write`);
        for (const [key, { grantId, at }] of Object.entries(b.effects ?? {}))
          if (!a?.effects?.[key]) usedNow(`effect ${key}`, grantId, before, after, at);
      }
      const uses = (s: State) => grantsIn(s).reduce((n, g) => n + g.uses, 0);
      const marks = (s: State) =>
        attemptsIn(s).reduce((n, a) => n + Object.keys(a.effects ?? {}).length, 0) +
        attemptsIn(s).filter((a) => a.startGrant && a.startedAt).length;
      if (uses(after) - uses(before) !== marks(after) - marks(before))
        bad("I5: a grant was used, and nothing says for what");
      for (const g of grantsIn(after)) {
        const old = grantsIn(before).find((x) => x.grantId === g.grantId);
        if (g.status === "issued" && old?.status !== "issued" && by !== "person")
          bad(`I11: ${by} approved ${g.grantId}`);
      }

      for (const item of Object.values(before.items)) {
        const next = after.items[item.id];
        if (!atWork(item) || !next || (atWork(next) && runOf(next) === runOf(item))) continue;
        const own = attemptsIn(before).find(
          (a) => a.ref.itemId === item.id && a.purpose === "work" && a.run === runOf(item),
        );
        if (by === "exwf") continue;
        if (!own || own.outcome || !is!.attempts[own.ref.attemptId]!.outcome)
          bad(`I1: ${item.id} left its run, and not by the end of its attempt`);
      }

      const lines = (r?: IntegratedRecord): LedgerLine[] => Object.values(r?.ledger.lines ?? {});
      const held = lines(is).filter((l) => l.status === "reserved");
      const sprint = after.iterations.find((i) => i.endedAt === undefined);
      const added = held.some((l) => !was?.ledger.lines[l.key]);
      if (added && sprint?.budget.tokens !== undefined) {
        const sum = held.reduce((n, l) => n + l.reserved, 0) + sprint.spent.tokens;
        if (sum > sprint.budget.tokens) bad(`I6: ${sum} of ${sprint.budget.tokens} tokens`);
      }
      const open = attemptsIn(after).filter((a) => !a.outcome);
      const keys = (xs: string[]) => [...new Set(xs)].sort().join();
      if (keys(held.map((l) => l.key)) !== keys(open.map((a) => accountingKey(a.ref))))
        bad("I9: the reservations are not those of the open attempts");
    },
  };
}

/** Those that are read from the state as it is. */
export function endInvariants(state: State): string[] {
  const out: string[] = [];
  const record = recordIn(state);
  const list = attemptsIn(state);
  const work = list.filter((a) => a.purpose === "work");
  const runs = work.map((a) => `${a.ref.itemId} ${a.run}`);
  if (new Set(runs).size !== runs.length) out.push("I1: two attempts of one run");

  const booked = list.filter((a) => a.line !== undefined);
  const places = booked.map((a) => `${a.ref.itemId} ${a.line}`);
  if (new Set(places).size !== places.length || booked.length !== state.accounting.length)
    out.push("I2: not one accounting line for each run");
  for (const a of list) {
    const { attemptId, itemId } = a.ref;
    const ledger = record!.ledger.lines[accountingKey(a.ref)]!;
    const line = state.accounting.filter((l) => l.item === itemId)[(a.line ?? 0) - 1];
    if (a.line && line!.tokensIn + line!.tokensOut !== ledger.charged)
      out.push(`I2: ${attemptId}: the line and the ledger differ`);
    if (!a.outcome) continue;
    if (!a.why && a.outcome !== "accepted") out.push(`I12: ${attemptId} ended without a reason`);
    const ran = a.startedAt !== undefined && !a.sealed && a.outcome !== "never-started";
    const right = ran ? [ledger.reserved, RUN_TOKENS] : [0];
    if (!right.includes(ledger.charged)) out.push(`I8: ${attemptId} costs ${ledger.charged}`);
  }
  if (state.iterations.length) {
    const spent = state.iterations.reduce((n, it) => n + it.spent.tokens, 0);
    const paid = state.accounting.reduce((n, l) => n + l.tokensIn + l.tokensOut, 0);
    if (spent !== paid) out.push(`I2: ${spent} tokens spent, and ${paid} in the lines`);
  }

  for (const [i, a] of work.entries()) {
    const next = work.slice(i + 1).find((b) => b.ref.itemId === a.ref.itemId);
    const mayHaveRun = a.startedAt && !a.sealed && a.outcome !== "never-started";
    if (!next?.startedAt || !mayHaveRun || a.outcome === "accepted") continue;
    const { decision, by } = a.answer ?? {};
    const person = by !== undefined && by !== "system" && !Object.hasOwn(state.roles, by);
    if (decision !== "approve" || !person)
      out.push(`I3: ${next.ref.attemptId} was started after ${a.ref.attemptId}, unasked`);
  }
  return out;
}
