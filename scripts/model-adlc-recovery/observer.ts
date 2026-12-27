// Counts what really happened, beside the protocol: starts, begun runs, effects, charges, moves and
// the words of persons. It sees each write to the store and each act of the host. Where the record
// of the runtime and this count differ, an invariant of section 9 is broken.
import type { Receipt } from "./end.ts";
import { attemptOf, byHand } from "./state.ts";
import type { Attempt, Grant, Job, State } from "./state.ts";
import type { Broken } from "./variants.ts";

export interface Tag {
  actor: "runner" | "person" | "host" | "exwf";
  /** the moment the writer decided at */
  now: number;
  /** leases the write relies on */
  holds?: readonly { attempt: string; token: number }[];
}
interface Seen {
  item: number;
  purpose: "work" | "verify";
  /** work attempts of the item, older than this one, after which it may start */
  cleared: Set<string>;
  launched: boolean;
  sends: number;
  began: boolean;
  usage: number;
  accepted: boolean;
  /** a person said "plan it again" */
  said: boolean;
  outs: number;
  charges: number;
  receipt?: Receipt;
  committed: boolean;
  acknowledged: boolean;
  forgotten: boolean;
  /** launched after the copy of the state that was put back: section 17 */
  lost: boolean;
  /** a write that a restore took back had committed its receipt */
  booked: boolean;
}

