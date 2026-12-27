// The person, who works through the calls of the runtime, and `exwf`, which knows nothing of it and
// changes the state under the state lock: one atomic step.
import { hostCancel, hostFacts } from "./host.ts";
import { AHEAD } from "./orders.ts";
import { planVerify, requestCancel, TIMES } from "./plan.ts";
import { sendStart } from "./runner.ts";
import { attemptOf, cloneState, decidePlain } from "./state.ts";
import type { Pending, State } from "./state.ts";
import { update } from "./world.ts";
import type { Proc, World } from "./world.ts";

/** `answerPending`. A gate is approved on evidence about the present text only. */
function answer(s: State, p: Pending, decision: "approve" | "reject", now: number): boolean {
  if (!s.pendings.some((x) => x.id === p.id)) return false;
  const item = s.items[p.item]!;
  if (p.kind === "gate" && decision === "approve" && item.evidence !== item.spec) return false;
  decidePlain(s, p, decision, "human");
  if (p.kind !== "grant" || decision === "reject") return true;
  const g = s.grants.find((x) => x.id === p.about)!;
  if (g.state !== "asked") return true;
  g.state = "approved";
  g.expires = now + TIMES.grant;
  return true;
}

function* cancelAttempt(w: World, id: string, skew = 0): Proc {
  const who = { actor: "person", doing: "cancel", skew } as const;
  yield* update(w, who, (s, r) => ({ value: 0, write: requestCancel(s, id, r) }));
  yield* tellHost(w, id);
}
function* tellHost(w: World, id: string): Proc {
  const token = attemptOf(w.stored, id)?.lease?.token;
  if (token !== undefined) hostCancel(w, id, token);
  yield;
}

function* revokeGrant(w: World, id: string): Proc {
  const started = yield* update(w, { actor: "person", doing: "revoke" }, (s, r) => {
    const g = s.grants.find((x) => x.id === id);
    const a = attemptOf(s, g?.attempt ?? "");
    if (!g || !a || a.state === "ended") return { value: "" };
    const used = g.state === "used" || (g.state === "expired" && r.variant !== "revoke-refused");
    if (!used && g.state !== "approved") {
      w.observer.revokeRefused(s, id);
      return { value: "" };
    }
    g.state = "revoked";
    if (used) requestCancel(s, a.id, r);
    return { value: used ? a.id : "", write: true };
  });
  if (started !== "") yield* tellHost(w, started);
}

function* verifyAgain(w: World, item: number): Proc {
  const facts = hostFacts(w);
  yield;
  if (facts === "unreachable") return;
  const by = { holder: w.newId("h"), tableId: facts.tableId };
  const order = yield* update(w, { actor: "person", doing: "verify" }, (s, r) => {
    const value = planVerify(s, item, by, r);
    return { value, write: value !== undefined };
  });
  if (!order) return;
  w.count("verify again");
  yield* sendStart(w, order);
  // gives the lease up at once, so that the run loop takes the attempt over
  yield* update(w, { actor: "person", doing: "give up" }, (s) => {
    const a = attemptOf(s, order.attempt);
    if (a?.lease?.token !== order.token) return { value: 0 };
    a.lease = { ...a.lease, until: -TIMES.skew };
    return { value: 0, write: true, holds: [order] };
  });
}

/** One call of a person, chosen by what the state shows, or undefined when there is nothing. */
export function personCall(w: World): Proc | undefined {
  const { random, stored } = w;
  const calls: (() => Proc)[] = [];
  const running = stored.attempts.filter((a) => a.state === "running" && !a.cancel);
  if (w.plan.personAhead && running.length > 0 && w.late.chance(0.1)) {
    w.count("order: person with a clock ahead cancels");
    return cancelAttempt(w, w.late.pick(running).id, AHEAD);
  }
  const over = stored.grants.find(
    (g) => g.state === "expired" && running.some((a) => a.id === g.attempt),
  );
  if (over && w.plan.revokes && w.late.chance(0.3)) {
    w.count("order: grant revoked after it ran out");
    return revokeGrant(w, over.id);
  }
  for (const p of stored.pendings) {
    const item = stored.items[p.item]!;
    const stale = p.kind === "gate" && item.evidence !== item.spec;
    // evidence about an old text: only a new verification leads to an approval
    if (stale) calls.push(() => verifyAgain(w, p.item));
    else if (p.kind === "gate" && random.chance(0.3)) calls.push(() => verifyAgain(w, p.item));
    if (stale && random.chance(0.8)) continue;
    const decision = random.chance(0.9) ? "approve" : "reject";
    const act = () =>
      update(w, { actor: "person", doing: "answer" }, (s, r) => {
        return { value: undefined, write: answer(s, p, decision, r.now) };
      }) as Proc;
    calls.push(act, act);
  }
  for (const g of stored.grants) {
    const open = attemptOf(stored, g.attempt)?.state !== "ended";
    const can = open && (g.state === "approved" || g.state === "used");
    if (can && random.chance(0.12)) calls.push(() => revokeGrant(w, g.id));
  }
  for (const a of stored.attempts)
    if (a.state !== "ended" && !a.cancel && random.chance(0.04))
      calls.push(() => cancelAttempt(w, a.id));
  return calls.length > 0 ? random.pick(calls)() : undefined;
}

export function exwfActs(w: World): void {
  const { random } = w;
  const next = cloneState(w.stored);
  const running = next.items.filter((i) => i.status === "in_progress");
  const what = random.below(10);
  let line = "";
  if (what < 4) {
    const open = next.items.filter((i) => i.status !== "done");
    if (open.length === 0) return;
    random.pick(open).spec++;
    line = "edits a spec";
  } else if (what < 6) {
    if (running.length === 0) return;
    const item = random.pick(running);
    item.status = "todo";
    item.current = "";
    line = "ends a run by hand";
  } else if (what < 7 && random.chance(0.3)) {
    const open = next.items.filter(
      (i) => i.status === "in_progress" || i.status === "awaiting_human",
    );
    if (open.length === 0) return;
    const item = random.pick(open);
    item.status = "done";
    item.current = "";
    next.pendings = next.pendings.filter((p) => p.kind === "grant" || next.items[p.item] !== item);
    line = "closes an item";
  } else if (what < 7) {
    if (!next.items.some((i) => i.status === "in_progress" || i.status === "awaiting_human"))
      return;
    for (const item of next.items)
      if (item.status === "in_progress" || item.status === "awaiting_human") {
        item.status = "todo";
        item.current = "";
      }
    next.pendings = next.pendings.filter((p) => p.kind === "grant");
    next.iterations.push({ spent: 0, turns: 0 });
    line = "cancels the sprint, opens another";
  } else {
    const open = next.pendings.filter((p) => p.kind !== "gate");
    if (open.length === 0) return;
    const by = random.chance(0.5) ? "human" : "role";
    decidePlain(next, random.pick(open), random.chance(0.7) ? "approve" : "reject", by);
    line = `answers with a plain decide() as ${by}`;
  }
  w.count(`exwf: ${line}`);
  w.say(() => `exwf: ${line}`);
  w.put(next, { actor: "exwf", now: w.time });
}
