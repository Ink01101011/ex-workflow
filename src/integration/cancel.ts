// ADLC C3 (ex-workflow #62, docs/adlc/specs/C3-spec.md section 7): the word that a run has to stop, or
// that a permission is taken back. It is saved first and then told to the host, whose word decides.
import type { ContractId } from "../common/adlc/types.ts";
import { boundPorts } from "./bounded.ts";
import { decideRevoke, requestCancel, type Ask } from "./cancel-rules.ts";
import { askCancel } from "./observe.ts";
import type { IntegratedOptions } from "./options.ts";
import type { HostPorts } from "./ports.ts";
import { refused, type Answer, type Attempt } from "./record.ts";
import { updateState } from "./update.ts";

const LEASE_MS = 120_000;

/** Passes a stored request on to the host. Its holder finds out what came of it, and asks again. */
async function tellHost<N extends string>(
  ports: HostPorts<N>,
  { leaseMs = LEASE_MS }: IntegratedOptions<N>,
  attempt: Attempt | undefined,
): Promise<void> {
  if (!attempt?.cancel || !attempt.lease) return;
  const bound = boundPorts(ports, leaseMs / 3).ports;
  await askCancel(bound, attempt, attempt.lease.token, attempt.cancel.reason);
}

/** A person stops an attempt. Whoever supervises it ends it; a run that has finished wins. */
export async function cancelAttempt<N extends string>(
  ports: HostPorts<N>,
  options: IntegratedOptions<N>,
  attemptId: ContractId,
  ask: Ask,
): Promise<Answer<Attempt>> {
  if (ask?.by === "system") return refused("actor-conflict", "/by", '"system" is not a person');
  const { store, clock } = ports;
  const answer = await updateState(store, (state) =>
    requestCancel(state, attemptId, ask, clock.now()),
  );
  if (answer.ok) await tellHost(ports, options, answer.value);
  return answer;
}

/**
 * A person takes a permission back. `started`: it was used, so its effect may have started; then the same
 * write asks for the end of its run, whose receipt says what became of the effect.
 */
export async function revokeGrant<N extends string>(
  ports: HostPorts<N>,
  options: IntegratedOptions<N>,
  grantId: ContractId,
  ask: Ask,
): Promise<Answer<{ started: boolean }>> {
  const { store, clock } = ports;
  const answer = await updateState(store, (state) =>
    decideRevoke(state, grantId, ask, clock.now()),
  );
  if (!answer.ok) return answer;
  const { started, attempt } = answer.value;
  if (started) await tellHost(ports, options, attempt);
  return { ok: true, value: { started } };
}
