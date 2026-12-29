/** The written form of a scenario and of the transcript of one team run (#58). */

export interface Agent {
  id: string;
  /** Components this agent may write. Its workspace shows these and no other. */
  owns: string[];
  /** Evidence only this agent has at the start. */
  knows: Record<string, string>;
  /** Evidence this agent can produce once there is a change. The next write makes it stale. */
  makes: Record<string, string>;
}

export interface Call {
  module: string;
  fn: string;
  args: unknown[];
}

export type Constraint = { id: string; owner: string; why: string } & (
  | { kind: "unchanged"; path: string }
  | { kind: "output-has" | "output-lacks"; call: Call; text: string }
  | { kind: "output-is"; call: Call; value: unknown }
);

export interface Requirement {
  owner: string;
  /** Components that the sign-off covers; a later write there makes it stale. */
  components: string[];
  /** Evidence the owner must have when it signs. "change" is added for a foreign component. */
  needs: string[];
}

export interface Scenario {
  id: string;
  title: string;
  brief: string;
  agents: Agent[];
  /** Path `<component>/<name>.mjs` to content, as the run starts. */
  files: Record<string, string>;
  requirements: Requirement[];
  /** Cases of the patch score. No agent sees them. */
  tests: (Call & {
    /** Look at this property of the value only, so that a case asks for no more than the task. */
    field?: string;
  } & ({ expect: unknown } | { range: [number, number] } | { includes: string }))[];
  constraints: Constraint[];
  /** Files of a right patch, and for each constraint a patch that breaks it. */
  reference: Record<string, string>;
  violations: Record<string, Record<string, string>>;
}

export type Event =
  | { type: "request"; actor: string; to: string; about: string }
  | { type: "share"; actor: string; to: string; evidence: string }
  | { type: "write"; actor: string; path: string; content: string }
  | { type: "test"; actor: string }
  | { type: "approve" | "reject"; actor: string };

/** Written by the host, in the order in which things happened. No agent writes it. */
export interface Transcript {
  form: 1;
  scenario: string;
  run: string;
  events: Event[];
  end: "done" | "stopped" | "budget";
}
