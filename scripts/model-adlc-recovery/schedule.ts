// One seed is one schedule: who steps next, what fails, and at the end, with faults off, whether
// everything has ended or waits for a person.
import { forget, pendingReceipts, startArrives, wipe } from "./host.ts";
import type { Mail } from "./host.ts";
import { exwfActs, personCall } from "./people.ts";
import { AHEAD, Others, planOf } from "./orders.ts";
import { Random } from "./random.ts";
import { Runner } from "./runner.ts";
import { attemptOf, byHand } from "./state.ts";
import type { Job } from "./state.ts";
import type { Broken, Variant } from "./variants.ts";
import { World } from "./world.ts";
import type { Proc } from "./world.ts";

export const STEPS = 200;
/** rounds with faults off until it counts as stuck */
const ROUNDS = 400;
/** Part the three generators of a seed. With these numbers the seeds named in the test catch. */
const MORE = 776;
const LATE = 179;
/** seconds; mostly within a lease, sometimes past every limit */
const JUMPS = [5, 5, 5, 40, 40, 40, 40, 160, 160, 160, 160, 950];

export interface Outcome {
  seed: number;
  steps: number;
  broken: { invariant: Broken; what: string }[];
}
interface Seat {
  runner: Runner | undefined;
  proc: Proc | undefined;
  /** steps until it is back, or awake */
  away: number;
}

function jobOf(random: Random, more: Random): Job {
  const items = [0, 1, 2].map(() => ({
    tokens: 10 + random.below(30),
    gate: random.chance(0.45),
    startGrant: random.chance(0.35),
    effects: random.pick([0, 1, 1, 2]),
    early: random.chance(0.5),
  }));
  const [budget, maxParallel] = [random.pick([70, 110, 200, 400]), random.pick([1, 2, 3])];
  return { items, budget, maxParallel, reuse: more.chance(0.3) };
}

class Schedule {
  readonly w: World;
  readonly #random: Random;
  readonly #skews: number[];
  readonly #seats: Seat[] = [0, 1].map(() => ({ runner: undefined, proc: undefined, away: 0 }));
  readonly #exwf: number;
  readonly #others: Others;
  /** the seat whose clock is still far ahead */
  #ahead: number;
  #wobbled: Runner | "no" | "over" = "no";
  #person: Proc | undefined;
  constructor(seed: number, variant: Variant, counts: Map<string, number>, trace?: string[]) {
    this.#random = new Random(seed);
    const random = this.#random;
    const more = new Random(seed ^ MORE);
    const job = jobOf(random, more);
    const late = new Random(seed ^ LATE);
    const plan = planOf(more, late);
    this.#ahead = plan.ahead;
    this.w = new World({
      random,
      more,
      late,
      plan,
      job,
      variant,
      counts,
      ...(trace ? { trace } : {}),
    });
    this.#others = new Others(this.w);
    this.#skews = [0, 1].map(() => this.#random.pick([0, 0, 20, -20, 100, -100]));
    this.#exwf = this.#random.pick([0, 0.1, 0.3]);
    this.w.say(() => `job ${JSON.stringify(job)}, seals: ${this.w.seals}, skews: ${this.#skews}`);
  }

