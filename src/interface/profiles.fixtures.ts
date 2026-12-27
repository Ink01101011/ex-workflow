// Test support for the profiles in a workflow (ADLC D1, #63): the example profiles, one binding and
// one item taken through each of the six methodologies by a fake host with a fake clock.
import {
  ARTIFACT,
  COMMIT,
  sampleAttempt,
  sampleDispatch,
  sampleReport,
} from "../common/adlc/fixtures.ts";
import type { Checked } from "../common/adlc/types.ts";
import { recordContextSnapshot } from "../common/context/snapshot.ts";
import { deepFreeze } from "../common/deep-freeze.ts";
import type { OperatorWord, Profile } from "../common/profiles/types.ts";
import { next } from "../core/brief.ts";
import { complete } from "../core/complete.ts";
import { decide } from "../core/gates.ts";
import { addEvidence } from "../core/items/evidence.ts";
import { addItem, getItem } from "../core/items/record.ts";
import { init } from "../core/methodology.ts";
import type { Handoff, Methodology, Role, Stage, WorkflowState } from "../core/types.ts";
import { acceptExecution, recordDispatch, recordSubject } from "./evidence-state.ts";
import { planFits, profileBinding, type ProfileBinding } from "./profile-binding.ts";
import { recordPlan } from "./profile-plan.ts";
import { withProfiles } from "./profiles.ts";

type Loose = Record<string, any>;
type State = WorkflowState<any>;
export type AnyMethodology = Methodology<any, any>;
export interface Worker {
  role: string;
  actor: string;
}

export const NOW = "2026-12-18T00:20:00.000Z";
export const HOSTS = ["host-1", "host-2"];
export const HARNESS = `sha256:${"d".repeat(64)}`;
export const GATE = "release";

export function must<T>(read: Checked<T>): T {
  if (!read.ok) throw new Error(JSON.stringify(read.rejections));
  return read.value;
}

const EXAMPLES = ["bug-fix", "feature", "release"];

const role = (id: string, capabilities: Role["capabilities"], canApprove: string[] = []): Role => ({
  id,
  name: id,
  modelTier: "small",
  capabilities,
  canApprove,
  inputs: [],
  outputs: [],
  do_not: [],
});
/** `lead` may approve the gate; the assessor and the two reviewers never work on the item. */
const EXTRA = [
  role("lead", ["approve-gate"], [GATE]),
  role("assessor", ["verify"]),
  role("auditor", ["escalate"]),
  role("code-auditor", ["escalate"]),
];
export const AUDITOR: Worker = { role: "auditor", actor: "agent-audit" };
/** Brings `code-review`: on the stage of the author each kind has a reviewer of its own (C5 D34b). */
export const CODE_AUDITOR: Worker = { role: "code-auditor", actor: "agent-code" };

export interface Flow {
  name: string;
  plain: () => AnyMethodology;
  /** Example profiles of docs/adlc/profiles. */
  examples: Profile[];
  config: object;
  start: string;
  gate: string;
  /** Adds the item and takes it to the point where a plan is recorded. */
  add: (m: AnyMethodology, s: State, item: ItemOf) => State;
  /** Between the start and the completion at the gate. */
  before?: (m: AnyMethodology, s: State) => State;
  produced?: Handoff["produced"];
  /** The id the item gets, when the methodology names it. */
  id?: string;
}
export interface ItemOf {
  type?: "task" | "bug";
  tags?: string[];
  acceptance?: string[];
}

const say = (m: AnyMethodology, s: State, name: string, by: string, input: object = {}): State =>
  m.ceremonies[name]!(s, { by, now: NOW, ...input }).state;
const put = (s: State, item: ItemOf, by: string, over: object = {}): State =>
  addItem(s, { id: "T-1", title: "The work", weight: 1, ...item, ...over }, by, NOW);
const SHA = "1".repeat(40);

