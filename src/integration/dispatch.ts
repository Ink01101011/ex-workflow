// ADLC C3 (ex-workflow #62, docs/adlc/specs/C3-spec.md section 3, steps D, L and S): plan, save, and only
// then tell the host. The one place that launches what `next()` offers.
import type { ContractId } from "../common/adlc/types.ts";
import { planLaunch, type LaunchPlan } from "./launch.ts";
import { freePlaces } from "./limits.ts";
import type { IntegratedOptions } from "./options.ts";
import type { CapabilityFacts, HostPorts, StartOrder } from "./ports.ts";
import { readRecord, refused, type Answer } from "./record.ts";
import { updateState } from "./update.ts";

export interface Dispatched extends LaunchPlan {
  /** what the host said it takes; 0 when it could not tell */
  capacity: number;
}

/**
 * Launches what may start and sends each order once. The free places are counted in the state that the
 * launch replaces: two loops together keep to `maxParallel`. What the host answers is not used here: a
 * start that was refused, or whose answer was lost, is found out with `status` and `cancel` like after a
 * crash (section 3, W4 and W5). The caller bounds the ports: no host call here has a limit of its own.
 */
export async function dispatchReady<N extends string>(
  ports: HostPorts<N>,
  options: IntegratedOptions<N>,
  holder: ContractId,
): Promise<Answer<Dispatched>> {
  const { store, clock, ids, digest, runner } = ports;
  let facts: CapabilityFacts;
  try {
    facts = await ports.facts();
  } catch (error) {
    const why = error instanceof Error ? error.message : String(error);
    return refused("unsupported-host", "/facts", `the host gave no facts: ${why}`);
  }
  // one that cannot tell takes nothing
  let capacity = 0;
  try {
    capacity = await runner.capacity();
  } catch {}
  const answer = await updateState(store, (state) => {
    const read = readRecord(state);
    return planLaunch(state, {
      options,
      facts,
      holder,
      places: freePlaces(read.ok ? read.value : undefined, capacity, options.maxParallel ?? 1),
      capacity,
      now: clock.now(),
      newId: (kind) => ids.next(kind),
      sha256: (text) => digest.sha256(text),
    });
  });
  if (!answer.ok) return answer;
  const start = async (order: StartOrder) => runner.start(order);
  await Promise.allSettled(answer.value.orders.map(start));
  return { ok: true, value: { ...answer.value, capacity } };
}
