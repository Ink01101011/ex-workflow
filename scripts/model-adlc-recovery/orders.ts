// The orders that the reviews of #62 found. They draw from a second generator: a seed that has none of
// them keeps the schedule it had before they were here.
import type { Random } from "./random.ts";
import { byHand, cloneState, HAND } from "./state.ts";
import type { State } from "./state.ts";
import type { World } from "./world.ts";

export const ORDERS = [
  "waiting item moved",
  "older state restored",
  "clock far ahead wrote a lease",
  "cancel not heard",
  "used grant ran out",
  "other hand starts an item",
  "clock of a living runner ahead for a while",
  "person with a clock ahead cancels",
  "grant revoked after it ran out",
] as const;
export type Order = (typeof ORDERS)[number];

/** a clock that is wrong by more than a whole schedule, in seconds */
export const AHEAD = 1_000_000;

/** What can happen in this schedule. */
export interface Plan {
  moves: boolean;
  restores: boolean;
  /** the seat whose first process has a clock that is far ahead, or -1 */
  ahead: number;
  /** some runs end only when they are told to, and the host may lose what it was told */
  hangs: boolean;
  /** another hand starts items */
  hands: boolean;
  /** there is one runner, and its clock is far ahead for a while */
  wobble: boolean;
  personAhead: boolean;
  revokes: boolean;
}
export function planOf(random: Random, late: Random): Plan {
  const moves = random.chance(0.3);
  const restores = random.chance(0.15);
  const ahead = random.chance(0.1) ? random.below(2) : -1;
  const hangs = random.chance(0.25);
  const hands = late.chance(0.25);
  const wobble = late.chance(0.15);
  const personAhead = late.chance(0.08);
  const revokes = late.chance(0.5);
  return {
    moves,
    restores,
    ahead: wobble ? -1 : ahead,
    hangs: hangs || wobble || personAhead,
    hands,
    wobble,
    personAhead,
    revokes,
  };
}

/** What a person or a role does beside the runtime. */
export class Others {
  readonly #w: World;
  #copy: State | undefined;
  #done = false;
  constructor(w: World) {
    this.#w = w;
  }
  step(): void {
    const { plan, more, late } = this.#w;
    if (plan.hands && late.chance(0.08)) this.#hand();
    if (plan.moves && more.chance(0.08)) this.#move();
    if (plan.restores && !this.#done && more.chance(0.03)) this.#backup();
  }

  /** As `exwf next`: an item in the queue, or one whose question a role has moved it away from. */
  #hand(): void {
    const w = this.#w;
    if (w.stored.items.some(byHand)) {
      if (w.late.chance(0.4)) this.handsEnd();
      return;
    }
    const next = cloneState(w.stored);
    const asked = (i: number) => next.pendings.some((p) => p.kind === "question" && p.item === i);
    const free = next.items.filter(
      (item, i) => item.status === "todo" || (item.status === "awaiting_human" && asked(i)),
    );
    if (free.length === 0) return;
    const item = w.late.pick(free);
    item.status = "in_progress";
    item.current = w.newId(HAND);
    w.count("order: other hand starts an item");
    w.say(() => `another hand starts item ${next.items.indexOf(item)}`);
    w.put(next, { actor: "exwf", now: w.time });
  }
  handsEnd(): void {
    const w = this.#w;
    if (!w.stored.items.some(byHand)) return;
    const next = cloneState(w.stored);
    for (const item of next.items)
      if (byHand(item)) {
        item.status = "todo";
        item.current = "";
      }
    w.say(() => "the other hand has ended its run");
    w.put(next, { actor: "exwf", now: w.time });
  }

  /** As `uncommit` and `commit`: the item is in its queue again, and its question stays. */
  #move(): void {
    const w = this.#w;
    const next = cloneState(w.stored);
    const waiting = next.items.filter((i) => i.status === "awaiting_human");
    if (waiting.length === 0) return;
    const item = w.more.pick(waiting);
    item.status = "todo";
    w.count("order: waiting item moved");
    w.say(() => `a role moves item ${next.items.indexOf(item)} back to its queue`);
    w.put(next, { actor: "exwf", now: w.time });
  }

  /** First takes a copy, later puts it back. The host keeps its table. */
  #backup(): void {
    const w = this.#w;
    if (!this.#copy) {
      this.#copy = cloneState(w.stored);
      w.say(() => "a copy of the state is made");
      return;
    }
    if (this.#copy.fence === w.stored.fence) return;
    this.#done = true;
    w.count("order: older state restored");
    w.restore(this.#copy);
  }
}