const PATHS: Omit<Flow, "plain" | "examples">[] = [
  {
    name: "kanban",
    config: {},
    start: "dev",
    gate: "review",
    add: (m, s, item) =>
      say(m, put(s, item, "service-request-manager"), "replenishment", "service-request-manager", {
        items: ["T-1"],
      }),
  },
  {
    name: "scrum",
    config: { sprintBudget: { tokens: 300_000 }, productGoal: "ship", definitionOfDone: [] },
    start: "in_progress",
    gate: "review",
    add: (m, s, item) =>
      say(m, put(s, item, "product-owner"), "plan", "scrum-master", { goal: "g", items: ["T-1"] }),
  },
  {
    name: "waterfall",
    config: { phases: [{ id: "requirements" }] },
    start: "work",
    gate: "review",
    add: (m, s, item) =>
      say(
        m,
        put(s, item, "project-manager", { phase: "requirements" }),
        "kickoff",
        "project-manager",
        { phase: "requirements" },
      ),
  },
  {
    name: "drive",
    config: {},
    start: "work",
    gate: "work",
    add: (m, s, item) =>
      say(m, s, "open", "planner", {
        job: { id: "job1", goal: "g" },
        units: [{ item: { id: "T-1", title: "The work", ...item } }],
      }),
  },
  {
    name: "investigation",
    config: { question: "why", maxRounds: 2, budget: { turns: 20 } },
    start: "execute",
    gate: "execute",
    id: "q-run-1",
    produced: [{ kind: "experiment-output", ref: "out" }],
    add: (m, s, item) => {
      let x = say(m, s, "intake", "investigator", { item: "q" });
      x = say(m, x, "hypotheses", "investigator", {
        hypotheses: [
          { id: "a", claim: "A", falsifiedBy: "not A" },
          { id: "b", claim: "B", falsifiedBy: "not B" },
        ],
      });
      x = say(m, x, "preregister", "investigator", {
        experiment: {
          id: "e1",
          procedureRef: "proc",
          predictions: [
            { hypothesis: "a", prediction: "yes" },
            { hypothesis: "b", prediction: "no" },
          ],
        },
      });
      // the ceremony makes the item; the test gives it its class and its criteria
      const own = getItem(x, "q-run-1");
      return { ...x, items: { ...x.items, "q-run-1": { ...own, ...item } } };
    },
  },
  {
    name: "experimentation",
    config: {
      objective: "latency",
      direction: "minimize",
      tieBreak: "candidate-id",
      concurrencyCap: 1,
      maxCandidates: 1,
      candidateBudget: { turns: 20 },
      totalBudget: { turns: 50 },
    },
    start: "building",
    gate: "building",
    produced: [{ kind: "candidate-sha", ref: COMMIT }],
    add: (m, s, item) => {
      const x = say(m, put(s, item, "coordinator"), "freeze", "coordinator", {
        baseSha: SHA,
        harness: "h",
        candidates: [{ id: "c", item: "T-1", author: "builder" }],
      });
      return say(m, x, "provision", "coordinator", {
        candidate: "c",
        workspace: "w",
        baseSha: SHA,
        isolated: true,
      });
    },
    before: (m, s) =>
      say(m, s, "submit", "builder", {
        candidate: "c",
        sha: COMMIT,
        baseSha: SHA,
        workspace: "w",
        harness: "h",
        score: 1,
        command: "bench",
        log: "l",
        spent: { tokens: 0, turns: 1, wallclockMs: 0 },
      }),
  },
];

/**
 * The six flows. This file may import neither a methodology nor `node:fs`, so a test gives the
 * registry of the methodologies, the drive, which is not in it, and the reader of the example profiles.
 */
export function site(
  factoryOf: (name: string) => unknown,
  drive: unknown,
  read: (path: URL, encoding: "utf8") => string,
) {
  const example = (name: string): Profile =>
    JSON.parse(
      read(new URL(`../../docs/adlc/profiles/${name}.json`, import.meta.url), "utf8"),
    ) as Profile;
  const examples = EXAMPLES.map(example);
  const flows = PATHS.map((path): Flow => {
    const plain = (path.name === "drive" ? drive : factoryOf(path.name)) as () => AnyMethodology;
    return { ...path, plain, examples };
  });
  return { example, FLOWS: flows, flowOf: (name: string) => flows.find((f) => f.name === name)! };
}

