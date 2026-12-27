// The orders that the reviews of #62 found. They draw from a second generator: a seed that has none of
// them keeps the schedule it had before they were here.
import type { Random } from "./random.ts";
import { cloneState } from "./state.ts";
import type { State } from "./state.ts";
import type { World } from "./world.ts";

export const ORDERS = [
  "waiting item moved",
  "older state restored",
  "clock far ahead wrote a lease",
  "cancel not heard",
  "used grant ran out",
] as const;
export type Order = (typeof ORDERS)[number];

/** What can happen in this schedule. */
export interface Plan {
  moves: boolean;
  restores: boolean;
  /** the seat whose first process has a clock that is far ahead, or -1 */
  ahead: number;
  /** some runs end only when they are told to, and the host may lose what it was told */
  hangs: boolean;
}
export const planOf = (random: Random): Plan => ({
  moves: random.chance(0.3),
  restores: random.chance(0.15),
  ahead: random.chance(0.1) ? random.below(2) : -1,
  hangs: random.chance(0.25),
});

/** What a person or a role does beside the runtime. */
export class Others {
  readonly #w: World;
  #copy: State | undefined;
  #done = false;
  constructor(w: World) {
    this.#w = w;
  }
  step(): void {
    const { plan, more } = this.#w;
    if (plan.moves && more.chance(0.08)) this.#move();
    if (plan.restores && !this.#done && more.chance(0.03)) this.#backup();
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
