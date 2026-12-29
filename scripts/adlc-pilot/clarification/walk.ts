// The driven runs of #54 in the preregistered order. The driver, the calibration and the
// report all go through here.

import type { CallSpec, CallState } from "../handoff-errors/pilot-store.ts";
import type { Case } from "./case.ts";
import { driveRun, Missing, type Judge, type Run } from "./drive-run.ts";
import { loadCases } from "./load.ts";
import type { Arm } from "./prompt.ts";

export interface Driven {
  one: Case;
  arm: Arm;
  /** The started calls, in the order of the turns. */
  calls: CallState[];
  /** Null while a call of the run is missing. */
  run: Run | null;
}

export interface Planned {
  one: Case;
  arm: Arm;
}

/** Cases in id order; odd cases run `baseline` first, even cases `explain` first. */
export function runOrder(): Planned[] {
  return loadCases().flatMap((one, i) => {
    const arms: Arm[] = i % 2 === 0 ? ["baseline", "explain"] : ["explain", "baseline"];
    return arms.map((arm) => ({ one, arm }));
  });
}

export async function walk(
  get: (spec: CallSpec, sofar: readonly Driven[]) => Promise<CallState>,
  judge: (one: Case) => Judge,
  order: readonly Planned[] = runOrder(),
): Promise<Driven[]> {
  const out: Driven[] = [];
  for (const { one, arm } of order) {
    const calls: CallState[] = [];
    let run: Run | null = null;
    try {
      const call = async (prompt: string, turn: number) => {
        const key = `${arm}.${one.id}.t${turn}`;
        const state = await get({ key, variant: arm, scenario: one.id, prompt, input: "" }, out);
        if (state.state === "missing") throw new Missing();
        calls.push(state);
        return state.state === "done" ? state.output : undefined;
      };
      run = await driveRun(one, arm, call, judge(one));
    } catch (e) {
      if (!(e instanceof Missing)) throw e;
    }
    out.push({ one, arm, calls, run });
  }
  return out;
}