export class Observer {
  readonly seen = new Map<string, Seen>();
  readonly broken: { invariant: Broken; what: string }[] = [];
  /** I4 as worded: starts sent when the attempt was not `running` any more */
  sentAfterEnd = 0;
  readonly #job: Job;
  readonly #grants = new Map<string, { approved: boolean; revoked: boolean; spec: number }>();
  /** effect keys with a write of their own that found the grant current */
  readonly #permits = new Set<string>();
  readonly #effects = new Set<string>();
  #token = 0;
  constructor(job: Job) {
    this.#job = job;
  }
  #fail(invariant: Broken, what: string): void {
    this.broken.push({ invariant, what });
  }
  #must(ok: boolean, invariant: Broken, what: () => string): void {
    if (!ok) this.#fail(invariant, what());
  }

  wrote(prev: State, next: State, tag: Tag): void {
    for (const h of tag.holds ?? []) {
      const token = attemptOf(prev, h.attempt)?.lease?.token;
      this.#must(
        token === h.token,
        "I7",
        () => `${h.attempt} written under ${h.token}, is ${token}`,
      );
    }
    this.#persons(prev, next, tag);
    let dispatched = false;
    for (const a of next.attempts) {
      const was = attemptOf(prev, a.id);
      if (!this.seen.has(a.id)) {
        dispatched = true;
        this.#dispatched(a, tag);
      }
      this.#lease(was, a);
      if (a.cancel && !was?.cancel) this.#cancelled(prev, a, tag);
      if (a.state === "running" && was?.state !== "running") this.#launched(prev, next, a, tag);
      if (a.state === "ended" && was?.state !== "ended") this.#ended(a);
      const held = next.ledger[a.id] === "held";
      this.#must(held === (a.state !== "ended"), "I9", () => `${a.id} ${a.state}, held: ${held}`);
    }
    this.#items(prev, next, tag);
    this.#lines(prev, next);
    if (dispatched) this.#budget(next);
    for (const g of next.grants) this.#used(prev, g, tag);
  }

  #persons(prev: State, next: State, tag: Tag): void {
    for (const p of prev.pendings) {
      const answer = next.decided[p.id];
      if (p.kind !== "question" || !answer || prev.decided[p.id]) continue;
      if (tag.actor === "runner" || answer.by !== "human" || answer.decision !== "approve")
        continue;
      this.seen.get(p.about)!.said = true;
    }
    for (const g of next.grants) {
      const was = prev.grants.find((x) => x.id === g.id);
      if (tag.actor !== "person" || was?.state === g.state) continue;
      if (g.state === "approved") {
        this.#grants.set(g.id, { approved: true, revoked: false, spec: g.spec });
      } else if (g.state === "revoked") {
        const truth = this.#grants.get(g.id);
        if (truth) truth.revoked = true;
      }
    }
  }

  /** I14: a person, a deadline or a changed text ends a run, and nothing else. */
  #cancelled(prev: State, a: Attempt, tag: Tag): void {
    const g = prev.grants.find((x) => x.id === a.startGrant);
    const stale = g !== undefined && g.spec !== prev.items[a.item]!.spec;
    const ok = tag.actor === "person" || tag.now >= a.deadline || stale;
    this.#must(ok, "I14", () => `${a.id} is told to stop, and nobody asked for that`);
  }

  /** I16: a person who takes back what a run has used stops that run. */
  revokeRefused(s: State, id: string): void {
    const g = s.grants.find((x) => x.id === id)!;
    const a = attemptOf(s, g.attempt)!;
    const ok = !this.#grants.get(id)?.approved || g.state === "revoked" || a.cancel;
    this.#must(ok, "I16", () => `the revoke of ${id} is refused, ${a.id} goes on with it`);
  }

  /** The state is an older copy: what was counted since then is counted from the copy on. */
  restored(prev: State, s: State): void {
    this.#token = s.fence;
    for (const [id, o] of this.seen) {
      const a = attemptOf(s, id);
      const was = attemptOf(prev, id);
      const digest = o.receipt?.digest;
      if (digest !== undefined && (was?.receipt === digest || was?.late === digest))
        o.booked = true;
      if (!a || (a.state === "issued" && o.launched)) o.lost = true;
      if (!a) continue;
      if (a.state === "issued") {
        o.sends = 0;
        o.began = false;
      }
      if (s.items[a.item]!.current === id) o.outs = 0;
      o.charges = s.lines.filter((l) => l.attempt === id).length;
      o.committed = a.receipt !== "";
      o.accepted = a.outcome === "accepted";
      const answer = s.decided[a.pending];
      o.said = answer?.by === "human" && answer.decision === "approve";
    }
    for (const g of s.grants) {
      const approved = ["approved", "used", "expired"].includes(g.state);
      this.#grants.set(g.id, { approved, revoked: g.state === "revoked", spec: g.spec });
    }
  }

  #dispatched(a: Attempt, tag: Tag): void {
    const cleared = new Set<string>();
    for (const [id, o] of this.seen) if (o.accepted || o.said || o.lost) cleared.add(id);
    this.seen.set(a.id, {
      item: a.item,
      purpose: a.purpose,
      cleared,
      launched: false,
      sends: 0,
      began: false,
      usage: 0,
      accepted: false,
      said: false,
      outs: 0,
      charges: 0,
      committed: false,
      acknowledged: false,
      forgotten: false,
      lost: false,
      booked: false,
    });
    this.#must(a.purpose === "work" || tag.actor === "person", "I3", () => `${a.id} not asked for`);
  }

  #lease(was: Attempt | undefined, a: Attempt): void {
    if (!a.lease || a.lease.token === was?.lease?.token) return;
    const { token } = a.lease;
    this.#must(token > this.#token, "I7", () => `token ${token} of ${a.id} after ${this.#token}`);
    this.#token = Math.max(token, this.#token);
  }

  #isCurrent(prev: State, id: string, now: number, state = "approved"): boolean {
    const truth = this.#grants.get(id);
    const g = prev.grants.find((x) => x.id === id);
    if (!truth?.approved || truth.revoked || g?.state !== state || now >= g.expires) return false;
    const item = prev.items[g.item]!;
    return item.spec === truth.spec && item.current === g.attempt;
  }

  #launched(prev: State, next: State, a: Attempt, tag: Tag): void {
    this.seen.get(a.id)!.launched = true;
    if (a.purpose === "verify" || !this.#job.items[a.item]!.startGrant) return;
    const g = next.grants.find((x) => x.id === a.startGrant);
    const ok = g?.state === "used" && this.#isCurrent(prev, g.id, tag.now);
    this.#must(ok, "I5", () => `${a.id} launched, its start grant is ${g?.state}`);
  }

  #used(prev: State, g: Grant, tag: Tag): void {
    if (g.state !== "used" || g.key === "") return;
    const was = prev.grants.find((x) => x.id === g.id);
    if (was?.state === "used" || tag.actor !== "host") return;
    if (attemptOf(prev, g.attempt)?.state !== "running") return;
    const start = this.#job.reuse && attemptOf(prev, g.attempt)!.startGrant;
    if (start && !this.#isCurrent(prev, start, tag.now, "used")) return;
    if (this.#isCurrent(prev, g.id, tag.now)) this.#permits.add(g.key);
  }

  #ended(a: Attempt): void {
    const seen = this.seen.get(a.id)!;
    if (a.receipt !== "") seen.committed = true;
    const { receipt } = seen;
    if (a.outcome === "accepted") {
      seen.accepted = receipt?.status === "completed" && !receipt.foreign;
      this.#must(seen.accepted, "I3", () => `${a.id} accepted without a completed run`);
    }
  }

  #items(prev: State, next: State, tag: Tag): void {
    for (const [i, item] of next.items.entries()) {
      const from = prev.items[i]!.current;
      if (byHand(prev.items[i]!)) {
        const kept = byHand(item) || tag.actor === "exwf";
        this.#must(kept, "I15", () => `the run of another hand on item ${i} is stopped`);
        continue;
      }
      if (!this.seen.has(from) || item.current === from) continue;
      const outs = ++this.seen.get(from)!.outs;
      this.#must(outs === 1, "I1", () => `item ${i} left the run of ${from} ${outs} times`);
    }
  }

  #lines(prev: State, next: State): void {
    const spent = next.iterations.map(() => 0);
    const count = new Map<string, number>();
    for (const line of next.lines) {
      spent[line.iteration]! += line.tokens;
      count.set(line.attempt, (count.get(line.attempt) ?? 0) + 1);
      const seen = this.seen.get(line.attempt)!;
      const sealed = attemptOf(next, line.attempt)?.sealed === true;
      const guess = sealed ? 0 : this.#job.items[seen.item]!.tokens;
      const right = line.tokens === (line.estimate ? guess : seen.receipt?.usage);
      this.#must(right, "I8", () => `${line.attempt} charged ${line.tokens}`);
    }
    for (const [id, n] of count) {
      const before = prev.lines.filter((l) => l.attempt === id).length;
      if (n > before) this.seen.get(id)!.charges += n - before;
      const { charges } = this.seen.get(id)!;
      this.#must(n === 1 && charges === 1, "I2", () => `${id}: ${n} lines, ${charges} charges`);
    }
    for (const [i, sum] of spent.entries())
      this.#must(sum === next.iterations[i]!.spent, "I2", () => `iteration ${i} is not its lines`);
    for (const a of next.attempts) {
      if (a.state !== "ended") continue;
      const { began, launched, lost } = this.seen.get(a.id)!;
      if (count.has(a.id)) this.#must(launched, "I8", () => `${a.id} charged, never launched`);
      else this.#must(!began || lost, "I8", () => `${a.id} ran and is not charged`);
      const free = a.outcome === "never-started" || a.outcome === "denied";
      if (free) this.#must(!count.has(a.id), "I8", () => `${a.id} never ran and is charged`);
    }
  }

  #budget(next: State): void {
    let used = 0;
    const iteration = next.iterations.length - 1;
    for (const l of next.lines) if (l.iteration === iteration) used += l.tokens;
    for (const a of next.attempts) if (a.state !== "ended") used += this.#job.items[a.item]!.tokens;
    this.#must(
      used <= this.#job.budget,
      "I6",
      () => `${used} of ${this.#job.budget} at a dispatch`,
    );
  }

  startSent(id: string, stored: State): void {
    const seen = this.seen.get(id);
    this.#must(seen?.launched === true, "I4", () => `start of ${id} before its launch is saved`);
    if (!seen) return;
    seen.sends++;
    this.#must(
      seen.sends === 1 || seen.lost,
      "I3",
      () => `start of ${id} sent ${seen.sends} times`,
    );
    if (attemptOf(stored, id)?.state !== "running") this.sentAfterEnd++;
  }

  runBegan(id: string, usage: number): void {
    const seen = this.seen.get(id);
    if (!seen) return;
    this.#must(!seen.began || seen.lost, "I3", () => `${id} runs a second time`);
    seen.began = true;
    seen.usage = usage;
    if (seen.purpose === "verify") return;
    let later = false;
    for (const [other, o] of this.seen) {
      if (other === id) later = true;
      else if (o.item === seen.item && o.purpose === "work" && o.began) {
        if (o.lost || seen.lost) continue;
        const ok = later ? o.cleared.has(id) : seen.cleared.has(other);
        this.#must(ok, "I3", () => `${id} and ${other} of one item both ran, nobody said so`);
      }
    }
  }

  runEnded(id: string, receipt: Receipt): void {
    const seen = this.seen.get(id);
    if (seen) seen.receipt = receipt;
  }

  effectDone(id: string, key: string, stored: State): void {
    const lost = this.seen.get(id)?.lost === true;
    this.#must(!this.#effects.has(key) || lost, "I5", () => `effect ${key} done twice`);
    this.#effects.add(key);
    this.#must(this.#permits.has(key), "I5", () => {
      const g = stored.grants.find((x) => x.key === key);
      const old = g && (this.#grants.get(g.id)?.revoked || g.spec !== stored.items[g.item]!.spec);
      const now = old ? ", and by now it is revoked or for an old text" : "";
      return `effect ${key} of ${id} without a write of its own that used a current grant${now}`;
    });
  }

  acknowledged(id: string, stored: State): void {
    const seen = this.seen.get(id);
    if (!seen) return;
    const a = attemptOf(stored, id);
    const digest = seen.receipt?.digest;
    const committed = digest !== undefined && (a?.receipt === digest || a?.late === digest);
    this.#must(
      committed || seen.booked,
      "I10",
      () => `receipt of ${id} acknowledged, not committed`,
    );
    seen.acknowledged = true;
  }

  /** I10, the other half: what the host still has. */
  receipts(readable: (id: string) => boolean): void {
    for (const [id, o] of this.seen) {
      if (!o.receipt || o.committed || o.acknowledged || o.forgotten) continue;
      this.#must(readable(id), "I10", () => `receipt of ${id} is gone and not committed`);
    }
  }

  fail(what: string): void {
    this.#fail("I13", what);
  }
}
