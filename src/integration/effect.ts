// ADLC C3 (ex-workflow #62, docs/adlc/specs/C3-spec.md section 3, step E, and section 6): the calls of a
// host for a privileged effect. What they decide is in effect-rules.ts.
import type { ContractId } from "../common/adlc/types.ts";
import { boundPorts } from "./bounded.ts";
import {
  decideEffect,
  decideRequest,
  type AskedEffect,
  type EffectPermit,
  type EffectRequest,
} from "./effect-rules.ts";
import type { IntegratedOptions } from "./options.ts";
import type { CapabilityFacts, HostPorts } from "./ports.ts";
import { refused, type Answer } from "./record.ts";
import { updateState } from "./update.ts";

export type { EffectPermit, EffectRequest } from "./effect-rules.ts";

const LEASE_MS = 120_000;

/** The facts are read for each use, before the state: a host may lose what it could do at the launch. */
async function withFacts<N extends string, T>(
  ports: HostPorts<N>,
  { leaseMs = LEASE_MS }: IntegratedOptions<N>,
  use: (facts: CapabilityFacts) => Promise<Answer<T>>,
): Promise<Answer<T>> {
  let facts: CapabilityFacts;
  try {
    facts = await boundPorts(ports, leaseMs / 3).ports.facts();
  } catch (error) {
    return refused("unsupported-host", "/facts", `the host gave no facts: ${String(error)}`);
  }
  return use(facts);
}

/** Asks a person or a role for an effect grant for a running attempt; the run goes on meanwhile. */
export function requestEffect<N extends string>(
  ports: HostPorts<N>,
  options: IntegratedOptions<N>,
  ask: { attemptId: ContractId; action: string; resource: string; by: string },
): Promise<Answer<AskedEffect>> {
  const { store, clock, digest } = ports;
  const sha256 = (text: string) => digest.sha256(text);
  return withFacts(ports, options, (facts) =>
    updateState(store, (state) =>
      decideRequest(state, ask, { options, now: clock.now(), sha256, facts }),
    ),
  );
}

/**
 * The host asks this immediately before a privileged effect. Only an accepted answer permits it: a
 * refusal, an error or a timeout means that it must not start.
 */
export function authorizeEffect<N extends string>(
  ports: HostPorts<N>,
  options: IntegratedOptions<N>,
  request: EffectRequest,
): Promise<Answer<EffectPermit>> {
  const { store, clock, digest } = ports;
  const sha256 = (text: string) => digest.sha256(text);
  return withFacts(ports, options, (facts) =>
    updateState(store, (state) =>
      decideEffect(state, request, { options, now: clock.now(), sha256, facts }),
    ),
  );
}
