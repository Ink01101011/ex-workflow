// The 20 driven runs of #54 in the preregistered order. The driver and the report both go
// through here.

import type { CallSpec, CallState } from "../handoff-errors/pilot-store.ts";
import type { Case } from "./case.ts";
import { driveRun, type Run } from "./drive-run.ts";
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

/** Cases in id order; odd cases run `baseline` first, even cases `explain` first. */
export function runOrder(): { one: Case; arm: Arm }[] {
  return loadCases().flatMap((one, i) => {
    const arms: Arm[] = i % 2 === 0 ? ["baseline", "explain"] : ["explain", "baseline"];
    return arms.map((arm) => ({ one, arm }));
  });
}

class Missing extends Error {}

export async function walk(
  get: (spec: CallSpec, sofar: readonly Driven[]) => Promise<CallState>,
): Promise<Driven[]> {
  const out: Driven[] = [];
  for (const { one, arm } of runOrder()) {
    const calls: CallState[] = [];
    let run: Run | null = null;
    try {
      run = await driveRun(one, arm, async (prompt, turn) => {
        const key = `${arm}.${one.id}.t${turn}`;
        const call = await get({ key, variant: arm, scenario: one.id, prompt, input: "" }, out);
        if (call.state === "missing") throw new Missing();
        calls.push(call);
        return call.state === "done" ? call.output : undefined;
      });
    } catch (e) {
      if (!(e instanceof Missing)) throw e;
    }
    out.push({ one, arm, calls, run });
  }
  return out;
}