  #runnerSteps(i: number): void {
    const { w } = this;
    const seat = this.#seats[i]!;
    if (!seat.proc) {
      seat.runner = new Runner(w, `runner ${i + 1}`, i === this.#ahead ? AHEAD : this.#skews[i]!);
      seat.proc = seat.runner.loop();
      w.say(() => `runner ${i + 1} starts as ${seat.runner!.holder}`);
    }
    if (seat.proc.next().done) {
      seat.proc = undefined;
      seat.away = this.#random.below(10);
    } else if (w.hits("runner dies")) {
      this.#countWindows(seat.runner!);
      w.say(() => `runner ${i + 1} dies`);
      seat.proc = undefined;
      seat.away = this.#random.below(20);
    } else if (w.hits("runner stalls")) {
      w.say(() => `runner ${i + 1} stalls`);
      seat.away = 5 + this.#random.below(25);
    } else if (w.hits("runner interrupted")) seat.proc = seat.runner!.letGo();
    if (i === this.#ahead && this.#wroteAhead() && w.more.chance(0.15)) {
      w.count("order: clock far ahead wrote a lease");
      w.say(() => `runner ${i + 1} dies, and its clock is put right`);
      this.#ahead = -1;
      seat.proc = undefined;
    }
  }
  #wroteAhead(): boolean {
    const { stored, time } = this.w;
    return stored.attempts.some((a) => a.lease && a.lease.until > time + AHEAD / 2);
  }
  /** The clock of the only runner goes ahead, and is right again while the same process lives. */
  #wobble(): void {
    const { w } = this;
    const { runner, proc } = this.#seats[0]!;
    if (!runner || !proc || this.#wobbled === "over") return;
    if (this.#wobbled === "no") {
      if (!w.late.chance(0.05)) return;
      runner.skew = AHEAD;
      this.#wobbled = runner;
      w.say(() => "the clock of runner 1 goes far ahead");
      return;
    }
    const { time, stored } = w;
    const wrote = stored.attempts.some(
      (a) => a.state === "running" && Math.max(a.deadline, a.cancelAt) > time + AHEAD / 2,
    );
    if (this.#wobbled === runner && !(wrote && w.late.chance(0.04))) return;
    if (this.#wobbled === runner) w.count("order: clock of a living runner ahead for a while");
    this.#rightClock();
  }
  #rightClock(): void {
    const { runner } = this.#seats[0]!;
    if (this.#wobbled === runner && runner) {
      runner.skew = this.#skews[0]!;
      this.w.say(() => "the clock of runner 1 is right again");
    }
    this.#wobbled = "over";
  }

  /** Where on the disk and at the host the dead runner left its attempts (section 3). */
  #countWindows(runner: Runner): void {
    const { w } = this;
    if (runner.doing === "plan") w.window("W1");
    if (runner.doing === "commit") w.window("W9");
    if (runner.doing === "ack") w.window("W10");
    if (runner.doing === "acked") w.window("W11");
    for (const a of w.stored.attempts) {
      if (a.state === "issued") w.window("W2");
      if (a.lease?.holder !== runner.holder) continue;
      const entry = w.table.get(a.id);
      const seen = w.observer.seen.get(a.id)!;
      if (seen.sends === 0) w.window("W4");
      else if (runner.doing === "send") w.window("W5");
      if (entry?.receipt) w.window("W8");
      else if (seen.began) w.window("W6");
    }
  }

  #deliver(mail: Mail): void {
    this.w.mail = this.w.mail.filter((m) => m !== mail);
    startArrives(this.w, mail);
  }

  #clock(seconds: number): void {
    this.w.time += seconds;
    this.w.say(() => `clock: ${this.w.time}`);
  }

  #personSteps(): void {
    this.#person ??= personCall(this.w);
    if (!this.#person || this.#person.next().done) this.#person = undefined;
    else if (this.w.hits("caller dies")) {
      this.w.say(() => "the person's process dies");
      this.#person = undefined;
    }
  }

  /** One atomic step of one actor. */
  step(): void {
    const { w } = this;
    for (const seat of this.#seats) if (seat.away > 0) seat.away--;
    const mail = w.time < w.backAt ? [] : w.mail.filter((m) => !m.slow || this.#random.chance(0.1));
    const actors: [number, () => void][] = [
      [this.#seats[0]!.away > 0 ? 0 : 3, () => this.#runnerSteps(0)],
      [this.#seats[1]!.away > 0 || w.plan.wobble ? 0 : 3, () => this.#runnerSteps(1)],
      [Math.min(2, w.runs.size) * 2, () => this.#random.pick([...w.runs.values()]).next()],
      [mail.length > 0 ? 2 : 0, () => this.#deliver(this.#random.pick(mail))],
      [0.5, () => this.#clock(this.#random.pick(JUMPS))],
      [2, () => this.#personSteps()],
      [this.#exwf, () => exwfActs(w)],
    ];
    let at = this.#random.next() * actors.reduce((sum, [weight]) => sum + weight, 0);
    actors.find(([weight]) => (at -= weight) < 0)?.[1]();
    if (w.table.size > 0 && w.hits("host forgets")) {
      const id = this.#random.pick([...w.table.keys()]);
      w.say(() => `host forgets ${id}`);
      forget(w, id);
    }
    if (w.table.size > 0 && w.hits("host wiped")) {
      wipe(w);
      w.say(() => `host lost its table, the new one is ${w.tableId}`);
    }
    if (w.hits("host unreachable")) {
      w.backAt = w.time + this.#random.pick([60, 400, 2000]);
      w.say(() => `host unreachable until ${w.backAt}`);
    }
    this.#others.step();
    if (this.w.plan.wobble) this.#wobble();
    w.observer.receipts((id) => w.table.get(id)?.receipt !== undefined);
  }

  /** Faults off; no person and no other writer. True when nothing is left to do. */
  finish(): boolean {
    const { w } = this;
    w.faults = false;
    w.backAt = 0;
    w.say(() => "faults off");
    this.#person = undefined;
    if (this.#ahead >= 0) this.#seats[this.#ahead]!.proc = undefined;
    this.#ahead = -1;
    this.#rightClock();
    for (const seat of this.#seats) seat.away = 0;
    const seats = this.w.plan.wobble ? [0] : [0, 1];
    for (let round = 0; round < ROUNDS; round++) {
      for (const mail of w.mail.slice()) this.#deliver(mail);
      if (round === 5) this.#others.handsEnd();
      for (const i of seats) for (let k = 0; k < 8; k++) this.#runnerSteps(i);
      for (const run of w.runs.values())
        for (let k = 1 + this.#random.below(3); k > 0; k--) run.next();
      this.#clock(25);
      if (w.observer.broken.length > 0) return true;
      if (this.#open() === undefined) return true;
    }
    w.observer.fail(this.#open()!);
    return false;
  }

  /** I13: a problem of the run loop names this run, which only its host can end. */
  #isTold(id: string): boolean {
    const { hanging, told, stored, table } = this.w;
    if (!hanging.has(id)) return false;
    const a = attemptOf(stored, id);
    // one more cancel ends any other run
    if (a?.state === "running") return told.has(id) && table.get(id)?.deaf === Infinity;
    // named as "it may still run"; one that a restored state does not know is in section 17
    return this.w.observer.seen.get(id)?.lost || a?.outcome === "unknown" || a?.outcome === "left";
  }
  /** It has its place and its tokens, so no problem says why it waits. */
  #couldStart(item: number): boolean {
    const { stored: s, job } = this.w;
    const open = s.attempts.filter((a) => a.state !== "ended");
    const held = open.reduce((n, a) => n + job.items[a.item]!.tokens, 0);
    const used = s.iterations.at(-1)!.spent + held + job.items[item]!.tokens;
    return open.length < job.maxParallel && used <= job.budget;
  }

  /** What has neither ended nor waits for a person. */
  #open(): string | undefined {
    const { stored: s, runs } = this.w;
    const waits = (id: string) => s.pendings.some((p) => p.id === id);
    let full = 0;
    for (const id of runs.keys()) {
      if (!this.#isTold(id)) return `the run of ${id} goes on`;
      full++;
    }
    const room = this.w.capacity - full;
    for (const a of s.attempts) {
      if (a.state === "running" && !runs.has(a.id)) return `${a.id} is still running in the state`;
      if (a.state === "issued") {
        const grant = s.grants.find((g) => g.id === a.startGrant);
        if (room > 0 && (!grant || !waits(grant.pending)))
          return `${a.id} is queued and nobody is asked`;
      }
      if (a.pending !== "" && !a.settled && !waits(a.pending)) return `${a.id}: question lost`;
    }
    for (const [i, item] of s.items.entries()) {
      const { current } = item;
      if (byHand(item)) return `item ${i} is at work by another hand`;
      if (item.status === "in_progress" && attemptOf(s, current)?.state === "ended")
        return `item ${i} in progress, its run is over`;
      if (item.status === "awaiting_human" && !s.pendings.some((p) => p.item === i))
        return `item ${i} waits for nobody`;
      if (item.status === "todo" && room > 0 && this.#couldStart(i))
        return `item ${i} could start and does not`;
    }
    for (const id of pendingReceipts(this.w))
      if (attemptOf(s, id)?.state === "running") return `receipt of ${id} not read`;
    return undefined;
  }
}

/** Runs one seed; stops at the first broken invariant, or at the first of `until`. */
export function runSeed(
  seed: number,
  variant: Variant,
  options: {
    until?: readonly Broken[];
    counts?: Map<string, number>;
    trace?: string[];
  } = {},
): Outcome {
  const schedule = new Schedule(seed, variant, options.counts ?? new Map(), options.trace);
  const { broken } = schedule.w.observer;
  const { until } = options;
  const stop = () => broken.some((b) => !until || until.includes(b.invariant));
  let steps = 0;
  let told = 0;
  const tell = () => {
    for (; told < broken.length; told++) {
      const b = broken[told]!;
      options.trace?.push(`BROKEN ${b.invariant}: ${b.what}`);
    }
  };
  while (steps < STEPS && !stop()) {
    schedule.step();
    steps++;
    tell();
  }
  if (!stop()) schedule.finish();
  tell();
  if (schedule.w.observer.sentAfterEnd > 0) schedule.w.count("start sent after another ended it");
  return { seed, steps, broken };
}
