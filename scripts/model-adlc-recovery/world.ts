// The store, the clock, the ids and the faults of one schedule, and `update`: load, decide, save.
import type { Rules } from "./end.ts";
import { Observer } from "./observer.ts";
import type { Tag } from "./observer.ts";
import type { Entry, Mail } from "./host.ts";
import type { Plan } from "./orders.ts";
import type { Random } from "./random.ts";
import { cloneState } from "./state.ts";
import type { Job, State } from "./state.ts";
import type { Variant } from "./variants.ts";

/** An actor. What it does between two `yield`s is one atomic step. */
export type Proc<T = void> = Generator<undefined, T, undefined>;

/** Chance of each fault, before the seed scales it. */
export const FAULTS = {
  "runner dies": 0.03,
  "runner stalls": 0.02,
  "runner interrupted": 0.006,
  "caller dies": 0.03,
  "answer lost before": 0.04,
  "answer lost after": 0.06,
  "start delayed": 0.25,
  "host forgets": 0.003,
  "host wiped": 0.002,
  "host unreachable": 0.004,
  "save throws before": 0.03,
  "save throws after": 0.03,
  "receipt lost": 0.05,
  "unreadable report": 0.03,
  "usage unknown": 0.1,
  "run crashes": 0.02,
  busy: 0.04,
  "effect fails": 0.05,
  "effect result lost": 0.06,
} as const;
export type Fault = keyof typeof FAULTS;
export const WINDOWS = [
  "W1",
  "W2",
  "W3",
  "W4",
  "W5",
  "W6",
  "W7",
  "W8",
  "W9",
  "W10",
  "W11",
] as const;
export type Window = (typeof WINDOWS)[number];