export const bindingOf = (flow: Flow, over: Partial<ProfileBinding> = {}): ProfileBinding =>
  profileBinding({
    profiles: flow.examples,
    active: EXAMPLES.map((id) => `${id}@1`),
    start: [flow.start],
    gates: [{ id: GATE, stage: flow.gate }],
    harness: Object.fromEntries(
      ["test-run", "regression-test", "package-check", "rollback-check"].map((k) => [k, [HARNESS]]),
    ),
    reviewers: [AUDITOR.role, CODE_AUDITOR.role],
    trustedHosts: HOSTS,
    ...over,
  });

export interface Setup {
  binding?: ProfileBinding;
  /** The methodology under the wrapper and the one around it. */
  inside?: (m: AnyMethodology) => AnyMethodology;
  around?: (m: AnyMethodology) => AnyMethodology;
  item?: ItemOf;
}

export const FEATURE: ItemOf = { type: "task", tags: ["class:feature"], acceptance: ["it works"] };
export const RELEASE: ItemOf = { type: "task", tags: ["class:release"], acceptance: ["it works"] };
export const BUG: ItemOf = { type: "bug", acceptance: ["it is gone"] };

/** One item in one workflow. `s` is the present state; each step replaces it. */
export class Run {
  s: State;
  m: AnyMethodology;
  readonly flow: Flow;
  binding: ProfileBinding;
  readonly id: string;
  private attempts = 0;

