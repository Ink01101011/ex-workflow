// The room check before the pilot: the baseline prompt only, each case once, in a store of its
// own under the store of the pilot. `report` never reads it.

import { join } from "node:path";
import { readCall } from "../handoff-errors/pilot-store.ts";
import type { Summary } from "../handoff-errors/paid-calls.ts";
import { digestText } from "../kit/digest.ts";
import { judged, paid, type RunOptions } from "./paid.ts";
import { buildPrompt } from "./prompt.ts";
import { runOrder, walk } from "./walk.ts";

export const CALIBRATE_PILOT = "clarification-calibrate";
export const CALIBRATION = "calibration";
/** With this many of 10 feasible baseline runs or more, two net wins cannot happen. */
export const NO_ROOM_FROM = 9;

const baseline = () => runOrder().filter((planned) => planned.arm === "baseline");

/** One store for each set of prompts, so that changed cases are calibrated anew. */
export function calibrationStore(store: string): string {
  const prompts = baseline().map(({ one, arm }) => buildPrompt(one, arm, [], 1));
  return join(store, CALIBRATION, digestText(prompts.join("\n")).slice(7, 19));
}

export type Calibration = Summary & { feasible: number; of: number; noRoom: boolean | null };

/** `noRoom` is null while a run is unfinished or invalid. */
export async function calibrate(options: RunOptions): Promise<Calibration> {
  const store = calibrationStore(options.store);
  const order = baseline();
  const summary = await paid(CALIBRATE_PILOT, store, options, (get, judge) =>
    walk(get, judge, order),
  );
  const driven = await walk(
    async (spec) => readCall(store, spec),
    judged(join(store, "judge")),
    order,
  );
  const scores = driven.flatMap((d) => (d.run?.valid ? [d.run.score] : []));
  const feasible = scores.filter((score) => score.feasible).length;
  const noRoom = scores.length === order.length ? feasible >= NO_ROOM_FROM : null;
  return { ...summary, feasible, of: order.length, noRoom };
}
