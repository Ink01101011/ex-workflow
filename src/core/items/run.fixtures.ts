import { next } from "../brief.ts";
import { createState } from "../state.ts";
import type {
  Accounting,
  Handoff,
  Methodology,
  Role,
  Stage,
  WorkItem,
  WorkflowState,
} from "../types.ts";
import { T0, code } from "./fixtures.ts";
import { addItem } from "./record.ts";

export { T0, code };

const stage = (id: string, over: Partial<Stage> = {}): Stage => ({
  id,
  name: id,
  entryPolicy: [],
  exitPolicy: [],
  ...over,
});
const role = (id: string, capabilities: Role["capabilities"]): Role => ({
  id,
  name: id,
  modelTier: "small",
  capabilities,
  canApprove: [],
  inputs: [],
  outputs: [],
  do_not: [],
});
const stages = [
  stage("todo", { exitPolicy: [{ kind: "evidence", evidenceKind: "code" }] }),
  stage("review", { review: true }),
  stage("done"),
];
const roles = [role("dev", ["deliver"]), role("qa", ["review"]), role("lead", ["escalate"])];

/** Work, review, done; every open item is a candidate. */
export const flow: Methodology = {
  name: "kanban",
  vocabulary: {} as Methodology["vocabulary"],
  validateConfig: (c) => c,
  defaultStages: () => stages,
  defaultRoles: () => roles,
  requiredCapabilities: ["deliver"],
  exclusiveCapabilities: [],
  plannerOptions: () => ({ schedulerMode: "throughput" }),
  candidates: (s) =>
    Object.values(s.items).filter((i) => i.status === "todo" || i.status === "review"),
  invariants: () => [],
  ceremonies: {},
  rules: [],
  metrics: () => ({}),
  humanDefaults: { gates: "none" },
};

export const handoff = (over: Partial<Handoff> = {}): Handoff => ({
  item: "A",
  role: "dev",
  produced: [{ kind: "code", ref: "src/a.ts" }],
  notes: "done",
  do_not: [],
  open_questions: [],
  ...over,
});
export const acc = (over: Partial<Accounting> = {}): Accounting => ({
  item: "A",
  role: "dev",
  model: "m1",
  tokensIn: 100,
  tokensOut: 50,
  durationMs: 1000,
  startedAt: T0,
  endedAt: T0,
  ...over,
});

/** One open iteration that committed item A; A waits in "todo". */
export function waiting(over: Partial<WorkItem> = {}): WorkflowState {
  const s = createState({ methodology: "kanban", config: {}, stages, roles, now: T0 });
  return {
    ...addItem(s, { id: "A", title: "a", ...over }, "po", T0),
    iterations: [
      {
        id: "S1",
        goal: "g",
        budget: { turns: 5 },
        spent: { tokens: 0, turns: 0, wallclockMs: 0 },
        startedAt: T0,
        committed: ["A"],
        carryover: [],
      },
    ],
  };
}
/** The same, with A dispatched to dev. */
export const started = (): WorkflowState => next(waiting(), flow, { now: T0 }).state;
