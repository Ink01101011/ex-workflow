// ADLC C3 (ex-workflow #62, docs/adlc/specs/C3-spec.md section 3, steps D, L and S): plan, save, and only
// then tell the host.
import type { ContractId } from "../common/adlc/types.ts";
import { planLaunch, type LaunchPlan } from "./launch.ts";
import type { IntegratedOptions } from "./options.ts";
import type { CapabilityFacts, HostPorts, StartOrder } from "./ports.ts";
import { refused, type Answer } from "./record.ts";
import { updateState } from "./update.ts";

/**
 * Launches what may start and sends each order once. What the host answers is not used here: a start
 * that was refused, or whose answer was lost, is found out with `status` and `cancel` like after a
 * crash (section 3, W4 and W5).
 */
export async function dispatchReady<N extends string>(
  ports: HostPorts<N>,
  options: IntegratedOptions<N>,
  holder: ContractId,
  places: number,
): Promise<Answer<LaunchPlan>> {
  const { store, clock, ids, digest, runner } = ports;
  let facts: CapabilityFacts;
  try {
    facts = await ports.facts();
  } catch (error) {
    return refused("unsupported-host", "/facts", `the host gave no facts: ${String(error)}`);
  }
  // one that cannot tell takes nothing
  let capacity = 0;
  try {
    capacity = await runner.capacity();
  } catch {}
  const answer = await updateState(store, (state) =>
    planLaunch(state, {
      options,
      facts,
      holder,
      places,
      capacity,
      now: clock.now(),
      newId: (kind) => ids.next(kind),
      sha256: (text) => digest.sha256(text),
    }),
  );
  if (!answer.ok) return answer;
  const start = async (order: StartOrder) => runner.start(order);
  await Promise.allSettled(answer.value.orders.map(start));
  return answer;
}
