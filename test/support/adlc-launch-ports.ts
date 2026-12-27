// The setup of a launch-side case: the options of the operator, and the host with facts that a step may
// change. Pure, and compiled to Python like the case runner.
import type { Methodology, WorkflowState } from "../../src/core/types.ts";
import type { IntegratedOptions } from "../../src/integration/options.ts";
import type { CapabilityFacts } from "../../src/integration/ports.ts";
import { kanban } from "../../src/methodologies/kanban/index.ts";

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
  facts: CapabilityFacts;
  /** the reasons of the cancels that the host is to be told of */
  cancels: string[];
}
