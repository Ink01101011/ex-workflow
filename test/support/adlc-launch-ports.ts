// The host of a launch-side case: a store in memory, a clock that the step sets and facts that the
// step may change. Pure, and compiled to Python like the case runner.
import type { Methodology, WorkflowState } from "../../src/core/types.ts";
import type { IntegratedOptions } from "../../src/integration/options.ts";
import type { CapabilityFacts, HostPorts } from "../../src/integration/ports.ts";
import { kanban } from "../../src/methodologies/kanban/index.ts";
import { caseDigest, instant } from "./adlc-flow-view.ts";

export interface LaunchSetup {
  items?: string[];
  /** the start grant of a run, and how often it may be used; none when missing */
  start?: "once" | "attempt";
  /** how often an effect grant may be used */
  effect?: "once" | "attempt";
  advisory?: boolean;
  /** whom `actorFor` names */
  actor?: string;
}

export const START = { action: "run.start", resource: "repo:o/r" };
export const PUSH = { action: "git.push", resource: "git:o/r#main" };

export const caseFacts = (over?: Partial<CapabilityFacts>): CapabilityFacts => ({
  hostId: "host-1",
  tableId: "table-1",
  kind: "fake",
  contractVersions: [1],
  idempotentStart: true,
  fencing: true,
  seals: true,
  durableReceipts: true,
  grants: "enforced",
  isolation: "enforced",
  usage: "actual",
  ...over,
});

const rule = (use: "once" | "attempt") => ({
  issuer: "human" as const,
  use,
  maxTtlMs: 3_600_000,
});

export function caseOptions({ start, effect, advisory, actor }: LaunchSetup): IntegratedOptions {
  const actions: Record<string, ReturnType<typeof rule>> = {};
  if (start) actions[START.action] = rule(start);
  if (effect) actions[PUSH.action] = rule(effect);
  const options: IntegratedOptions = {
    methodologyAt: () => kanban() as unknown as Methodology<unknown, string>,
    trustedHosts: ["host-1"],
    evidence: "none",
    policy: { actions },
    facts: () => ({}),
    startGrant: () => (start ? START : undefined),
    actorFor: () => actor ?? "agent-7",
    modelFor: () => "model-x",
  };
  if (advisory !== undefined) options.advisory = advisory;
  return options;
}

export interface CaseHost {
  state: WorkflowState<string>;
  writes: number;
  seconds: number;
  facts: CapabilityFacts;
  /** the reasons of the cancels that the host was asked for */
  cancels: string[];
}

export function casePorts(host: CaseHost): HostPorts {
  const ports = {
    store: {
      load: async () => ({ state: host.state, revision: String(host.writes) }),
      save: async (state: WorkflowState<string>, expected: string) => {
        if (expected !== String(host.writes)) return { kind: "conflict" as const };
        host.state = state;
        host.writes++;
        return { kind: "saved" as const, revision: String(host.writes) };
      },
    },
    // never over: each call of this host answers at once
    clock: { now: () => instant(host.seconds), wait: () => new Promise<void>(() => {}) },
    ids: { next: (kind: string) => `${kind}-x` },
    digest: { sha256: caseDigest },
    runner: {
      capacity: async () => 8,
      start: async () => ({ kind: "started" as const }),
      status: async () => ({ kind: "running" as const }),
      cancel: async (_ref: unknown, _fence: number, reason: string) => {
        host.cancels.push(reason);
        return { kind: "stopping" as const };
      },
    },
    receipts: {
      pending: async () => [],
      read: async () => ({ kind: "none" as const }),
      acknowledge: async () => {},
    },
    facts: async () => host.facts,
  };
  return ports as unknown as HostPorts;
}
