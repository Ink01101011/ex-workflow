// A runner: the shells of section 6 and the run loop of section 7. It keeps nothing over a restart.
import {
  chargeAfter,
  decideIngest,
  decideUnknown,
  endUnstarted,
  heldAttempt,
  recordSeal,
} from "./end.ts";
import type { Hold, Ingested, Receipt } from "./end.ts";
import {
  acknowledge,
  hostCancel,
  hostFacts,
  hostStatus,
  pendingReceipts,
  readReceipt,
} from "./host.ts";
import type { Mail } from "./host.ts";
import { moveLeases, onThisClock, planLaunch, requestCancel, takeOver, TIMES } from "./plan.ts";
import type { Order } from "./plan.ts";
import { attemptOf } from "./state.ts";
import type { State } from "./state.ts";
import { update } from "./world.ts";
import type { Caller, Decided, Proc, World } from "./world.ts";
import type { Rules } from "./end.ts";

/** `runner.start`: sent once, then a short wait for the answer. */
export function* sendStart(w: World, order: Order): Proc<Mail["answer"] | "unreachable"> {
  w.observer.startSent(order.attempt, w.stored);
  const mail: Mail = { ...order, givenUp: false, slow: w.hits("start delayed") };
  w.say(() => `start of ${order.attempt} sent with token ${order.token}`);
  if (!w.hits("answer lost before")) w.mail.push(mail);
  yield;
  for (let i = 0; i < 4 && !mail.answer; i++) yield;
  mail.givenUp = true;
  return mail.answer ?? "unreachable";
}