export class World {
  stored: State;
  revision = 0;
  /** made by the host with its table of keys */
  tableId = "t0";
  time = 0;
  faults = true;
  /** the host cannot be reached before this time */
  backAt = 0;
  readonly observer: Observer;
  readonly table = new Map<string, Entry>();
  readonly runs = new Map<string, Proc>();
  mail: Mail[] = [];
  /** runs that end only when they are told to */
  readonly hanging = new Set<string>();
  /** attempts that a problem of the run loop names */
  readonly told = new Set<string>();
  readonly seals: boolean;
  /** how many runs the host takes at once */
  readonly capacity: number;
  readonly counts: Map<string, number>;
  readonly trace: string[] | undefined;
  readonly random: Random;
  /** for the orders of orders.ts */
  readonly more: Random;
  /** for those of the third review */
  readonly late: Random;
  readonly plan: Plan;
  readonly job: Job;
  readonly variant: Variant;
  readonly #rates = new Map<Fault, number>();
  #ids = 0;
  constructor(setup: {
    random: Random;
    more: Random;
    late: Random;
    plan: Plan;
    job: Job;
    variant: Variant;
    counts: Map<string, number>;
    trace?: string[];
  }) {
    const { random, job } = setup;
    this.random = random;
    this.more = setup.more;
    this.late = setup.late;
    this.plan = setup.plan;
    this.job = job;
    this.variant = setup.variant;
    this.counts = setup.counts;
    this.trace = setup.trace;
    this.observer = new Observer(job);
    this.seals = random.chance(0.8);
    this.capacity = random.pick([1, 2, 3]);
    for (const [name, base] of Object.entries(FAULTS) as [Fault, number][])
      this.#rates.set(name, base * random.pick([0, 0.5, 1, 1, 3]));
    this.stored = {
      items: job.items.map(() => ({ status: "todo", spec: 1, stage: 0, current: "", evidence: 0 })),
      attempts: [],
      grants: [],
      pendings: [],
      decided: {},
      lines: [],
      iterations: [{ spent: 0, turns: 0 }],
      ledger: {},
      fence: 0,
    };
  }
  count(what: string): void {
    this.counts.set(what, (this.counts.get(what) ?? 0) + 1);
  }
  window(id: Window): void {
    this.count(`window: ${id}`);
  }
  /** Whether this fault happens now. */
  hits(fault: Fault): boolean {
    if (!this.faults || !this.random.chance(this.#rates.get(fault)!)) return false;
    this.count(`fault: ${fault}`);
    return true;
  }
  say(line: () => string): void {
    this.trace?.push(line());
  }
  newId = (kind: string): string => `${kind}${++this.#ids}`;
  itemOf(id: string): number {
    return this.observer.seen.get(id)?.item ?? 0;
  }
  approved(key: string): boolean {
    return this.stored.grants.some((g) => g.key === key && g.state === "approved");
  }
  rules(now: number): Rules {
    return {
      job: this.job,
      variant: this.variant,
      now,
      newId: this.newId,
      count: (what) => this.count(what),
    };
  }
  put(next: State, tag: Tag): void {
    const prev = this.stored;
    this.stored = next;
    this.revision++;
    this.observer.wrote(prev, next, tag);
  }
  restore(copy: State): void {
    this.observer.restored(this.stored, copy);
    this.stored = cloneState(copy);
    this.revision++;
    this.say(() => `the copy is put back${describe(copy)}`);
  }
}

/** A call to the host: it may not arrive, or its answer may not come back. */
export function rpcAnswer<T extends string | object>(
  w: World,
  what: string,
  call: () => T,
): T | "unreachable" {
  if (w.time < w.backAt || w.hits("answer lost before")) {
    w.say(() => `${what}: did not arrive`);
    return "unreachable";
  }
  const answer = call();
  if (w.hits("answer lost after")) {
    w.say(() => `${what}: answer lost`);
    return "unreachable";
  }
  w.say(() => `${what}: ${typeof answer === "string" ? answer : "found"}`);
  return answer;
}

export interface Caller {
  actor: Tag["actor"];
  doing: string;
  name?: string;
  skew?: number;
  /** told what is about to be written, for the count of crash windows */
  about?: (doing: string) => void;
}
export interface Decided<T> {
  value: T;
  write?: boolean;
  holds?: readonly { attempt: string; token: number }[];
}

/** Section 6: load, decide, save, and all of it again after a conflict or a throw. */
export function* update<T>(
  w: World,
  who: Caller,
  decide: (state: State, rules: Rules) => Decided<T>,
): Proc<T> {
  for (;;) {
    const { revision } = w;
    const next = cloneState(w.stored);
    const now = w.time + (who.skew ?? 0);
    const { value, write, holds } = decide(next, w.rules(now));
    if (!write) {
      // a runner that has nothing to write reads again before its next act
      if (who.actor !== "runner") yield;
      return value;
    }
    who.about?.(who.doing);
    yield;
    const name = `${who.name ?? who.actor}: save ${who.doing}`;
    const tag: Tag = { actor: who.actor, now, ...(holds ? { holds } : {}) };
    const windows = () => {
      if (who.doing === "plan") w.window("W3");
      if (who.doing === "commit") w.window("W9");
    };
    if (w.hits("save throws before")) {
      windows();
      w.say(() => `${name}: throws, nothing written`);
    } else if (w.revision !== revision && w.variant !== "no-cas") {
      w.count("conflict");
      w.say(() => `${name}: conflict`);
    } else {
      w.put(next, tag);
      if (!w.hits("save throws after")) {
        w.say(() => `${name}: saved${describe(next)}`);
        who.about?.("");
        yield;
        return value;
      }
      windows();
      w.say(() => `${name}: written, but throws${describe(next)}`);
    }
    who.about?.("");
    yield;
  }
}

/** The attempts and items after a write, for the printed schedule. */
export function describe(s: State): string {
  const items = s.items.map((i) => `${i.status}${i.current ? `(${i.current})` : ""}`);
  const attempts = s.attempts.map(
    (a) => `${a.id}/i${a.item}:${a.outcome ?? a.state}${a.lease ? `@${a.lease.token}` : ""}`,
  );
  return ` [${items.join(" ")} | ${attempts.join(" ")}]`;
}
