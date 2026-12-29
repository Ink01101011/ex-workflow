import { fail, failInput } from "./errors.ts";
import { assertRoleId } from "./roles/require.ts";
import type { Event, MethodologyName, Role, Stage, WorkflowState } from "./types.ts";

export function nowOf(now?: string): string {
  return now ?? new Date().toISOString();
}

export interface CreateStateInput<N extends string = MethodologyName> {
  methodology: N;
  config: unknown;
  stages: Stage[];
  roles: Role[];
  now?: string;
}

// The first overload is the 1.1 signature: a built-in name keeps the plain WorkflowState type
// instead of narrowing to one literal; a custom name gets WorkflowState<"its-name">. The 1.1
// signature is repeated last so Parameters<typeof createState> / ReturnType read the 1.1 shape.
export function createState(input: CreateStateInput): WorkflowState;
export function createState<N extends string>(input: CreateStateInput<N>): WorkflowState<N>;
export function createState(input: CreateStateInput): WorkflowState;
export function createState<N extends string>(input: CreateStateInput<N>): WorkflowState<N> {
  const seenStages = new Set<string>();
  for (const st of input.stages) {
    if (seenStages.has(st.id))
      fail("config-invalid", `duplicate stage id "${st.id}"`, "give every stage a unique id");
    seenStages.add(st.id);
  }
  const roles: Record<string, Role> = {};
  for (const r of input.roles) {
    assertRoleId(r.id);
    if (Object.hasOwn(roles, r.id))
      fail("duplicate-role", `duplicate role id "${r.id}"`, "give every role a unique id");
    roles[r.id] = r;
  }
  const at = nowOf(input.now);
  return {
    version: 1,
    methodology: input.methodology,
    config: input.config,
    items: {},
    stages: input.stages,
    roles,
    iterations: [],
    events: [
      {
        seq: 1,
        at,
        type: "state.created",
        by: "system",
        payload: { methodology: input.methodology },
      },
    ],
    accounting: [],
    pending: [],
    lessons: [],
    agreements: [],
  };
}

export function appendEvent<N extends string>(
  state: WorkflowState<N>,
  type: string,
  by: string,
  payload: unknown,
  now?: string,
): WorkflowState<N>;
export function appendEvent(
  state: WorkflowState,
  type: string,
  by: string,
  payload: unknown,
  now?: string,
): WorkflowState;
export function appendEvent<N extends string>(
  state: WorkflowState<N>,
  type: string,
  by: string,
  payload: unknown,
  now?: string,
): WorkflowState<N> {
  // an actor is compared and used as a key: a list of one role would pass as that role
  if (typeof by !== "string")
    failInput(`${type}.by must be a text`, 'name the role that acts, or "human"');
  const last = state.events[state.events.length - 1];
  const ev: Event = { seq: (last?.seq ?? 0) + 1, at: nowOf(now), type, by, payload };
  return { ...state, events: [...state.events, ev] };
}

export function lastEvent(state: WorkflowState<string>, type?: string): Event | undefined;
export function lastEvent(state: WorkflowState, type?: string): Event | undefined;
export function lastEvent(state: WorkflowState<string>, type?: string): Event | undefined {
  for (let i = state.events.length - 1; i >= 0; i--) {
    const ev = state.events[i]!;
    if (type === undefined || ev.type === type) return ev;
  }
  return undefined;
}