export class Runner implements Caller {
  readonly actor = "runner";
  readonly name: string;
  /** can change while it lives */
  skew: number;
  readonly holder: string;
  doing = "";
  readonly #w: World;
  /** when this process first saw the same bad answer */
  readonly #since = new Map<string, number>();
  /** ended attempts it has asked the host to seal */
  readonly #asked = new Set<string>();
  /** cancels the host has answered, and when to send them again */
  readonly #sent = new Map<string, number>();
  /** for the variant `table-read-first` */
  #early = "";
  /** for the variant `holds-from-answers` */
  readonly #answered = new Map<string, Hold>();
  constructor(w: World, name: string, skew: number) {
    this.#w = w;
    this.name = name;
    this.skew = skew;
    this.holder = w.newId("h");
  }
  about = (doing: string): void => {
    this.doing = doing;
  };
  get #now(): number {
    return this.#w.time + this.skew;
  }
  #update<T>(doing: string, decide: (s: State, r: Rules) => Decided<T>): Proc<T> {
    const { actor, name, skew, about } = this;
    return update(this.#w, { actor, name, skew, about, doing }, decide);
  }

  *loop(): Proc {
    const w = this.#w;
    for (;;) {
      yield* this.#takeOver();
      for (const id of pendingReceipts(w)) {
        const hold = this.#holdOf(id);
        if (hold || attemptOf(w.stored, id)?.state === "ended") yield* this.#ingest(id, hold);
      }
      yield* this.#dispatch();
      for (const hold of this.#holds()) yield* this.#observe(hold);
      yield* this.#renew();
      yield* this.#sealEnded();
      yield;
    }
  }

  /** D14: lets go of everything and stops. */
  *letGo(): Proc {
    const holds = this.#holds();
    yield* this.#update("give up", (s, r) => ({
      value: 0,
      write: moveLeases(s, holds, -TIMES.skew, r),
      holds: holds.filter((h) => attemptOf(s, h.attempt)?.lease?.token === h.token),
    }));
  }

  #holdOf(id: string): Hold | undefined {
    const lease = attemptOf(this.#w.stored, id)?.lease;
    if (lease?.holder !== this.holder) return undefined;
    return { attempt: id, holder: this.holder, token: lease.token };
  }
  #holds(): Hold[] {
    if (this.#w.variant === "holds-from-answers") return [...this.#answered.values()];
    return this.#w.stored.attempts.flatMap((a) => this.#holdOf(a.id) ?? []);
  }

  *#takeOver(): Proc {
    const w = this.#w;
    const holds = yield* this.#update("takeover", (s, r) => {
      const value = takeOver(s, this.holder, (l, time) => this.#lasted(`lease ${l}`, time), r);
      return { value, write: value.length > 0 };
    });
    for (const hold of holds) {
      w.count(w.runs.has(hold.attempt) ? "takeover of a live run" : "takeover of another");
      this.#answered.set(hold.attempt, hold);
      if (w.variant === "lease-is-life") yield* sendStart(w, { ...hold, tableId: w.tableId });
    }
  }

  *#dispatch(): Proc {
    const w = this.#w;
    const facts = hostFacts(w);
    yield;
    // no facts, no launch; answers of persons are settled all the same
    const capacity = facts === "unreachable" ? 0 : Math.max(0, w.capacity - w.runs.size);
    const by = { holder: this.holder, tableId: facts === "unreachable" ? "" : facts.tableId };
    const orders = yield* this.#update("plan", (s, r) => {
      const plan = planLaunch(s, by, capacity, r);
      return { value: plan.orders, write: plan.changed && w.variant !== "no-intent" };
    });
    this.doing = orders.length > 0 ? "send" : "";
    for (const order of orders) {
      const hold: Hold = { attempt: order.attempt, token: order.token, holder: this.holder };
      this.#answered.set(order.attempt, hold);
      const answer = yield* sendStart(w, order);
      if (w.variant === "consume-after-start") yield* this.#consumeLate(order.attempt);
      if (answer === "refused") yield* this.#endUnstarted(hold);
    }
    this.doing = "";
  }

  *#consumeLate(id: string): Proc {
    yield* this.#update("consume", (s) => {
      const g = s.grants.find((x) => x.attempt === id && x.key === "" && x.state === "approved");
      if (g) g.state = "used";
      return { value: 0, write: g !== undefined };
    });
  }

  *#endUnstarted(hold: Hold): Proc {
    yield* this.#update("end unstarted", (s, r) => {
      const a = heldAttempt(s, hold, r);
      if (a) endUnstarted(s, a, { outcome: a.cancel ? "cancelled" : "never-started" }, r);
      return { value: 0, write: a !== undefined, holds: [hold] };
    });
  }

  *#endUnknown(hold: Hold): Proc {
    const written = yield* this.#update("end unknown", (s, r) => {
      const write = decideUnknown(s, hold, r);
      return { value: write, write, holds: [hold] };
    });
    if (written) yield* this.#chargeAfter(hold.attempt, undefined);
  }

  *#chargeAfter(id: string, usage: number | undefined): Proc {
    if (this.#w.variant !== "two-writes") return;
    yield* this.#update("charge", (s, r) => ({ value: 0, write: chargeAfter(s, id, usage, r) }));
  }

  /** True once the same bad answer has lasted for `limit`. */
  #lasted(what: string, limit: number): boolean {
    const since = this.#since.get(what);
    // a clock that went back starts the wait again
    if (since === undefined || since > this.#now) this.#since.set(what, this.#now);
    return since !== undefined && this.#now - since >= limit;
  }

  /** The holder puts right what a clock ahead wrote, also its own: no takeover has to come. */
  *#rightTimes(hold: Hold): Proc {
    const a = attemptOf(this.#w.stored, hold.attempt);
    if (!a || !onThisClock({ ...a }, this.#w.rules(this.#now))) return;
    yield* this.#update("times", (s, r) => {
      const held = heldAttempt(s, hold, r);
      return { value: 0, write: held !== undefined && onThisClock(held, r), holds: [hold] };
    });
  }

  /** `observeAttempt` with the rules of `recoverStep`. */
  *#observe(hold: Hold): Proc {
    const w = this.#w;
    const id = hold.attempt;
    if (w.variant !== "own-deadline-kept") yield* this.#rightTimes(hold);
    const a = attemptOf(w.stored, id);
    if (a?.state !== "running") {
      this.#answered.delete(id);
      return;
    }
    if (this.#now >= a.deadline && !a.cancel)
      yield* this.#update("deadline", (s, r) => {
        const over = r.now >= (attemptOf(s, id)?.deadline ?? Infinity);
        return { value: 0, write: over && requestCancel(s, id, r) };
      });
    if (w.variant === "table-read-first") {
      this.#early = w.tableId;
      yield;
    }
    const next = this.#sent.get(id) ?? -Infinity;
    const wrong = next !== Infinity && next > this.#now + TIMES.retry;
    const due = this.#now >= next || (wrong && w.variant !== "retry-from-ahead");
    const asks = attemptOf(w.stored, id)?.cancel === true && due;
    let answer: string = asks ? hostCancel(w, id, hold.token) : hostStatus(w, id, hold.token);
    if (asks && answer !== "unreachable")
      this.#sent.set(id, w.variant === "cancel-once" ? Infinity : this.#now + TIMES.retry);
    yield;
    if (asks && (answer === "unknown" || answer === "fenced")) {
      answer = hostStatus(w, id, hold.token);
      yield;
      // it cannot be sealed
      if (answer === "absent") answer = "unknown";
    }
    if (answer === "absent" && w.variant !== "absent-is-sealed") {
      answer = yield* this.#ofTable(a.tableId, answer);
      if (answer === "absent") {
        answer = hostCancel(w, id, hold.token);
        yield;
      }
    } else if (answer === "absent") answer = "never-started";
    if (answer === "never-started") answer = yield* this.#ofTable(a.tableId, answer);
    if (answer === "fenced") {
      this.#answered.delete(id);
      yield* this.#fenced(hold);
      return;
    }
    if (answer === "running" && a.cancel && this.#now - a.cancelAt >= TIMES.unreachable)
      w.told.add(id);
    else w.told.delete(id);
    if (answer === "never-started") yield* this.#endUnstarted(hold);
    else if (answer === "finished") yield* this.#ingest(id, hold);
    else if (answer === "unknown") yield* this.#endUnknown(hold);
    else if (answer === "unreachable") {
      if (this.#lasted(`reach ${id}`, TIMES.unreachable)) {
        w.count("ended as unknown: unreachable");
        yield* this.#endUnknown(hold);
      }
      return;
    }
    this.#since.delete(`reach ${id}`);
  }

  /** A lease is saved before the host hears of it. Still ours, and fenced: the state is an older copy. */
  *#fenced(hold: Hold): Proc {
    const w = this.#w;
    if (w.variant === "restored-lets-go" || this.#holdOf(hold.attempt)?.token !== hold.token)
      return;
    w.count("fenced under its own lease");
    const receipt = readReceipt(w, hold.attempt);
    yield;
    if (typeof receipt === "object") yield* this.#ingest(hold.attempt, hold);
    // the receipt may be of no use, or the call may fail
    yield* this.#endUnknown(hold);
  }

  /**
   * "Not here" proves something only from the table the launch was made for. The facts are read after
   * the answer: an id never comes back, so an equal id now was the id then.
   */
  *#ofTable(tableId: string, answer: string): Proc<string> {
    const w = this.#w;
    if (w.variant === "wipe-is-absent") return answer;
    if (w.variant === "table-read-first") return this.#early === tableId ? answer : "unknown";
    const facts = hostFacts(w);
    yield;
    if (facts === "unreachable") return facts;
    if (facts.tableId === tableId) return answer;
    w.count("answer of another table");
    return "unknown";
  }

  *#ingest(id: string, hold: Hold | undefined): Proc {
    const w = this.#w;
    const receipt = readReceipt(w, id);
    yield;
    if (receipt === "lost" && hold) yield* this.#endUnknown(hold);
    if (receipt === "unreachable") {
      if (hold && this.#lasted(`reach ${id}`, TIMES.unreachable)) yield* this.#endUnknown(hold);
      return;
    }
    if (receipt === "lost") return;
    const ingested = receipt === "none" ? "foreign" : yield* this.#commit(id, hold, receipt);
    if (ingested === "foreign") {
      if (hold && this.#lasted(`receipt ${id}`, TIMES.grace)) yield* this.#endUnknown(hold);
      return;
    }
    if (receipt === "none") return;
    if (ingested === "ignored" || ingested === "stale") return;
    w.count(`ingest: ${ingested}`);
    this.doing = "ack";
    yield;
    this.doing = acknowledge(w, id, receipt.digest) ? "acked" : "ack";
    yield;
    this.doing = "";
  }

  *#commit(id: string, hold: Hold | undefined, receipt: Receipt): Proc<Ingested> {
    if (this.#w.variant === "ack-first") {
      acknowledge(this.#w, id, receipt.digest);
      yield;
    }
    const ingested = yield* this.#update("commit", (s, r) => {
      const value = decideIngest(s, id, hold, receipt, r);
      const write = value === "committed" || value === "late" || value === "seen";
      return { value, write, ...(value === "committed" && hold ? { holds: [hold] } : {}) };
    });
    if (ingested === "committed") yield* this.#chargeAfter(id, receipt.usage);
    return ingested;
  }

  *#renew(): Proc {
    const mine = this.#w.stored.attempts.flatMap((a) => this.#holdOf(a.id) ?? []);
    const due = mine.some((h) => {
      const { until } = attemptOf(this.#w.stored, h.attempt)!.lease!;
      return until - this.#now < (TIMES.lease * 2) / 3;
    });
    if (!due) return;
    yield* this.#update("renew", (s, r) => {
      const write = moveLeases(s, mine, r.now + TIMES.lease, r);
      return { value: 0, write, holds: mine.filter((h) => heldAttempt(s, h, r)) };
    });
  }

  /** Section 7, "Unknown attempts": ask again to seal them, once for each process. */
  *#sealEnded(): Proc {
    const w = this.#w;
    for (const { id, state, outcome, launched, sealed, late, tableId } of w.stored.attempts) {
      const open = state === "ended" && (outcome === "unknown" || outcome === "left") && launched;
      if (!open || sealed || late !== "" || this.#asked.has(id)) continue;
      this.#asked.add(id);
      const token = yield* this.#update("seal", (s) => {
        const a = attemptOf(s, id);
        if (a?.state !== "ended") return { value: 0 };
        a.sealToken = ++s.fence;
        return { value: s.fence, write: true };
      });
      if (token === 0) continue;
      let answer: string = hostCancel(w, id, token);
      yield;
      if (answer === "never-started") answer = yield* this.#ofTable(tableId, answer);
      if (answer !== "never-started") continue;
      yield* this.#update("sealed", (s, r) => ({ value: 0, write: recordSeal(s, id, token, r) }));
    }
  }
}