  constructor(flow: Flow, { binding, inside, around, item = FEATURE }: Setup = {}) {
    this.flow = flow;
    this.binding = binding ?? bindingOf(flow);
    this.id = flow.id ?? "T-1";
    const base = inside ? inside(flow.plain()) : flow.plain();
    const wrapped = withProfiles(base, this.binding);
    this.m = around ? around(wrapped) : wrapped;
    const roles = [...base.defaultRoles(base.validateConfig(flow.config)), ...EXTRA];
    const s = init({ methodology: this.m, config: flow.config, roles, now: NOW }).state;
    this.s = deepFreeze(flow.add(this.m, s, item));
  }
  get item() {
    return getItem(this.s, this.id);
  }
  get stage(): Stage {
    return this.s.stages.find((x: Stage) => x.id === this.item.stage)!;
  }
  /** The worker that has the item now. */
  get worker(): Worker {
    const own = this.item.role!;
    return { role: own, actor: `agent-${own}` };
  }
  private set(s: State): this {
    this.s = deepFreeze(s);
    return this;
  }
  plan(operator?: OperatorWord, binding = this.binding): this {
    const input = { item: this.id, by: "human", ...(operator ? { operator } : {}) };
    const fits = planFits(binding, this.s);
    return this.set(must(recordPlan(this.s, input, binding, fits, NOW)).state);
  }
  next(): this {
    return this.set(next(this.s, this.m, { now: NOW }).state);
  }
  finish(over: Partial<Handoff> = {}, m = this.m): this {
    const { role: by } = this.worker;
    const handoff: Handoff = {
      item: this.id,
      role: by,
      produced: this.flow.produced ?? [],
      notes: "n",
      do_not: [],
      open_questions: [],
      ...over,
    };
    const usage = {
      item: this.id,
      role: by,
      model: "x",
      tokensIn: 1,
      tokensOut: 1,
      durationMs: 1,
      startedAt: NOW,
      endedAt: NOW,
    };
    return this.set(complete(this.s, m, handoff, usage, NOW).state);
  }
  decide(by = "human", decision: "approve" | "reject" = "approve", m = this.m): this {
    const open = this.s.pending.find((p: { item?: string }) => p.item === this.id)!;
    return this.set(decide(this.s, open.id, decision, by, "ok", NOW, m));
  }
  assess(level: string, factors: string[] = [], by = "assessor"): this {
    const data = { level, factors };
    const e = { kind: "risk-assessment", ref: "risk.md", by, data };
    return this.set(addEvidence(this.s, this.id, e, NOW));
  }
  /** A context snapshot by somebody who does not work on the item. */
  ground(): this {
    const source = { path: "src/a.ts", hash: "h" };
    const input = {
      item: this.id,
      revision: "r1",
      assumptions: [{ claim: "it is so", source }],
      ref: "ctx.json",
      by: "auditor",
      now: NOW,
    };
    return this.set(recordContextSnapshot(this.s, this.m, input).state);
  }
  /** The start and the work, up to the point where the guarded gate is asked. */
  toGate(): this {
    this.next();
    this.sent();
    if (this.flow.before) this.set(this.flow.before(this.m, this.s));
    if (this.flow.gate !== this.flow.start)
      this.finish({ produced: [{ kind: "test-output", ref: "ci" }] }).next();
    return this;
  }
  /** The host's record of an attempt; without one of the author no review counts as independent. */
  sent(worker: Worker = this.worker, attemptId = `x-${++this.attempts}`, kinds?: string[]): this {
    const attempt = { runId: "run-1", dispatchId: "d-1", itemId: this.id, attemptId };
    const input = { attempt, worker, ...(kinds ? { kinds } : {}) };
    return this.set(must(recordDispatch(this.s, input, NOW)));
  }
  subject(stage: "delivered" | "integrated" = "delivered"): this {
    const input = {
      item: this.id,
      commit: COMMIT,
      artifactDigest: ARTIFACT,
      stage,
      hostId: "host-1",
      by: this.worker,
    };
    return this.set(must(recordSubject(this.s, input, HOSTS, NOW)));
  }
  /** Accepted evidence of one kind from a new attempt. */
  evidence(kind: string, who = this.worker, change: (e: Loose) => void = () => {}): this {
    const attemptId = `x-${++this.attempts}`;
    const d = sampleDispatch() as unknown as Loose;
    const a = sampleAttempt() as unknown as Loose;
    const r = sampleReport() as unknown as Loose;
    for (const x of [d.identity, r.identity]) Object.assign(x, who, { attemptId, itemId: this.id });
    Object.assign(a.ref, { attemptId, itemId: this.id });
    d.brief.item.id = this.id;
    d.reservation.key = `run-1/d-1/${attemptId}`;
    d.revisions.workflowRevision = `seq:${this.s.events.at(-1)!.seq}`;
    const [e] = r.evidence;
    Object.assign(e, { kind, attemptId, ref: `ci/${attemptId}` });
    delete e.verifier;
    if (kind in this.binding.harness) e.harnessDigest = HARNESS;
    change(e);
    if (e.result !== "succeeded") r.result = "failed";
    this.sent(who, attemptId, who.role === this.worker.role ? undefined : [kind]);
    const ctx = { dispatch: d, attempt: a, trustedHosts: HOSTS };
    return this.set(must(acceptExecution(this.s, r as never, ctx as never, NOW)).state);
  }
  /** Subject, level and good evidence of these kinds. */
  proof(level: string, checks: string[], reviews: string[] = [], factors: string[] = []): this {
    this.subject().assess(level, factors);
    for (const kind of checks) this.evidence(kind);
    for (const kind of reviews)
      this.evidence(kind, kind === "code-review" ? CODE_AUDITOR : AUDITOR);
    return this;
  }
  events(type: string): Loose[] {
    return this.s.events
      .filter((e: { type: string }) => e.type === type)
      .map((e: { payload: unknown }) => e.payload as Loose);
  }
  /** Has the item gone past the guarded gate? */
  get passed(): boolean {
    return this.events("gate.passed").some((p) => p.item === this.id && p.gate === GATE);
  }
}
