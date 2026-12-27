// One seed is one schedule: who steps next, what fails, and at the end, with faults off, whether
// everything has ended or waits for a person.
import { forget, pendingReceipts, startArrives, wipe } from "./host.ts";
import type { Mail } from "./host.ts";
import { exwfActs, personCall } from "./people.ts";
import { Random } from "./random.ts";
import { Runner } from "./runner.ts";
import { attemptOf } from "./state.ts";
import type { Job } from "./state.ts";
import type { Broken, Variant } from "./variants.ts";
import { World } from "./world.ts";
import type { Proc } from "./world.ts";

export const STEPS = 200;
/** rounds with faults off until it counts as stuck */
const ROUNDS = 400;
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

function jobOf(random: Random): Job {
  const items = [0, 1, 2].map(() => ({
    tokens: 10 + random.below(30),
    gate: random.chance(0.45),
    startGrant: random.chance(0.35),
    effects: random.pick([0, 1, 1, 2]),
    early: random.chance(0.5),
  }));
  return { items, budget: random.pick([70, 110, 200, 400]), maxParallel: random.pick([1, 2, 3]) };
}

class Schedule {
  readonly w: World;
  readonly #random: Random;
  readonly #skews: number[];
  readonly #seats: Seat[] = [0, 1].map(() => ({ runner: undefined, proc: undefined, away: 0 }));
  readonly #exwf: number;
  #person: Proc | undefined;
  constructor(seed: number, variant: Variant, counts: Map<string, number>, trace?: string[]) {
    this.#random = new Random(seed);
    const job = jobOf(this.#random);
    this.w = new World({ random: this.#random, job, variant, counts, ...(trace ? { trace } : {}) });
    this.#skews = [0, 1].map(() => this.#random.pick([0, 0, 20, -20, 100, -100]));
    this.#exwf = this.#random.pick([0, 0.1, 0.3]);
    this.w.say(() => `job ${JSON.stringify(job)}, seals: ${this.w.seals}, skews: ${this.#skews}`);
  }

  #runnerSteps(i: number): void {
    const { w } = this;
    const seat = this.#seats[i]!;
    if (!seat.proc) {
      seat.runner = new Runner(w, `runner ${i + 1}`, this.#skews[i]!);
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
      [this.#seats[1]!.away > 0 ? 0 : 3, () => this.#runnerSteps(1)],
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
    w.observer.receipts((id) => w.table.get(id)?.receipt !== undefined);
  }

  /** Faults off; no person and no other writer. True when nothing is left to do. */
  finish(): boolean {
    const { w } = this;
    w.faults = false;
    w.backAt = 0;
    w.say(() => "faults off");
    this.#person = undefined;
    for (const seat of this.#seats) seat.away = 0;
    for (let round = 0; round < ROUNDS; round++) {
      for (const mail of w.mail.slice()) this.#deliver(mail);
      for (const i of [0, 1]) for (let k = 0; k < 8; k++) this.#runnerSteps(i);
      for (const run of w.runs.values())
        for (let k = 1 + this.#random.below(3); k > 0; k--) run.next();
      this.#clock(25);
      if (w.observer.broken.length > 0) return true;
      if (this.#open() === undefined) return true;
    }
    w.observer.fail(this.#open()!);
    return false;
  }

  /** What has neither ended nor waits for a person. */
  #open(): string | undefined {
    const { stored: s, runs } = this.w;
    const waits = (id: string) => s.pendings.some((p) => p.id === id);
    if (runs.size > 0) return "a run goes on";
    for (const a of s.attempts) {
      if (a.state === "running") return `${a.id} is still running in the state`;
      if (a.state === "issued") {
        const grant = s.grants.find((g) => g.id === a.startGrant);
        if (!grant || !waits(grant.pending)) return `${a.id} is queued and nobody is asked`;
      }
      if (a.pending !== "" && !a.settled && !waits(a.pending)) return `${a.id}: question lost`;
    }
    for (const [i, item] of s.items.entries()) {
      const { current } = item;
      if (item.status === "in_progress" && attemptOf(s, current)?.state === "ended")
        return `item ${i} in progress, its run is over`;
      if (item.status === "awaiting_human" && !s.pendings.some((p) => p.item === i))
        return `item ${i} waits for nobody`;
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
