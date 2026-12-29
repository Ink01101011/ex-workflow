# ex-workflow — design spec

Date: 2026-10-19
Status: approved in brainstorm, awaiting written review
Owner: Supakit (Ink01101011)
Scope: the `ex-workflow` npm package (L0 engine) that the workflowAI skills
(L1), generated agent adapters (L2) and a future MCP server (L3) all wrap.

---

## 1. Context

workflowAI is a family of AI-team orchestration products: three
methodology orchestrators (ScrumAI, KanbanAI, WaterfallAI) that act as the
scrum master / flow manager / project manager over a team of role agents
(product owner, architect, implementer, reviewer, QA, …). Roles are sold
individually and in bundles (methodology packs, domain team packs).

Distribution is worldwide and channel-agnostic. The canonical sellable
unit is a SKILL.md skill folder (the agentskills open standard). Channels
are build targets:

| Channel | Format | Money |
|---|---|---|
| Agensi (agensi.io) | zipped skill folder: `SKILL.md` + `scripts/` + `reference/`; 8-point security scan; bundles; one-time or subscription; 70/30 | paid |
| npm | package + `npx … add` installer that copies skills into the host agent's skills dir | free |
| Claude Code plugin marketplace | plugin dir + `marketplace.json`, `agents/*.md` generated from role manifests | free |
| skills.sh (`npx skills add`) | skill folder | free |

Agensi sells **only skills**: no MCP servers, no agent definitions. Buyers
run ~19 different agents (Claude Code, Cursor, Codex CLI, Gemini CLI,
Copilot, …). Therefore everything must be portable from day one, and
anything Claude-Code-specific is a generated adapter, never source.

Open-core: engine + 3 orchestrators + basic roles are free (npm/GitHub);
advanced roles, domain packs and templates are paid (Agensi, later an own
store).

### Layers

```
L3  MCP server (pro)        daemon, hook enforcement, dashboard, team mode
L2  agent adapters          Claude Code agents/*.md, future Cursor/Codex formats   (generated)
L1  skills                  SKILL.md + scripts/wf.js (bundled L0)                   (sold)
L0  ex-workflow             this spec: state, policy, planner, accounting          (npm, free)
```

All layers read and write the same `.workflow/` files in the buyer's
repo, so a skill-only user upgrades to MCP without migration.

### Why a separate package

- It is the real open-core artefact: usable without any skill.
- L1 and L3 provably share one implementation.
- It joins the `ex-*` family (`ex-flow`, `ex-search`, `exsorted`); every
  sold skill is a showcase for `ex-flow`.

---

## 2. Goals and non-goals

### Goals

1. One engine, three methodologies, modelled as completely as the
   canonical texts describe them (Scrum Guide 2020; the Kanban Method's
   six practices, cadences, classes of service and flow metrics; classic
   phase-gate Waterfall with change control and traceability).
2. The program decides, the LLM executes. Which item may move, who may
   approve, whether a stage may start: engine, not prompt.
3. Roles are data. Methodologies reference capabilities, never role names.
4. Pure, serialisable state. Every operation is `(state, action) -> state`
   or `(state) -> view`. No I/O in core.
5. Zero runtime dependencies beyond `ex-flow` and `exsorted` (both MIT,
   both the owner's). Runs on Node on macOS, Linux and Windows.
6. Errors resolve: every violation names the exact rule, the exact item,
   and a concrete fix.

### Non-goals (v1.0)

- CLI beyond a thin `exwf` wrapper (section 13).
- Any storage other than JSON files via the adapter in section 12.
- UI, dashboard, MCP wrapper, hooks: L3.
- The skills themselves, role prompts, channel build pipeline: workflowAI
  repo.
- Custom ceremonies (custom code). Custom roles, stages and policies are
  in scope (data).
- Hybrids (Scrumban, Kanban-inside-a-phase). The core is composable
  enough; shipping them is a later minor.

---

## 3. Package shape

```
ex-workflow            core: types, state, reducers, planner, registry, accounting, errors
ex-workflow/scrum      Scrum methodology module
ex-workflow/kanban     Kanban methodology module
ex-workflow/waterfall  Waterfall methodology module
ex-workflow/cli        thin command wrapper (node, file adapter)
ex-workflow/types      type-only entry
ex-workflow/schema     JSON Schema for state, role manifest, policy (generated from types)
```

- TypeScript, ESM + CJS, `exports` map with `types` first, same build
  setup as `ex-flow`.
- Repo: `github.com/Ink01101011/ex-workflow`, MIT.
- `dependencies`: `ex-flow`, `exsorted`. Nothing else at runtime.
- No React entry. ex-flow's `./react` is never imported.
- Size budget: core + one methodology ≤ 40 KB minified before gzip; the
  L1 bundle (`scripts/wf.js`, esbuild of core + 3 modules + cli + ex-flow +
  exsorted) ≤ 120 KB. Budgets are measured at first release and then
  ratcheted; they are never raised without a measurement showing the
  bytes are required behaviour.

---

## 4. Core model

All ids are strings. All times are ISO-8601 strings. Everything below is
JSON-serialisable; `state.version` is the schema version.

```ts
type ItemType = "epic" | "story" | "task" | "bug" | "change-request" | "deliverable" | "question";
type ItemStatus = "todo" | "in_progress" | "blocked" | "review" | "awaiting_human" | "done" | "dropped";
type ClassOfService = "expedite" | "fixed-date" | "standard" | "intangible";

interface WorkItem {
  id: string;
  type: ItemType;
  title: string;
  description?: string;
  dependsOn: string[];
  priority?: number;           // higher first (ex-flow default)
  weight?: number;             // story points / size
  deadline?: string;           // ISO; fixed-date CoS requires it
  classOfService?: ClassOfService;
  stage: string;               // Stage.id
  status: ItemStatus;
  role?: string;               // Role.id currently responsible
  parent?: string;             // epic -> story -> task
  acceptance: string[];
  evidence: Evidence[];
  blockers: Blocker[];
  transitions: Transition[];   // every stage/status change with time
  iteration?: string;          // Iteration.id when committed
  traces?: string[];           // waterfall: requirement <-> design <-> test ids
  tags?: string[];
}

interface Evidence { kind: string; ref: string; by: string; at: string }
interface Blocker  { id: string; reason: string; owner: string; raisedAt: string; clearedAt?: string }
interface Transition { from: { stage: string; status: ItemStatus }; to: { stage: string; status: ItemStatus }; at: string; by: string }

interface Stage {
  id: string;
  name: string;
  wipLimit?: number;
  entryPolicy: Policy[];       // Definition of Ready
  exitPolicy: Policy[];        // Definition of Done
  gate?: Gate;                 // checked before an item may LEAVE this stage
  commitmentPoint?: boolean;   // kanban: lead time clock starts here
  deliveryPoint?: boolean;     // kanban: lead time clock stops here
}

type Policy =
  | { kind: "evidence"; evidenceKind: string }
  | { kind: "acceptance-written" }
  | { kind: "estimate-present" }
  | { kind: "no-open-blockers" }
  | { kind: "dependencies-done" }
  | { kind: "custom"; id: string; description: string };   // evaluated by the host, recorded as evidence

interface Gate {
  id: string;
  requires: Array<"human" | { capability: string }>;
  evidence: string[];          // evidence kinds that must be present
  onFail: { action: "block" } | { action: "return-to"; stage: string };
}

interface Iteration {
  id: string;
  goal: string;
  budget: Budget;
  spent: Budget;
  startedAt: string;
  endedAt?: string;
  committed: string[];         // item ids
  carryover: string[];         // ids carried in from the previous iteration
  outcome?: "completed" | "cancelled";
}

interface Budget { tokens?: number; turns?: number; wallclockMs?: number }

interface Role {
  id: string;
  name: string;
  modelTier: "small" | "medium" | "large";
  resourceClass?: string;      // ex-flow resourceClass; defaults to id
  maxConcurrent?: number;      // -> ex-flow resourceCaps[resourceClass]
  capabilities: string[];
  canApprove: string[];        // gate ids
  inputs: string[];
  outputs: string[];
  do_not: string[];
  constraints?: string[];
}

interface Handoff {
  item: string;
  role: string;
  produced: Array<{ kind: string; ref: string }>;
  notes: string;
  do_not: string[];            // REQUIRED, may be empty array but must exist
  open_questions: string[];
  verdict?: "done" | "blocked" | "needs-review" | "escalate";
}

interface Accounting {
  item: string;
  role: string;
  model: string;               // the model actually used; never guessed
  tokensIn: number;
  tokensOut: number;
  durationMs: number;
  startedAt: string;
  endedAt: string;
}

interface Event { seq: number; at: string; type: string; by: string; payload: unknown }

interface Phase { id: string; name: string; deliverables: string[]; gate: Gate; status: "pending" | "open" | "baselined" | "reopened" }
interface Baseline { phase: string; version: number; at: string; approvedBy: string[]; itemSnapshot: Record<string, WorkItem> }
interface PendingHuman { id: string; kind: "gate" | "decision"; item?: string; gate?: string; question: string; raisedAt: string }
interface Lesson { at: string; text: string; scope: "policy" | "skill" | "memory"; suggestedChange?: string }
type CoreTerm = "backlog" | "item" | "stage" | "iteration" | "increment" | "ceremony" | "gate";

interface WorkflowState {
  version: 1;
  methodology: "scrum" | "kanban" | "waterfall";
  config: unknown;             // methodology config (validated by its schema)
  items: Record<string, WorkItem>;
  stages: Stage[];
  roles: Record<string, Role>;
  iterations: Iteration[];     // empty for kanban/waterfall
  phases?: Phase[];            // waterfall
  baseline?: Baseline;         // waterfall
  events: Event[];             // append-only; metrics derive from this
  accounting: Accounting[];
  pending: PendingHuman[];     // gates/decisions waiting on a person
  lessons: Lesson[];           // retro output, for the host to persist into memory
}
```

`events` is the source of truth for every metric. Reducers may cache
derived fields on items (`transitions`) for convenience, but
`metrics(state)` must be reproducible from `events` alone, and a test
asserts it.

---

## 5. Planner: ex-flow integration

`ex-flow` is a pure DAG planner. `ex-workflow` owns state and calls it on
every `next()`:

1. Select candidate items: `status in (todo, review)` and not `done`,
   `dropped`, `blocked`, `awaiting_human`, plus methodology filtering
   (scrum: committed to the open sprint; waterfall: current phase).
2. Map each to `ExNode`: `id`, `dependsOn` (filtered to candidates; done
   dependencies drop out), `priority`, `weight`, `deadline` (epoch ms),
   `resourceClass` = the role's `resourceClass`, `data` = the item.
3. Options come from the methodology module: `schedulerMode`,
   `concurrencyCap` (WIP), `resourceCaps` (from `Role.maxConcurrent`),
   `fairnessPolicy`, `deadlineStrategy`, `weightStrategy`, `tieBreaker`
   (class of service in Kanban).
4. `resolveExecutionDetails()` → first batch is the dispatch set, trimmed
   by remaining budget; metrics are recorded as an event
   (`planner.resolved` with `rounds`, `deferredNodes`, `constraintHits`).
5. Each dispatched item becomes a `Brief`.

ex-flow errors (`ExFlowRuntimeError`, e.g. cycle, duplicate id) are
wrapped into `WorkflowError` with the offending ids and a fix.

Re-planning is per call. No scheduler state lives inside ex-flow.

---

## 6. Roles, capabilities, registry

Roles are data (`Role` above). The same manifest shape appears in a role
skill's SKILL.md frontmatter (under `role:`) and in
`.workflow/roles/*.json`. Built-in roles per methodology are presets of
the same shape with no special privileges.

### Capability vocabulary (core)

| Capability | Meaning |
|---|---|
| `order-backlog` | may reorder / prioritise the backlog |
| `define-acceptance` | may write or change acceptance criteria |
| `facilitate` | may run ceremonies, open/close iterations |
| `deliver` | may take items into `in_progress` and produce increments |
| `review` | may move items to/from `review` and record review evidence |
| `verify` | may record test evidence |
| `approve-gate` | may approve gates listed in `canApprove` |
| `manage-flow` | kanban: may set WIP, policies, classes of service |
| `control-change` | waterfall: may accept/reject change requests, rebaseline |
| `escalate` | may raise `question` items to a human |

Methodologies add their own capabilities only through this list; new
ones require a core minor.

### Rules

- A methodology declares `requiredCapabilities` and optional
  `exclusiveCapabilities`. `init` fails (resolving error) if any required
  capability has no role, or an exclusive one has more than one.
- Conflict of interest: a role may not approve a gate for an item whose
  last `in_progress` transition was by the same role. Violation is an
  error with the alternative approvers listed.
- A single role holding every capability is a **warning**
  (`separation-lost`), not an error: solo operators are legitimate.
- Roles may be added/removed at runtime via `registerRole` /
  `retireRole`; retiring a role holding open items is an error listing
  the items.

---

## 7. Methodology module interface

```ts
interface Methodology<C> {
  name: "scrum" | "kanban" | "waterfall";
  configSchema: JSONSchema;                         // validates WorkflowState.config
  vocabulary: Record<CoreTerm, string>;             // "backlog" -> "Product Backlog" | "Options" | "Requirements Baseline"
  defaultStages(config: C): Stage[];
  defaultRoles(config: C): Role[];
  requiredCapabilities: string[];
  exclusiveCapabilities: string[];
  plannerOptions(state): ExFlowOptions;
  candidates(state): WorkItem[];
  ceremonies: Record<string, Ceremony>;             // (state, input) -> state, each with its own input schema
  rules: Rule[];                                    // (state, action) -> Violation[]
  metrics(state): Record<string, number | number[] | Record<string, number>>;
  humanDefaults: { gates: "all" | "none" | string[] };
}

interface Rule { id: string; severity: "error" | "warning"; check(state, action): Violation[] }
interface Violation { rule: string; severity; item?: string; message: string; fix: string }
```

The core applies an action by: validate against core rules → validate
against methodology rules → reduce → append events. Any `error`
violation aborts the whole action; `warning` violations are returned
alongside the new state.

---

## 8. Scrum module (`ex-workflow/scrum`)

Source: Scrum Guide 2020.

### Config

```ts
interface ScrumConfig {
  sprintBudget: Budget;                   // time-box; tokens and/or turns, optional wallclock
  productGoal: string;
  definitionOfDone: Policy[];             // applied as exitPolicy of the last stage
  refinementSharePct?: number;            // default 10: budget reserved for refinement per sprint
  allowMidSprintAdd?: "never" | "po-only" | "any";   // default "po-only"
}
```

### Roles (presets)

| Role | capabilities | modelTier |
|---|---|---|
| `product-owner` | order-backlog, define-acceptance, escalate | large |
| `scrum-master` | facilitate, escalate | large |
| `developer` | deliver, review, verify | small |

`exclusiveCapabilities: ["order-backlog"]`. `requiredCapabilities`:
order-backlog, facilitate, deliver.

### Artifacts and commitments

- Product Backlog: all items with no `iteration`, ordered by `priority`
  then insertion. Commitment: `productGoal`.
- Sprint Backlog: items committed to the open iteration. Commitment:
  `Iteration.goal`.
- Increment: items `done` in the sprint. Commitment: Definition of Done
  (`definitionOfDone` is the exit policy of the terminal stage and cannot
  be weakened mid-sprint).

### Stages (default)

`backlog → sprint → in_progress → review → done`. `in_progress` carries
no WIP limit by default (Scrum does not prescribe one); config may set
one.

### Ceremonies

| Ceremony | Input | Effect | Rules |
|---|---|---|---|
| `refine` | item edits (acceptance, weight, split) | updates backlog items, no iteration change | needs `define-acceptance` or `deliver`; spends against refinement share |
| `plan` | `goal`, ordered candidate ids or `auto` | opens an `Iteration`; `auto` walks `fullSequence` from the planner until `sprintBudget` is full; carries over unfinished items from the previous sprint (must be re-estimated first) | needs `facilitate`; one open sprint at a time; goal required; every committed item needs acceptance + estimate |
| `daily` | none | emits a `daily` event with: items per status, blockers with owners, budget spent/remaining, forecast (velocity-based) | any role; the host reports it |
| `review` | increment acknowledgement, optional new backlog items from stakeholders | records `increment` event; stakeholder additions go to Product Backlog, never into the sprint | gate `sprint-review` defaults to human |
| `retro` | `lessons[]`, optional policy changes | appends `Lesson`s; allowed to change `definitionOfDone` for the **next** sprint only | needs `facilitate`; required before the next `plan` |
| `cancel` | reason | ends the sprint with `outcome: cancelled`, returns items to backlog | needs `order-backlog` (PO only) |

### Rules

- `sprint-budget-fixed`: the open sprint's budget cannot be increased.
  Overrun ends the sprint automatically with the remaining items as
  carryover.
- `scope-protects-goal`: adding an item mid-sprint requires
  `allowMidSprintAdd` and a declared `goalImpact: "none"`; removing an
  item requires `order-backlog`.
- `po-orders-backlog`: priority changes require `order-backlog`.
- `dod-not-weakened`: removing a DoD policy mid-sprint is an error.
- `carryover-reestimated`: a carried item needs a new `weight` before
  commitment.
- `retro-before-plan`: a new sprint cannot open until the previous
  sprint's retro event exists (warning if the previous sprint was
  cancelled).
- `one-open-sprint`.

### Metrics

velocity (weight done per sprint, last N), burndown (remaining weight per
`daily`), commitment reliability (committed vs done), sprint goal hit
rate, carryover ratio, budget utilisation, cost per point (from
accounting).

---

## 9. Kanban module (`ex-workflow/kanban`)

Source: the Kanban Method (Anderson): six general practices, cadences,
classes of service, flow metrics.

### Config

```ts
interface KanbanConfig {
  columns: Array<{ id: string; name: string; wipLimit?: number; policies: Policy[]; commitmentPoint?: boolean; deliveryPoint?: boolean }>;
  classesOfService: Partial<Record<ClassOfService, { wipBypass?: number; sle?: { percentile: number; targetMs: number } }>>;
  fairness?: { aging: boolean; maxDeferralRounds?: number };     // default aging on
  cadences?: Partial<Record<KanbanCadence, { everyTurns?: number }>>;
}
type KanbanCadence = "replenishment" | "delivery-planning" | "service-delivery-review" | "operations-review" | "risk-review" | "strategy-review";
```

### Roles (presets)

| Role | capabilities |
|---|---|
| `service-request-manager` | order-backlog, define-acceptance, manage-flow, escalate |
| `service-delivery-manager` | facilitate, manage-flow, escalate |
| `worker` | deliver, review, verify |

`requiredCapabilities`: manage-flow, deliver. No exclusive capabilities.

### Practices → engine

| Practice | Engine |
|---|---|
| Visualise | `columns` are stages; `board(state)` view returns items per column with age |
| Limit WIP | `wipLimit` per column enforced by rule `wip-respected`; `expedite` may bypass by `wipBypass` (default 1) |
| Manage flow | planner `schedulerMode: "throughput"`, `concurrencyCap` = WIP of the pull column, `fairnessPolicy: "aging"`; pull happens only when a slot frees |
| Explicit policies | every column must have ≥1 policy (`policy-explicit` error at init) |
| Feedback loops | cadences are ceremonies, each emits a structured event; `everyTurns` lets the orchestrator know when one is due |
| Improve collaboratively | `service-delivery-review` may change WIP limits and policies; change is an event with before/after |

### Classes of service

| Class | Planner | Rules |
|---|---|---|
| `expedite` | `priority` forced to max; tieBreaker first | at most 1 expedite in progress (configurable); bypasses WIP by `wipBypass` |
| `fixed-date` | `deadlineStrategy: "earliest-first"` | `deadline` required; warning when projected cycle time at the SLE percentile exceeds time to deadline |
| `standard` | default FIFO by aging | — |
| `intangible` | lowest priority, aging still applies so they are not starved | — |

### Ceremonies (cadences)

`replenishment` (pull options into the commitment point),
`delivery-planning` (select items for the delivery point),
`service-delivery-review` (adjust WIP/policies/SLE),
`operations-review` (blockers, aging WIP),
`risk-review` (fixed-date risk, blockers older than N),
`strategy-review` (classes of service mix). Each is a reducer emitting a
typed event; none is required for `next()` to work.

### Rules

`wip-respected`, `pull-not-push` (an item enters a column only when the
planner dispatches it or a human pulls it), `policy-explicit`,
`blocker-has-owner`, `one-expedite`, `fixed-date-needs-deadline`,
`commitment-point-once` (exactly one commitment and one delivery point).

### Metrics

lead time (commitment→delivery), cycle time per column, throughput per
window, WIP per column, flow efficiency (active/total), aging WIP
(current items vs their column's percentile), cumulative flow (per
`daily`-equivalent snapshot), SLE compliance per class, blocker time.

---

## 10. Waterfall module (`ex-workflow/waterfall`)

Source: classic sequential phase-gate (Royce 1970 as practised:
requirements → design → implementation → verification → deployment →
maintenance) with formal change control and traceability.

### Config

```ts
interface WaterfallConfig {
  phases: Array<{ id: string; name: string; deliverables: string[]; gate: Gate }>;   // ordered
  changeControl: { requiresImpactAnalysis: boolean; approvers: Array<"human" | { capability: string }> };
  traceability: { from: string; to: string[] }  // phase ids
  humanGates: "all" | string[];                         // default "all"
}
```

Default phases and deliverables:

| Phase | Deliverables (evidence kinds) |
|---|---|
| `requirements` | `srs` |
| `design` | `design-doc`, `interface-spec` |
| `implementation` | `code-baseline` |
| `verification` | `test-report`, `traceability-matrix` |
| `deployment` | `release-notes`, `deployment-record` |
| `maintenance` | `change-log` |

### Roles (presets)

`project-manager` (facilitate, control-change, approve-gate, escalate),
`business-analyst` (define-acceptance), `architect` (deliver in design),
`developer` (deliver), `qa` (verify, review), `release-manager`
(deliver in deployment). `requiredCapabilities`: facilitate,
control-change, approve-gate, deliver, verify.

### Phases, baselines, change control

- All items in a phase move together. The planner runs
  `schedulerMode: "level"` inside the phase; a phase is complete when all
  its items are `done` and all `deliverables` exist as evidence.
- Passing a gate **baselines** the phase: its items and deliverables are
  frozen (`Baseline { phase, at, approvedBy, itemSnapshot }`).
- Editing a baselined item is an error whose fix is "open a
  change-request". A `change-request` item carries `impactAnalysis`
  (affected items, phases to reopen, estimated weight) and goes through
  `changeControl.approvers`. Approval reopens exactly the listed phases
  and creates a new baseline version; rejection records the reason.
- Backtracking without an approved CR is impossible by construction:
  the only reducer that reopens a phase is `approveChange`.

### Traceability

Every item of `traceability.from` type must `traces` to at least one
item of each `to` type before the verification gate; the
`traceability-matrix` evidence is generated by the engine
(`traceabilityMatrix(state)`) and attached automatically when complete.
Missing links are listed per requirement in the gate error.

### Ceremonies

`kickoff` (opens the next phase, verifies entry policies and that the
previous gate is baselined), `gateReview` (collects evidence, requires
approvals, baselines), `changeControlBoard` (decides pending
change-requests), `phaseRetrospective` (lessons, optional; does not alter
the current baseline).

### Rules

`phase-sequential`, `gate-before-next-phase`, `baseline-immutable`,
`change-needs-impact-analysis`, `requirement-traced`,
`deliverables-present`, `approver-not-author`.

### Metrics

phase completion %, schedule variance (budget planned vs spent per
phase), requirement coverage (traced / total), defects found per phase,
change-request count and approval rate, rework weight (items reopened by
CR).

---

## 11. Cross-cutting behaviour

### Budget as time

Iterations and phases carry a `Budget`. `complete()` adds the handoff's
accounting to `spent`. `next()` returns an empty dispatch set with reason
`budget-exhausted` when the remaining budget cannot cover the smallest
candidate (estimate: median tokens per weight from accounting, falling
back to config `defaultTokensPerWeight`).

### Brief synthesis

`next()` returns `Brief[]`:

```ts
interface Brief {
  item: WorkItem;
  role: Role;
  modelTier: Role["modelTier"];
  invariants: string[];       // methodology rules relevant to this item, in words
  do_not: string[];           // role.do_not + handoffs' do_not from upstream items
  acceptance: string[];
  upstream: Array<{ item: string; produced: Handoff["produced"]; notes: string }>;
  budgetRemaining: Budget;
  gateAhead?: Gate;
}
```

Everything the worker must know is inside the brief. The brief never
points at a file the worker is expected to go read for its constraints.

### Handoff and accounting

`complete(itemId, handoff, accounting)` is the only way out of
`in_progress`. `handoff.do_not` must exist. `accounting.model` is
required and is whatever the host actually used. Completion order is
free (unlike shiftwork's ordered clock-out) because the event log, not a
cursor, is the record; dependencies are enforced by the planner instead.

### Human gates

A gate with `"human"` in `requires` moves the item to `awaiting_human`
and appends to `state.pending`. `decide(pendingId, approve | reject,
by, note)` resolves it. The host (skill/MCP) is responsible for asking
the person; the engine only exposes `pending`.

### Escalation

A handoff with `verdict: "escalate"` creates a `question` item that
`dependsOn` nothing and blocks the original item. `question` items are
dispatched to a role with `escalate`; by default they do **not** stop
`next()` for unrelated items (the owner's standing rule: spawn a thinker,
keep cycling). The host may configure `escalation: "pause"` to stop.

### Lessons

Retro-type ceremonies append `Lesson { at, text, scope: "policy" |
"skill" | "memory", suggestedChange? }`. The engine stores them; the
host persists them to its memory system and may apply `policy` lessons
via the ceremony that allows it.

### Errors

Every thrown error is `WorkflowError { code, message, fix, items?,
rule? }`. Codes are a closed union exported from `ex-workflow/types`.
Nothing is silently ignored: an action that does nothing is an error
(`no-op`), a missing role is an error naming the capability and the
candidates. Messages are plain English; the L1 skill may translate.

---

## 12. Storage adapter

Core is pure. `ex-workflow/cli` and L1 use the file adapter:

```
.workflow/
  state.json          WorkflowState (single file, atomic write via temp + rename)
  roles/*.json        extra Role manifests merged at load
  briefs/<item>.json  last brief per item (for the worker to re-read after a crash)
  handoffs/<item>-<seq>.json
```

`load()` validates against the JSON Schema and refuses to run on a
version it does not know, naming the migration to run. Windows paths and
atomic rename are tested in CI (windows-latest runner).

---

## 13. CLI (`exwf`)

Thin. Each command maps to one core function and prints JSON (`--json`)
or a compact human table.

```
exwf init <scrum|kanban|waterfall> [--config file]
exwf add <item.json>            exwf edit <id> <patch.json>
exwf next [--max n]             -> briefs
exwf complete <id> <handoff.json> --tokens-in --tokens-out --duration-ms --model
exwf ceremony <name> [input.json]
exwf decide <pendingId> approve|reject --by --note
exwf board | status | metrics | pending | lessons
exwf validate                   -> rule violations without applying anything
exwf role add <manifest.json> | role list
```

Exit code 0 ok, 1 violation (JSON `Violation[]` on stdout), 2 usage.

---

## 14. Testing strategy

- Unit: every reducer and rule, table-driven, per methodology.
- Property: `metrics(state)` equals `metrics(replay(state.events))`.
- Property: planner never dispatches an item whose dependency is not
  `done`, never exceeds WIP or `resourceCaps`.
- Scenario fixtures: one full sprint, one kanban week with an expedite,
  one waterfall project with a change request; each asserts the event
  sequence and final metrics.
- Schema: generated JSON Schema validates every fixture; a fixture that
  violates a rule fails `validate`.
- Cross-platform CI: ubuntu, macos, windows. Size budget check in CI.

---

## 15. Relationship to the workflowAI repo

workflowAI (this repo) consumes `ex-workflow`:

- `skills/orchestrators/{scrum-master,kanban-flow,waterfall-pm}/` each
  ships `policy.json` (a methodology config) and `scripts/wf.js` (esbuild
  bundle of `ex-workflow/cli` + the three modules + ex-flow + exsorted).
- `skills/roles/*/SKILL.md` frontmatter carries a `role:` block that is a
  `Role` manifest; the build copies it into `reference/role.json`.
- `channels/claude-plugin` generates `agents/*.md` from role manifests.
- The orchestrator skill's loop is: `wf next` → dispatch each brief
  (subagent if the host can spawn, inline otherwise) → `wf complete` →
  repeat; ceremonies when `status` says one is due.

Spec for the skills and the channel build is a separate document.

---

## 16. Decisions log

| Decision | Choice | Why |
|---|---|---|
| Engine location | separate npm package `ex-workflow` | open-core artefact; L1 and L3 share it; ex-* family |
| v1.0 scope | all three methodologies | owner's call; core designed against all three from day one |
| Planner | ex-flow, kept pure; state in ex-workflow | existing, tested, owner's library |
| Roles | data with capabilities; methodologies reference capabilities only | domain packs and third-party roles |
| Completion ordering | free, event-log based | planner enforces dependencies; ordered clock-out was a shiftwork limitation |
| Escalation | non-blocking by default | owner's standing rule |
| Human gates | Waterfall all, Scrum sprint-review, Kanban none | matches each method's governance |
| Runtime | Node, zero deps beyond ex-flow/exsorted | present wherever agent CLIs run; Windows required |

## 17. Phase 1 implementation addenda (2026-10-19)

Decisions taken during implementation and the final whole-branch review; they refine sections 4, 6, 8, 11, 12 and 13 above.

| Topic | Decision |
|---|---|
| Rework | `Verdict` gains `rework`; the item returns to the stage of the last dispatch made from a stage strictly BEFORE its current one (`lastDispatchBefore(state, item)`), role cleared, evidence kept; the reviewer's notes reach the author through `Brief.priorHandoffs`. |
| Authorship | `authorOf(state, item)` is the role of the last dispatch made from an earlier stage (stage order, not equality), so a reviewer dispatched inside a gated stage is never the author and a rework round trip cannot resurface a stale dispatch. |
| Escalation | A `question` item (max priority) is created in the parent's pulled-from stage with the parent's `iteration`; the parent is re-queued with the question in `dependsOn`; answered questions bypass exit policies and gates; `closeSprint` carries open questions with their parents and `plan`/`commit` re-attach them. |
| Follow-ups and lessons | `Handoff.follow_ups` land in the first stage, never the iteration; `Handoff.lessons` are stored `raised`; the retro adopts/dismisses them and applies `LessonChange`s (`agreement` → `state.agreements`, present in every later brief's invariants; `dod`; `backlog`; `skill` for the host). |
| Bugs | `WorkItem.affects` names finished work a bug/change-request invalidates; `Brief.relatedBugs` surfaces open bugs touching an item or its dependencies. Done items are never reopened. |
| Stage advance | One shared `advanceItem` (items.ts) used by `complete` and `decide`; entering a non-terminal stage clears `role`; the review routing uses a `Stage.review` flag, never a stage id. |
| Blockers and gates | Gate rejection with `onFail: block` raises a real, clearable blocker; clearing a blocker on an `in_progress` item re-queues it in its pulled-from stage; clearing after `awaiting_human` restores `review`/`todo` per the stage flag. `decide` requires `human` or a role that satisfies the gate; the decision value is validated. |
| Sprint close | Carryover excludes `done` and `dropped`, clears blockers and pending entries of carried items with a "sprint closed" reason, strips `iteration` and `role`. Budget exhaustion with work still in progress sets `Iteration.closing` (no new dispatch) and closes on the last completion. |
| Ids | `assertId` in core: `^[A-Za-z0-9][A-Za-z0-9._-]*$`, no `..`, no prototype names; adapter asserts written paths stay under `.workflow/`; object lookups use `Object.hasOwn`. |
| Metrics | `costPerPoint` = Σ spent.tokens / Σ doneWeight over non-cancelled closed sprints. |
| Packaging | tsup `splitting: true` and a `check:dist` guard so core/scrum/cli share one `WorkflowError`; per-condition `types` for ESM and CJS; the file adapter is its own subpath `ex-workflow/adapters` (not in the core barrel); the executable is `src/cli/bin.ts`, separate from the `./cli` library entry. |
| Concurrency | The CLI serialises writers per `.workflow/` with `state.lock` (`open wx`, retry, stale after 60 s); one writer at a time. |
| Size | Budget is measured as `core+scrum` by bundling `scripts/measure-entry.ts`; target 40 KB; `size-budget.json` ratchets down only. |
| Tests | `scripts/run-tests.mjs` collects `*.test.ts` so Node 18/20 run the suite. |
| Out of Phase 1 | `ex-workflow/schema` JSON Schema and on-load schema validation; Kanban and Waterfall modules; `archive`; custom ceremonies as data. |

## 18. Phase 2 implementation addenda (Kanban)

Decisions taken while implementing §9; they refine §5, §7 and §9.

| Topic | Decision |
|---|---|
| Planner hooks | `PlannerOptions` gained `dispatchStage` as a per-item function, `priorityOf`, `tieBreaker`, `wipCounts`, `wipLimitOf`. Kanban uses them for: pull from the commitment column into the next column; expedite = max priority, intangible = min priority; tie-break by class rank then column age (FIFO by aging); blocked and awaiting_human cards hold WIP slots; expedite bypass = `wipLimit + wipBypass`. |
| WIP semantics | A column's `wipLimit` bounds its active cards (`in_progress`, `blocked`, `awaiting_human`). The engine's `complete()` advances a finished card into the next column's queue even when that column is at its limit; the queue is visible as `queued` in `board()` and in operations-review, and nothing new is pulled into a full column. The commitment column's queue is bounded at replenishment by `wip-respected` over all open cards. |
| Pull | Cards enter the board only through `replenishment` (Options → commitment column); the planner pulls everything after that. `pull-not-push` rejects any other entry through the cadence; direct `addItem` into a later column is unsupported. |
| Policies | A column's `policies` are its exit policies (checked when a card leaves); the delivery column may have none (`policy-explicit` exempts it). |
| Classes of service | Captured at commitment in the `cadence.replenishment` payload (class, deadline) so metrics per class derive from events; a card never replenished counts as `standard`. |
| One expedite | `candidates()` admits at most `maxExpedite − active expedites` expedite cards per `next()` call (oldest first); `one-expedite` refuses replenishing a second expedite while one is on the board. |
| Questions | Escalation questions are born in the column the parent was pulled from (the commitment column for cards pulled into the first work column; the review column for cards pulled in review) and are dispatched before everything, including expedites, but are excluded from lead time, throughput and SLE metrics. |
| Cadences | Each cadence is a ceremony emitting `cadence.<name>` with a structured payload; `cadencesDue(state)` counts `item.completed` events since the last one against `config.cadences.<name>.everyTurns`; `Methodology.report` surfaces it through `exwf status`. `service-delivery-review` keeps `state.stages` and `config.columns` / `config.classesOfService` in sync and records before/after. |
| Metrics clock | Open measurements (aging WIP, open blockers) are taken at the last event's time so `metrics(state)` stays a pure function of events. Cumulative flow counts distinct items that entered a column by the end of each day that has an event. |
| Blocker events | `blocker.raised` and `blocker.cleared` carry `transition: { from, to } \| null` (the status change they made, if any) so the event log alone reconstructs blocked time and re-queues; the Kanban replay applies it like an `item.transition` and never re-derives `clearBlocker`'s routing. |
| Class ordering | The planner priority is a class band times 1e15 plus an in-band offset. Bands: question 5, expedite 4, fixed-date 3, standard 2, intangible 1. Fixed-date: `1e10 - floor(deadline seconds)`, so the earliest deadline goes first. Other classes: `item.priority` clamped to +-1e9, plus, when `fairness.aging` is on, 4e9 per full window of `fairness.maxDeferralRounds` deferrals (default 5): `floor(deferrals / maxDeferralRounds) * 4e9`, so priority stays primary inside a window and a passed-over card is promoted one step per window. A deferral is a `planner.resolved` event after the card entered its column. Aging promotion: an intangible card deferred `maxDeferralRounds` times is scored in the standard band, so it overtakes fresh standard cards; with `aging: false` it goes only when nothing else is ready. Exact ties fall to class rank, column age, then id. |
| Commitment policies | The commitment column's `policies` stay its exit policy and are also mapped onto the next column's entry policy, so the planner refuses a pull that violates them. `plan()` and `next()` report every ready card they did not pull in `skipped: { id, reason: "entry-policy" \| "wip" \| "resource-cap" \| "budget", detail }[]`, also in the `planner.resolved` payload and the CLI `next` output; a pass that only skipped on an entry policy has `reason: "policy-blocked"`. `service-delivery-review` keeps the entry policy in sync. `question` cards are exempt from entry policies, as they are from exit policies and gates. |
| WIP bypass | `wipBypass` is the total number of extra slots a column grants while any expedite is active, not one per expedite. |
| Blocker re-queue | `clearBlocker` returns a card to the column it was pulled from with its column age reset (Phase 1 routing, accepted). |
| Out of Phase 2 | Waterfall module (shipped in Phase 3, see §19); `ex-workflow/schema`; queue limits per column; wall-clock cadence scheduling. |

## 19. Phase 3 implementation addenda (Waterfall)

Decisions taken while implementing §10; they refine §4, §5, §7, §10 and §11.

| Topic | Decision |
|---|---|
| Phase membership | `WorkItem.phase` names the phase; questions, follow-ups and any item with a `parent` inherit the parent's phase. Items never move between phases (`phase-sequential`); `change-request` and `question` items need none. The `item.added` payload carries `phase` and `parent` so metrics replay membership from events. |
| Stages | All phases share `work → review → done` (review by a role with `review`, never the author). The phase, not the stage, is governed: `candidates()` returns only the open phase's items. |
| Phase as iteration | `kickoff` opens an `Iteration` named `<phase>#<n>` with the phase's configured `budget`, so §11 budget-as-time, `Brief.budgetRemaining` and `budget-exhausted` apply unchanged; the gate closes it (`completed`), a suspension cancels it. `afterComplete` adds late-added items to it. With no accounting history the planner's estimate is 20000 tokens per weight unit; hosts pass `fallbackTokensPerWeight` for small phase budgets. |
| Deliverables | A deliverable is present when an item of the phase carries evidence of that kind or `Phase.produced` lists it (`gateReview` input `deliverables`, or engine-generated). `deliverables-present` also requires every item of the phase to be `done`. |
| Traceability | Keyed by **phase ids** (`traceability: { from, to }`), not `ItemType` (the core union has no requirement/design/test types; phase membership already classifies items). Links are read in both directions (`traces` on either item), so a frozen requirement is never edited to add a trace. Checked at each `to` phase's gate; the matrix deliverable is generated at the last `to` phase and recorded as `traceability.computed` plus a `phase.deliverable`. |
| Human gates | `humanGates` (default `"all"`) prepends `"human"` to the phase gate's `requires`. `gateReview` by an approver raises `PendingHuman { kind: "gate", gate }` without an item; the human's `decide` runs `Methodology.afterDecide`, which baselines (`approvedBy: [reviewer, "human"]`) or records `phase.gate-failed` and leaves the phase open. |
| Baselines | `state.baselines` keeps every baseline (per-phase `version` = count of earlier baselines of that phase + 1); `state.baseline` is the latest. `baseline-immutable` refuses `item.edit` / `item.add` on a baselined phase; the rule runs when the action goes through `applyAction` or the CLI (`exwf add` / `exwf edit` do). |
| Change control | `WorkItem.impactAnalysis { summary, reopen, weight }` with the existing `affects` for the touched items. `changeControlBoard` is the board's decision; when `changeControl.approvers` includes `"human"` it is a recommendation (`change.recommended`) and the human's `decide` decides. Approval reopens exactly the baselined phases listed (a listed open phase is left open; a listed pending phase is an error), **suspends** a later open phase (status `reopened`, iteration cancelled) so the earlier phase is reworked first, moves the change-request to `done` and emits `change.decided`; rejection drops it. Only this path reopens a phase. |
| Roles per phase | `phases[].deliverBy` names the delivering role (presets: requirements → business-analyst, design → architect, deployment → release-manager); the planner hook `PlannerOptions.roleFor` applies it to `todo` items. `business-analyst` holds `deliver` in addition to `define-acceptance`. A custom phase's default `name` is its id title-cased. |
| Authorship | `approver-not-author` refuses a gate review by a role that authored any item of the phase and a change decision by the role that raised the change-request. |
| Retrospective | `phaseRetrospective` records lessons (new ones `adopted`), adopts/dismisses raised ones and applies `agreement` changes; `dod`, `backlog` and `skill` changes are stored for the host and never alter a baseline. |
| Metrics | From events only: completion per phase (non-dropped items other than questions and change-requests), planned vs spent tokens per phase (`phase.opened` budget, `item.completed` tokens), requirement coverage from the latest `traceability.computed`, bugs per phase, change-request counts and approval rate, rework weight and phases reopened from `change.decided`. |
| Module layout | `src/waterfall/ceremonies.ts` holds kickoff, gateReview, changeControlBoard and `afterDecide`; the change reducers live in `change.ts` and the retrospective in `retro.ts`. |
| Out of Phase 3 | `ex-workflow/schema` and on-load schema validation; the L1 `scripts/wf.js` bundle (workflowAI repo); wall-clock phase scheduling; partial baselines. |

## 20. Phase 4 implementation addenda (`ex-workflow/schema`)

Decisions taken while implementing the §3 `ex-workflow/schema` entry and the §12 on-load validation; they refine §3, §12, §13 and §14.

| Topic | Decision |
|---|---|
| Source of truth | The TypeScript types are the schema. `scripts/gen-schema.mjs` runs `ts-json-schema-generator` (devDependency only) over `src/types.ts` and the three `config.ts` files and writes `src/schema/generated.ts`, which is committed. `pnpm schema:check` regenerates in memory and fails on any difference; it runs in `ci` and in the husky pre-commit gate, so types and schema cannot drift. Nothing is hand-written in a schema. |
| Documents | Seven JSON Schema (draft-07) documents, each self-contained (`$schema`, `$ref: "#/definitions/<Type>"`, `definitions`): `workflowStateSchema` (`WorkflowState`), `roleSchema` (`Role`, the manifest format), `newItemSchema` (`NewItem`, `exwf add` input), `handoffSchema` (`Handoff`, `exwf complete` input), `scrumConfigSchema`, `kanbanConfigSchema`, `waterfallConfigSchema` (the `policy.json` of §15). The four core documents share one `definitions` map. Objects are closed (`additionalProperties: false`) wherever the type has no index signature; `unknown` fields (`config`, `Event.payload`) are `{}`. |
| Validator | `ex-workflow/schema` ships its own validator for the subset the generator emits: `type`, `const`, `enum`, `properties`, `required`, `additionalProperties` (boolean or schema), `items`, `anyOf`, `$ref` into the document's own `definitions`, plus `minimum`, `maximum`, `minLength`, `pattern` for annotated fields; unknown keywords are ignored. No ajv: runtime dependencies stay exactly `ex-flow` and `exsorted`. `validate(schema, value)` returns every `SchemaError { path, message, expected, found }` with a JSON-pointer `path`; for `anyOf` it reports the branch with the fewest errors (a matching `const` discriminator wins). `assertValid(schema, value, what)` throws `WorkflowError("invalid-input")` naming `what`, the first path and its message, with the remaining count and a `fix`. |
| On load | `loadState()` checks `version` first (unchanged `state-version` error), then `assertValid(workflowStateSchema, …)` on the parsed file and `assertValid(roleSchema, …)` on each `roles/*.json` manifest before merging. A state that fails is never returned. |
| CLI inputs | `exwf add` validates against `newItemSchema`, `exwf complete` against `handoffSchema`, `exwf role add` against `roleSchema`, each before the engine sees the value; `exwf init --config` keeps the methodology's `validateConfig` (its messages name defaults and examples the schema cannot). The config schemas are for hosts and tooling (L1 `policy.json`, editors). |
| Layering | `src/adapters` and `src/cli` import from `src/schema`; core and the methodology modules never do. The entry is `ex-workflow/schema` (tsup entry `schema/index`, `exports` with per-condition `types`, `typesVersions`). `check-dist` asserts `assertValid` throws the core `WorkflowError` in ESM and CJS. |
| Size | New budget keys `dist/schema/index.mjs` and `schema` (the entry bundled alone, minified) seeded at measured size; `core+scrum`, `core+kanban`, `core+waterfall` and `dist/index.mjs` must not change. |
| Tests | The three scenario tests validate their final state after a JSON round trip (`JSON.parse(JSON.stringify(state))`, the form `loadState` sees); each methodology's default roles, config and `init()` state validate; negative fixtures (status outside the enum, missing required field, extra property, wrong `version`, bad `anyOf` branch) fail with the expected `path`; `schema:check` is the drift test. |
| On save (final review) | `saveState()` validates the serialised state against `workflowStateSchema` before the atomic write, so no command can write a state the loader refuses; the error surfaces on the command that produced it, naming the file and the JSON pointer. |
| More CLI inputs (final review) | `exwf edit` validates its patch against `itemPatchSchema` (`ItemPatch` moved to `types.ts` and generated with the core group); `exwf init --roles` validates every role in the file against `roleSchema` before `init` runs (this also replaced a raw `TypeError` on a role without `capabilities`). |
| anyOf reporting (final review) | When every `anyOf` branch fails and each carries a `const` error at the same pointer (a discriminator typo), the validator reports one `enum` error there listing the discriminator values; a `type` error at the branch root outranks a `const` error so a scalar never masks a discriminator. `validate(schema, value)` is two-arg on the public API. |
| Spent (final review) | `Iteration.spent` is the named `Spent` interface (all three budget fields required) so the generated schema is as strict as the type was. |
| Compatibility | Engine-written `state.json` from 0.1.0–0.3.0-stage loads unchanged (every field added since is optional). Newly refused: extra keys in `state.json` or an item (closed objects) and `roles/*.json` manifests that carry only an `id`. The in-suite drift test was dropped (the generator needs Node ≥ 22; the package floor stays Node ≥ 18); `pnpm schema:check` in `ci` and pre-commit guards drift. |
| Out of Phase 4 | Migrations for `version ≠ 1`; schemas for ceremony inputs (`CeremonyInput` is open); replacing `validateConfig` with the schema; `$id` URLs and publishing the JSON files outside the package; the L1 `scripts/wf.js` bundle. |

## 21. Phase 5 implementation addenda (engine gaps from the workflowAI dogfood)

Decisions for GitHub issues #8–#21 (label `engine-gap`), raised by the workflowAI scrum-master skill dogfood of 2026-10-23 against 0.4.0-stage. A read-only probe reproduced every issue on `main` before planning; the three findings it added are marked (probe). They refine §8, §11, §13 and §17.

| Issue | Topic | Decision |
|---|---|---|
| #8 | Config between iterations | Core `changeConfig(state, methodology, patch, by, now?)` (action `config.change`, rules run): refused while an iteration is open (`invalid-input`), refused for a key in `Methodology.lockedConfigKeys` (kanban: `columns`, `classesOfService` — use `service-delivery-review`; waterfall: `phases`, `traceability`, `humanGates` — fixed at init; the T03 review found `humanGates` is baked into each phase gate, so a stored change would be a lie), the merged config is re-validated by `validateConfig`, an unchanged result is `no-op`, and `config.changed { changed, before, after }` is recorded. `Methodology.afterConfigChange?(state, now)` lets Scrum keep the review stage's exit policy in step with `definitionOfDone`. CLI `exwf config set <patch.json> [--by]`. `sprint-budget-fixed` now names the command in its fix. |
| #9 | Zero accounting | `complete()` refuses `tokensIn + tokensOut === 0` (`accounting-invalid`) unless `Accounting.estimate: true` (CLI `--estimate`), which marks the line a placeholder; `estimateTokens` ignores placeholder lines. Core `correctAccounting(state, item, patch, by, now?, line?)` rewrites one of the item's lines (default the last), clears `estimate`, adjusts the owning iteration's `spent` (open or closed) and records `accounting.corrected { item, line, iteration, before, after, delta }`; a correction to 0 tokens is refused, an unchanged one is `no-op`. Scrum metrics add the corrections recorded after a sprint closed to that sprint's frozen `spent` (probe: `sprint.closed` carries the figures `metrics` reads). CLI `exwf account <item> [--line n] [--tokens-in n] [--tokens-out n] [--duration-ms n] [--model m]`. |
| #10 | Review-stage carryover | No new field (probe: the system transition that returned the item to the backlog already records where it was). `resumeStageOf(item)` reads the item's last transition: when it was made by `system` into `backlog/todo` from a `review` status, the item re-enters at that stage with status `review` on the next `plan` or `commit` (`sprint.opened` / `sprint.committed` payloads list `resumed`); `carryover-reestimated` exempts such items (the delivery is done, only the review is owed). (B22 widens #10: any status in a review-flagged stage, or a `review` status elsewhere.) |
| #11 | Same-value re-estimate | `editItem` keeps its `no-op` guard. `refine` gains `reestimate: string[]` (backlog items with a weight; else `invalid-input`), recording `item.reestimated { id, weight }` per id; `carryover-reestimated` accepts either an `item.edited` that changed `weight` or an `item.reestimated` after the sprint closed. |
| #12 | Agreements | Core `src/agreements.ts`: `applyAgreement(state, { text, replaces? }, by, now)` and `retireAgreement(state, text, by, now)`; `LessonChange { kind: "agreement", text, replaces?: string }` retires the agreement whose text matches `replaces` exactly (unknown text: `invalid-input` listing the current agreements) and records `agreement.retired { text, replacedBy }`. Scrum `retro` and Waterfall `phaseRetrospective` share the helper and accept `retire: string[]` (payload `retired`). Matching is by exact text, never by index. |
| #13 | Lesson attribution | Retro `lessons[]` entries accept `from` (`"human"` or a role id in `state.roles`, else `invalid-input`) and `item` (must exist); `from` defaults to `input.by`. |
| #14 | Open questions on done | `complete()` returns a `warning` `open-questions-ignored` (item, count, the questions, fix: escalate or answer them) when a `done` / `needs-review` handoff carries `open_questions`; `openQuestions(state)` lists the last such completion per item and `exwf status` prints it as `openQuestions`. |
| #15 | Mid-sprint metrics | `scrumMetrics` gains `current: { spentTokens, spentTurns, budgetTokens, committedWeight, doneWeight, remainingWeight, costPerPoint, budgetUtilisation }` for the open sprint (all zero when none is open); flat numbers so `Methodology.metrics`'s type is unchanged. |
| #16 | Turns budget | The planner gates on every budget dimension: `turns` (remaining minus the iteration's in-flight items, one per dispatch) and `wallclockMs`, not only `tokens`; a spent dimension skips each ready item with reason `budget` and returns `budget-exhausted`. An iteration in `closing` answers `budget-exhausted`, not `no-candidates`. `ScrumConfig.autoClose` (default `true`, the §8 behaviour) set to `false` leaves an exhausted sprint in `closing` until `review` or `cancel` closes it, so the human gate is never skipped. |
| #17 | Unblock | `clearBlocker` gains an optional `note` (in the `blocker.cleared` payload). CLI `exwf unblock <item> [--blocker id] [--note text] [--by who]` clears the named blocker or every open one (action `blocker.clear`, rules run). Auto-clearing on a follow-up's completion is out of Phase 5. |
| #18 | `plan auto` | `selectAuto` skips a candidate that fails the backlog exit policy (no acceptance, no estimate) or does not fit the remaining budget, keeps walking, and `sprint.opened` reports `skipped: [{ id, reason: "policy" \| "budget", detail }]`; an explicit `items` list keeps the hard refusal. |
| #19 | Question brief | `Brief.parent { item, role, notes, produced, open_questions, do_not }` from the parent's last completion when the item is a `question`; the parent's `do_not` merges into the brief's. `CompletedPayload` carries `open_questions`. |
| #20 | DoD at retro | `dod-not-weakened` also checks a retro between sprints: a `dodChanges` list that drops a current policy is an error unless `allowWeaken: true`. `dodChanges` replaces the whole Definition of Done; `suggestedChange { kind: "dod" }` appends one policy. Probe: with a sprint open the ceremony's own check fires first, so the rule's open-sprint branch is reachable only through `validateAction` / `exwf validate` (kept). |
| #21 | Per-call hosts | A calls budget is `sprintBudget.turns` (one per completion), made effective by #16; no `calls` key. `estimateTokens(state, weight, fallbackPerWeight, mode)` gains `mode: "per-weight" \| "per-call"` (median tokens per completion regardless of weight; fallback = `fallbackPerWeight` for one call). `ScrumConfig.estimateMode` (default `per-weight`) and `ScrumConfig.fallbackTokensPerWeight` (default 20000) feed `PlannerOptions.estimateMode` / `fallbackTokensPerWeight` and `selectAuto`; `PlanOptions.fallbackTokensPerWeight` still wins. CLI `exwf next --fallback-tokens-per-weight n`. |
| Events | New kinds: `config.changed`, `accounting.corrected`, `agreement.retired`, `item.reestimated`. `Event.type` stays a free string. |
| Schema | `Accounting.estimate`, `LessonChange.replaces`, `ScrumConfig.autoClose` / `estimateMode` / `fallbackTokensPerWeight` regenerate `src/schema/generated.ts` (`pnpm schema:gen`); every earlier `state.json` still loads (all new fields optional). |
| Size | Core and Scrum grow; budgets are set at measured size per the owner's standing decision and the deltas are recorded in `size-budget.json`'s note. Kanban and Waterfall move only by the shared core delta plus their `lockedConfigKeys`. |
| Version | 0.5.0-stage. |
| Out of Phase 5 | `complete()` does not run through `applyAction`, so the core `conflict-of-interest` rule never sees a completion (probe finding; recorded in the README backlog); auto-clearing blockers from follow-ups; `exwf validate` for ceremony inputs; retro-created lessons emit no `lesson.raised`. |

## 22. Phase 6 implementation addenda (backlog zero)

The 1.0 definition (owner, 2026-10-23) requires every README "Known backlog" item to be fixed or explicitly accepted as a documented limitation. Phase 6 does that for the 24 items listed at 7deccf0 (numbered B01–B24 in README order), after a read-only probe verified each against the code. Version 0.6.0-stage. No `state.json` schema change (the WaterfallConfig document gains one optional key) and no new event kind; `.workflow/state.json` files from every stage release load unchanged.

| # | Item | Decision |
|---|---|---|
| B01 | Stale-lock takeover race (> 60 s) | SPLIT: re-stat the lock (inode + mtime) immediately before `unlink` and abort the takeover if it changed; the residual race between stat and unlink is accepted and documented. |
| B02 | `complete()` bypasses `applyAction` | SPLIT: `conflict-of-interest` is already enforced by `checkGate` (error `gate-unmet`, unchanged). `complete()` now also runs the methodology's rules through `applyAction` with action type `item.complete` after validation, so rule hooks see completions. The `ErrorCode` member `"conflict-of-interest"` stays declared, documented as reserved (never thrown); removing it would narrow a public type. |
| B03 | Blockers not auto-cleared by follow-ups | ACCEPT: a blocker is owned by a human; clearing it needs a link from the follow-up to the blocker that the schema does not carry. `exwf unblock` is the path. |
| B04 | `closing` with `autoClose: false` not flagged | FIX: Scrum gains `report(state)` → `{ closing: boolean, sprint, reason, inFlight: string[] }` (`null` fields when no sprint); `exwf status.report` is no longer `null` for Scrum. |
| B05 | `decide(approve)` ignores `needs-review` | FIX: the gate approval derives the verdict from the item's last `item.completed` event and advances to the review stage for `needs-review`. |
| B06 | `setDod` hard-codes the `review` stage id | SPLIT: Scrum owns the stage ids `backlog`, `sprint`, `review` (about twenty uses); accepted and documented. An init-time check refuses a Scrum config whose stages lack any of them (`config-invalid`). |
| B07 | `closing` not enforced on commit/uncommit | SPLIT: rule `sprint-closing` refuses `ceremony.commit` into a closing sprint; `uncommit` during closing stays allowed (it only shrinks the sprint). |
| B08 | State written before briefs | FIX: the CLI writes briefs and handoff files first, then state. |
| B09 | `roles/*.json` re-merged on every load | ACCEPT: state wins on an id conflict and `exwf role add` is the audited path; re-merging is idempotent. |
| B10 | Evidence can go stale across rework | FIX (own commit, reversible): policies and gates count only evidence recorded by an `item.evidence` event after the item's last `item.rework` (event order). Semantic change, flagged to the owner. |
| B11 | Scrum stub size row | ACCEPT: budgets are set at measured size by the owner's standing decision; the row stays as a tripwire. |
| B12 | Kanban WIP bounds active cards; queued reported | ACCEPT: the engine must not refuse a card it advanced itself; operations-review surfaces queues. |
| B13 | Kanban `wipBypass` is a column total | ACCEPT: renaming or re-scoping the key after 1.0 breaks configs; documented. |
| B14 | Kanban cadences count turns | ACCEPT: the key is `everyTurns`; the engine has no clock; wall-clock schedules are the host's. |
| B15 | Minor test gaps | FIX: `writeAtomic` failure path, `decide` reject and unknown-pending cases, a usage exit-2 test per command. The retro duplicate-ref test already exists. |
| B16 | Waterfall traceability keyed by phase ids | ACCEPT: already recorded in §19; §10's `traceability` type line is corrected to phase ids. |
| B17 | Waterfall `editItem`/`addItem` bypass `baseline-immutable` when called directly | ACCEPT: the low-level primitives bypass rules in every methodology by design; `applyAction` and the CLI enforce them. |
| B18 | Phase budgets reuse `Iteration`; fallback needs `next()` option | SPLIT: `openIteration` naming accepted; `WaterfallConfig.fallbackTokensPerWeight` (optional) feeds the planner like Scrum's. The generated `WaterfallConfig` schema document gains the key (additive regeneration, as Scrum's `estimateMode` in Phase 5); `state.config` itself stays `unknown`. |
| B19 | Phase retrospective applies agreements only | ACCEPT: baselines and config are locked in Waterfall; `dod`/`backlog` changes are stored for the host. |
| B20 | `plan auto` honours turns only without tokens | FIX: `selectAuto` applies both limits. |
| B21 | Waterfall lessons lack `from`/`item` | FIX: per-lesson `from` and `item` honoured as in Scrum (default `from` = the retro's `by`). |
| B22 | Carryover at `awaiting_human`/`blocked` in review restarts | FIX: `resumeStageOf` resumes at review for any status in a stage whose `review` flag is set; signature extended with an optional `state` parameter. |
| B23 | `correctAccounting` with `endedAt` outside any sprint | ACCEPT: a line outside every sprint window has no sprint to charge. |
| B24 | Valueless flags parse as `"true"` | FIX: a value-taking flag given without a value is `invalid-input` naming the flag; `--estimate` is the only boolean flag. |

Out of Phase 6: a compatibility test loading `state.json` from every stage release, the API freeze and the 1.0 release itself (own job once the owner says the definition is met).

## 23. Phase 7 implementation addenda (1.0.0 release)

The owner's instruction of 2026-10-24: fix every open issue (#23–#27, label `engine-gap`, raised by the workflowAI S2 dogfood against 0.5.0-stage) and release 1.0.0 to `latest`. A read-only probe reproduced each issue on `main` (3118629) before planning. The remaining 1.0 clauses from §22 are closed in the same phase: a compatibility test over `state.json` files written by every stage release, an API-surface freeze test, size budgets re-recorded, a CHANGELOG with a migration note, and `latest` moved off the 0.1.0-stage placeholder.

| Issue | Topic | Decision |
|---|---|---|
| #23 | `traces` and `impactAnalysis.reopen` ids unchecked at add/edit | FIX: new Waterfall rule `trace-ids-valid` on `item.add` and `item.edit`: every `traces` id must name an existing, non-dropped item (`rule-violation`; the fix lists the ids of the `traceability.from` phase and of the `to` phases, i.e. the artefacts a trace may name); for a change-request, every `impactAnalysis.reopen` id must be a configured phase (fix: `phases are: …`). `changeControlBoard` keeps its own checks (an item may have been dropped since). Direct `addItem`/`editItem` stay unguarded (B17). |
| #24 | Change-request without impact analysis accepted at add | FIX: the `change-needs-impact-analysis` rule also runs on `item.add` and `item.edit` of a change-request: with `changeControl.requiresImpactAnalysis: true` a missing `impactAnalysis` is refused, and a present one is shape-checked (non-empty `summary`, `reopen: string[]`, finite `weight ≥ 0`) with the same fix text naming `{ summary, reopen, weight }`. The board-time check stays (it also validates `pending` phases on approve). |
| #25 | `status.report.coverage` counts change-requests; disagrees with `metrics` | FIX: `traceabilityMatrix` excludes `change-request` items on both sides (as it excludes `question`); `waterfallMetrics.requirementsTraced` / `requirementsTotal` / `requirementCoverage` are read from `traceabilityMatrix(state)` (live, one shared computation) instead of the last `traceability.computed` event; the event stays as the gate's audit record. A link counts whatever the linked item's status is (coverage is about links; readiness is about status). |
| #26 | `readyForGate` never true on a traceability `to` phase | FIX: `phaseReport` mirrors the gate rules: for a phase in `traceability.to` the row gains `missingTraces: string[]` (`missingTraces(state, phase)`; `[]` elsewhere), and `traceability-matrix` counts as present for the last `to` phase when `missingTraces` is empty (the gate generates it). `readyForGate` is true exactly when `gateReview` would pass `deliverables-present` and `requirement-traced`. `PhaseReportRow` gains the one optional-free field `missingTraces` (always present). |
| #27 | Kanban cannot adopt or dismiss lessons | FIX: `service-delivery-review` accepts `lessons[]`, `adopt[]`, `dismiss[]` and `retire[]` with the Scrum retro semantics for `agreement` changes (`applyAgreement` / `retireAgreement`); `dod`, `backlog` and `skill` suggestions are stored on the lesson for the host (as Waterfall's phase retrospective does). The validation and the lesson bookkeeping move to a core helper (`src/lessons.ts`: `parseLessonInput`, `applyLessonInput`) shared by the Scrum retro, the Waterfall phase retrospective and the Kanban review; Scrum keeps its `dod`/`backlog` application through the helper's `applyChange` callback. Side effect, accepted: the Scrum retro now shares the helper's shape checks, so a malformed `lessons[]`, `adopt[]` or `dismiss[]` entry is refused `invalid-input` where it was silently accepted (or threw a TypeError) before; valid inputs, payloads and messages are unchanged. The `cadence.service-delivery-review` payload gains `lessons`, `adopted`, `dismissed`, `agreements`, `retired` (additive). No new event kind. |
| 1.0-a | Compatibility | `test/compat.test.ts` loads every fixture under `test/fixtures/compat/<version>/<methodology>/state.json` through `loadState` (schema validation included) and runs `status`, `metrics` and `brief`-free `next` planning on it. Fixtures are written by the published CLI of 0.1.0-stage (scrum), 0.2.0-stage (+ kanban), 0.3.0-stage (+ waterfall), 0.4.0-stage and 0.6.0-stage (0.5.0-stage was never published; its changes ship in 0.6.0-stage) via `scripts/gen-compat-fixtures.mjs` (installs each version into a temp dir; network needed only to regenerate). A fixture that fails to load is a 1.0 bug, fixed in the loader, never by editing the fixture. |
| 1.0-b | API freeze | `test/api-surface.test.ts` compares the runtime export names of each entry (`.`, `./scrum`, `./kanban`, `./waterfall`, `./schema`), the `USAGE` lines, the schema document names and the event kinds (string literals passed to `appendEvent` in `src`, test files excluded) against the committed `test/api-surface.json`; a drift fails the test. After 1.0.0 a removal is a major version, an addition is a minor one and updates the file. |
| 1.0-c | Version and tags | `1.0.0` in `package.json` and `VERSION`; `npm publish` without a tag moves `latest` to 1.0.0; the `stage` tag stays on 0.6.0-stage. README: Install resolves to 1.0.0, the Publishing section drops the `stage` instruction, Status names 1.0.0. CHANGELOG `## 1.0.0 (2026-10-24)` with a Migration paragraph (from any 0.N.0-stage: states load unchanged; behaviour changes of 0.5.0 and 0.6.0 apply; the new Waterfall add-time refusals (#23, #24) and the `coverage` recount (#25) are the only new observable changes). Size budgets re-recorded at measured size. |

Out of Phase 7: Kanban `backlog` lesson changes creating cards (the host adds them through `replenishment`); a Scrum-style `dod` in Kanban (Kanban has no Definition of Done; exit policies are edited by the same review).

## 24. Phase 8 implementation addenda (1.1.0: Investigation #37 and Experimentation #38)

Date: 2026-10-28. Released as 1.1.0 (tag `v1.1.0`, npm `latest`).

User-approved direction: ship two new methodologies, `investigation` (#37) and
`experimentation` (#38), rather than extensions to Scrum, Kanban or Waterfall.
The research reports in `docs/research/` are the input; the owner's
standalone-methodology decision supersedes their composition recommendation.

### Scope and architecture

Each methodology owns its factory, validated config, default roles and stages,
rules, ceremonies, serializable lifecycle record, report and metrics. Both use
the existing item/brief/handoff/accounting/planner contracts. Pure functions only:
the host executes commands, provisions isolation, captures immutable artifacts
and authenticates reviewers. Engine validation checks structured records and
provenance linkage; a ref alone cannot prove external artifact contents.

Investigation bounds an intake, registers falsifiable competing hypotheses,
preregisters discriminating experiments, records observations and belief updates,
and requires independent review before resolving a conclusion. Inconclusive and
stopped outcomes are first-class; rounds and accounting are bounded.

Experimentation freezes a shared base and harness, tracks separate candidate
attempts and workspace identities, records terminal failures/timeouts, requires
independent validation at the submitted SHA, compares eligible candidates under
preregistered ranking, and guards integration with fresh validation at the
integration SHA. All-fail produces no winner. Host resource cleanup is reported,
never performed implicitly by core.

### Implementation plan and verification

Execution shape: independent methodology modules, then sequential shared package
integration and final review. Each task is test → implement → spec review →
code-quality review. No unrelated cleanup or new runtime dependencies.

- [x] Investigation: write failing colocated lifecycle/invalid-transition tests;
  implement `src/investigation/{config,state,roles,stages,ceremonies,index}.ts`
  (split rules/metrics if needed); run the focused tests; review against #37 and
  existing pure-state, capability-based authorization and actionable-error patterns.
- [x] Experimentation: write failing colocated lifecycle/provenance/timeout tests;
  implement `src/experimentation/{config,state,roles,stages,ceremonies,index}.ts`
  (split rules/metrics if needed); run focused tests; review against #38, exact-SHA
  promotion and all-fail/no-winner requirements.
- [x] Package integration: extend `MethodologyName` and optional lifecycle state
  fields in `src/types.ts`; add CLI factories, package exports/typesVersions and
  tsup entries; generate both config schemas and lifecycle state schemas via
  `scripts/gen-schema.mjs`; extend the API snapshot additively. Test CLI init,
  save/load and ceremony dispatch for both new names, and keep old fixtures valid.
- [x] Documentation and final verification: add runnable end-to-end SDK examples
  and host boundaries to README, record additions in CHANGELOG; run `pnpm run ci`;
  inspect schema/API/size diffs, review spec compliance then code quality. Final
  verification: 372 tests and both executable examples pass. Independent SDD
  review findings closed. Optional planner `reservedTokens` preserves existing
  dispatch behavior when omitted and accounts for in-flight experiment estimates. New
  entry budgets must be measured; existing entry budgets must not be loosened
  without explaining a measured additive cost.

### Out of scope

Cross-methodology composition or integration, automatic git/worktree/process
execution, sandbox provisioning, LLM calls, automatic merge/publish, and claims
that illustrative research pilots establish measured effectiveness.

## 25. 1.1.1 fix wave (code review of v1.0.1..v1.1.0, 2026-10-30)

A medium-effort code review of the 1.1.0 diff raised ten findings (two confirmed by an executed probe); the owner's instruction of 2026-10-30 was to fix all ten. Shipped as 1.1.1: a patch, because no public surface changes. Each fix landed with a regression test that failed on 1.1.0 (`R1`–`R7` in the two colocated test files).

| Finding | Topic | Decision |
|---|---|---|
| 1 | Investigation ceremonies cloned caller records with extra keys into `state.investigation`; `workflowStateSchema` is closed, so `saveState` failed after the ceremony succeeded | FIX: `extraKey` / `extraKeyIn` helpers refuse an unknown key in a `hypotheses` entry, the `experiment`, a `predictions` entry, the `result` or an `assessments` entry with `invalid-input` naming the key (the 0.4.0 closed-object posture); stored records are built field by field, never `structuredClone`d. |
| 2 | `jsonSafe` rejected an `undefined` property value, so `{ by, now: options.now, ...input }` could never run an experimentation ceremony | FIX: an `undefined` property of an object is JSON-safe (`JSON.stringify` drops it); an `undefined` array element stays unsafe (it would serialise as `null`). |
| 3 | `validate` accepted a `submitted` candidate whose item was still `in_progress` and moved it to `done`; the builder's `complete` then failed and its accounting was never recorded | FIX, narrowed: the engine distinguishes the two dispatch paths by the `experimentation.started` event. A candidate the planner dispatched (`next`) has a completion to wait for, so `validate` refuses it while the item is `in_progress`, fix naming `complete` and the submitted SHA. A candidate the host started by ceremony (`start`) has no completion and validates as before; that path is the CLI round trip and the shipped example. No new state field. |
| 4 | `experimentation-lifecycle` guarded `item.dispatch`, an action type nothing emits (`plan()` does not go through `applyAction`) | FIX: the two dead branches and the `exhausted` import removed; `candidates()`, `provision` and `start` are the real guards. |
| 5 | `synchronizeBudget` re-stamped `endedAt` and `outcome` on every ceremony after closure, so `cleanup` moved the recorded end time | FIX: `it.endedAt ?? nowOf(now)` and `it.outcome ?? …`; the first close wins. |
| 6 | `preregister` with `maxRounds` or the budget spent discarded the experiment, closed the investigation `stopped` and answered `ok: true` | FIX: refused `invalid-input` (`round limit or budget exhausted (n of m rounds used)`), fix naming `stop`. The silent auto-stop in `update-belief` and `review-conclusion` (next `round` with nothing left) stays: there the caller has asked for a round the budget cannot hold, and the tests of 1.1.0 pin it. Reachable through `exwf account` corrections between `update-belief` and `preregister`. |
| 7 | `intake` bypassed `applyAction` and never checked `s.methodology`, so it could graft an investigation onto a Scrum state | FIX: `intake` refuses a workflow whose methodology is not `investigation` and runs through `applyAction` like every other ceremony. |
| 8 | `effectiveSpent` / `totalSpent` / `validateExperimentationConfig` recomputed inside `dimensions.some` loops and twice in `candidates()` | FIX: hoisted; `candidateExhausted` is reused by `start` and `candidates()`; `compare` computes `totalSpent` once and drops the redundant `exhausted()` call (`some(>)` implies it); no behaviour change. |
| 9 | Every investigation ceremony call rebuilt the whole methodology through `factory()` | FIX: memoised inside `investigationCeremonies`; the experimentation `reduce` wrapper is left as is (one small object per call, no circular construction). |
| 10 | Investigation `roleFor` throws `missing-capability` from `plan()` instead of reporting the item as skipped | NO CHANGE: core `assignRole` (`src/planner.ts`) throws the same code from `plan()` for every methodology when no role has the capability, and the investigation error names the item and the fix (`index.test.ts` "missing independent deliver role fails before replay dispatch" pins it). A skipped-reason path would be a core change, not a methodology fix. |

Out of 1.1.1: a `skipped` reason for an unassignable role (core planner change); the `experimentation-lifecycle` rule's `validated` branch on `item.complete`, unreachable now that validation follows completion on the planner path, is left in place.

## 26. 1.2.0 layered architecture (principle → common → interface → methodology, 2026-11-03)

Owner decision of 2026-11-03: restructure the engine into four layers so every methodology, built-in or custom, is a composition of shared pieces, and adopt one convention for humans and AI agents. Shipped as a minor: every change is additive; `state.json` written by any 1.x release loads unchanged; `test/api-surface.json` gains rows and loses none. Research input: `docs/research/` (P2 reports #34–#36 recommend composable policies, which land in the common layer from 1.3 on).

| Topic | Decision |
|---|---|
| Layers | **Principle** is a document (`docs/principles.md`): every engine invariant as one numbered rule naming the file that enforces it. **Code layers**, lowest first: `src/core/` (kernel: types, state, errors, items, policies, gates, planner, brief, complete, budget, accounting, roles, rules, lessons, agreements, `applyAction`/`init`/`changeConfig`) → `src/common/` (building blocks shared by methodologies, opt-in) → `src/interface/` (methodology registry, extension-state accessors, authoring helpers) → `src/methodologies/<name>/`. `src/adapters/`, `src/cli/`, `src/schema/` are outer and may import any layer. |
| Dependency rule | A runtime import goes only to the same or a lower layer. `import type` may additionally reference `src/core/types.ts` from anywhere. Enforced by `scripts/check-layers.mjs`, run in `pnpm ci` and the pre-commit hook; a violation fails with the importing file, the imported file and both layers. |
| Placement | Anything `core` imports stays in `core`. A piece used only by methodologies goes to `common`. The `Methodology` contract type stays in `src/core/types.ts` because the kernel consumes it. |
| One responsibility per file | Each file has one main public export (a function, a class or one cohesive type group) plus its private helpers and the types only it uses; the test sits next to it as `<file>.test.ts`. `check-layers.mjs` warns above 5 runtime exports per file outside `index.ts` and type-only files; `items.ts` and `roles.ts` are split to meet it. |
| Public paths | Package `exports` and `dist/<entry>/index.*` paths do not change; only `tsup.config.ts` source paths and internal imports move. |
| Registry | `registerMethodology(name, factory)` and `methodologyFactory(name)` in the interface layer; the five built-ins are pre-registered; registering an existing name fails `invalid-input`. The CLI `init` resolves names through the registry. A custom methodology is SDK-only in 1.2 (the CLI cannot load third-party modules). |
| Methodology names | `MethodologyName` (the five built-ins) keeps its exact type. Custom names are typed through a generic parameter whose default is `MethodologyName`, so no existing consumer's type check changes. If this proves infeasible, the implementer stops and escalates; widening `MethodologyName` itself is a 2.0 change. |
| Extension state | New optional `WorkflowState.ext?: Record<string, unknown>`, keyed by the owner (methodology name or common piece id), read and written only through the interface accessors. **Dual-write**: Investigation and Experimentation store their record in `ext.<name>` and the accessor mirrors it to the legacy `state.investigation` / `state.experimentation`; a state with only the legacy key is read through it. Both legacy fields are documented deprecated. |
| Common pieces in 1.2 | Extracted from Investigation and Experimentation with no behaviour change: the independence check (a verifying role must not be one that did the work) and the frozen-input check (a frozen baseline/preregistered record may not change after freeze). Both use them; the existing tests pass unchanged. |
| Conventions | `CONTRIBUTING.md` stays the only rule book and gains the layer, placement and file rules. Root `AGENTS.md` holds a link to it and a short checklist of what CI cannot check; `CLAUDE.md` holds only `@AGENTS.md`. Every rule CI can check, CI checks. |
| Docs | Investigation and Experimentation become columns of the README "Pick a methodology" table; the README documents the registry and `ext`. |
| Layer check details | `check-layers.mjs` flags every upward import, runtime or `import type`; the only exception is a named `ALLOWLIST` entry. The two `src/core/types.ts` type imports of the Investigation and Experimentation state types are allowlisted until the extension-state work removes them. `fixtures.ts` test support is exempt from the export-count warning only. |
| Core file split | `items.ts` becomes `items/{stage,record,move,evidence,blockers}.ts` and `roles.ts` becomes `roles/{lookup,registry,guards}.ts`, imports updated, no barrel. `record.ts` keeps `getItem`, `putItem`, `patchItem`, `addItem` and `editItem` together: one module per function fragmented the tsup chunk graph and raised the entry-stub sizes above their budgets. |
| Generic name mechanics | `WorkflowState`, `Methodology`, `Rule`, `Ceremony`, `ApplyResult`, `NextResult`, `PlanResult`, `LessonOutcome`, `InitInput` and `CreateStateInput` take `N extends string = MethodologyName`; the default instantiation is the 1.1 type exactly. Kernel functions that return a state are generic in `N` (inferred from the state or methodology passed in); read-only ones take `WorkflowState<string>`. `createState` and `init` keep the 1.1 signature as their first overload, so a built-in literal such as `{ methodology: "kanban" }` still yields `WorkflowState`, not `WorkflowState<"kanban">`. Proof: `test/types-compat.test.ts`, compiled by `pnpm typecheck` (exact-type assertions on the defaults, an exhaustive `never` switch over the five names, a `Methodology<Cfg, "triage">` through `init`, a ceremony, `next` and `complete`). **U7 (review F4):** `Parameters<typeof fn>` and `ReturnType<typeof fn>` read a function's last overload, so every now-generic public kernel function (`createState`, `init`, `appendEvent`, `registerRole`, `retireRole`, `addItem`, `editItem`, `moveItem`, `addEvidence`, `raiseBlocker`, `clearBlocker`, `applyAgreement`, `retireAgreement`, `raisePending`, `decide`, `plan`, `synthesizeBrief`, `next`, `complete`, `correctAccounting`, `coreRulesFor`, `applyAction`, `validateAction`, `changeConfig`) repeats its 1.1 signature as its last overload, after the generic one; both resolve to the 1.1 types, and a 1.1 wrapper typed through them compiles unchanged (asserted in `test/types-compat.test.ts`). Call resolution is unaffected: a built-in call matches the first overload, a custom name the generic one. Types only; no bundle byte changes. The one remaining visible difference, documented in the CHANGELOG instead of overloaded: the read-only kernel functions (`getItem`, `checkGate`, `authorOf`, `lastDispatchBefore`, `openIteration`, `assignRole`, `resourceCapsFor`, `toExNodes`, `openQuestions` and every other exported reader that takes a state) take `WorkflowState<string>`, so `Parameters<typeof fn>[0]` of one of them is the wider `WorkflowState<string>` and is no longer assignable to `WorkflowState` without a cast; every call site type-checks unchanged. |
| Schema root | ts-json-schema-generator does not accept a generic interface as a root type, so `scripts/schema-roots.ts` aliases the default instantiation (`WorkflowStateRoot = WorkflowState`) and `gen-schema.mjs` drops the alias's `$ref` entry; the generated `WorkflowState` definition is unchanged. |
| Record types | The Investigation and Experimentation record types (`InvestigationState`, `ExperimentationState` and their parts) move to `src/core/records/{investigation,experimentation}.ts`, because `src/core/types.ts` types the deprecated legacy fields precisely and anything core imports stays in core; `src/methodologies/<name>/state.ts` re-exports them, so every entry exposes the same types. Typing the legacy fields loosely instead would have changed a public type. The two `check-layers.mjs` ALLOWLIST entries are deleted. |
| Extension accessors | `readExt(state, key)` and `writeExt(state, key, value)` live in `src/interface/ext.ts` and are exported from the root entry (and the `src/interface/index.ts` barrel), with `LegacyExtRecords` typing the two legacy keys precisely; any other key reads as `unknown` (or a caller-supplied `T`). Keys pass `assertId`. `writeExt` never mutates its input; `undefined` removes the key (and, for a legacy key, its mirror). Investigation and Experimentation reach their record only through `read<Name>` / `write<Name>` in `src/methodologies/<name>/record.ts`, thin wrappers over the accessors; `src/interface/ext.test.ts` fails when a source file outside `ext.ts` reads `.ext`, `.investigation` or `.experimentation` or spreads one of them into a state. The legacy fields carry a bare `@deprecated` tag (the message is in the TSDoc text), which the schema generator emits as `deprecated: true`; `JsonSchema` gains the optional annotation `deprecated?: boolean`, ignored by the validator. Proof of dual-write: `test/compat.test.ts` loads the 1.1.1 investigation and experimentation fixtures (no `ext`), checks the accessor falls back to the legacy record, runs a ceremony (`stop`, `provision`), saves, reloads and asserts `ext.<name>` deep-equals the legacy field. |
| Registry placement | The interface layer may not import the methodologies, so the registry is split: `src/interface/registry.ts` holds the engine, `createMethodologyRegistry(initial)` (taken name and unknown name fail `invalid-input`, the unknown-name fix lists the known names; names pass `assertId`), and the outer `src/registry.ts` holds the built-in table and the module-level `registerMethodology`, `methodologyFactory` and `registeredMethodologies` over a registry created on first call with the five built-ins pre-registered (no module-level side effect, so `sideEffects: false` cannot drop the registration). `src/cli/commands.ts` resolves `exwf init <name>` and a loaded state's `methodology` through it; an unregistered name still prints the usage (exit 2), `USAGE` is unchanged. **Owner decision of 2026-11-03:** the registry ships as the new additive entry `ex-workflow/registry` (`src/registry.ts`; package `exports` and `typesVersions`, tsup entry, `scripts/measure-registry-entry.ts`, a `check-dist.mjs` check of the pre-registered names, factory names and `WorkflowError` identity, an API-surface row, a README entry-point row, budgets seeded at measured size); the root entry does not export it. Reason: pre-registering at the root was measured at about 157 KB per `core+<methodology>` bundle (core+scrum 60397 -> 157193 B, core+kanban 68095 -> 158280 B, core+waterfall 68534 -> 157841 B, core+investigation 52657 -> 157022 B, core+experimentation 56086 -> 157197 B), because every root importer would carry all five methodologies; self-registration from each methodology entry (about +1 KB per bundle) was rejected because a built-in would be missing until its entry is imported. The CLI resolves through the same registry module. |
| Custom methodology state | The state schema keeps `methodology` as the `MethodologyName` enum (widening it is the 2.0 change), so `saveState` / `loadState` and every CLI command refuse a state whose `methodology` is a custom name. In 1.2 a host running a custom methodology keeps its state through the SDK and persists it itself. |
| Common checks | `src/common/independence.ts` `independenceConflicts(verifiers, workers)` returns the verifier ids that also did the work (empty = independent); `src/common/frozen.ts` `frozenChanges(frozen, supplied, keys?)` returns the keys whose supplied value is not identical (`!==`) to the frozen one, a missing record or field counting as a change. Both are pure, carry no message (each caller keeps its error code, message and fix byte-identical) and are exported from the root entry. Call sites replaced: Investigation `independent-replay` rule, planner `roleFor` executor exclusion, `review-conclusion` contributor check and the approved-review replay-independence check (`independenceConflicts`); `sameHypothesis`, preregister replay `procedureRef` and prediction match (`frozenChanges`). Experimentation `validate` author check and `validate-integration` author/integrator check (`independenceConflicts`); `provision` base SHA, `submit` workspace/harness/base SHA (short-circuit order kept, so a malformed base SHA after a mismatch reports the same message), `validate` SHA/harness, `compare` eligibility and `validate-integration` SHA/target SHA/harness (`frozenChanges`). Left out on purpose: `executionActors` stays in `src/methodologies/investigation/execution.ts` (it derives workers from state events, not plain data, and only Investigation uses it); the experimentation freeze-once guard and the `integrate` selected-SHA check are not comparisons against a frozen record. One evaluation-order note: the approved-review replay check now looks up the prior round even when the replay round has no executors; `preregister` only accepts a `replayOf` naming an existing valid round and rounds are append-only, so the lookup cannot miss on a state the engine wrote. Size (owner approved, option B): the root export carries both functions into every `core+<methodology>` bundle; budgets raised to measured in a separate `chore(size)` commit. |
| Layer check parser (U7) | `check-layers.mjs` reads specifiers with TypeScript's parser (`ts.createSourceFile`, the `typescript` devDependency; the script still runs with plain `node`), not regexes: static `import`, `import type`, `export … from`, `import x = require()`, dynamic `import()`, `require()` and `import("…")` types are all found, and comment markers or import text inside strings neither hide nor create an import. A relative specifier is reported as the file it resolves to (as written, `.js` → `.ts`, `+ .ts`, then `/index.ts`). The runtime-export count is read from the same syntax tree; its output on the repository is unchanged. |
| Bare specifiers (U7) | A file in `src/core`, `src/common`, `src/interface` or `src/methodologies` (tests excluded) may import only relative paths and the runtime dependencies `ex-flow` and `exsorted` (or their subpaths). A `node:` built-in or any other package fails `check-layers.mjs` naming the file and the specifier. Outer layers (`adapters`, `cli`, `schema`, root files) are unrestricted. This makes "core is pure: no I/O" checkable for imports; clock and randomness stay review items. |
| Ext schema (U12, U9 P1) | `WorkflowState.ext` is typed `WorkflowExt`: `investigation?: InvestigationState`, `experimentation?: ExperimentationState` and an open index signature, so the generated schema validates `ext.investigation` / `ext.experimentation` exactly as the legacy fields (a crafted `rounds: null` or `candidates: null` fails `loadState` with `invalid-input` instead of a later `TypeError` in `status` or `metrics`) and every other key stays any JSON value. Types only; `ext` is new in 1.2, so no released consumer type changes. |
| Dual-write on disk (U12, U10 F1) | The dual-write is in memory and for SDK readers only. `saveState` writes the state through `withoutLegacyMirrors` (`src/interface/ext.ts`, not exported from any entry), which leaves out `investigation` / `experimentation` when `ext.<key>` exists, so the record is stored and schema-validated once instead of twice; a legacy field with no `ext.<key>` (a state from before 1.2 that no ceremony has touched) is kept. `loadState` passes the validated state through `withLegacyMirrors`, which sets each legacy field to `ext.<key>` by reference. When a file carries both (hand-edited, or written by an earlier 1.2 build), `ext` wins and the legacy value is discarded. Safe because 1.1.x cannot load a 1.2 Investigation or Experimentation state anyway (its schema rejects `ext`); every 1.0.0-1.1.1 fixture loads unchanged. |
| Stale lock bound (U12, U9 P2) | `withStateLock` recovers a stale lock at most `retries + 1` times: when unlink cannot remove it (permissions, a read-only mount) the recovery waits `intervalMs` and retries, and past the bound fails `invalid-input` naming the lock path with the fix "delete <path> by hand (check its permissions) once no exwf process is running". Before, the stale branch skipped the retry count and looped forever. |
| CLI input shapes (U12, U9 P5, U11 O7) | `exwf complete --duration-ms` must be a finite number whose start time `now - duration` is a valid `Date`; otherwise `invalid-input` naming the flag (before, `1e17` or `1e300` threw `RangeError: Invalid time value`). A fractional value (`1.5`) is accepted as in 1.1.1; U12 first required a safe integer, which refused input 1.1.1 accepted, and U15 reverted that (U14 F2). A negative duration still reaches `complete` and fails `accounting-invalid` as before, so that documented code does not change. `exwf account --duration-ms` keeps its 1.1 rule (finite and non-negative, else `accounting-invalid` from `correctAccounting`): it derives no start time, so a value `Date` cannot hold does not crash it, and adding the `Date` check there would refuse input 1.1.1 accepted. Test: `src/cli/commands.test.ts` "complete accepts a fractional --duration-ms as 1.1.1 did; account takes the same values (U14 F2)". `exwf validate <action.json>` requires an object with a string `type` and fails `invalid-input` otherwise (before, `null` threw a `TypeError`). `withStateLock` reports a `mkdir` or `open` failure other than `EEXIST` as `invalid-input` naming the lock path instead of the raw fs error. |
| Deep nesting (U12, U9 P4) | `saveState` and `loadState` turn the `RangeError` a pathologically deep value causes (an array or object thousands of levels deep, e.g. in an open `ext` key or `config`) into `invalid-input` "… is nested too deeply to process" with a fix to flatten it; no depth cap is added to the schema. The validator does not descend into open values (`config`, other `ext` keys), so such a file still loads and the refusal comes at the next save. U15 (U14 INFO): only the stack-overflow `RangeError` (message "Maximum call stack size exceeded", the same on Node 18 and later) is mapped; any other `RangeError` ("Invalid string length" for a state too large to serialize, one thrown by a value's `toJSON`) is rethrown unchanged instead of being reported as nesting. Test: `src/adapters/file.test.ts` "saveState reports only a stack overflow as nested too deeply; another RangeError passes through (U14 INFO)". |
| Id rules (U12, U9 P7, U11 O1/O9) | `assertId` (every item, role, candidate, column, phase and ext key, and every methodology name) additionally refuses, with `invalid-input`: an id longer than 128 characters; a Windows device name (`CON`, `PRN`, `AUX`, `NUL`, `COM1`-`COM9`, `LPT1`-`LPT9`), case-insensitive, with or without an extension (`nul.txt`), because an id becomes a file name under `.workflow/`; and every `Object.prototype` member name (`toString`, `toLocaleString`, `valueOf`, `hasOwnProperty`, `isPrototypeOf`, `propertyIsEnumerable`, besides `__proto__`, `constructor`, `prototype`; the `__…__` accessors already fail the character rule), the shared root cause of the inherited-key crashes. A tightening of input validation, recorded in the CHANGELOG as a fix: no compat fixture (220 ids) and no test id is rejected. `loadState` does not re-check stored ids or role manifest ids, so a state or a manifest from an older release carrying such an id still loads, and the sites that index by id use own-property lookups (see the inherited-keys row and the role-manifests row). The rules apply where an id is created (`addItem`, `registerRole`, `createState`, configs, `registerMethodology`), never to an id that already exists (U15). |
| Adapter id checks (U12, U9 P8) | `saveBrief` and `saveHandoff` run `assertId` on the item id (before, only the `.workflow/` containment check ran, so `CON` or `a/b` reached the file system), and `saveHandoff` requires `seq` to be a non-negative safe integer; both fail `invalid-input` and write nothing. `loadState` refuses a state whose `items[key].id` differs from `key` (`invalid-input` naming `/items/<key>`), which the engine never writes. **Superseded by U15 (U14 F3):** running the tightened `assertId` here made one stored id that 1.1.1 accepted (`aux.1`, an id over 128 characters) block every `exwf next`, after other briefs of the batch were written. `saveBrief` and `saveHandoff` now check only what makes `<id>.json` a safe file name: U17 (U16 L1) narrowed this once more, because U15's 1.1 creation regex still refused ids such as `my item` that 1.1.1 dispatched (1.1.1 checked only containment). `assertFileId` refuses an empty or non-string id, `/`, `\`, NUL, any `..`, a leading `.`, and (`inWorkflowDir`) a resolved path outside `.workflow/`; the case-only clash check stays. Test: `src/adapters/file.test.ts` "saveBrief and saveHandoff accept ids 1.1.1 wrote files for and refuse only unsafe ones (U16 L1)", `src/cli/commands.test.ts` "next dispatches an item id with a space that 1.1.1 wrote a brief for (U16 L1)". The earlier U15 text follows: the 1.1 id rule (letters, digits, `.`, `_`, `-`, starting with a letter or digit), no `..`, and the resolved path inside `.workflow/`; the creation-time rules (length cap, device names, prototype names) are not applied to an id that already exists, so every 1.1 item still dispatches. `a/b`, `a..b` and an id outside `.workflow/` stay refused. Tests: `src/adapters/file.test.ts` "saveBrief and saveHandoff keep the 1.1 file-name rule for existing ids (U14 F3)", `src/cli/commands.test.ts` "next dispatches items whose ids 1.1.1 accepted but the creation rules now refuse (U14 F3)". |
| Case-only id collision (U12, U9 P6) | The smallest safe fix: `saveBrief` lists `.workflow/briefs/` and refuses (`invalid-input`, naming the existing file) a brief whose `<id>.json` equals another file's name except for letter case, because on a case-insensitive file system (macOS, Windows defaults) the two items would overwrite each other's brief. The same item's brief is rewritten as before. U15 (U14 F3): the check is `checkBriefNames(root, ids)` in `src/adapters/file.ts` (not exported from any entry), which `saveBrief` calls for its one id and the CLI `next` calls for the whole batch before writing any brief, so a clash inside one batch or with an existing brief refuses the dispatch with no brief written and the state unchanged; the message names the item and the other brief, the fix says to re-add one item under an id that differs by more than letter case. Before, `next` wrote the briefs one by one and a clash left part of the batch on disk. Test: `src/cli/commands.test.ts` "next checks every brief name first: a case clash in one batch writes no brief and names the item (U14 F3)". Ids themselves stay case-sensitive in the state; handoff files are `<item>-<seq>.json` with a unique `seq`, so they cannot collide. Documented under README Known limitations. |
| Role manifests (U12, U11 O8; U15, U14 F1) | `loadState` merges each `.workflow/roles/*.json` manifest with `Object.hasOwn(roles, id)`; before, a manifest with id `constructor` or `toString` was silently skipped because `roles[id]` found the inherited member. It does not run `assertId` on the manifest id: the manifest is existing input, and 1.1.1 loaded any id the role schema accepts (`QA Lead`, `aux`, a 200-character id), so the U12 check made a 1.1 repo fail every command (U14 F1). The id `__proto__` is skipped silently, as in 1.1.1, because assigning it would set the prototype of `roles` (U17, U16 L2: U15 had refused it, which made a 1.1.1 repo with such a manifest fail every command; a skip is no pollution and no behaviour change). Tests: `src/adapters/file.test.ts` "loadState loads 1.1 role manifest ids, merges by own property and skips __proto__ (U11 O8, U14 F1, U16 L2)", `src/cli/commands.test.ts` "a 1.1 repo whose role manifests have ids QA Lead and aux still loads; role list shows both (U14 F1)". |
| Inherited keys (U12, U11 O1/O9) | Every lookup keyed by a stored id uses own properties: Kanban `columnStays` (a column id `toString` crashed `metrics` and `operations-review` with a `TypeError`; HIGH), the `opsReport` active/queued counts and stay history, the replenishment `pull-not-push` rule; Waterfall metrics phase membership, spend and planned budget (`Object.hasOwn` instead of `in`) and the config default deliverables / `deliverBy` lookups; the Scrum daily report's committed items. The tightened `assertId` keeps new states free of such ids; `test/inherited-keys.test.ts` builds states that carry them, as an older release could have written, and runs each site. |
| Investigation loaded-state guards (U12, U11 O3) | The invariants the Investigation ceremonies asserted with `!` are checked by `src/methodologies/investigation/invariants.ts` (`lastRound`, `investigationIteration`, `brokenInvestigation`): `observe` / `update-belief` with no round, `update-belief` on a round with no result, a missing `investigation` iteration (`update-belief`, a rejected `review-conclusion`, the planner `candidates` hook), `review-conclusion` with no conclusion or a round whose `replayOf` names no round. A damaged or hand-edited state now fails `invalid-input` "the investigation state is inconsistent: …" with the fix to restore the file or start a new investigation, instead of a `TypeError`. The brief named `invalid-state`, which is not an `ErrorCode`; `invalid-input` is used instead so no code is added (adding one needs the README Errors list, `test/api-surface.json` and an owner decision). |
| Experimentation selected candidate (U12, U11 O4) | `integrate` and `validate-integration` read the selected candidate through a private `selectedCandidate(e)` that checks `Object.hasOwn(e.candidates, e.selected)`; a loaded state whose `selected` names no candidate (or an inherited name such as `toString`) fails `invalid-input` naming the id, instead of a `TypeError`. `invalid-input`, not the brief's `invalid-state`, for the reason in the Investigation guards row. |
| Registry factory check (U12, U9 P10) | `registerMethodology(name, factory)` calls a custom factory once, after the name and taken-name checks, and refuses with `invalid-input` (naming the methodology and the missing piece) a result that is not an object, whose `name` differs from the registered name, or that lacks a required `Methodology` member of the right kind (`vocabulary`, `ceremonies`, `humanDefaults` objects; `requiredCapabilities`, `exclusiveCapabilities`, `rules` arrays; `validateConfig`, `defaultStages`, `defaultRoles`, `plannerOptions`, `candidates`, `invariants`, `metrics` functions). Before, a wrong factory registered and failed later inside `init` or the CLI. The pre-registered built-ins are not called at registry creation. A prototype member name (`toString`) is refused by `assertId` (Id rules row). U15 (U14 INFO): a factory that throws during that call fails `invalid-input` with the message `methodology "<name>" factory threw: <String(error)>` (for an `Error`, its name and original message, e.g. `TypeError: cannot read config`; any other value as `String(value)`, or `a non-Error value` when that throws, as for `throw Object.create(null)` (U17, U16 I2); the fix is "fix the factory: registration calls it once"; worded short because the `core+registry` bundle carries it) and nothing is registered; a `WorkflowError` the factory throws passes through unchanged, since it already carries a code and a fix. Before, the raw error escaped `registerMethodology`. Test: `src/interface/registry.test.ts` "a factory that throws at registration fails invalid-input keeping its message; nothing is registered (U14 INFO)". |
| Frozen constants (U12, U9 P9, U11 O11) | The exported built-in defaults are frozen with the same values and the same declared types: `ZERO_SPENT` (root), `SCRUM_VOCABULARY`, `KANBAN_VOCABULARY`, `WATERFALL_VOCABULARY` (`Object.freeze`), and `DEFAULT_COLUMNS`, `KANBAN_CADENCES`, `CLASSES`, `DEFAULT_PHASE_IDS`, `DEFAULT_DELIVERABLES`, `DEFAULT_DELIVER_BY` (deeply, through `src/common/deep-freeze.ts`, not exported from any entry), each marked `/* @__PURE__ */` so tree-shaking is unchanged. A write to one of them now throws in strict mode instead of changing the default for every caller in the process; a factory's `vocabulary` is the frozen constant. `validateKanbanConfig` copies the default columns with `structuredClone` (before, the shallow copy shared each column's `policies` array with `DEFAULT_COLUMNS`), and the waterfall `kickoff` iteration gets its own `{ ...ZERO_SPENT }`. Left as they are: the `ACTIVE` / `OPEN` sets (typed `ReadonlySet`; `Object.freeze` does not stop `Set#add`) and the schema documents of `ex-workflow/schema`. |
| Reader overloads (U13, U8 R1) | Supersedes the "one remaining visible difference" of the "Generic name mechanics" row. The 22 exported read-only kernel functions that take `WorkflowState<string>` (`approversFor`, `assertPolicies`, `assignRole`, `authorOf`, `canDo` (also re-exported from `./scrum`), `checkGate`, `estimateTokens`, `evaluatePolicies`, `getItem`, `isTerminalStage`, `lastDispatchBefore`, `lastEvent`, `nextStageOf`, `openIteration`, `openQuestions`, `requireCap`, `requireCapabilities`, `resourceCapsFor`, `rolesWith`, `separationLost`, `stageOf`, `toExNodes`) declare the wide signature first and repeat their 1.1 signature (`state: WorkflowState`) as their last overload, so `Parameters<typeof fn>` reads the 1.1 type for every exported function, the same as the generic kernel functions. A custom-name state still matches the first overload. Proof: `test/types-compat.test.ts` section 1c, and a cross-version check of every exported function of every entry against the 1.1.1 `dist` types (`Parameters` and `ReturnType` assignable both ways): 23 errors before, 0 after. Types only; no bundle byte changes. |
| Bare specifier subpaths (U13, U8 R2) | An inner layer's bare specifier passes only as the exact name `ex-flow` / `exsorted` or a real subpath of it: every segment after the package name is non-empty and neither `.` nor `..` (split on `/` and `\`). Before, any specifier starting with `ex-flow/` passed, so `ex-flow/../evil` did. Test: `test/check-layers.test.ts` "a runtime-dependency specifier with . or .. segments is not a dependency subpath". |
| Layer check extensions (U13, U8 R3, U11 N2) | `check-layers.mjs` walks every `.ts`, `.mts`, `.cts`, `.tsx`, `.js`, `.mjs` and `.cjs` file under `src/`, except declaration files (`.d.ts`, `.d.mts`, `.d.cts`) and tests (`*.test.<ext>`); TypeScript's parser picks the script kind from the extension. A relative specifier resolves to its TypeScript source first (`./a.js` → `a.ts`, `.mjs` → `.mts`, `.cjs` → `.cts`), then as written, then with each source extension or `/index.<ext>` appended. Before, only `.ts` was walked, so a `src/core/leak.mts` importing `node:fs` (re-exported from a core `.ts`) and a `src/core/leak2.js` with `require("node:fs")` passed as "ok". The `index.*` and `fixtures.*` export-count exemptions apply to every source extension. Tests: `test/check-layers.test.ts` "every source extension under src is checked: .mts, .cts, .tsx, .js, .mjs, .cjs (U11 N2)" and "declaration files and tests of any source extension are not checked". |
| Generated schema file (U13, U11) | `src/schema/generated.ts`, written by `scripts/gen-schema.mjs` and checked by `pnpm schema:check`, is exempt from the export-count warning of `check-layers.mjs` (a `GENERATED` set naming the file); the layer and bare-specifier rules still apply to it. The other files over five runtime exports keep their warning; splitting them is out of this unit. Test: `test/check-layers.test.ts` "the generated src/schema/generated.ts is exempt from the export-count warning only". |
| Purity lint (U13, U8 R4, U11 N2) | Rule 1 of `docs/principles.md` ("Core is pure") overclaimed: `check-layers.mjs` checks only imports. Chosen: enforcement, since oxlint supports per-path `overrides` and the tree was already clean. `.oxlintrc.json` gains one override for `src/core/**`, `src/common/**`, `src/interface/**` and `src/methodologies/**` (excluding `**/*.test.*`): `no-restricted-globals` for `fetch`, `process`, `crypto`, `performance`, `setTimeout`, `setInterval` and `no-restricted-properties` for `Date.now` and `Math.random`, each an error naming rule 1. `Date.parse` and `new Date(x)` stay allowed. No exception file is needed: `nowOf` in `src/core/state.ts` reads the clock with `new Date()`, which these rules do not see; a zero-argument `new Date()` elsewhere and access through `globalThis` remain unchecked, and rule 1 says so. The import part of rule 1 cites the "Bare specifiers" row. Test: `test/purity-lint.test.ts` (runs the repository's oxlint config on temporary files). |
| Principle 6 enforcer (U13, U11 N3) | `docs/principles.md` rule 6 named the `conflict-of-interest` rule in `src/core/rules.ts` as an enforcer, but that rule matches action type `complete` and the engine dispatches completions as `item.complete` (spec 22, B02), so it is dormant. The rule now names `checkGate` in `src/core/gates.ts` (run by `complete()` on every gated completion) as the enforcer and says the `rules.ts` entry applies only to an action of type `complete` passed to `validateAction` directly. Documentation only; the rule's behaviour is unchanged. |
| Empty ext (U13, U11 N4) | `writeExt(state, key, undefined)` on a state with no `ext` returns a copy without an `ext` field; before, it added `ext: {}`. An `ext` the input already had stays, even when it ends up empty. Test: `src/interface/ext.test.ts` "writeExt with undefined on a state without ext adds no empty ext (U11 N4)". |
| Frozen check own fields (U13, U11 N5) | `frozenChanges` reads `supplied[key]` only when `Object.hasOwn(supplied, key)`; a missing record, a missing field or an inherited one reads as `undefined`. Its doc and the "Common checks" row said a missing field always counts as a change; the actual rule, now documented, is that it counts as a change unless the frozen value is `undefined` too. Before, an inherited member equal to the frozen value (an `Object.create({ harness })` input, or `toString`) passed as unchanged. The ten engine call sites pass own, `undefined`-free frozen records, so their results are unchanged (the U11 audit; their tests pass unchanged). Tests: `src/common/frozen.test.ts` "frozenChanges reads only own fields of the supplied record (U11 N5)" and "frozenChanges: a missing field reads as undefined, a change unless the frozen value is undefined too". |
| Investigation candidates (U13, U10 F2) | Investigation's `candidates` (called by `plan` and `next`) reads the record with `readInvestigation(s)` once and filters the items against the last round's item id; before, the filter called `readInvestigation` (and so `readExt`) once per item. Same result for every state. Measured on the minified build (median of 201 calls of `candidates`, one matching item): 1,000 items 0.103 → 0.067 ms, 10,000 items 1.48 → 1.07 ms, 100,000 items 20.5 → 16.8 ms; the U10 harness's `plan` / `next` at 10,000 items stay within run-to-run noise (about 7-8 ms), dominated by the rest of planning. Test: `src/methodologies/investigation/index.test.ts` "candidates reads the investigation record once, not once per item (U10 F2)". |

**2.0 boundary.** 2.0 removes the deprecated `state.investigation` / `state.experimentation` mirrors and lets `MethodologyName` widen, after (1) a methodology outside the built-ins has run on the interface, (2) the mirrors have shipped through at least one minor with a migration note, and (3) a reason to break exists. Until then the line stays 1.x.

Out of 1.2: the risk-adaptive gate policy (#35) and the context-grounded entry policy (#36), planned for 1.3 in `common`; CLI loading of custom methodologies; the eval suite of #34.

## 27. 1.3.0 composable policies (#34, #35, #36)

Date: 2026-11-06. Branch `feat/1.3-p2-policies`. Input: the P2 reports `docs/research/risk-adaptive-autonomy.md` (#35), `context-grounded-planning.md` (#36) and `eval-driven-improvement.md` (#34); their file links predate the 1.2 move, the current paths are `src/core/gates.ts`, `src/core/policies.ts`, `src/core/items/evidence.ts`, `src/core/brief.ts`. A minor release: every change is additive, `state.json` written by any 1.x release loads unchanged, `test/api-surface.json` gains rows and loses none, runtime dependencies stay `ex-flow` and `exsorted`, no CLI command or flag changes, no new error code, no new methodology.

**Reproduced on `ea2bfc7`** (`main` and this branch) with a read-only probe (`pnpm exec tsx` over `src/`, kept outside the repository): (a) `checkGate` on a gate `{ requires: [{ capability: "review" }] }` answers `{ outcome: "pass" }` for an item carrying evidence `risk-assessment` `low` and for one carrying `critical`: the requirement is static whatever the recorded risk; (b) an item with evidence `policy:context-grounded` satisfies the custom entry policy before and after a `repo.changed { revision, paths }` event citing the file the evidence names (0 violations both times): nothing invalidates evidence on a repository change; (c) no runtime export of any entry point (root, the five methodologies, `registry`, `schema`, `adapters`, `cli`) compares finished runs.

| Issue | Topic | Decision |
|---|---|---|
| all | Architecture | Three pieces of one shape: **core** gains only generic, optional extension points (a `Methodology` hook per concern, one optional `Evidence` field, one optional `Brief` field, one event kind) that do nothing when unused; **common** holds the pure policy functions and their recorders (`src/common/risk/`, `src/common/context/`, `src/common/compare-runs.ts`); **interface** holds the two wrappers that turn any methodology into one carrying a policy (`src/interface/policies.ts`). A host opts in per run by wrapping its methodology: `withContextGrounding(withRiskGate(kanban(), riskOptions), contextOptions)`. Core never imports common (layer rule), so core calls the hooks and common implements them. Rejected: a data-driven `Gate.policy` / new `Policy` kind evaluated in core (puts risk and context logic into every `core+<methodology>` bundle and makes core know the risk table); a wrapper over `complete()` (cannot turn a pass into a pending without emitting `gate.passed` first). |
| all | Entry point (owner decision, see the owner questions) | The pieces ship as the new additive entry `ex-workflow/policies` (outer barrel `src/policies.ts`, like `src/registry.ts`): package `exports` and `typesVersions`, tsup entry `policies/index`, `scripts/measure-policies-entry.ts` (`export * from "../src/index.ts"; export * from "../src/policies.ts";`), a `scripts/check-dist.mjs` check (`WorkflowError` identity of a recorder's `invalid-input`, `withRiskGate(scrum(), …).name === "scrum"`), an API-surface row and a README entry-point row; budgets `dist/policies/index.mjs` and `core+policies` seeded at measured size. The root entry exports no new runtime name, because every `core+<methodology>` measure bundle is `export * from src/index.ts` and would carry all three pieces (measured precedent: spec 26, registry row). New core types (`GateEscalation`, `BriefContext`, `ContextAssumption`, `ContextSnapshotData`) are type-only and reach the root and `ex-workflow/types` through `export * from core/types.ts` at zero bytes; the policy-only types (`RiskLevel`, `RiskTable`, `RiskAssessmentData`, `RiskGateOptions`, `ContextGroundingOptions`, `RunRecord`, `RunMetrics`, `CompareRunsOptions`, `VariantResult`, `RunComparison`) live next to their functions and are exported from `ex-workflow/policies`. |
| all | Evidence data (core type, schema) | `Evidence` gains `data?: Record<string, unknown>`: structured content a policy reads (a risk level, a snapshot's assumptions). `addEvidence` already spreads its input, so it stores `data` with no code change; the `item.evidence` event payload stays `{ id, kind, ref }`; `Handoff.produced` and `handoffSchema` do not change (policy evidence is recorded by the recorders below, not by a worker's handoff). The generated `workflowStateSchema` gains the optional open `data` property on `Evidence`; a state without it (every earlier release) validates unchanged. The engine never reads `data` except through the policy that owns the evidence kind, and each policy validates the shape it reads (malformed counts as absent, which is the strict outcome). Downgrade: 1.2.x cannot load a state carrying `data` (its schema closes `Evidence`); a README known limitation, as for `ext` in 1.2. |
| all | Recorders | Every write a policy needs goes through `applyAction` (so rules see it, CONTRIBUTING 3) and returns an `ApplyResult`: `recordRiskAssessment(state, methodology, input)` (action `risk.assess`), `recordContextSnapshot(state, methodology, input)` (action `context.snapshot`), `recordRepoChange(state, methodology, input)` (action `repo.change`). Input is `{ item?, …fields, by, now? }`; fields are checked and copied field by field (the spec 25 closed-object posture: an unknown key fails `invalid-input` naming it); malformed input fails `invalid-input` with a fix; nothing new in `ErrorCode`. |
| all | Determinism | No policy reads the clock or draws a random number. Freshness and staleness follow event order (`seq`), never timestamps, as `freshEvidence` does (principle 5); `now` only stamps the recorded entries through `nowOf`, as every primitive does. Same state in, same answer out; a property test per piece runs the same seeded inputs twice and compares deep-equal. |
| all | CLI | None. The CLI runs the plain built-in factory from the registry and cannot load a wrapper, so the policies are SDK-only in 1.3 (as custom methodologies in 1.2). A state the SDK wrote with them still loads in every `exwf` command: `exwf decide` honours a recorded escalation (#35 decide row), and a stage carrying the `context-grounded` custom policy falls back to the 1.2 evidence check (`policy:context-grounded`), so `exwf next` skips an item without that evidence; that fallback does not fail closed, because a worker can attach the evidence through `handoff.produced` (F1 row G1-5, G2-3, G4-6). `exwf complete` checks the static gate only (the 1.2 contract); README Known limitations says so. A minimal `exwf repo-changed` is not added (owner question). |
| #35 | Risk assessment evidence | Kind `risk-assessment`; `ref` is the host's assessment artifact; `by` is the assessor; `data: RiskAssessmentData = { level: RiskLevel; factors: string[]; subject?: string }` with `RiskLevel = "low" \| "medium" \| "high" \| "critical"`, `factors` free strings (e.g. `ci-cd`, `prod-infra`, `secrets`, `blast-radius`, `irreversible`), `subject` the item SHA/ref assessed. Recorded with `recordRiskAssessment(state, methodology, { item, level, factors, ref, subject?, by, now? })`, which refuses (`invalid-input`) an unknown level, a non-string factor, an empty `ref`, an assessor that is not `human` and lacks capability `verify` (`canDo`), and an assessor that did the work (`independenceConflicts(by, [authorOf(state, item), item.role])` from `src/common/independence.ts`). No new capability: the report's `risk-assessor` is any role with `verify`, so `Capability` and `roleSchema` do not change. |
| #35 | Which assessment counts | `assessedRisk(state, item)` (internal to `src/common/risk/escalation.ts`) reads the item's **fresh** evidence (`freshEvidence`: rework invalidates, principle 5) of kind `risk-assessment` and keeps only valid ones: `data` parses as `RiskAssessmentData`, `by` is `human` or holds `verify`, and `by` is independent of the author and the assigned role (re-checked at gate time, because the author is known only then). The resolved level is the **strictest** valid fresh assessment, so a later, lower assessment never relaxes an earlier one (only rework does). No valid fresh assessment resolves to `critical` with reason `missing`, `invalid` or `not-independent`. |
| #35 | Level table | `RiskTable = Record<RiskLevel, { requires: GateRequirement[]; evidence?: string[] }>`: what each level **adds** to the static gate. `DEFAULT_RISK_TABLE` (deep-frozen, `/* @__PURE__ */`): `low` and `medium` add nothing, `high` and `critical` add `"human"`. `RiskGateOptions = { gates: string[]; table?: RiskTable }`: the gate ids the policy applies to (opt-in per gate; other gates stay static). `withRiskGate` validates the options once (`invalid-input`: an empty or invalid gate id via `assertId`, a table missing a level, a requirement that is neither `"human"` nor `{ capability: <non-empty string> }`, a non-string evidence kind). "Critical needs a second human" is out of scope: `GateRequirement` cannot express two distinct humans. |
| #35 | Core hook | `Methodology.escalateGate?(state, item, gate): GateEscalation \| undefined`, with `GateEscalation = { requires: GateRequirement[]; evidence: string[]; reason: Record<string, string \| null> }` in `src/core/types.ts`. Core never applies an escalation as given: `widenGate(gate, escalation)` in the new `src/core/gate-escalation.ts` (not exported from any entry; a new file keeps `gates.ts` at five runtime exports) returns the static gate with the escalation's requirements and evidence kinds **appended when not already present** (a capability requirement compares by capability). It never removes or replaces anything, so escalation-only holds by construction for any hook. `riskEscalation(state, item, gate, options)` in `src/common/risk/escalation.ts` is the risk implementation: `undefined` for a gate not in `options.gates`, else the table row of the resolved level with `reason: { level, why, assessment: <ref> \| null, by: <assessor> \| null }` (`why` is `assessed`, `missing`, `invalid` or `not-independent`). |
| #35 | Where the gate is resolved | `complete()` (where a gated completion is first checked): on a gated `done` / `needs-review`, when `methodology.escalateGate` exists, it computes the escalation, checks the widened gate with the unchanged `checkGate`, and appends **`gate.resolved`** `{ item, gate, requires, evidence, reason }` (the widened lists) before `gate.passed` or `pending.raised`; a failing check throws `gate-unmet` as today and records nothing. The event is appended whenever the hook exists, even when it adds nothing, so every pass under a resolver is explainable (the report's criterion). `checkGate`'s signature and behaviour do not change; a host calling it directly sees the static gate (README says so). |
| #35 | `decide` | `decide()` judges a pending gate against `widenGate(gate, last recorded resolution)`: the last `gate.resolved` event for that item and gate id (read from `state.events`, so it needs no methodology and works from `exwf decide`). When the widened gate requires `human`, a non-human decider is refused `gate-unmet` exactly as for a static human gate. Before this, a capability-only static gate let a qualifying role approve a pending that the escalation raised for a human. A resolution older than the pending can only add requirements, never remove one. |
| #35 | Monotonicity, tested | Invariant: for every state, gate and hook output, `widenGate(g, x).requires ⊇ g.requires` and `.evidence ⊇ g.evidence`; `checkGate` on the widened gate never answers `pass` where the static gate does not, and never weakens a static `human` or `fail` outcome to `pass`; adding a fresh valid assessment never removes a requirement. Tests: `src/core/gate-escalation.test.ts` (property test over 500 seeded random gates and escalations, a seeded LCG in the test, no `Math.random`), `src/common/risk/escalation.test.ts` (property test over seeded random assessment sets: the resolved level is monotone in the evidence; missing, stale-by-rework, malformed and author-written assessments resolve to `critical`), `src/core/complete.test.ts` (the report's walkthrough: `low` passes on `review` with `gate.resolved` naming the level; `high` raises a pending although the static gate does not; rework makes the assessment stale and the gate resolves `critical`), `src/core/gates.test.ts` (`decide` refuses a non-human decider on an escalated pending; a CLI-style call without the methodology still refuses). `docs/principles.md` gains rule 17 "Gate escalation only tightens", naming `src/core/gate-escalation.ts` and these tests. |
| #35 | Out of scope | A second human for `critical`; a dedicated `risk-assessor` capability; risk on Waterfall phase gates (`gateReview` does not go through `complete()`); blocking after two `critical` rejections (the existing `onFail` applies); risk scoring (the host or an assessor role scores; the engine records). |
| #36 | Context snapshot evidence | Kind `context-snapshot`; `ref` is the host's snapshot artifact; `data: ContextSnapshotData = { revision: string; assumptions: ContextAssumption[] }` with `ContextAssumption = { claim: string; required?: boolean; source?: { path: string; lines?: [number, number]; hash: string } }`. An assumption with no `source` is **unverified**. Recorded with `recordContextSnapshot(state, methodology, { item, revision, assumptions, ref, by, now? })`: refuses `invalid-input` for an empty revision or claim, a source with an empty path or hash, `lines` that are not two integers `1 ≤ from ≤ to`, an unknown key. The engine compares paths and hashes only; it never reads a file (principle 13). |
| #36 | `repo.change` action, `repo.changed` event | `recordRepoChange(state, methodology, { revision, paths, by, now? })` runs action `repo.change` through `applyAction` and appends **`repo.changed`** `{ revision, paths }` (`revision` a non-empty string, `paths` a non-empty array of non-empty repository-relative path strings, deduplicated in input order; `invalid-input` otherwise). Its `ApplyResult.warnings` carries one `context-stale` warning per item in `in_progress`, `review` or `awaiting_human` whose snapshot this change made stale (message names the item and the cited changed paths; fix: record a fresh snapshot with `recordContextSnapshot`). No item status changes. |
| #36 | Stale rule | `contextOf(state, item): BriefContext \| undefined` in `src/common/context/snapshot.ts`: the latest fresh (post-rework) valid `context-snapshot` of the item, located in the event log as the item's k-th `item.evidence` event for its k-th evidence entry (the order `freshEvidence` relies on). It is **stale** when a `repo.changed` event after that event lists a path equal to a cited `source.path` (exact string match; the host sends repository-relative POSIX paths). `BriefContext = ContextSnapshotData & { snapshot: string; by: string; stale: string[]; unverified: string[] }` (`stale`: the cited changed paths, empty when fresh; `unverified`: claims without a source). A revision mismatch alone does not stale a snapshot; the cited paths decide. |
| #36 | Entry policy | The stage data uses the existing `{ kind: "custom", id: "context-grounded", description }`, so `Policy`, `Stage` and the schema do not change. Core gains `Methodology.customPolicy?(state, item, policy): Violation[] \| undefined`: `evaluatePolicies` and `assertPolicies` take an optional trailing `methodology` and, for a `custom` policy, use the hook's answer when it returns an array and the 1.2 `policy:<id>` evidence check otherwise. The overloads keep the 1.1 signature as the last one (the U7/U13 rule); the optional parameter is on the wide first overload only. `plan()` and `complete()` pass their methodology; ceremony-internal calls (Scrum, Kanban, Experimentation) keep the 3-argument call and so the fail-closed fallback. `contextGroundedViolations(state, item)` in `src/common/context/policy.ts` answers for id `context-grounded`: violation `policy:custom:context-grounded` (the 1.2 rule id of a custom policy) when there is no valid fresh snapshot, when it is stale (names the paths), when an assumption marked `required` is unverified (names the claims), or when the snapshot was written by the item's assigned role or author while it has `required` assumptions (`independenceConflicts`). A `todo` item failing it is reported by `plan()` as skipped with reason `entry-policy` (existing). |
| #36 | Wrapper | `withContextGrounding(methodology, { entry: string[]; exit?: string[] })` in `src/interface/policies.ts` sets `customPolicy` (id `context-grounded`, delegating any other id to the wrapped methodology's hook, else `undefined`) and `briefContext`, and wraps `defaultStages` to append the custom policy to the entry policies of the `entry` stage ids and the exit policies of the `exit` ids (an unknown stage id fails `invalid-input` when `defaultStages` runs). A state created before wrapping keeps its stages: the host adds the policy to its stage data itself (no migration). `withRiskGate(methodology, options)` sets `escalateGate`, composing with an existing hook by widening with both. Wrappers keep every other member, including `name`, so `registerMethodology` accepts a wrapped factory. |
| #36 | Brief | `Brief.context?: BriefContext`. `synthesizeBrief` sets it from `methodology.briefContext?.(state, item)` when that returns a value, so a worker sees what was verified, where, and what went stale. No brief schema exists, so no schema change; `saveBrief` writes it as part of the brief. |
| #36 | Out of scope | Blocking after three snapshots cite a missing source (the engine cannot know a source is missing; the host raises the blocker); directory or glob matching in `repo.changed`; hashing or reading files; a scout role preset (any role may record; independence is the check). |
| #34 | `compareRuns` | Pure SDK helper `compareRuns(runs: readonly RunRecord[], options: CompareRunsOptions): RunComparison` in `src/common/compare-runs.ts`, exported from `ex-workflow/policies`; no core change, no state field, no event. `RunRecord = { variant: string; scenario: string; state: WorkflowState<string>; passed: boolean }`: `passed` is the host scorer's verdict for that scenario run (the quality score stays host-side). A variant may run a scenario more than once (noise runs). `CompareRunsOptions = { baseline: string; mustPass?: string[]; passTolerance?: number; costTolerance?: number }` (tolerances are fractions in `[0, 1]`, default `0`). Invalid input fails `invalid-input`: no runs, an id failing `assertId`, a baseline or must-pass scenario that no run names, a tolerance outside `[0, 1]`, a non-boolean `passed`, a `state` without `events` and `accounting` arrays. |
| #34 | Metric vector | `RunMetrics = { tokens; durationMs; turns; humanInterventions; reworks; escalations; itemsDone }`, each a number derived from one state: `tokens` = Σ accounting `tokensIn + tokensOut` (after corrections), `durationMs` = Σ accounting `durationMs`, `turns` = accounting lines, `humanInterventions` = count of `pending.raised` plus `blocker.cleared` events (a pending asks a human or approver to act; only a human clears a blocker, principle 11), `reworks` = `item.rework` events, `escalations` = `item.escalated` events, `itemsDone` = items with status `done`. `VariantResult = { variant; runs; passed; passRate; mean: RunMetrics; regressions: string[]; missing: string[]; eligible: boolean }`: `regressions` = must-pass scenarios with at least one failing run, `missing` = baseline scenarios the variant never ran, `eligible` = both empty. |
| #34 | Ranking, ties, winner | `RunComparison = { baseline; variants: VariantResult[]; winner: string \| null; reason: string }`. `variants` is ranked: eligible first, then `passRate` descending, `mean.tokens`, `mean.durationMs`, `mean.humanInterventions` ascending, then variant id in code-unit order (a full tie is ordered by id, as Experimentation's `compare`). The winner is the first ranked eligible non-baseline variant that is not worse (`passRate ≥ base.passRate − passTolerance`) and better (`passRate > base.passRate + passTolerance`, or `mean.tokens < base.mean.tokens × (1 − costTolerance)`); otherwise `null`, and `reason` says why (no eligible variant, must-pass regression, within noise). The report's example (V1 fails a must-pass scenario) yields `winner: null`. |
| #34 | Scope | The scenario suite, its manifest and hash, the variant manifest, running each variant, and scoring stay host-side; Experimentation is the lifecycle when a host wants freeze → validate → compare (the variant manifest's 40-hex hash takes the candidate SHA's place). No new methodology, no CLI command. |
| all | Owner decisions (2026-11-06) | The owner answered the five P0 questions: (1) entry point: one additive entry `ex-workflow/policies` (option A), created in I1 as the Entry point row plans; (2) size: raising `size-budget.json` to measured size for the core hooks is approved provided each existing bundle (`core+<methodology>`, `core+registry`, `schema`) grows by at most about 1 kB in total across I1 and I2; only the bundles that grew are raised, to measured, in a separate `chore(size)` commit whose note cites this section and this approval; the `policies` budgets are seeded at measured size; an existing bundle growing more than about 600 B in I1 alone stops the unit before any raise; (3) CLI: no change in 1.3 (SDK only, `USAGE` unchanged); (4) no downgrade: 1.2.x cannot load a 1.3 state carrying `Evidence.data`, documented under README Known limitations; (5) no new error code and no new capability: the recorders and resolvers reuse `invalid-input` and `gate-unmet`, and a role with `verify` assesses risk. |
| #35 | I1 core decisions (implementation) | (a) `widenGate` skips an entry with no identity (a requirement that is neither `"human"` nor an object with a truthy `capability`; an evidence kind that is not a non-empty string) and treats a non-array list as one entry, so a malformed hook or a hand-edited `gate.resolved` payload can neither throw in `checkGate` nor be applied as given; it returns a new gate object even when nothing is added. (b) `gate.resolved` is appended by the completing role, after the widened gate passed `checkGate` (a `gate-unmet` throws first and records nothing); `reason` is the hook's `reason`, `{}` when the hook returns `undefined`. (c) `src/core/complete.test.ts` tests the hook mechanics with a stub hook (core tests do not import `src/common`); the report's walkthrough with real assessments (low passes on review, high raises a human pending, rework makes the assessment stale) is the Kanban end-to-end test `test/risk-gate.e2e.test.ts`. (d) Measured cost of the core hooks (`widenGate`, `resolvedGate`, the `complete` resolution and `gate.resolved`, the `decide` lookup): +594 B on each `core+<methodology>` bundle and `core+registry`; `schema` +45 B (`Evidence.data`). |
| #35 | I1 policy decisions (implementation) | (a) `src/common/risk/escalation.ts` also exports, inside the repository only (not from `ex-workflow/policies`), `RISK_LEVELS`, `isRiskData` and `assessorIssue(state, item, by)` (`invalid` when `canDo(by, "verify")` is false, `not-independent` on an `independenceConflicts` hit, else `undefined`), shared by the recorder and the resolver so both apply the same rule. (b) With no valid fresh assessment, `reason.why` is the issue of the latest rejected fresh assessment (`invalid` or `not-independent`), `missing` when there is none, and `assessment`/`by` name that rejected entry; with valid ones, they name the latest entry at the strictest level. (c) Monotonicity in the evidence holds once a valid fresh assessment exists: a further assessment never lowers the level and an invalid one never changes it. The first valid assessment does lower `critical` (missing) to its level; that is the policy's purpose, and the static gate still applies in full. (d) `recordRiskAssessment` checks unknown keys first, then `item` (an id that is not a string fails `invalid-input`, an unknown id `unknown-item` through `getItem`), then the fields; the `risk.assess` action payload is `{ item, ref, level, factors, subject? }`. (e) `withRiskGate` options are closed objects (`gates`, `table`; each row `requires`, `evidence`), a capability requirement is exactly `{ capability }`, an empty `gates` array is accepted (the policy applies to no gate), and the options are copied and deep-frozen at wrap time. Composition with an existing hook concatenates the inner hook's lists first and merges `reason` with the risk keys winning; core removes duplicates. (f) Chunk splitting: the modules the root entry and `ex-workflow/policies` now share move to new split chunks, so the stubs `dist/index.mjs` (+34 B) and `dist/{investigation,experimentation,registry}/index.mjs` (+30 B each) import one more chunk; measured, raised with the core hooks under the owner approval. |
| #36 | I2 core decisions (implementation) | (a) The trailing parameter of `evaluatePolicies` and `assertPolicies` is typed `Pick<Methodology<unknown, N>, "customPolicy">`, so a full methodology or any object carrying only the hook fits; the wide first overload is generic in `N` and the 1.1 signature stays last (`test/types-compat.test.ts` pins `Parameters<typeof evaluatePolicies>` and `assertPolicies` to the 1.1 shape). (b) The hook's answer counts only when `Array.isArray` holds; anything else (including `undefined`) falls back to the 1.2 `policy:<id>` evidence check, so a malformed hook fails closed. Its violations are reported as given. (c) Only `custom` policies reach the hook; the built-in kinds are evaluated by core as before. (d) `synthesizeBrief` sets `context` only on a truthy hook answer; with no hook or `undefined` the brief has no `context` key (the 1.2 brief shape). (e) Core tests use stub hooks (`policies.test.ts`, `planner.test.ts`, `complete.test.ts`, `brief.test.ts`), as I1 did; the stale-snapshot skip with the real policy is covered by `src/common/context/policy.test.ts` and `test/context-grounded.e2e.test.ts`. (f) Measured cost of the core hooks (`customPolicy` in `evaluatePolicies`, the methodology passed by `plan()` and `complete()`, `briefContext` in `synthesizeBrief`): +118 B on each `core+<methodology>` bundle and `core+registry`; `schema` unchanged (the new types are not part of `WorkflowState`). |
| #36 | I2 policy decisions (implementation) | (a) **Paths**: both recorders accept only a repository-relative POSIX path as Git lists it (`repoPathIssue` in `src/common/context/snapshot.ts`): no leading `/`, `./` or drive letter (`C:`), no `\`, no empty, `.` or `..` segment (so no `a//b` or trailing `/`); anything else fails `invalid-input` naming the path. Matching stays the exact string comparison of the Stale rule row, case included (Git is case-sensitive; a host on a case-insensitive file system sends the path Git reports). One accepted spelling per file is what makes the exact match sound; normalising (rewriting `./a` or `a\b`) was rejected because the engine would then store a path the host never sent. (b) **Validation**: one closed-object validator serves the recorder and the reader, so a hand-written `context-snapshot` with an unknown key, a non-canonical path or a bad `lines` pair counts as absent (the strict outcome); a malformed newer snapshot is skipped and the latest valid fresh one counts. `recordContextSnapshot` checks unknown keys, then `item` (`unknown-item` through `getItem`), then the data, `ref`, `by`, `now`; `by` needs no capability (Out of scope: no scout preset) and the stored data is a copy. Action payloads: `context.snapshot` `{ item, ref, revision, assumptions }`, `repo.change` `{ revision, paths }`. (c) **Event alignment**: evidence entries are matched to the item's `item.evidence` events from the end, as `freshEvidence` does (identical to the k-th/k-th rule when the counts agree); an entry with no event of its own (a hand-built state) counts as older than every event, so every later `repo.changed` can stale it. (d) `stale` lists each cited changed path once, in event order. (e) **Warnings**: `recordRepoChange` warns only for paths this change made stale (a path already stale before it does not warn again; a newly changed cited path does) and only for `in_progress`, `review` and `awaiting_human`; a `todo` item gets none because its entry policy re-checks it at dispatch. (f) **Independence**: the workers are `authorOf(state, item)` and `item.role` at evaluation time. A `todo` item that was never dispatched and has no assigned role has no worker yet, so the planner's later role choice is not known at the entry check; a host that needs the check at entry sets `role` on the item, and an `exit` policy re-checks after dispatch. (g) **Wrapper**: options are a closed object (`entry` required, `exit` optional, ids through `assertId`) copied at wrap time; the policy is appended once (a stage that already has `context-grounded` keeps one) and the wrapped methodology's stages are not mutated; its `description` is "grounded in a fresh, verified context snapshot", which the 1.2 fallback message shows (`exwf next`); `briefContext` falls back to an inner hook when the item has no snapshot; `withContextGrounding` and `withRiskGate` compose in either order. (h) **Kanban**: an operations review that changes the commitment column's policies rewrites the next column's entry policies (`src/methodologies/kanban/ceremonies.ts`) and so drops `context-grounded`; the host adds it back to the stage data (README Known limitations). (i) No stop condition: blocking after repeated missing sources stays out of scope (Out of scope row). (j) Measured: `dist/policies/index.mjs` 4747 → 11655 B and `core+policies` 41223 → 48246 B (the three context modules and the wrapper, about 6.9 kB minified, mostly validation messages; new-entry budgets seeded at measured size per the owner decisions); every other bundle grows only by the core hooks of the I2 core row (+118 B). |
| #34 | Owner decisions (2026-11-06) | `compareRuns` ships from `ex-workflow/policies` and not from the root entry; no CLI change; no new error code (every refusal is `invalid-input`). Size: the existing bundles (`core+<methodology>`, `core+registry`, `schema`, the entry stubs) must not grow in I3 (there is no core change, so they cannot); the `policies` budgets (`dist/policies/index.mjs`, `core+policies`) may be raised to measured in a separate `chore(size)` commit whose note cites this section and this approval. |
| #34 | I3 decisions (implementation) | (a) **Hostile input**: the function reads `runs` and every nested value through `Array.isArray`, `typeof` and `Object.hasOwn`/`Map`, so a non-array `runs`, a non-object run, option or state, `null`, a prototype-named id (`__proto__`, `toString`, `constructor`) and a non-finite or negative token or duration figure fail `invalid-input` with a message naming the value and a fix, never a `TypeError`; ids go through `assertId`, which already refuses the prototype member names. Option keys outside `baseline`, `mustPass`, `passTolerance`, `costTolerance` fail like in the I1 and I2 closed options. (b) **Validated state**: besides the `events` and `accounting` arrays, `state.items` must be an object and each event an object with a string `type`, each accounting line an object with finite non-negative `tokensIn`, `tokensOut` and `durationMs`. (c) **Aggregation**: `passRate` = passing runs over all runs of the variant (`0` is impossible, a variant listed has at least one run); `mean` is the arithmetic mean over the variant's runs of each per-run metric, summed in ascending order of value so the input order of `runs` never changes a float result; `passed` = number of passing runs. (d) **Must-pass scope**: `missing` also lists a `mustPass` scenario the variant never ran (not only the baseline's scenarios), so an unrun must-pass scenario cannot be skipped to stay eligible; a must-pass scenario that no run names fails `invalid-input`. (e) **Mixed methodologies** are compared as they are: a variant may differ in methodology, and the metrics derive from events, accounting and items, which every methodology writes; `state.methodology` is not read. One variant (the baseline alone) is valid and yields `winner: null`. (f) **Reasons**: `reason` is `"<id> beats baseline <base>: ..."` for a winner; otherwise `no variant to compare with baseline <base>`, `must-pass regression: <variant> (<scenarios>)` (or the missing ones) when no non-baseline variant is eligible, or `within noise: no eligible variant beats baseline <base> beyond the tolerances` when an eligible one exists. (g) **Output**: fresh objects, the input is neither mutated nor frozen. |
| all | Implementation split | **I1 (#35)**, then **I2 (#36)**, then **I3 (#34)**, each test first, one concern per commit, a separate `chore(size)` commit after the owner approves the raise, CHANGELOG last. I1 creates the `ex-workflow/policies` entry; I2 and I3 add to it. Files, tests and documentation per unit are listed below this table. |
| all | F1 gate fix wave: G4-2 (1.2.0 compat fixtures) | `scripts/gen-compat-fixtures.mjs` lists `1.2.0` (all five methodologies) and `test/fixtures/compat/1.2.0/` holds the states the published 1.2.0 CLI wrote (CONTRIBUTING 4 and 8.9: 1.2.0 added `ext`); they load unchanged. Only the new version's fixtures are committed: the generator re-runs every version and the earlier fixtures' run-time values (timestamps) differ on each run, so they are left as committed. |
| all | F1: G4-3 (barrel location) | The `ex-workflow/policies` barrel moves from `src/policies.ts` to `src/policies/index.ts`, so `scripts/check-layers.mjs` treats it as an `index.*` re-export file (no "more than 5 runtime exports" warning) without an exemption. Only the `tsup.config.ts` source path and internal imports (`scripts/measure-policies-entry.ts`, three tests) change; the package `exports`, `dist/policies/index.*` and every bundle size are unchanged (measured identical). The Entry point row's `src/policies.ts` now reads `src/policies/index.ts`. |
| #35 | F1: G1-7, G2-4 (requirement identity in `widenGate`) | Supersedes I1 core decision (a) on this point: a requirement has an identity only when it is `"human"` or an object whose `capability` is a **non-empty string**. A truthy non-string capability (`1`, an object) used to share the key of `"human"` (so `[{ capability: 1 }, "human"]` dropped `"human"`) or reached `checkGate`'s message template and threw `TypeError` (a crafted `gate.resolved` with `{ capability: { toString: 1 } }` crashed `exwf decide`); it is now skipped like any malformed entry, so `"human"` is kept and `decide` answers (a `WorkflowError` or the decision), never a `TypeError`. Tests: `gate-escalation.test.ts`, `gates.test.ts` (decide on the crafted state). |
| #35 | F1: G3-1, G2-5 (`decide` reads the resolution recorded with its pending) | Supersedes the `decide` row's "last recorded resolution": `decide()` scans `state.events` once, backwards from the end, for the item's last `item.completed` (the `needs-review` verdict, as in 1.2) and the `pending.raised` event of the pending being decided, and stops when it has both (in a log `complete()` wrote, `pending.raised` sits just before that `item.completed`, so the scan ends where the 1.2 scan for `item.completed` ended). The gate is widened by the `gate.resolved` event `complete()` appended with that pending: the one immediately before its `pending.raised`, with only the item's own `item.transition` events in between (`resolvedGate(state, id, gate, at)` in `src/core/gate-escalation.ts`). A resolution anywhere else, in particular one appended after the pending (a crafted state that tried to relax the escalation), does not apply; with no `pending.raised` event the static gate applies. The 1.3 full scan of the log on every `decide` is gone: measured with the G3 harness (Kanban, plain methodology, human approve of the middle item), median 0.172 ms at 1k items / 10k events and 1.82 ms at 10k / 100k, against 0.185 / 2.07 ms before the fix and 0.182 / 2.05 ms for published 1.2.0 on the same machine. Tests: `gates.test.ts`, `gate-escalation.test.ts`. |
| #35, #36 | F1: G1-1, G2-12 (who counts as a worker) | Supersedes I1 policy decision (a) and I2 policy decision (f) on the worker set: the independence checks of both policies compare against `workersOf(state, item)` in the new `src/common/workers.ts` (internal, not exported from any entry): the `by` of every dispatch of the item (a transition into `in_progress`) since its last `item.rework` event, or since creation, then its assigned `role` and its author by the 1.3 rule (`authorOf`, kept so the set never shrinks against what 1.3 enforced), each once. Transitions are matched from the end to the events that appended them (amended by F2, G5-1 row: every such event, not only `item.transition`). Before, the set was only `authorOf` and `role`, and `authorOf` names the last dispatch from an earlier stage: in `dev → test → review` (gate `code-review`) the developer was no longer a worker at review and could record a `low` assessment that the gate accepted, so the reviewer's approval alone completed. `assessorIssue` (recorder and resolver) and `contextGroundedViolations` share the helper; `riskEscalation` computes it once per call (G3-5). Tests: `src/common/workers.test.ts`, the three-stage cases in `risk/escalation.test.ts`, `risk/assessment.test.ts` and `context/policy.test.ts`. |
| all | F1: pre-existing limitation (core conflict of interest) | Accepted, unchanged: core `checkGate`'s `conflict-of-interest` rule still compares the approver with `authorOf` only (the last dispatch from an earlier stage), the 1.2 contract; in `dev → test → review` the developer may approve `code-review` if it holds the capability and `canApprove`. Changing it is a behaviour change of a documented 1.x contract, so it is left to a major release or an owner decision; the 1.3 policies use `workersOf` (row above). Present at `ea2bfc7`. |
| #36 | F1: G1-2, G2-1, G2-2 (which snapshot grounds an item) | Supersedes the Entry policy row's independence clause and I2 policy decision (b) on `by`: a `context-snapshot` **qualifies** only when its data is valid, it has at least one assumption with a `source`, and its `by` is `human` or a registered role (`Object.hasOwn(state.roles, by)`) that is not one of the item's workers (`workersOf`, G1-1 row). Enforced twice: `recordContextSnapshot` refuses `invalid-input` for a snapshot with no sourced assumption, for a `by` that is neither `human` nor a registered role (`nobody`, `__proto__`) and for a worker; and `contextOf` (so `contextGroundedViolations`, `brief.context` and the `recordRepoChange` warnings) reads only qualifying snapshots, so the latest **qualifying** one counts and a later snapshot a worker wrote into the state by hand cannot supersede a stale independent one. The independence check no longer depends on `required` claims (an empty or unsourced-only snapshot, or one by the worker with `required` dropped, grounded an item before); the separate "recorded by the worker" violation is gone, the no-snapshot violation now reads "no qualifying context snapshot" and names the conditions. Read time uses the workers at evaluation time: a snapshot by a role the planner later dispatches stops counting then (README Known limitations, "Independence at entry needs a known worker", which stays for a never-dispatched item without `role`). README wording matches what is enforced. Tests: `context/snapshot.test.ts`, `context/policy.test.ts`, `test/context-grounded.e2e.test.ts`. |
| #36 | F1: G3-2, G3-3, G3-4, G3-5, G2-6 (linear context reads) | `contextOf` and `workersOf` read the log through an index built in one pass per `state.events` array (`src/common/event-index.ts`, internal): per item the positions of its `item.evidence` events and of the events that appended a transition (F2, G5-1 row) and its last `item.rework`, and per path the `repo.changed` listings. It is cached in a `WeakMap` keyed by the events array (states are immutable, so one array is one log; an array changed in place, a different length or last event, is indexed again), so it changes no answer, only the cost. Staleness takes, per distinct cited path, the first listing after the snapshot's event by binary search and orders the paths by (event, position in its list), which is the 1.3 event order. `recordRepoChange` reads each in-flight item's context once, on the state before the change (the new event is the last one: the paths it made stale are the cited changed ones not stale before, in its order), instead of twice with a full scan each; `riskEscalation` computes the workers once (G1-1 row). Measured with the G3 harness, every call on a fresh events array (no index cached by an earlier call), median before → after: `recordRepoChange` with 100 / 1k / 10k in-flight items 1.09 / 85.4 / 9647 ms → 0.30 / 2.1 / 24.2 ms; one snapshot citing 10k paths, one change listing them 129 → 5.5 ms; a brief over 10k assumptions and 1k changes 8.4 → 2.1 ms; `plan` / `next` at 1k items under grounding 139 / 217 → 102 / 136 ms (plain 92 / 121 ms, unchanged). Accepted: one item with 10k earlier changes of 10 paths each pays the index build, 2.2 → 4.4 ms (1k: 0.21 → 0.38 ms), linear where the 1.3 code was quadratic in items. Tests: `src/common/event-index.test.ts`, and `context/repo-change.test.ts` counts the reads of a 601-event log through a `Proxy` (421 102 before, a few times the log length after; no timing in tests). |
| #34 | F1: G1-3 (scenario-weighted pass rate) | Supersedes I3 decision (c) on `passRate`: it is the mean over the scenarios a variant ran of each scenario's passing share (passing runs of that scenario over its runs), summed in ascending order like `mean`, so every scenario weighs the same whatever its number of runs. Run-weighted, V1 (`easy` passed five times, `hard` failed once) scored 0.83 against V0's 0.5 (`easy` passed, `hard` passed once in three) and won although it never passed `hard`; scenario-weighted they score 0.5 and 0.67 and there is no winner. `runs` and `passed` still count runs; the ranking and the winner rule are unchanged and use this rate. README "Comparing runs" says so. Test: `compare-runs.test.ts`. |
| #34 | F1: G2-7, G4-8 and the inherited-option note (compareRuns input) | (a) G2-7: a run's token and duration totals and each variant's mean of every metric must be finite, else `invalid-input` naming the run or variant (finite figures such as `tokensIn` and `tokensOut` of `1.7e308` each summed to `Infinity`, and a finite variant then "won" on mean tokens `0` vs `Infinity`). (b) G4-8 and the G2 note: I3 decision (a) said the inputs are read through `Object.hasOwn`, but the code read fixed keys with bracket access, so a `{ __proto__: { mustPass: [...] } }` options literal or a run record inheriting `passed` was read. The code now matches the decision: options, run records, states (`events`, `accounting`, `items`), accounting lines, events and items are read as own properties only, and an inherited value counts as absent (an inherited `baseline` fails `invalid-input` like a missing one). README "Comparing runs" lists both. Test: `compare-runs.test.ts`. |
| #35 | F1: G1-4, G2-10, G1-6 (risk table shape, one validator) | Amends the Level table row: a table is refused (`invalid-input`) unless each level's `requires` and `evidence` include every requirement and evidence kind of the level below it (`low` ⊆ `medium` ⊆ `high` ⊆ `critical`, by identity: `"human"`, the capability, the kind). A non-monotone table (`low: ["human"]`, `critical: []`) made a missing, invalid or author-written assessment (`critical`) ask for less than a valid `low` one, so a non-independent assessor gained by being rejected. The validator moves from `src/interface/policies.ts` to `src/common/risk/options.ts` (`riskOptions(options, who)`, with `RISK_LEVELS`; internal) and serves both `withRiskGate` (once, at wrap time, message prefix `withRiskGate options:`) and the exported `riskEscalation` (prefix `riskEscalation options:`), which threw a raw `TypeError` on `{}` or a table missing a level; it skips the check for the frozen options the validator itself returned (a `WeakSet`), so the wrapped hook does not re-validate per call. README shows a monotone custom table. Tests: `interface/policies.test.ts`, `risk/escalation.test.ts`. |
| #36 | F1: G2-8, G4-4, G4-5, G4-7 (path spelling) | Amends I2 policy decision (a): `repoPathIssue` (both recorders, and the reader through the shared validator) also refuses a path longer than 4096 characters, one with a C0 or C1 control character (NUL, tab, newline included) or a bidirectional formatting character (U+061C, U+200E, U+200F, U+202A–U+202E, U+2066–U+2069), leading or trailing whitespace (whitespace-only included), and one that is not Unicode NFC (`path !== path.normalize("NFC")`): an NFD `src/café.ts` cited by a snapshot never matched the NFC spelling in `repo.changed`, so staleness failed open. The message names the reason and shows at most 80 characters of the path. G4-5: `git diff --name-only` quotes and escapes non-ASCII names by default (`"caf\303\251.ts"`, refused), so the fix hint and README now say `git diff --name-only -z` (or `-c core.quotePath=false`). G4-7 accepted as is: the drive-letter rule (`^[A-Za-z]:`) also refuses the legal POSIX name `a:b/c.txt`; the I2 row chose one portable spelling per file, and a host with such a path cannot ground claims on it (stated here; rare enough not to warrant a README entry). Tests: `context/snapshot.test.ts`, `context/repo-change.test.ts`. |
| #36 | F1: G2-9 (`contextOf` answers a copy) | `contextOf`, and so `brief.context` through `withContextGrounding`, returns fresh arrays and objects: `assumptions` are copied field by field (each `source` and its `lines` included), `stale` and `unverified` are built per call. Before, `assumptions` was the evidence `data.assumptions` array of the state, so a host or worker editing its brief changed the recorded evidence. `synthesizeBrief` (core) is unchanged: it carries what the hook returns. Test: `context/snapshot.test.ts`. |
| #36 | F1: G1-5, G2-3, G4-6 (CLI fallback of `context-grounded`, owner question) | The CLI row claimed the fallback "fails closed"; it does not, and the claim is withdrawn there and in the README. Without the wrapper (`exwf next`/`complete`, or the plain methodology in the SDK), a stage's `context-grounded` policy is answered by the 1.2 custom-policy check, fresh evidence `policy:context-grounded`, and `complete()` records every `handoff.produced` kind as evidence, so a worker can attest the policy for its own item (reproduced: a worker completes `dev` under the plain methodology with `produced: [{ kind: "policy:context-grounded", ref: "self" }]` and `plan()` then dispatches the item into `review`). This is the pre-existing 1.2 mechanism for every custom policy; core is **not** changed here, because refusing `policy:*` evidence from a handoff, or failing the fallback outright for this id, changes a documented 1.2 contract: an **owner decision** (open question for the controller). README Known limitations gains "Without the wrapper, `context-grounded` is only as strong as the 1.2 custom-policy check" and recommends planning and completing a grounded run through the SDK wrapper. |
| #35, #36 | F2: G5-1 (rework boundary of `workersOf`) | Amends the F1 G1-1, G2-12 row. `workersOf` sliced the last N of `item.transitions`, N the item's `item.transition` events after its last `item.rework`; but `raiseBlocker` and `clearBlocker` (a worker's `blocked` verdict, `decide` reject with `onFail: block`, a host clearing it) append a transition with a `blocker.raised` / `blocker.cleared` event, so each blocked/cleared pair after a rework pushed the two earliest post-rework transitions out: in `dev → test → review` a developer that worked after the rework was no longer a worker and could assess `low` or ground the item (G1-1 returned). The index now records, per item, every event that appended a transition: `item.transition` and any event whose payload carries a non-null `transition` (the `blocker.*` events, which have carried it since 1.0.0; a 1.x `state.json` loads unchanged). The audit of `src/core` finds three writers of `item.transitions`: `moveItem` (`item.transition`), `raiseBlocker` and `clearBlocker`. So that the boundary cannot drift again, `workersOf` slices only when those events are exactly as many as `item.transitions`; otherwise (a hand-edited state, or a future writer with another event shape) every transition counts, which fails closed (more workers, never fewer). Tests: `workers.test.ts` (blocker pairs after a rework, the mismatch fallback), `event-index.test.ts`, `risk/assessment.test.ts`, `context/policy.test.ts`, and `test/risk-gate.e2e.test.ts` (human reject with `onFail: block`, then clear). |
| #35 | F2: G5-4 (monotone table, two sets) | Amends the F1 G1-4, G2-10, G1-6 row: the check that a level includes the level below it compares the requirements and the evidence kinds as two separate sets. Both were one set of JSON strings, so the evidence kind `"human"` and the requirement `"human"` had the same key and a table with `low: { requires: ["human"] }` and `medium: { evidence: ["human"] }` (or the reverse) passed while `medium` dropped the human approval. A missing evidence kind is named `evidence "<kind>"` in the message. Tests: `src/interface/policies.test.ts`. |
| #35 | F2: G5-5 (risk options read as own properties) | Amends the F1 G1-4, G2-10, G1-6 row: `riskOptions` (so `withRiskGate` and `riskEscalation`) reads `gates`, `table`, each level's row, `requires`, `evidence` and a requirement's `capability` as own properties only (`Object.hasOwn`), as `compareRuns` reads its input since F1 (G2-7, G4-8 row); an inherited value counts as absent. Before, `Object.keys` saw no key of a `{ __proto__: { … } }` object, so the closed-key check passed while the values were read through the prototype and a table given only as inherited properties was accepted. Tests: `src/interface/policies.test.ts`. |
| #36 | F2: G5-2 (README, independence at entry) | The README Known limitation "Independence at entry needs a known worker" said the brief has no `context` once the picked role is dispatched; it has one when the item carries an earlier qualifying snapshot: `contextOf` reads the latest qualifying one (F1 G1-2, G2-1, G2-2 row), so the brief carries that older, possibly stale, snapshot with its `stale` paths and an `exit` policy fails on it. The README now says so; no code change. |
| #36 | F2: G5-3 (residual of G2-1, documented, owner follow-up) | No code change. A `todo` item never dispatched and without `role` has no worker, so the role the planner will pick can record a sourced snapshot with its `required` claims dropped; it qualifies, supersedes a stale independent snapshot as the latest qualifying one, and the planner then dispatches the item to that same role (G2-1 closed this for every known worker, not for a worker not yet known). Stated in the README Known limitation "Independence at entry needs a known worker" with the existing mitigations (set `role`, or also pass `exit`; once dispatched the recorder is a worker and its snapshot stops counting). **Owner follow-up** (a 1.x additive decision, not taken in 1.3.0): (b) the required claims as a `withContextGrounding` option, so a snapshot that omits one never qualifies; or (c) a superseding snapshot must keep the `required` claims of the snapshot it supersedes. |
| all | F1: informational gate notes, no code change | Accepted or deferred, each with its reason: **G2-11** (an assessor's or recorder's identity is the `by` string the host passes) is the engine's trust model since 1.0 (README Known limitations, "Independence is by role id"), as for `decide --by human`; authenticating callers is the host's job. **G4-9**: no `Array#toSorted`/`toReversed` (Node 18 lacks them); the F1 code sorts fresh local arrays with `sort` and the `unicorn/no-array-sort` line disabled where it applies. **G4-10** (no `.gitattributes`, no Windows CI) is pre-existing at `ea2bfc7` and outside this release's scope. **G1-8**: the 10-runtime-export warning on the barrel is gone with G4-3; the missing CHANGELOG 1.3.0 entry, like **G4-1** (version 1.2.0 in `package.json`, `src/index.ts` and `src/index.test.ts`, the `docs/principles.md` status line), is the release unit's work, not F1's. |
| all | G6 re-review notes and open owner follow-ups (2026-11-06), no code change | The G6 re-review passed; its notes are accepted limitations, none blocking. **G6-1**: the policies trust the event log: an `item.rework` appended through the exported `appendEvent`, or a log reordered by hand, can move the rework boundary `workersOf` reads (F2 G5-1 row); forged or reordered log entries are outside the threat model, since whoever can write the log can do more than that (as G2-11 in the row above). **G6-2** (pre-existing at `ea2bfc7`): the library `editItem` does not refuse `transitions`, `stage` or `status` in its patch at run time; `ItemPatch` leaves them out by type only (`Omit`). A run-time guard would be additive and is deferred to a later 1.x. **G6-3**: an `item.rework` event whose payload carries a `transition` is counted by the event index as an event that appended a transition; that can only make the counts disagree, and then every transition counts (fails closed). **Open owner follow-ups** after 1.3.0, none taken in this release: (1) the CLI and unwrapped fallback of `context-grounded` lets a worker self-attest `policy:context-grounded` through `handoff.produced` (F1 G1-5, G2-3, G4-6 row; README Known limitations); (2) core `checkGate`'s `conflict-of-interest` compares the approver with the last author only (F1 pre-existing limitation row, a 1.2 contract); (3) an undispatched future worker can supersede a stale snapshot with a weaker sourced one (F2 G5-3 row; README Known limitations). |
| all | Owner decision (2026-11-06): the three open follow-ups go to 1.4 | After 1.3.0 shipped, the owner scheduled all three open owner follow-ups of the row above for 1.4, none for a 1.3.x patch: (1) the CLI and unwrapped fallback self-attestation of `policy:context-grounded` (F1 G1-5, G2-3, G4-6 row); (2) core `checkGate`'s `conflict-of-interest` comparing the approver with the last author only (F1 pre-existing limitation row); (3) an undispatched future worker superseding a stale snapshot with a weaker sourced one (F2 G5-3 row, options (b) and (c)). Each still needs its design as a numbered section or row before the code (spec first); (1) and (2) change a documented 1.x contract, so the 1.4 design states the migration. Until then the README Known limitations stand. |

**I1 (#35) — risk-adaptive gate.** Files: `src/core/types.ts` (`Evidence.data`, `GateEscalation`, `Methodology.escalateGate`), `src/core/gate-escalation.ts` (`widenGate`, `resolvedGate`), `src/core/complete.ts`, `src/core/gates.ts` (`decide`), `src/common/risk/escalation.ts` (`riskEscalation`, `DEFAULT_RISK_TABLE`, the risk types), `src/common/risk/assessment.ts` (`recordRiskAssessment`), `src/interface/policies.ts` (`withRiskGate`), `src/policies.ts`, `package.json`, `tsup.config.ts`, `scripts/measure-policies-entry.ts`, `scripts/size.mjs`, `scripts/check-dist.mjs`, `src/schema/generated.ts` (`pnpm schema:gen`). Tests (colocated, failing first): `gate-escalation.test.ts`, `risk/escalation.test.ts`, `risk/assessment.test.ts`, `interface/policies.test.ts`, additions to `complete.test.ts`, `gates.test.ts`, `test/types-compat.test.ts` (a 1.2 `Methodology` without the hook still type-checks), `src/adapters/file.test.ts` (evidence with `data` round-trips through `saveState`/`loadState`; a 1.2 fixture still loads). API surface: entry `./policies`: `DEFAULT_RISK_TABLE`, `recordRiskAssessment`, `riskEscalation`, `withRiskGate`; event kind `gate.resolved`. README: new section "Composable policies" with "Risk-adaptive gates" (SDK snippet, table, `gate.resolved`), the entry-point row, Compatibility counts (event kinds 69 → 70), Known limitations (CLI checks static gates; `checkGate` alone sees the static gate; no downgrade to 1.2 for a state with evidence `data`). `docs/principles.md` rule 17. No CLI round trip (no CLI change); one CLI test: `exwf decide` on a state with an escalated pending refuses a non-human decider.

**I2 (#36) — context-grounded entry.** Files: `src/core/types.ts` (`ContextAssumption`, `ContextSnapshotData`, `BriefContext`, `Brief.context`, `Methodology.customPolicy`, `Methodology.briefContext`), `src/core/policies.ts`, `src/core/planner.ts` and `src/core/complete.ts` (pass the methodology), `src/core/brief.ts`, `src/common/context/snapshot.ts` (`contextOf`, `recordContextSnapshot`), `src/common/context/repo-change.ts` (`recordRepoChange`), `src/common/context/policy.ts` (`contextGroundedViolations`), `src/interface/policies.ts` (`withContextGrounding`), `src/policies.ts`. Tests: colocated tests of each new file; `policies.test.ts` (the hook answers a custom policy; without it the 1.2 evidence check applies; the 3-argument overload is unchanged), `brief.test.ts`, `planner.test.ts` (a stale snapshot skips a `todo` item with `entry-policy`), a `test/context-grounded.e2e.test.ts` of the report's walkthrough (scout snapshot, dispatch, `repo.changed`, warning, refreshed snapshot), a property test that staleness follows event order and is deterministic. API surface: `./policies` + `contextGroundedViolations`, `contextOf`, `recordContextSnapshot`, `recordRepoChange`, `withContextGrounding`; event kind `repo.changed`. README: "Context-grounded entry" subsection, Compatibility count (70 → 71), Known limitation (the CLI falls back to the evidence check). Principles: rule 5 extended (a context snapshot also goes stale on a later `repo.changed` citing its paths; event order).

**I3 (#34) — compareRuns.** Files: `src/common/compare-runs.ts`, `src/policies.ts`. Tests: `src/common/compare-runs.test.ts` (metric derivation from a finished Kanban run; ranking order and id tie-break; must-pass regression makes a variant ineligible; tolerance boundaries; repeated runs; invalid inputs; the report's V0/V1 example yields no winner; input order does not change the result). API surface: `./policies` + `compareRuns`. README: "Comparing runs" subsection. No CLI, no state, no event.

**Expected size effect** (estimate from minifying the planned core additions with esbuild, about 0.6–0.9 kB; each unit measures and asks before raising):

| Bundle | Effect |
|---|---|
| `core+scrum`, `core+kanban`, `core+waterfall`, `core+investigation`, `core+experimentation`, `core+registry` | grow by the core hooks only, used or not: I1 about +450–650 B (`widenGate`, the `complete` resolution and `gate.resolved`, the `decide` lookup), I2 about +100–250 B (`customPolicy` in `evaluatePolicies`, two call sites, `briefContext`), I3 0 B. Owner approval needed per unit (measured). |
| `dist/index.mjs`, `dist/{scrum,kanban,waterfall,investigation,experimentation,registry}/index.mjs` | no new root runtime export, so expected 0 B (a shifted chunk name may move a stub by a few bytes; measured). |
| `schema` | `Evidence.data`: about +30–60 B (I1). `dist/schema/index.mjs` unchanged. |
| `dist/policies/index.mjs`, `core+policies` | new, seeded at measured size; expected `core+policies` ≈ core (about 36 kB minified) + 5–8 kB. |

**Out of scope** for 1.3.0: a CLI command for any of the three (`exwf repo-changed`, an evidence command, loading wrappers); a second human for `critical`; a `risk-assessor` capability; Waterfall phase-gate escalation; directory or glob staleness; automatic blocking after repeated missing sources; a scenario-suite artifact type or scorer in the engine; a new methodology; any change to `Policy`, `Gate`, `Stage`, `PendingHuman`, `Handoff` or the error codes.

## 28. 1.4.0 owner follow-ups (#47, #48, #49)

Date: 2026-11-09. Branch `feat/1.4-owner-follow-ups`. Input: the three open owner follow-ups of section 27 (G6 row), scheduled for 1.4 by the owner decision row of 2026-11-06. A minor release by that owner decision: (1) and (2) tighten a documented 1.x contract, so each row states the migration and the CHANGELOG lists them under **Behaviour changes**; nothing is removed from `test/api-surface.json`, no state field, schema document, event kind, error code, CLI command or flag is added or removed, runtime dependencies stay `ex-flow` and `exsorted`. Every change fails closed: a check that passed in 1.3 may refuse in 1.4, never the reverse.

**Reproduced on `5543970`** (`main`) with read-only probes (`pnpm exec tsx` over `src/`, kept outside the repository): (a) `evaluatePolicies` with the plain `kanban()` methodology (no hook) on the custom policy `context-grounded`: 1 violation, then 0 after evidence `policy:context-grounded` recorded by `worker` (the entry `complete()` writes for a `handoff.produced` item); (b) on stages `dev -> test -> review` with a `code-review` gate requiring capability `review`, an item dispatched in `dev` by `dev` (holding `deliver` and `review`, `canApprove: ["code-review"]`) and in `test` by `qa`: `checkGate(..., "dev")` answers `pass`, because `authorOf` is `qa`; (c) an independent snapshot S1 by `scout` with a sourced `required` claim goes stale after `repo.changed`, and a later sourced snapshot S2 by `worker` (not yet a worker of the `todo` item), without that claim, makes `contextGroundedViolations` answer no violation.

| Issue | Topic | Decision |
|---|---|---|
| #47 | Reserved custom policy id `context-grounded` (core) | `evaluatePolicies` no longer falls back to the 1.2 evidence check for the custom policy id `context-grounded`: when no `customPolicy` hook answers it, it reports `policy:custom:context-grounded` with a message saying the policy needs the context-grounding hook and a fix naming `withContextGrounding` from `ex-workflow/policies` and `recordContextSnapshot`. Evidence `policy:context-grounded` (from `addEvidence` or a `handoff.produced` entry) no longer satisfies it anywhere, so a worker cannot attest it for its own item. Every other custom policy id keeps the 1.2 check unchanged. The id is reserved from 1.4: a host whose own custom policy happens to be called `context-grounded` renames it. |
| #47 | CLI answers the reserved policy | The CLI wraps the registry methodology with the grounding hooks only (`customPolicy` answering `context-grounded` with `contextGroundedViolations`, `briefContext` with `contextOf`; an existing hook answers every other id), through the internal `withGroundingHooks` in `src/interface/policies.ts` that `withContextGrounding` also uses; `defaultStages` is untouched, so `exwf init` adds no policy. `exwf next`, `exwf complete` and `exwf brief` therefore judge a `context-grounded` stage by the snapshot an SDK host recorded with `recordContextSnapshot`, as the SDK with the wrapper does. No command or flag changes; the CLI still records no snapshot. |
| #47 | Migration | A state whose items passed `context-grounded` through `policy:context-grounded` evidence: plan and complete with `withContextGrounding(m, { entry })` and record a qualifying snapshot (`recordContextSnapshot`, by `human` or a registered role that did not work on the item) for each in-flight item; until then `next` skips it with reason `entry-policy` and an exit check fails `policy-unmet`. A host whose unrelated custom policy is named `context-grounded` renames it in the stage policies (`changeConfig`/state edit) and in the evidence kind it attaches. |
| #48 | Conflict of interest counts every author since the last rework (core) | New internal `authorsOf(state, item)` in `src/core/authors.ts` (with `lastDispatchBefore` and `authorOf`, moved from `gates.ts` so `gates.ts` keeps five runtime exports; `src/index.ts` and every importer re-point, the public names do not change): the `by` of every dispatch (a transition into `in_progress`) since the item's last `item.rework` whose `from.stage` is strictly before the item's current stage in `state.stages` order, then `authorOf`, each once. The rework boundary is found as `workersOf` finds it (section 27, F2 G5-1), so `src/common/event-index.ts` moves to `src/core/event-index.ts` (anything core imports stays in core, CONTRIBUTING 9). `checkGate` refuses `conflict-of-interest` when the approver is any of them, so in `dev -> test -> review` neither the developer nor the tester approves `code-review`. A reviewer dispatched into the gated stage is still not an author (the 1.0 rule `lastDispatchBefore` states). The item's assigned `role` is not counted (unlike `workersOf`): at a review gate it is the reviewer. `decide` checks through `checkGate`, so it follows. |
| #48 | Planner | `assignRole` for an item in `review` picks the first `review` role that is not in `authorsOf`; with none, the single reviewer as before (the gate then refuses it with `conflict-of-interest` and its fix names the alternatives). |
| #48 | Migration | A run where one role works on an item in an earlier stage and approves its gate later now fails `gate-unmet` with `conflict-of-interest`; register a second role with the gate's capability and `canApprove`, or approve as `human` (`decide`). `authorOf` is unchanged and still exported; a host that reads it for its own checks keeps the 1.3 answer. |
| #49 | Superseding snapshot keeps the required claims (option (c)) | `contextOf` carries forward the `required` claims of every earlier qualifying fresh snapshot of the item (same rules as the latest: valid, sourced, recorder `human` or a registered non-worker, since the last rework): a carried claim the latest snapshot has is reported `required: true`; one it lacks is appended to `assumptions` as `{ claim, required: true }` with no source, so it is in `unverified` and `contextGroundedViolations` reports it as an unverified required assumption. Claims compare by exact text. So a later snapshot can replace an earlier one's sources but never drop what it required; only an `item.rework` clears the carried claims. Option (b) (required claims as a `withContextGrounding` option) is not taken: (c) closes the reported path with no new option or surface. |
| #49 | Migration | None for a run whose snapshots repeat their required claims. A host whose later snapshot legitimately drops a claim records it again with a source, or reworks the item. |
| all | Docs | README Known limitations: the `context-grounded` fallback bullet is replaced by the reserved-id rule; "Independence at entry needs a known worker" loses its last sentence about the weaker snapshot (closed by #49), the rest stands; principles rule on conflict of interest names `authorsOf`. CHANGELOG 1.4.0 with **Behaviour changes** and **Migration**. |
| all | Size (owner decision, 2026-11-09) | Measured before the version bump: every `core+<methodology>` bundle and `core+registry` +1,603 B (`core+scrum` 61,884 → 63,487 B), `core+policies` +1,005 B, `dist/index.mjs` +34 B, `dist/{waterfall,registry}/index.mjs` +30 B each. Most of it is the event index moving into core (#48 needs the rework boundary in `checkGate` and the planner without a scan of the log per review item), then `authorsOf` and the reserved-policy message (#47). The owner approved the raise; it is recorded after the version bump, measured. Final, after the release-gate fixes (`authorsOf` rework and unlisted-stage rules, the ceremony-stage refusal, carried claims, the G3 re-review fixes): every `core+<methodology>` +2,068 to +2,070 B (`core+scrum` 61,884 → 63,954 B), `core+registry` 160,618 → 162,741 B, `core+policies` 56,597 → 58,726 B, `dist/index.mjs` 1,364 → 1,398 B, `dist/{waterfall,registry}/index.mjs` +30 B; `dist/policies/index.mjs` ratchets down 19,820 → 9,115 B. The amount above the approved +1,603 B is the gate fixes, flagged in the pull request for the owner. |
| #48 | Release gate G1/G2 (2026-11-09): planner liveness | With two or more `review` roles that are all authors, `assignRole` threw `missing-capability` (a false message) and aborted the whole `next`. It now falls back to the first reviewer whatever their number; the gate then refuses it with `conflict-of-interest`. The item stays in review until the host registers a non-author approver (as in 1.3 with a single reviewer); the fix says so (G3-3 row). Test: planner "#48: when every reviewer is an author…". |
| #48 | Release gate G2-3: the fix names only non-authors | The `conflict-of-interest` fix listed every other approver, so it could send the approver to another author; it now lists the approvers not in `authorsOf`, or, with none, says to register a role that did none of the work with the capability and `canApprove` (G3-3: a capability gate raises no pending, so `decide` as `human` is no route there). `decide`'s `gate-unmet` fix leaves authors out the same way. |
| #48 | Release gate G1-2: a rework that lands in a later stage | `authorsOf` also counts a dispatch from before the last rework whose `from.stage` comes before every stage the item has been in since: the rework did not send that work back (e.g. a rework from `review` to `test` leaves the `dev` work in place, so the developer still may not approve). Only adds authors. Supersedes "counting workers from before the last rework" in the Out of scope row for that case. |
| #48 | Release gate G1-5: unlisted stages | A dispatch whose `from.stage` is not in `state.stages`, or every dispatch when the item's current stage is not, counts as an author (fail closed; `lastDispatchBefore` keeps its 1.0 rule). |
| #48 | Release gate G2-5: Waterfall `approver-not-author` | The Waterfall phase-gate rule uses `authorsOf` too, so the phase gate and the capability gate agree; its fix leaves every author of the phase's items out. |
| #47 | Release gate G1-4/G2-2: ceremonies | Built-in ceremonies check stage policies with the plain methodology (they close over it), so a `context-grounded` policy on a stage they check could never pass. `withContextGrounding` refuses those stages in `defaultStages` with `invalid-input` naming the ceremony: Kanban the first column's exit (`replenishment`), Scrum `backlog`'s exit (Sprint Planning), Experimentation `building`'s entry. A custom methodology's ceremonies are the host's to align. README Known limitations. The core fix text says a ceremony does not consult the hook. |
| #49 | Release gate G1-3: carried claims from any valid snapshot | The `required` claims carried forward come from every valid fresh snapshot, whoever recorded it (independence decides who may verify a claim, not which claims are required), so editing the item's `role`, dispatching the recorder or retiring its role no longer drops a carried claim; only a rework does. This replaces "every earlier qualifying fresh snapshot" in the #49 row. Re-review G3-1: the claims of every *other* valid fresh snapshot carry, later ones included, so a later snapshot that stops qualifying (its recorder dispatched) still adds its required claims to the earlier one that now counts. |
| #48 | Re-review G3-4/G3-5: unlisted current stage, host moves | With the item's current stage not in `state.stages`, every pre-rework dispatch counts too (fail closed). Accepted (G3-5): a host that moves an item back to an earlier stage by hand after a rework, with nobody redoing that stage, lowers the landing stage and drops a pre-rework author of it; `complete()` never does this, and `authorOf` (the 1.3 rule) still holds. |
| #47 | Re-review G3-2 (pre-existing in 1.3.0, accepted, no code change) | `withContextGrounding` adds the policy to the stages named; a built-in methodology evaluates only some stage policies (the planner checks the dispatch stage's entry, `complete()` the current stage's exit, the ceremonies above theirs), so a policy on a stage nothing evaluates is never checked: e.g. Kanban `exit: ["ready"]` (the commitment column; Kanban copies its exit into `dev`'s entry at `defaultStages`, before the wrapper), Scrum `entry`/`exit` `sprint` (dispatch is into `in_progress`). README Known limitations names the stages to ground: Kanban the first in-progress column's entry (`dev`), Scrum `in_progress`'s entry. Refusing every never-evaluated stage per methodology is left for a later 1.x. |
| all | Release gate notes, no code change | Accepted: an `item.rework` appended through the exported `appendEvent` moves the rework boundary (host-trusted log, section 27 G6-1); `decide` on a pending whose gate id matches no stage (pre-existing); a host `customPolicy` answering `[]` for every id satisfies `context-grounded` (by design: a hook answers). Perf (G2): `decide` ×1.5 and a cold `checkGate` ×4 at 68,000 events from the index rebuild per new events array; `plan`/`next` unchanged within noise. Cross-OS: Node 18, 20, 22, 25, 26 green; Windows not run. |
| all | Out of scope | Option (b) of #49; authenticating callers (G2-11 stands); a CLI command to record snapshots; counting workers from before the last rework as authors; changing `authorOf` or `workersOf`; issue #30 (deeper compat fixtures, milestone 1.2.0) and the research issues (#31–#33, #40, #50). |

## 29. 1.4.1 compatibility depth and research close-out (#30, #40, #50)

Date: 2026-12-02. Branch `fix/1.4.1-milestone`. Input: the three issues of milestone 1.4.1. A patch release: nothing under `src/` changes except the `VERSION` string; no state field, schema document, event kind, error code, export, CLI command or flag is added or removed, and `test/api-surface.json` is untouched.

**Reproduced on `05dc1b5`** (`main`) with a read-only probe (a Node script over `test/fixtures/compat`, kept outside the repository): each of the 40 fixtures holds 3 to 7 events; none has an accounting line, a lesson, an agreement, a pending entry, a blocker, a closed iteration or a baseline. The only event kinds present are `state.created`, `item.added`, `item.transition`, `sprint.opened` and those of the three Investigation and the three Experimentation ceremonies the generator already ran.

| Issue | Topic | Decision |
|---|---|---|
| #30 | Fixture depth | `scripts/gen-compat-fixtures.mjs` drives Scrum, Kanban and Waterfall past the first ceremony with the published CLI of every release (0.1.0-stage to 1.4.0), through `next` and `complete`. **Scrum**: `edit`, `plan` of two items, one item worked and reviewed to done with a lesson in its handoff, one item `blocked`, `daily`, `review` (goal not met, one carry-over), `retro` adopting the lesson as an agreement, `refine`, a second `plan` and a `next` that leaves the carried item dispatched in an open sprint. **Kanban**: `replenishment`, one card to done with a lesson, one card `blocked`, `operations-review`, `service-delivery-review`, `delivery-planning`. **Waterfall**: `kickoff`, two requirements to done, `gateReview`, `decide approve` (baseline 1), `phaseRetrospective` adopting a lesson, two design items that trace the requirements, `kickoff`, work, and a `gateReview` of the design phase that writes `traceability.computed` and leaves the gate decision pending. One fixture per version and methodology stays; the shallow states are replaced. Every fixture is written by that version's CLI and only reformatted by `pnpm format`. |
| #30 | Version differences | Two steps differ by version, each marked in the script: `refine` takes `{ reestimate }` since 0.6.0-stage and an item patch before it; the Kanban `service-delivery-review` records and adopts lessons since 1.0.0 (#27), so a Kanban fixture older than 1.0.0 keeps its handoff lesson `raised` and has no agreement. Every other step runs unchanged on every release that ships the methodology. |
| #30 | Depth test | `test/compat.test.ts` gains one test per Scrum, Kanban and Waterfall fixture (30): it asserts the records above (at least three accounting lines, evidence, the event kinds, lessons, agreements, iterations, the baseline, the pending gate) and then continues the loaded state with today's engine: Scrum completes the dispatched item, Kanban clears the open blocker and pulls the card again, Waterfall approves the pending design gate and gets a second baseline. The existing load, metrics, report, planning and round-trip tests run unchanged on the deeper states. A fixture that fails is a loader or reducer bug, fixed there. |
| #30 | Generator options | `node scripts/gen-compat-fixtures.mjs [--out <dir>] [version ...]`: with versions only those are regenerated; `--out` writes outside the repository to inspect a run. Refused with an error and no write: an unknown version (the known ones are listed), an unknown option, `--out` without a directory, given twice, or naming a version. Temporary directories are removed on exit, a failed step included. |
| #40 | Versioned team configurations (research) | No core change and no new methodology. A team configuration is a host-side document (contract `team-configuration/1`: name, version, model, ordered topology of step, role, prompt and tools, parameters) whose identity is `<name>.v<version>.<16 hex of SHA-256 over canonical JSON>`, computed by the host. It travels in existing fields (candidate id, `command`, item tags, `team-configuration` evidence, `RunRecord.variant`), never in `ExperimentCandidate.sha`, which stays the fix commit. One Experimentation run per (configuration, bug); `compareRuns` ranks them. Report: `docs/research/versioned-team-configurations.md` (status `proposed`, audit against `05dc1b5`); demonstration: `scripts/example-team-configurations.ts`, synthetic, no model run. The pilot with real agents is not run. Owner decision (2026-12-02): the issue closes on this evidence; no pilot is scheduled. |
| #50 | Trace-driven conditional procedures (research) | No engine change: procedure generation, execution, scoring and the replay and held-out data stay in the host. Existing records carry the artifacts: the procedure identity as an Experimentation candidate `sha` (64 hex), traces as `Evidence.data`, routing in `Accounting.model`, the active version as an agreement replaced on promotion and on rollback (`agreement.retired`), and held-out promotion through `compareRuns` with `mustPass`. There is no dedicated rollback record and no applicability-condition notion in the engine, and none is added. Report: `docs/research/trace-driven-procedures.md` (status `proposed`, gap reconfirmed against `05dc1b5`); pilot of the mechanics: `scripts/example-conditional-procedures.ts`, synthetic, with a deterministic stand-in for the model. Latency, runtime cost, evolution cost and human review time are not measured; the pilot with a real model is not run. The report recommended keeping the issue open for that pilot; owner decision (2026-12-02): the issue closes on this evidence, and no pilot is scheduled. |
| all | Release gate G1 (code review of `05dc1b5..4e3cec8`, 2026-12-02) | FAIL with 1 HIGH, 1 MEDIUM and 6 LOW, all fixed or recorded before the version bump. Confirmed by the gate: no change under `src/`, `package.json`, `test/api-surface.json` or `size-budget.json`; the 40 fixtures regenerate from the published CLIs with no structural difference (only timestamps and the wall-clock values `ageMs` and `p85Ms` differ) and hold nothing from the generating machine; all 30 depth tests fail on the `05dc1b5` fixtures; `pnpm run ci` and the four examples are green. **Fixed**: G1-1 (HIGH) the generator dropped its first argument when `--out` was absent, so a named version regenerated everything and an unknown one was not refused; G1-2 `--out` without a directory wrote into the current directory (both: the Generator options row above); G1-3 the CHANGELOG said every fixture has a blocker and an agreement (Waterfall has no blocker, Kanban before 1.0.0 no agreement); G1-4 the depth tests continued each state at a fixed time earlier than its events: they now use one minute after the fixture's last event; G1-5 a new lint warning in the test; G1-6 and G1-7 one inexact search claim and one wrong spec row cited in the research reports; G1-8 temporary directories leaked after a failed step. **Accepted**: `work` in the generator returns when `next` dispatches nothing, whatever the reason; a run that stopped early is caught by the depth tests, not by the generator. The version comparison ignores the `-stage` suffix, correct while every stage release is the only release of its number. |
| all | Out of scope | Deeper Investigation and Experimentation fixtures (they already run three ceremonies and the dual-write probes of section 26 depend on their shape); change-requests and the change control board, escalation questions, Kanban classes of service and Scrum sprint cancellation in fixtures; fixtures for 0.5.0-stage (never published) and 1.0.1 (same code as 1.0.0). |

## 30. 1.4.2 pictures for the README and the release notes

Date: 2026-12-02. Branch `docs/1.4.2-compat-picture`. Input: owner request after 1.4.1 shipped. A documentation release: no code, schema, CLI or `state.json` change; under `src/` only the `VERSION` string.

| Decision | Detail |
|---|---|
| README hero | A map of a run (host, engine, agents, state, human approver). It describes every version, so it carries no number. |
| README, Compatibility and versioning | The before and after flow of a compatibility fixture (#30). A diagram, so no counts. |
| CHANGELOG 1.4.2 | A chart of fixture depth: 177 events at `05dc1b5` (1.4.0), 1,108 at `v1.4.1`, with the fixture bytes as the cost. Source: `docs/img/compat-fixture-depth.data.json`. |
| #40, #50 | No picture: their numbers are synthetic. |
| URLs | Absolute. README points at `main`, the CHANGELOG at the tag `v1.4.2`. |
| Font | The chart PNG uses the build machine's Helvetica Neue; no hand font was installed. |

Out of scope: restructuring the README (CONTRIBUTING section 7 fixes its footprint), measuring anything new.

## 31. Experimental ADLC architecture charter (A1, #59)

Date: 2026-12-17. Status: proposed for owner review; experimental and opt-in only. This is an architecture decision, not a release or a claim that the integrated system works. [ADLC A1 (#59)](https://github.com/Ink01101011/ex-workflow/issues/59) is the canonical live dependency index; this section is the canonical architecture ADR. Do not copy the mutable issue graph into another tracking document.

### 31.1 Pinned baseline and hypotheses

| Repository / ref | Evidence at reviewed revision | Implication / audit boundary |
|---|---|---|
| ex-workflow main | [`7b26d0bc5f3cea94aecf6f184f2aaadab7eeb7c8`](https://github.com/Ink01101011/ex-workflow/tree/7b26d0bc5f3cea94aecf6f184f2aaadab7eeb7c8); package 1.4.2. Lockfile resolves `ex-flow@1.1.1` (with exsorted peer) and `exsorted@1.2.3`. | Existing portable engine, not a host. `src/core/{planner,brief,complete,gates,budget,accounting,types}.ts`, `src/adapters/file.ts`, `src/schema/generated.ts` and the existing methodology modules provide the starting contracts. No dependency change in A1. A3 must pin actual transitive source revisions, not infer them from package versions. |
| Bantamkit main / release/1.0.0 | [`d7b5605942fd7f6d3dc2314796120ce32221c8e4`](https://github.com/Ink01101011/bantamkit/tree/d7b5605942fd7f6d3dc2314796120ce32221c8e4) / [`7a760ea689482f8617cdd3a682abbf2ce8a418be`](https://github.com/Ink01101011/bantamkit/tree/7a760ea689482f8617cdd3a682abbf2ce8a418be). Release branch README describes TS-generated Python and conformance; `runtime-ts/package.json` still says 0.40.1 and exports its root; `runtime-py/pyproject.toml` declares Python >=3.11 with dynamic version. | Shiftwork planning, approval, budget and checkpoint overlap is a hypothesis to audit at A2; preserve standalone behavior. (amended: 31.5) Existing compiler remains a build dependency until B4 proves replacement. A source branch is not evidence of stable published 1.0.0 artifacts. |
| Crabpot main / release/0.1.0 / release/0.1.0-alpha.0 | [`761a1142fb9bf0b84afcac209246133615ac8ff4`](https://github.com/Ink01101011/crabpot/tree/761a1142fb9bf0b84afcac209246133615ac8ff4) / [`5513ddc9ea410ca355d15b4a821f4239111a9bba`](https://github.com/Ink01101011/crabpot/tree/5513ddc9ea410ca355d15b4a821f4239111a9bba) / [`a11e137776dfb7d8e34a4643d769f28b231e6825`](https://github.com/Ink01101011/crabpot/tree/a11e137776dfb7d8e34a4643d769f28b231e6825). Main README is still skeleton status; release/0.1.0 Cargo.toml and README describe a standalone Rust compiler for an explicit subset. | A3 uses the release compiler baseline, verifies exact binary and options and audits dependency closure. Do not infer compiler parity or package publication from the alpha branch name. |

The existing ex-workflow design rules (§26–30, [principles](../../principles.md)) remain binding: pure inner layers; JSON state; evidence freshness by event order; independently authorized gates; budget checks; compatibility. Today role IDs and evidence are supplied by a trusted caller; A1 does not claim they authenticate actors or prove artifacts. Existing investigations, experiments, `compareRuns`, context grounding, risk escalation, and research #31–#38/#40/#50 are reuse candidates, not permission to reopen or duplicate them.

### 31.2 Ownership ADR

| Topic | Decision |
|---|---|
| Runtime dependencies | Integrated application composition in the ex-workflow **outer adapter layer** → stable Bantamkit infrastructure ports. The pure engine remains dependent only on its current domain dependencies (`ex-flow`, `exsorted`); no Bantamkit, host I/O or compiler in the inner layers, and no reverse Bantamkit runtime import of ex-workflow. Standalone usage stays independent. (amended: 31.5) |
| Build dependencies | Canonical TypeScript business logic → native TS package build → npm artifacts; the same source and explicitly pinned dependency closure → standalone Crabpot (Rust, build only) → generated Python + thin native adapters → Python artifacts. Crabpot must remain generic; no consumer-specific lowering branch, second hand-written domain implementation or compiler runtime dependency on either application. |
| Package layout | Retain the existing three repositories. Add opt-in composition at the ex-workflow outer boundary, not a new methodology or new repository. A new transport/SDK entry point or optional package dependency is a B1/B2 proposal requiring owner review and the public-surface checks in CONTRIBUTING §5. No new entry point or dependency is introduced here. (amended: 31.5) |
| Canonical state and decisions | ex-workflow owns workflow state, item/iteration lifecycle, dispatch, role/gate/approval, budget admission, evidence acceptance, recovery decisions and promotion. Reuse `next()`, `complete()`, `decide()`, existing policies and methodology extension points. No parallel authoritative scheduler, checkpoint lifecycle or budget decision engine in integrated mode. |
| Execution and observation | Bantamkit owns reusable host services: execution/isolation, workspace and actual artifact inspection, capability enforcement, observation/usage capture, durable storage/locking, context/memory and skill lifecycle. It reports facts and failures; it does not advance integrated items or authorize a policy exception. Host execution is authorized before side effects, not by a model's assertion. |
| Contracts / schemas | ex-workflow owns the versioned integrated lifecycle/evidence/accounting semantics and canonical TS contract. Extend/reuse Brief, Handoff, Evidence and Accounting; derive schemas from source rather than hand-maintain a second schema. B2 defines a versioned transport-neutral envelope, attempt/dispatch identity and revision binding. Bantamkit uses structural/injected port bindings; mapping and validation belong to the integration adapter. If distribution of a schema is needed, generate and pin it from the canonical source without a reverse dependency. (amended: 31.5) |
| Trust boundary | Model prose, prompt text, memory, skill output and claimed test results are untrusted input. The host binds actual actor, capability, attempt, artifact hash/revision, command result and actual resource use; ex-workflow evaluates freshness, independence and policy. Reject spoofed identity, unsupported permissions, missing proof or stale revision; irreversible or privileged side effects require explicit host authorization and enforcement. Neither prompt advice nor a successful command alone is approval. |
| Persistence, failure and recovery | ex-workflow owns authoritative JSON state/event history and idempotent lifecycle acceptance; Bantamkit storage may hold durable leases, execution receipts and diagnostics only. On crash after dispatch, consult the durable attempt identity/receipt before retrying; on crash after observation but before commit, replay the same receipt idempotently; after commit, never re-advance or charge. Unknown side-effect status blocks for reconciliation, never silently retries. C2/C3 specify atomicity and crash-window proofs. The host owns cleanup, cancellation and containment; engine owns accept/reject/rework. |
| Accounting | Host records observed usage once per actual execution attempt; engine budget admission and accounting remain authoritative. Separate receipt identity from execution identity: replay is not another execution, genuine retry is. Preserve estimates/corrections with provenance, never double charge or conceal cost on failed attempts. B2/C2/C3 define precise idempotency and recovery semantics. |
| Compatibility and migration | Existing exports, CLI, schema and legacy state load unchanged; additive experimental contracts only unless separately approved. Legacy Shiftwork remains standalone-compatible; do not enable both owners for a run. A2/C4 must demonstrate explicit opt-in migration, snapshot/rollback and no fabricated history; stop on ambiguous ownership or incomplete state. No automatic migration or deletion. (amended: 31.5) |
| Practices and learning | Versioned composable profiles and existing methodologies, Investigation/Experimentation and `compareRuns` own policy evaluation. Bantamkit collects proposal/evaluation observations; ex-workflow accepts/pins/rolls back versions after independent evidence and operator approval. pstack playbooks (including no-prose) are input procedures, not a new scheduler. |

### 31.3 Delivery and stop gates

Follow the actual blockers in [A1's issue index](https://github.com/Ink01101011/ex-workflow/issues/59): A charter/audits → B contracts/compiler → C trusted runtime → D composable practices → E evaluated learning → F artifact parity and adoption decision → G documentation readiness. A1 is foundational; A2 and A3 revise this ADR with findings, not prerequisites to approving A1. C5 must precede C3; F2 can prepare independent benchmark tasks after B3; E4 is optional for F3. A verified index snapshot on 2026-12-17 contains 29 distinct ADLC issues (15 ex-workflow, 10 Bantamkit, 4 Crabpot), all open; every indexed URL and every listed blocker matches the corresponding issue's Blocked by section, and topological traversal visits all 29 with no cycle.

- Before integrated SDK/runtime implementation, require stable Bantamkit 1.0.0 npm and PyPI artifacts, exact versions/checksums and parity evidence. [#312](https://github.com/Ink01101011/bantamkit/issues/312), [#316](https://github.com/Ink01101011/bantamkit/issues/316), [#318](https://github.com/Ink01101011/bantamkit/issues/318) were open at baseline; keep their release milestones untouched. (amended: 31.5)
- Standalone compiler work can proceed independently after the charter; adoption requires [Bantamkit #337](https://github.com/Ink01101011/bantamkit/issues/337), [Crabpot #4](https://github.com/Ink01101011/crabpot/issues/4), [#5](https://github.com/Ink01101011/crabpot/issues/5), [#6](https://github.com/Ink01101011/crabpot/issues/6), [#17](https://github.com/Ink01101011/crabpot/issues/17) as applicable to audited closure; all were open at baseline. Unsupported constructs block the affected build, not a reason to silently fork domain logic.
- Stop on circular runtime imports, two workflow authorities, untrusted execution claims, unaccounted/duplicate consumption, incompatible persisted state, unverified artifact identities or unsupported target semantics. Do not relax gates to continue.
- F1 freezes an artifact/version/checksum/contract/profile manifest after D3 and E5; F3 evaluates those exact artifacts and records an explicit owner go/no-go. A changed artifact invalidates affected evidence. G1/G4/G5 own integrated narrative and diagrams here, G2 owns host SDK manual in Bantamkit, G3 compiler manual in Crabpot, G6 verifies docs against F1/F3 without implying production approval.

### 31.4 Mandatory conformance and negative tests (requirements, not executed by A1)

| Risk | Required observable behavior | Owning downstream issue |
|---|---|---|
| Duplicate authority / circular dependency | Integrated dispatch only through ex-workflow; an independent Shiftwork advance is refused; dependency/layer checks fail for reverse imports and compiler runtime links. Standalone legacy still works. (amended: 31.5) | B1/B2/C3/C4, F1 |
| Duplicate receipt / budget charge | Replay, concurrent completion and restart cannot double advance/charge; a distinct execution attempt remains attributable; a conflicting receipt is refused and diagnosed. | B2/C2/C3, F1 |
| Stale or fabricated evidence | Wrong revision/hash, wrong attempt/actor, pre-rework proof, claimed-only test output and author self-approval fail; unrelated artifact evidence cannot authorize a gate. | C2/C5/C3, F1 |
| Unsafe capability / recovery | Missing authorization cannot invoke privileged tool; timeout/unknown side effect blocks reconciliation, stale leases cannot mutate an accepted run; recovery/rollback leaves one authoritative state. | C1/C3/C4, F1 (amended: 31.5) |
| Source and artifact parity | Same shared positive/negative fixtures and normalized observed results pass against pinned TS and generated Python core; reject unsupported compiler input and forbidden domain forks; distinguish synthetic host from real host evidence. | B3/B4/F1/F2/F3 |
| Profile change | A proposal or memory cannot become active policy; independent measured approval gates promotion, in-flight plan keeps pinned version, rollback revalidates relevant evidence. | D1/D3/E5/F1/F3 |

**Out of scope:** implementation, release versioning or publication, new repositories, arbitrary TypeScript support, migration of user data, public security/production claims, and altering old milestones. A1 closes only after the owner approves the initial ADR and the index; acceptance of this charter does not pass any downstream conformance gate.

### 31.5 Amendment of 2026-12-27

Owner decisions of 2026-12-27. They win over the older text of 31.1–31.4, which is kept as the record and marked `(amended: 31.5)`. The pins of 31.1 stay. Baseline of this work: ex-workflow `590c6c0` (1.5.1).

| Topic | Decision |
|---|---|
| Import direction | Bantamkit → ex-workflow only; Bantamkit has depended on ex-workflow since its 1.0.0. ex-workflow owns small structural host ports in `src/integration/` and imports nothing from Bantamkit; Bantamkit's composition code injects its services. A boundary test holds this. Replaces the direction in 31.2 "Runtime dependencies" and "Contracts / schemas", and the matching words of 31.4 row 1 (Duplicate authority / circular dependency). |
| Entry point | `ex-workflow/integrated`, experimental, on `feat/adlc` only. Publishing it is a separate owner decision. Replaces, for this branch, "No new entry point … is introduced here" in 31.2 "Package layout"; it adds no dependency. |
| Shiftwork | Gone: removed in Bantamkit 1.0.0 ([bantamkit #378](https://github.com/Ink01101011/bantamkit/issues/378)). There is one engine and no legacy mode. The C4 migration, "Legacy Shiftwork remains standalone-compatible" and "an independent Shiftwork advance is refused" have no object. What stays: one workflow authority, and no second checkpoint lifecycle in a host. Replaces the Shiftwork and C4 sentences of 31.2 "Compatibility and migration", the Shiftwork and legacy words of 31.4 row 1, C4 as an owning issue in 31.4 rows 1 and 4, and "preserve standalone behavior" in 31.1. |
| Start rule | Work that a fake host can prove starts before the Bantamkit blockers close. [#61](https://github.com/Ink01101011/ex-workflow/issues/61), [#62](https://github.com/Ink01101011/ex-workflow/issues/62), [#63](https://github.com/Ink01101011/ex-workflow/issues/63), [#66](https://github.com/Ink01101011/ex-workflow/issues/66) and [#67](https://github.com/Ink01101011/ex-workflow/issues/67) stay open until their blockers close and the negative and crash cases pass on a real enforcing host. Fake-host evidence is never called enforcement evidence. Replaces, for that work, the first bullet of 31.3. |
| Branches | ADLC stays on `feat/adlc` until the whole epic is done; nothing reaches `main` before. Replaces no row of 31.2–31.4. |

## 32. Experimental ADLC execution, evidence and accounting contract (B2, #60)

Date: 2026-12-18. Branch `feat/adlc`. Status: experimental and internal, for owner review with the ADLC group B pull request. Input: [ADLC B2 (#60)](https://github.com/Ink01101011/ex-workflow/issues/60), the charter in section 31 and the A2 audit ([bantamkit #373](https://github.com/Ink01101011/bantamkit/issues/373)). The requirements and their proofs are in `docs/adlc/specs/B2-spec.md`; this section records the decisions. No entry point, export, CLI command, `state.json` field, schema document, event kind, error code or size budget changes.

| Topic | Decision |
|---|---|
| Placement | The contract lives in `src/common/adlc/` (types, `checked`, `version`, `attempt`, `ledger`, `usage`, `grant`, `report`) and its structural reader in `src/schema/adlc.ts`. `common`, not `core`: it reuses `independenceConflicts` from `src/common/independence.ts`, which `core` may not import, and the kernel stays untouched so standalone mode cannot regress. No entry point exports it: a new entry point is an owner decision under section 31.2 and CONTRIBUTING §5, proposed by group C. |
| Reuse | `ExecutionEvidence` extends `Evidence`; `DispatchEnvelope.brief` is the existing `Brief`; `ExecutionReport.handoff` is the existing `Handoff`; `usageToAccounting` writes the existing `Accounting` line (`estimate: true` for estimated usage) and `usageFromAccounting` reads one back. No business rule is restated. |
| Identity | `runId` (one state lineage), `dispatchId` (one engine decision to hand an item to a role; rework issues a new one), `itemId`, `attemptId` (one host execution; a retry is a new `attemptId` under the same `dispatchId`), `role`, `actor`. Ids match the `assertId` alphabet, so the accounting key `<runId>/<dispatchId>/<attemptId>` is unambiguous. |
| Revisions and digests | `workflowRevision`, `profileRevision` and `inputDigest` bind a dispatch; evidence carries an exact `commit` (40 or 64 hex), `artifactDigest` and optional `harnessDigest` (`sha256:<64 hex>`). The trusted host computes every digest; the engine compares strings and never hashes (as for context snapshots in section 27). |
| Schema | Generated from `src/common/adlc/types.ts` by a new `ADLC` group in `scripts/gen-schema.mjs` into `ADLC_DEFINITIONS` in `src/schema/generated.ts`; `pnpm schema:check` catches drift. Formats are `@pattern` / `@minimum` tags on the type aliases, so the generated schema carries them. `src/schema/index.ts` does not serve it. `test/fixtures/adlc/schema-fingerprint.json` pins the SHA-256 of the definitions for both runtimes. |
| Tuples | `Brief` reaches `ContextAssumption.source.lines: [number, number]`, which the generator emits with `minItems` / `maxItems`. `JsonSchema` gains both as annotations only: the validator ignores them, like `deprecated`, because enforcing them grows the `schema` bundle past its budget and raising a budget is an owner decision. A wrong-length `lines` tuple therefore passes a structural read. |
| Versioning | `contractVersion` is an integer major; the engine writes `CONTRACT_VERSION` 1 and reads `SUPPORTED_CONTRACT_VERSIONS` [1]. Negotiation picks the highest common version and never downgrades; a document's version is checked before its shape (`unknown-schema`). The schema is closed (`additionalProperties: false`), so any shape change either bumps the major or updates every reader in the same release; the fingerprint makes that a conscious change. |
| Results | `AttemptResult` is `succeeded`, `failed` or `inconclusive`; `completed` requires one and no other state carries one. Inconclusive never counts as a pass. Only a success claim is constrained by its evidence: a `succeeded` report needs at least one evidence item and none of it failed or inconclusive; `failed` and `inconclusive` reports may carry any mix of evidence, or none. |
| Attempt states | Pending: `issued`, `running`. Terminal: `completed`, `timed-out`, `cancelled`, `crashed`; none has a successor. `issued` → `running`, `cancelled`, `timed-out`; `running` → `completed`, `timed-out`, `cancelled`, `crashed`. Timeout is `now >= deadlineAt` with an injected `now`. A retry follows only `timed-out` or `crashed`; `cancelled` ends the dispatch; a `failed` or `inconclusive` completion is reworked through a new dispatch. A repeated pending state in a report is a heartbeat. |
| Usage | `actual`, `estimated` (with a `basis`) or `unknown` (no figures at all; the schema refuses even `0`). `usageToAccounting` writes no line for `unknown`. |
| Budget ledger | `reserve` holds tokens under a unique key (a second reserve of the key is `duplicate-usage`); `reconcile` charges once (a second is `duplicate-usage`); `unknown` usage charges the whole reservation and is counted in `ledgerTotals().unknown`, never read as 0; `release` returns an unused reservation, and a receipt that arrives after a release is still charged (the A2 finding: a cancel marker must not hide real consumption); a reconciled line cannot be released. The ledger reconciles tokens; the reserved wall clock is recorded, not reconciled. |
| Provenance | `host` (with a `hostId`), `agent` (self-report) or `legacy` (written before this contract). Only `host` provenance from a host in the injected trusted list is attestation. Actual usage must come from the reporting host; every evidence entry must be host-attested; a verifier must be on a trusted host and must not be the worker (`independenceConflicts`). The agent's claims stay in `handoff` and are never read as attestation. |
| Rejections | Checks return `Checked<T>` (`{ ok, value }` or `{ ok: false, rejections }`). The four checks of untrusted input (`readContractDocument`, `checkReport`, `checkGrant`, `negotiateContractVersion`) never throw and never accept on a missing, null, empty or malformed value; each is a rejection. The typed engine operations (ledger, attempt and usage functions) assume well-typed, engine-built input and may throw on `null`. A report must also name the dispatch's own attempt (`wrong-attempt`) and the dispatch's reservation key must be the accounting key of that attempt (`invalid-shape`). Token and duration counts are whole numbers. Rejections are values, so the contract is transport-neutral and adds no `ErrorCode`. Codes: `unknown-schema`, `invalid-shape`, `wrong-dispatch`, `wrong-attempt`, `forged-attestation`, `wrong-artifact`, `stale-evidence`, `duplicate-usage`, `unsupported-transition`, `unknown-key`, `grant-denied`. Every rejection is listed, not only the first. |
| Stale evidence | Evidence from another attempt (an earlier attempt or a dispatch before rework) or for a commit other than the expected one is `stale-evidence`; for another artifact it is `wrong-artifact`. The expected commit and artifact digest are required: a report check without them is `invalid-shape`, never a skipped check. This is the contract-level twin of `freshEvidence` (section 26), which keeps ordering state evidence by events. |
| Authorization grant | `grantId`, `resource`, `action`, `actor`, `attempt`, `workflowRevision`, `issuedBy`, `issuedAt`, `expiresAt`, `use` (`once` or `attempt`). `checkGrant` fails closed: any mismatch, `now` before `issuedAt` or at/after `expiresAt`, or a `once` grant whose id the host already consumed (replay) is `grant-denied`. An `attempt` grant is idempotent within its attempt until it expires. C5 owns the issuing decision and policy, C1 the host enforcement. (amended: 38) |
| Shared fixtures | `test/fixtures/adlc/cases.json` holds one base document set and cases that edit it by JSON pointer; `test/adlc-fixtures.test.ts` runs them on Node. The Python side runs the same file through the core generated by crabpot once [crabpot #27](https://github.com/Ink01101011/crabpot/issues/27) (B3) lands; it is never hand-ported. |
| Trusted host enforcement limit | The engine checks the consistency of what a trusted host reports: ids, digests, revisions, provenance labels, the trusted host list, grant fields and times. It cannot detect a compromised or lying trusted host, cannot tell that a digest matches any bytes, cannot enforce a grant (the host does), cannot see a side effect the host did not observe, and takes the injected `now` as given. In B2 a host id is trusted because the operator configures it, not because a signature proves it; transport authentication and receipt signing belong to C1 and C2. |
| Out of scope | Host adapters, any bantamkit import or port binding, a new entry point or public export, `state.json` changes, CLI commands, publication, production rollout, automatic user-state migration, the Python run of the shared fixtures (gated on crabpot #27), and enforcing tuple lengths in the validator. |

## 33. Drive (job EG)

### 33.1 EG1: choose the items to start, and preview without starting

Date: 2026-12-25. Branch `feat/drive-eg1`. Additive: without the new option `plan()` and `next()` answer as before, events included. No `state.json` field, schema document, event kind, error code or CLI change.

| Topic | Decision |
|---|---|
| `PlanOptions.items` | `plan()` and `next()` start only the named items. Every limit still applies (entry policy, WIP, resource cap, concurrency cap, `max`, budget). The planner keeps its own order; the order of the list means nothing, and an id named twice counts once. |
| Refusals | Each named item that does not start is in `skipped`, once. New reasons: `not-candidate` (the methodology does not offer it now; the detail gives status and stage), `dependency` (names each open dependency with its status) and `concurrency-cap`. An item nobody named is not reported. |
| `reason` | Speaks of the named items only. When all of them are refused for `not-candidate` or `dependency` it is `no-candidates`. |
| Unknown id | `unknown-item`, naming every unknown id, before anything starts. |
| Empty list | Starts nothing, returns the same state and writes no event. It is not the same as leaving `items` out. |
| Whole graph | ex-flow still resolves all candidates, so a cycle fails `planner-error` whether or not a named item is in it. A named item may sit in a later ex-flow batch only because a cap put unnamed items first; such an item starts. |
| Aging | A call with names writes `planner.resolved` like any other, so Kanban counts it as a round for the cards that waited. |
| `preview(state, methodology, opts?)` | Returns `{ batches, ready, held, width, skipped }`, writes no event and leaves the state alone. It runs `plan()` and drops the new state, so the limits exist once and `ready` is what `next()` with the same options starts. It throws exactly where `plan()` throws. `opts` is there because `max` and `items` change the answer. |
| `batches`, `width` | All open items (not done, not dropped) by dependency, limits not counted; work under way is included. `width` is the largest batch. An item behind a dropped item or in a cycle is in no batch. |
| `held` | `{ id, by, reason }` for each open item that waits for others; `reason` is `dependency` today and leaves room for more. |
| `skipped` in a preview | Without `items`, also each unblocked candidate that `plan()` leaves out silently, with reason `later-call`: a cap leaves no room for it in this call. |
| One dependency test | `openDependencies` in `src/core/items/dependencies.ts` answers for the planner, the refusals and the preview. Only `done` satisfies, as before. |
| Out of scope | What a dropped dependency means (EG2), path claims in `held` (EG4), a CLI flag or verb, the README and CHANGELOG, the size budgets. |

### 33.2 EG2: ending without completing (`partial`, `releaseItem`, `dropItem`)

Date: 2026-12-25. Reproduced at `96f2ac0`: an in-progress item whose worker dies can only be ended by `complete()`, which wants a model and tokens nobody has; half-finished work can only be reported as `done` or `rework`; `moveItem` to `dropped` records no reason and leaves dependents waiting for ever.

| Topic | Decision |
|---|---|
| `partial` | A sixth verdict of `complete()`: the work is unfinished and goes on later. `notes` are required (`handoff-invalid`). Accounting, evidence, lessons, follow-ups and the iteration's spend are recorded as for any verdict; exit policies and gates are not checked. The record is the `item.completed` event with verdict `partial`; there is no extra event kind. |
| Partial is not rework | No `item.rework` event is written, so evidence recorded by the partial run still counts towards policies and gates, and its worker still counts as an author. |
| Where the item returns to | To the stage its last dispatch took it from. Its status is `todo`, or `review` when it was pulled from `review`: as `todo`, Scrum would pull an unfinished review back into `in_progress`. Moving an item between stages while it is in progress is not a dispatch. The role is kept, so the same role is briefed again (as after `escalate` and `blocked`). `partial` and `releaseItem` share this (`core/items/requeue.ts`). |
| The next brief | `priorHandoffs` holds the partial handoff as it holds every completion, plus its `open_questions`, which no other field of the brief carries. Its `do_not` joins the brief's `do_not` when the brief is for the same role. Entries of other verdicts are unchanged. |
| `releaseItem(state, methodology, { item, by, reason }, now?)` | Takes back an item in progress whose worker will not hand off. Anything not in progress is `invalid-transition` (a second release, a pending gate), an empty reason `invalid-input`. It goes through `applyAction` as `item.release`, so methodology rules see it. |
| Usage of a released run | Unknown, and never written as 0 (section 32): no accounting line. The `item.released` event holds the role, reason, stage, start time and `usage: "unknown"`. The iteration is charged one turn, because the run took place and a turns budget must stop an endless restart; tokens and wall clock are not charged. |
| `afterComplete` after a release | Not called: it is the hook of `complete()`, and Waterfall's reads the last accounting line, which would be an older run. So releasing the last item in flight of an exhausted Scrum sprint leaves the sprint `closing`; the `review` or `cancel` ceremony closes it. |
| `dropItem(state, methodology, { item, by, reason }, now?)` | Drops an open item with a required reason and no model or usage; recorded as `item.dropped` with the status it had. It goes through `applyAction` as `item.drop`. The stage is kept. An item in progress is refused: complete or release it first, so that its run is recorded. |
| Open dependents | A drop is refused (`invalid-transition`) while open items list the item in `dependsOn`; the error names them, in `items` too. The caller may say instead what happens to them: `release`, `drop` or `keep` (33.12). The dependency test (`openDependencies`) is unchanged: only `done` satisfies a dependency. |
| What a drop closes | The item's open blockers (`blocker.cleared`) and pending decisions (`pending.dropped`), as `closeSprint` does. Otherwise `clearBlocker` would bring the dropped item back and `decide` would fail on it for ever. |
| Questions of a dropped item | Not dropped with it. The result carries a `dropped-item-questions` warning that names the open ones. |
| Experimentation | Its lifecycle rule refuses `item.release` and `item.drop` for a candidate's item: a dropped one could never be closed by `terminate` or `stop`. Those ceremonies end an attempt. |
| Public surface | Added: exports `releaseItem`, `dropItem`, types `ReleaseInput`, `DropInput`, verdict `partial`, event kinds `item.released`, `item.dropped`. `state.json` gains no field. |
| ADLC contract | Its schema contains `Verdict` and `Brief`, so the fingerprint changes. `CONTRACT_VERSION` stays 1: the contract is internal and unreleased, and every reader is updated in the same change (section 32, Versioning). |
| Out of scope | CLI verbs; late usage of a released run (`correctAccounting` finds no line for it, and without `line` would change the item's previous run); capability checks on `by`; `moveItem`, which still drops without a reason; `escalate` and `blocked` from a review stage, which still return the item as `todo`. |

### 33.3 EG3: methodology skeleton and hook points

Date: 2026-12-25. Branch `feat/drive`. Input: sections 1 and 6 of the Shiftwork audit. `drive` runs one job of many units with a dependency graph: a planner opens the job, implementers and reviewers finish units, the planner closes it. No core file changes, and the other methodologies answer as before.

| Topic | Decision |
|---|---|
| Entry | `ex-workflow/drive`, source `src/methodologies/drive/index.ts`, with the shape of the other methodology entries: the factory `drive`, `validateDriveConfig` and the public types, plus `driveBrief`. It is a public entry (owner decision 2026-12-25), under the same promise of compatibility as the other methodology entries. |
| Name in the types | `drive` is typed `Methodology<ResolvedDriveConfig, "drive">`, as a custom methodology (section 26). `MethodologyName` keeps its five names, so no consumer's exhaustive switch breaks. |
| Registry | `drive` is **not** pre-registered. The registry entry carries every pre-registered methodology, so adding `drive` would grow `core+registry`, and a budget raise is an owner decision. A host calls `registerMethodology("drive", drive)`; `next()` and `complete()` need no registry. |
| Storage | As for every custom methodology (section 26, "Custom methodology state"), the file adapter and the CLI refuse a `drive` state: the state schema names the five built-ins, and widening it is a 2.0 change. A host keeps the state as JSON itself. To check it, the host replaces the definition `MethodologyName` of `workflowStateSchema` with `{ "type": "string", "const": "drive" }`; `test/drive.e2e.test.ts` shows it. |
| Order | Ready units of equal priority start in the order they were added. |
| Stages | `ready` → `work` → `done`. There is no review stage: a review is a unit of its own that depends on the units it covers (EG8). `needs-review` ends a unit as `done` does, with a warning. |
| Roles | `planner` (facilitate, order-backlog, define-acceptance, manage-flow, control-change, escalate), `implementer` (deliver), `reviewer` (review, verify). A unit without a role goes to the first role that delivers. |
| One iteration | The ceremony `open` opens one iteration whose id is the job id; its budget is the job budget. Items that arrive another way (`addItem`, follow-ups) join it at `open` or at the next completion, and a unit that joins by its own completion is charged. Until it joins, such an item is dispatched but not counted against the turns budget. |
| Ceremonies | `open {job, budget?, agreements?, units?}`, `add {units}`, `update {job?, budget?, units?}`, `agree {text?, replaces?, retire?}`, `release {item, reason}`, `drop {item, reason, dependents?}`, `resolve {item, text}` (33.13), `close {cancel?, reason?}`; all but `resolve` need `facilitate`. A `units` entry of `open` and `add` is `{item, unit?}`, in any order; units that wait for each other are refused by name. `update.units` is a map from item id to the fields to set. `close` refuses while a unit is open or a rule module objects; `cancel` with a `reason` closes anyway. |
| Release and drop | The two ceremonies call `releaseItem` and `dropItem` (33.2) and then settle the job, so the modules see the item leave at once. A host that calls the core functions itself is also correct: the modules see it at the next completion or ceremony, and a ceremony settles it before it does its own work, `close` with `cancel` included. Only `update` settles afterwards alone: it is the way out when a module refuses to settle. |
| Concurrency | `config.concurrency` limits the units in `work`, over all calls. A plan that starts something stops quietly at the limit; a plan with no room names each waiting unit under `skipped` (`wip`). |
| Record | `ext.drive` is `{job, settled, units}` plus the modules' own fields. `units` is keyed by item id. Every key is checked on read: an unknown key, a wrong type or a unit without an item fails `invalid-input` naming the path. The `WorkItem` type does not change. |
| Schema | `DriveConfig` and `DriveState` are generated into `DRIVE_DEFINITIONS` by the script. As for ADLC (section 32), `src/schema/index.ts` does not serve them, so the `schema` bundle does not grow; the entry checks a loaded record at the first use. A test holds the schema and the check together. |
| `irreversible`, `prove` | Recorded and written into the brief. They enforce nothing: a gate does that (audit row 33). |
| Agreements | At most `maxAgreements` (default 20), checked by `open` and `agree`. |
| Questions | `escalate` creates a question for the planner; only its unit waits. `done` with open questions is refused. A person may answer it instead (`resolve`, 33.13). A pending entry without an item (`raisePending`) stops the whole job: nothing is dispatched until it is decided. |
| Brief | `invariants()` carries the job goal, definition of done, constraints, notes, `do_not`, the unit's brief path and verify command, and the modules' lines, so a plain `Brief` is complete. `driveBrief(state, brief)` adds the same facts as data (`brief.drive`) and merges the job's `do_not`. |
| Events | One new kind, `drive.changed`, with `{ceremony, data}`. A module's ceremony is recorded the same way, so a new ceremony does not change the frozen event list. |
| Facts | `drive(facts?)` takes the machine facts and the time as an argument (`now`, `freeDiskBytes`, `freeMemoryBytes`, `idleCpuPercent`). They are not stored. A missing fact reaches the module as missing. |

**Hook points.** Each rule module is one file, `src/methodologies/drive/<id>.ts`, that owns four types (`<Id>Unit`, `<Id>Job`, `<Id>Record`, `<Id>Config`: its fields in a unit, in the job, at the top of `ext.drive`, and its section `config.<id>`) and one `DriveModule` object. All four types and the object are already wired in, so a unit edits its own file and its own test only. The one shared file it changes is `src/schema/generated.ts`, by `pnpm schema:gen`; whoever merges runs the script again.

Every hook receives a `DriveContext`: `{state, drive, config, facts}`, where `drive` is the checked record. A hook never changes what it receives. Hooks run in the order `claims`, `usage`, `workspace`, `checks`, `review`.

| Hook | Called | Receives | Returns |
|---|---|---|---|
| `unit`, `job`, `record`, `config` | on every read of the record, and at `init` | a field check per own key | nothing, or what is wrong with the value |
| `defaults` | when the config is resolved | | the values of missing config keys |
| `hold` | before an item starts | context, item | nothing to let it start, or `{reason, fix, by?}`; `next()` reports it under `skipped` |
| `brief` | when a brief is made | context, item | lines for the brief |
| `roleFor` | when an item without a role is planned | context, item | a role id, or nothing; the first answer wins |
| `tokensOf` | before an item starts, when the job has a token budget (added by EGF3) | context, item | the tokens it is expected to use, or nothing; the first answer wins, else the planner guesses from the weight |
| `reservedTokens` | when work is planned | context | tokens to keep back for running units; the answers are added |
| `complete` | before a completion is accepted | context, item, handoff | violations; an error refuses the completion |
| `beforeDrop` | by the ceremony `drop`, before the item is dropped (added by EG8) | context, item, `{at}` | the new state, without what would hold the item; it may refuse by failing. Called for each item that goes (33.12) |
| `leavesWith` | by the ceremony `drop`, before `beforeDrop` (added by EGD) | context, item | ids of open items that cannot stay without it and are dropped with it |
| `settle` | after a completion, after each ceremony and before `close` is checked; before a ceremony too when an exit waits (not before `update`); after a decision (33.13) | context, `{at, exits, mayAdd, approved?}` | the new state; with no exits and without `mayAdd` a second call must change nothing |
| `close` | before the job closes | context | violations; an error refuses to close |
| `ceremonies` | by name, like the built-in ones | context, input, `{by, at}` | `{state, data?, warnings?}`; `data` goes into the event |
| `report` | by hosts | context | the module's section of the report |

What the hooks do not see: `hold` is not asked for question items (entry policies do not apply to them); the handoff carries no accounting, so a check of the model used belongs in `settle`, which may refuse by failing; `raiseBlocker` called past `complete()` is not an exit.

**Exits.** `settle` receives every item that stopped since the last time: `{item, how, by, at}`, where `how` is the verdict of the completion (`partial` included), `released`, `dropped` or `answered`. They are read from the events after the sequence number `ext.drive.settled`, so each exit is given exactly once, in order, whichever function caused it, also after the state was stored and loaded. When a module itself makes an item leave, the modules are called again in the same call. A `settled` above the last event is refused by name when the job settles: with it, later exits would pass unseen.

**Siblings of one plan.** `plan()` evaluates entry policies against its running state, the state with the items it has already started in this call, so `hold` sees an item that the same call has just started, and two units that claim the same path are not both started by one `next()`. Before, every item was judged against the state before the plan. This holds for a custom policy of any methodology.

**Out of scope:** the rules of the five modules, README, CHANGELOG and version.

### 33.4 EG4: claims and slots

Date: 2026-12-25. Branch `feat/drive-eg4`. The rule module `claims` decides which units may run side by side: by the paths they change and by the load they put on the machine. No new ceremony, event kind, export or stored record; `DriveUnit` and `DriveConfig` gain optional fields.

| Topic | Decision |
|---|---|
| Fields | Unit: `touches`, `touches_scope` (`unit`, the default, or `job`), `slot` (`heavy`, `light` or `alone`). `config.claims`: `heavySlots`, `lightSlots`, `minFreeMemoryBytes`, `minIdleCpuPercent`, `maxWaitMs`. A limit that is left out does not apply. |
| How long a claim lasts | While the unit is `in_progress`. Claims are read from the items and not stored, so done, partial, escalate, blocked, release and drop free them, also when the host calls the core function itself. |
| When paths clash | When they are equal or one is a folder that holds the other: `src/a` and `src/a/b.ts` clash, `src/a` and `src/ab.ts` do not. `./src/a`, `src/a/`, `src//a`, `src\a` and `src/x/../a` are one path. A path is cut before its first `*`, `?`, `{` or `@(`, `+(`, `!(`, so `src/*.ts` and `src/{a,b}.ts` claim `src`: too much rather than too little. A part with `[...]` is not cut, because `app/[id]` is also a plain folder name: it clashes with the same text, with each name the pattern fits, and with another part that has brackets. `.` claims the whole repository. Capitals count. An absolute path and a relative one never clash. |
| Scope `job` | The unit works on the branch it shares with the rest of the job. Two such units may share paths, and the brief of each names the other. A unit of scope `unit` clashes with both kinds. There is one shared branch per state. |
| Slots | `heavySlots` and `lightSlots` limit the running units of each class. A unit without a slot takes none. |
| First come, first served | A unit comes to the queue when its last dependency is done or when it is put back. Priority decides when a class has its turn; within the class the unit that came first takes it. Units that came at the same time stand by priority, then as added. The order holds for what the planner may choose from: a host that names a unit (`PlanOptions.items`) chooses itself, and the limits still apply. |
| `alone` | Waits until no other unit runs, and nothing starts beside it. While others run, a unit that came later does not start, named or not; one that came before it may. When nothing runs, it is looked at before everything that came later. Units without a slot count too. A question does not count, on either side: it is answered, and entry policies do not apply to it. |
| Who keeps a place | Only a unit that could start but for the others: not one with an open dependency or blocker, or one that lacks a machine fact. It holds others back only while something runs. So a job never stands still because of the queue. |
| Machine | Units with slot `heavy` or `alone` start only when the measured facts reach the configured minimum. A fact with a configured minimum that the host did not pass holds them, with a reason of its own. `light` units and units without a slot are not held by the machine. |
| Age limit | A light unit may pass a heavy one that waits for the machine, and a narrow claim may pass a wide one. After `maxWaitMs` this ends: the unit that waited goes first, later units that want its paths wait, and when it waits for the machine, later units with a slot wait as long as a unit with a slot runs. Without `facts.now` the age is unknown and nobody passes. |
| Who sees it | `next()` and `preview()` list the unit under `skipped` with reason `entry-policy` and `(held by "<id>")`. When the concurrency limit is reached the plan ends, and the held units behind it are not listed; while places stay free all of them are. `report().claims` always has all: `held` (`{id, by, reason}`), `slots` (used and limit) and `clashes`. |
| `clashes` | Two running units whose claims clash, because `update` changed the claims of a running unit. Reported and not refused: the work has already begun. |
| New hook `order` | `order(ctx, ready)` returns the ready items in the order the planner looks at them; the modules run one after the other. Afterwards the items that any module holds go last. Since 33.10 this no longer decides what starts (600 random jobs started the same units with and without it). It stays because a plan ends when its places are taken: with 150 of 300 units held, a plan that fills its places lists 2 KB of refusals with it and 18 KB without (the event itself is cut since EGF3, 33.10). `plannerOptions` passes the place as `priorityOf`. Without claims the order is as before: priority, then as added. |

**Known limits.** The facts are one measurement per call, so several heavy units may start on the same one; pass `max: 1` or set `heavySlots` where that matters. A unit that runs alone and is refused for another reason (budget, another module) keeps its place, so the others then run one after the other. An `update` cannot take a slot away, only change it.

**Out of scope:** a queue for single commands (the host's), waiting time in the usage records (EG5), free disk (EG6), several shared branches in one job.

### 33.5 EG5: usage and models

Date: 2026-12-25. Branch `feat/drive-eg5`. The rule module `usage`: what each run used, what the job is charged for it, and which models a role may run on. Input: rows 19, 22, 23 and 37 of the Shiftwork audit and the hooks of 33.3.

| Topic | Decision |
|---|---|
| Run | `ext.drive.runs[]`, one entry per run of an item, id `<item>#<n>`, in the order the runs ended. A run that reported has `line`, the number of its accounting line among the item's lines, and its figures stay in that line only. A run without a report has `role`, `startedAt`, `endedAt` and no line. Question items have runs too. |
| How a host reports | In the one call it already makes: the accounting line given to `complete()` may carry `run: {agent_id?, basis?, scope?, split?, toolUses?, waitedMs?, note?}` (type `DriveAccounting`). `drive` moves it to the run, so the stored line is a plain `Accounting`. A wrong field refuses the completion (`accounting-invalid`) and the unit stays in progress. |
| Scope | `segment` (default): the figures are this run's. `cumulative`: they are the agent's total so far; it needs an `agent_id`. The run keeps the reading in `total` and its line gets only the part that is new, so lines, metrics and the job's budget add up. 100k then 180k is 180k as cumulative and 280k as segments. |
| The largest reading counts | A cumulative reading below what the agent already has adds 0. The same rule holds for the duration, the tool calls and the waiting time of the run. |
| One agent, many units | The total belongs to the agent, not to the unit: an agent that goes on with another unit is charged there for the rest only. |
| Basis | `actual`, `estimated` or `unknown`. Left out: `actual`; `estimated` for a line marked `estimate`; `unknown` when such a line has 0 tokens. 0 tokens with another basis, or tokens with `unknown`, are refused. A line that is not `actual` keeps `estimate: true`, so the planner does not learn from it. |
| Unknown usage | Shown as `"unknown"` in the report, and charged to the job at its reservation: the unit's `estimate.tokens`, else the planner's guess (`estimateTokens`). A completion has the reservation in its line as a placeholder; a released run has no line (33.2) and keeps it in `reserved`. So a unit that dies again and again reaches the token budget. The duration of a released run is not charged. |
| Unknown, then resumed | When the same agent later gives a cumulative reading, that reading contains the unknown run. The run stays unknown, its reservation is given back and `coveredBy` names the later run. |
| One total | `split: "unknown"` says that `tokensIn` holds the whole total. The report then gives no input and output. |
| Ceremony `assign {item, agent_id?, model?, note?}` | Names who runs a unit in progress, so that a run that never reports is not anonymous and a wrong model is refused at the start. Optional; repeated for the same start it changes the entry. |
| Ceremony `usage {run, ...}` | Late or corrected usage of **one named run**; `run` is required. Sets figures, model, basis (`actual` when tokens are given), scope and the facts above. A released run gets its line now, and needs a model. The agent's later shares follow. Every line that was booked before and changes is an `accounting.corrected` event with the payload `correctAccounting` writes, also when a later cumulative reading changes it; the ceremony itself is in `drive.changed`. |
| `correctAccounting` (core) | One additive guard: without `line` it is refused (`invalid-input`) for an item that has an `item.released` event, because the item's last line may then belong to another run. With `line`, and for every item that was never released, it answers as before. It is not used by the ceremony: it refuses a share of 0 and does not know shares. |
| Models | `job.models[role]` lists the models the role may run on, compared exactly. Checked when a run ends, by `assign` and by `usage`. A role that is not listed may run on any. An unknown role or an empty list is refused by `open` and `update`. A refused completion can be repeated after `update` allows the model. |
| Estimate | `units[id].estimate` is for the whole unit, all runs together, and must be above 0. The report lists in `overEstimate` each unit whose known tokens or duration are more than `config.usage.overEstimate` times (default 2) the estimate; exactly twice is not flagged. Unknown runs do not count as use. |
| Planning | Running units keep their reservation back (`reservedTokens`). A unit with an estimate starts when the estimate fits what is left; the planner's guess from the weight counts only for a unit without one (hook `tokensOf`, passed on as `PlannerOptions.tokensOf`). A unit that does not fit is skipped with reason `budget`. |
| Stopped without an exit | A run named by `assign` whose item the host blocked or moved is closed as unknown at the item's next exit. |
| After the job ended | A unit that was running at a `cancel` may still complete. Core charges nothing then, so the module adds the run's share: tokens and duration, not the turn. |
| Brief | Two lines when known: the models allowed for the role, and the estimate with the factor. |
| `common/adlc/usage.ts` | Not used. Its records need an attempt identity and a provenance that `drive` does not have, and its `actual` against `estimated` test is one field here. |
| Files | `usage.ts` (fields, hooks, ceremonies, report), `usage-runs.ts` (the record and the shares), `usage-book.ts` (what is charged and corrected). |
| Known limits | `usage` needs an open job, as every ceremony but `open`; correct before `close`. The `item.completed` event keeps the figures as the host gave them (a cumulative reading, or 0), because core writes it. A cumulative line changed by `correctAccounting` directly is written again from the reading at that agent's next run; use the ceremony. |
| Out of scope | Prices; a check that `agent_id` is a real agent; a flag while the unit still runs; the type exports `DriveAccounting` and `DriveRun` from the entry, README and CHANGELOG (EGX). |

### 33.6 EG6: workspace and disk

Date: 2026-12-25. Rows 54 and 55 of the Shiftwork audit. The module says which paths may be deleted and records what the host did. It never touches the disk. Who runs the plan, and when, is owner question Q6 and changes nothing here.

| Topic | Decision |
|---|---|
| Fields | Unit: `workspace: [{path, kind}]`, kind `temp`, `build`, `worktree` or `evidence`. Job: `workspace_root`. Record: `ext.drive.cleanup`, by item. Config: `workspace.minFreeDiskBytes`. |
| The root | Absolute, at least two folders deep, and not inside `.git` or `.workflow` (nor `git~1`, a short name on Windows). A job that declares a path needs one. Moving it away from under declared paths is refused. |
| A path | Absolute, strictly below the root, written with `/`. Refused, not repaired: `.`, `..`, an empty part, a part that ends in a dot or a space, `\`, control and invisible characters, and below the root anything but letters, digits and `. _ + @ = , -` (so no wildcard, no variable, no second spelling in Unicode), a leading `-`, and the parts `.git` and `.workflow`. |
| One owner | A path belongs to one entry of one unit for the whole job. The same path, or one that holds another, is refused, upper and lower case taken as equal. One exception: a unit's own `temp` and `build` paths may lie in its own `worktree`. So evidence never lies in a folder that can go. A folder that two units use is declared by one of them. |
| What must not be lost | Refused: a path of any kind that holds `job.repo`; a `temp` or `build` path that holds a unit's `brief_path` or a `ref` that any unit has handed off, unless the path is kept. A completion that hands off such a ref is refused, and evidence cannot be turned into `temp` later. |
| Free texts | `job.repo`, `brief_path` and `produced[].ref` are the texts compared; all go through `placesBelow` in `workspace-text.ts`. It answers with every place below the root that the text may name: with `//`, `.` and `..` worked out, as POSIX, Windows and a URL read them; `file:` with or without a host; percent codes; `\`; case and Unicode form; an absolute path in the middle of a text; a relative path from the root, the folders above it, the repository and the unit's own worktrees; `~` and `$NAME` as any folder. In doubt the text counts as pointing there: a refusal can be answered by another path, a deletion cannot. A text above 4096 characters is refused. |
| When it is checked | After every ceremony and completion (the call is refused as a whole), and again each time the plan is made, so an edited state file cannot put a foreign path into it. |
| When a path may go | `temp` and `build`: the unit is done or dropped, or it waits after `partial` or a release. `worktree`: only when the unit is done or dropped, because the worktree of an unfinished unit may hold the only copy of its work, and only when no open review covers the unit. The worktree of a dropped unit waits only for a review that already runs. A review that ended `partial` is still open; `done` or a drop of the review frees the worktree. After `blocked`, `escalate` and `rework` nothing is offered. A unit that never ran has left nothing, except the `temp` and `build` paths of a dropped one (33.16). `evidence` is never offered. |
| Started again | A unit in progress is in no plan. Its brief lists its paths and says which were deleted after an earlier run. At its next end a deleted path is offered again; a kept one stays kept. `ext.drive.cleanup` holds the number of the run it is about, so what was recorded about an earlier run no longer counts, however the later one ended. |
| The plan | `report().workspace` is `{remove, kept, removedBytes}`; `remove` is the plan, `[{item, path, kind}]`, inner paths first. A worktree waits while something in it is kept. |
| The answer | Ceremony `cleanup {results: [{item, path, outcome, bytes?, reason?}]}` (`facilitate`). `removed` needs `bytes` (0 when nothing was there) and is accepted only for a path that may go now; `kept` needs a `reason` and may come early. The event is `drive.changed`. One wrong result refuses the call. A kept path may be reported as removed later. |
| `done` and cleaning | A unit is not refused `done` while its paths exist: deleting before the completion is accepted would take the files from a worker that still needs them. The duty starts at `done`, and `close` is refused while the plan is not empty. A worktree counts too. |
| Disk | With `minFreeDiskBytes` set, nothing starts below it, and nothing starts when `freeDiskBytes` is missing or not a finite number. Without it the module does not ask. There is no built-in minimum. Question items are not held (33.3). |

**What the host must check itself, for each path, just before it deletes:** the real path of its parent still lies below the real path of the root (links, mounts); the path is not a link; no process uses it; it holds no file under version control that is not saved elsewhere, no state file and no brief; a worktree is clean and merged. It makes the plan, deletes and reports under the same state lock as `next()`, so no unit starts in between. When a check fails it reports `kept` with the reason, or gives no answer yet.

**Known limits.** Taking an entry out with `update` ends its duty. A cancelled job still lists its plan but takes no answers: clean first. A path that another unit uses without declaring it is not seen, except by a review that names the unit in `reviews`; before the rule has opened that review, the worktree is offered. Not compared: `job.files`, `touches`, commands, notes. Not seen in a free text: links and mounts (`/tmp` for `/private/tmp`), short names of Windows, a path relative to another folder than those above.

**Out of scope:** measuring sizes, reading the disk, deleting, README and CHANGELOG.

### 33.7 EG7: checks, the definition of done, and what the units report back

Date: 2026-12-25. Branch `feat/drive-eg7`. Input: rows 57 and 60 of the Shiftwork audit. The module `checks` has three topics, one file each: `check-results.ts`, `done-rows.ts`, `feedback.ts`; `checks.ts` joins them. The engine runs nothing: it says what must run and judges what the host recorded.

| Topic | Decision |
|---|---|
| Which tree | A new fact, `drive({ tree })`: the hash of the tree the call is about. At a completion it is the unit's tree, at `close` the job's, at `next()` the tree the units start from. The host measures it, so a worker cannot claim another one. It is any text and is compared as it is. A missing tree never passes: a unit that names checks cannot finish without it. |
| Named checks | `job.checks` is a map from name to `{command, checker?}`. `unit.checks` names what the unit must pass, `job.close_checks` what the job must pass on its last tree. A name that is not in `job.checks` is refused by `open`, `add` and `update`. |
| Recording | Ceremony `check {check, tree, passed, mutants?}`, by the planner or a human as all ceremonies of `drive`; a worker does not record its own pass. |
| What a result answers for | One check, one tree, one command. After the command of a check changes, its old results no longer count. `ext.drive.check_results` keeps one entry per check and tree, also for earlier trees, so going back to one asks for nothing again; every run is in the events. |
| Not asked twice | `report().checks.tree` lists for the tree of the call what is `due`, `passed` and `failed`. A check with a result is never due again on that tree, a failed one included: the way out is another tree. The brief of a unit says when a check has already passed on the tree it starts from. |
| Failed, then passed, on one tree | The last run counts. The call answers with the warning `drive-check-unstable`, and `report().checks.unstable` keeps showing the check with its runs and failures. |
| Checkers | A check with `checker: true` counts only with `mutants: {made, caught}` on the same tree. None made is no mutation run: it is still due. Some made and none caught is a failure. A part caught passes, and the figures stay visible. The mutation run may be recorded later without `passed`; it is then no further run of the check. A later run on the same tree keeps it. |
| At a completion | `done` and `needs-review` are refused until every named check has passed on the tree. The other verdicts need no check. |
| How often each check will run | `report().checks.plan`: `{name, command, runs, recorded}`. `runs` counts one run for each open unit that names the check and one for the close. The run at the close is left out only when no unit is open and the tree of the call has its result; until then the last tree does not exist. It is an upper bound: two units may end on one tree. `preview()` is core and knows no checks, so a host shows both. |
| Definition of done | `job.done_rows` is a map from id to `{text, n, of, value?, closes?}`: the row is at `n` of `of`, `value` says it in words, `closes` names the item that ends it. Ceremony `measure {row, n, value?, closes?}` says where it stands; an old `value` does not outlive a new `n`. The total and the text change only with `update`. |
| A row that nobody closes | An open row whose item is done or dropped, or that names none, is shown as `stuck` with the reason. Dropping the item is not refused. |
| Lessons | Lessons of a handoff are raised as before. Ceremony `feedback {item, lessons?, brought_nothing?}` takes the report fields apart from a completion. |
| `brought_nothing` | Checks, rules or steps that were of no use, kept in `ext.drive.brought_nothing` with ids `N1`, `N2`. |
| Answers | Ceremony `answer {adopt?, dismiss?, brought_nothing?: [{id, answer, because, unit?}]}`. The answer is `done`, `unit` (names the item that will change it) or `no`; `because` is required. Each entry is answered once. An adopted lesson becomes a working agreement only through `agree`. |
| What holds the close | Every raised lesson, every open `brought_nothing` entry, every row that is not met and every close check without a pass on the tree, all named in one refusal. `cancel` closes anyway. |
| Units that say nothing | With `config.checks.feedback: true` each finished unit must answer both fields, and an empty list is an answer. Without the setting a missing field holds nothing. An empty `lessons` list in a handoff leaves no trace in the state, so such a unit answers with `feedback`. Dropped units and questions owe nothing. |
| Out of scope | `lessons` and `brought_nothing` as fields of the core `Handoff`; the reason of a dismissed lesson; raising an entry that two units name; a hash check of the format; README, CHANGELOG, size budgets. |

### 33.8 EG8: review per batch

Date: 2026-12-25. Audit rows 31, 32 and 59. One review unit covers a list of finished units; a rule opens it, or the planner plans it.

| Topic | Decision |
|---|---|
| A review | A unit whose `reviews` names at least one item. No other mark exists. An unknown item, the review itself, or a unit that waits for the review is refused by name when the record is written, also while the review runs. A question cannot be a review. |
| A merge | A unit that ends as `done` (`needs-review` included): from then on other units build on it. The engine does not see the host's merge. Questions and reviews are no merges; the fix of a finding is one. |
| When one opens | `config.review.everyMerges` finished units without a review, or `everyMs` since the oldest of them finished. Both may be set; with neither, nothing opens by itself. The rule is asked when an item stops (a completion, release, drop or answer) and after a decision, so a quiet job opens nothing. It is not asked by `close`, which would then refuse the job for a review that nobody stored (33.13). For a quiet job, `report().review.due` answers for the time in the facts, and the ceremony `review` opens it. |
| What it covers | Every finished unit without a review at that moment, so the limit opens one review. It opens more only when no single role may review all of them: each takes the units one role may do, and units that no role may do share the last one, which is held without holding the others. A unit that finishes later goes into the next batch. Several reviews may be open at once. The covered units are derived from the items and `reviews`. |
| Its item | Id `review-<n>`, the next free number; it depends on its units, so the brief carries their handoffs. It has the highest priority after questions: put last, it would start when all the work it should steer is over. |
| A planned review | Its units are added to `dependsOn`, so the graph orders it and `preview` shows it. A unit that `update` takes out of `reviews` leaves `dependsOn` too, also when the planner had listed it in both; other dependencies stay. The rule opens no second review for a unit that a planned one covers. |
| Who may review | A role with the capability `review` that started, finished or gave back no run of a unit in the list, reworks included. Without a named role the first such role is chosen. When there is none the review is held, and the reason names the role and the units. It is checked again when the review ends, because `update` may have added units. |
| Agents | An `agent_id` (33.5) that has a run on a unit of the review, finished or not, may not do the review under any role. Refused at `assign`, by an `update` that adds such a unit, and when the review ends as done; it may still give the review back. A unit that finishes while its review runs is accepted, and the end of the review decides. The brief names the agents that may not take it. Without ids only the role counts. |
| A closed unit | What a finished or dropped unit reviews cannot change: a finished unit does not become a review, and a review takes no units after its end. |
| End of a review | `done` is refused while a unit in the list is open, and so is the approval of a review that waits at a gate (33.13). `rework` is refused: it would send back the review, not the unit. |
| Findings | Each follow-up of a review names at least one of its units in `affects`; otherwise the completion is refused. `report().review.findings` lists them with their status. A finding that is dropped stays in the report as dropped; the drop carries the reason. |
| A dropped unit | The ceremony `drop` takes the unit out of its waiting reviews first, through the new hook `beforeDrop`, because 33.2 refuses to drop an item that others depend on. When all units of a review are dropped, the review is dropped in the same call. If other open items depend on that review, the drop asks for a choice for them too (33.12). A blocked review goes at the first change after its blocker is cleared. A running review ends by itself. |
| A dropped review | Dropping a review by hand is a decision with a reason: the units finished before it are not offered again. Units that finish after it are. |
| Close | With a rule configured, `close` refuses while a finished unit has no review and names it. The ceremony `review` opens the last one; `cancel` does not ask. |
| Schema | `ReviewConfig` gains `everyMerges` and `everyMs`. `ext.drive.review_links` keeps, for each review, the units its dependencies were last set from; the rows "A planned review" and "A closed unit" need it. There is no new event kind. |
| Files | `review.ts` (fields and hooks), `review-units.ts`, `review-open.ts`, `review-who.ts`, `review-graph.ts`. |
| Known limits | An agent named only later, by the ceremony `usage` on a review that has ended, is not judged. With a gate on `work`, the approval opens a due review only when `decide` receives the methodology (33.13); without it the review opens at the next exit or decision, `report().review.due` shows it and the ceremony `review` opens it at once. A unit taken out of an open review waits for a review again. |
| Out of scope | A check that an `agent_id` is a real agent. Splitting a batch by size or topic. |

### 33.9 EG9: two old faults of the core (the way back from a review, the state lock)

Date: 2026-12-25. Both faults are in every release up to 1.4.2 and were reproduced at `bb16a7e` with failing tests. No `state.json` field, schema document, event kind, error code, export or CLI verb changes; the behaviour below does.

| Topic | Decision |
|---|---|
| What was wrong: a review lost its place | A reviewer who ended with `escalate` or `blocked` got the item back as `todo` instead of `review`. In Scrum the planner then pulled the finished work into `in_progress` again instead of into its review; Kanban and Waterfall kept the stage but showed and planned a waiting review as open work. |
| The rule now | An item whose run ends without completing waits where its last dispatch took it from, `review` included. `queueOf` in `core/items/requeue.ts` is the one answer for `partial`, `escalate`, `releaseItem` and `clearBlocker`. This replaces the last clause of the "Out of scope" row of 33.2. The role is kept, as before. |
| Several blockers | Only clearing the last open one moves the item, whatever the order. An item blocked again after its return goes back to the same place each time. |
| Cleared after the item was moved on | Found on the way: `clearBlocker` moved the item even when it was no longer blocked. An item that Scrum's `uncommit` had put back in the backlog jumped into the sprint stage, and a restarted item was taken from its worker. Now the blocker is closed and the item stays (`transition: null` in the event). |
| Moved between stages while blocked | The status before the block counts, not the last transition; before, such an item stayed `blocked` with no open blocker. |
| Experimentation, Investigation | Unchanged. Experimentation refuses both verdicts and its validation is a ceremony, not a dispatch; Investigation has no review stage. |
| States already written | An item blocked in review by an older release returns to its review when it is cleared. One that an older release already returned as `todo` is not repaired. |
| What was wrong: the lock | `withStateLock` deleted `state.lock` at its end without looking whose it was. A holder slower than `staleMs` so deleted the lock of the process that had taken it over, a third process came in, and the slow holder's `saveState` overwrote the others' work without a word. Two processes that found the same stale lock could also both get it: the second deleted the first one's new lock. |
| Whose lock it is | Each holder writes its own mark (pid, time, random part) into the file. Only the content decides; an older release's lock is content like any other. |
| One remover at a time | Removing a lock, at the end or because it is stale, first creates `state.lock.<hash of the content>` (`open wx`), then reads the lock again, and only then deletes it. So a lock is deleted only by the one process that has just seen that very lock. This closes the gap between stat and unlink that the README lists as a known limitation. |
| A write after the lock was lost | `saveState`, `saveBrief` and `saveHandoff` called inside `withStateLock` rename their file into place while they hold the same claim, so nobody can take the lock over during the write. When the lock is gone or another's, they fail `invalid-input` and write nothing; the caller runs the command again from the current state. A lock file that was deleted counts as lost: another process may have come and gone. |
| No new argument | The holder is found through `AsyncLocalStorage`, by the real path of `.workflow/`, so the SDK snippet and the CLI are protected as they are. Outside `withStateLock` the functions write as before. |
| Left open | No heartbeat: a command longer than `staleMs` may still lose the lock, but now it is told. A process that dies between claim and delete leaves the claim: the lock is then not taken over by itself and the error names the file to delete by hand; the leftover claim does no harm. An older release running beside this one still deletes any lock. SDK code that writes `state.json` by its own means under `withStateLock` is not checked. |
| Files | The lock is `src/adapters/lock.ts`, the two path helpers `src/adapters/paths.ts`; `file.ts` exports them as before. |
| Out of scope | README (the "Stale lock takeover" limitation is outdated) and CHANGELOG, size budgets; a pending gate decision that survives when a blocker is raised on an item that awaits a human (fixed in 33.13). |

### 33.10 EGP: an item that is held back uses no place

Date: 2026-12-25. Branch `feat/drive-egp`. Found by EG8 and EG4; the fault is in every release up to 1.4.2 and in every methodology with a concurrency or role cap. No `state.json` field, schema document, event kind, error code, export or CLI change.

| Topic | Decision |
|---|---|
| What was wrong | ex-flow applied the caps before the planner asked whether an item may start, and the planner looked only at ex-flow's first batch. An item refused afterwards (entry policy, WIP limit, role cap, budget) had used a place: with a cap of 1 and a held item first, `next()` started nothing, at every call. In Scrum a full `in_progress` stage could keep a finished item from its review. |
| Where the cap lives | In the loop of `plan()`, which counts the items that start (`core/planner.ts`); it did so before, but saw too few items. ex-flow gives the order. `core/dispatch-order.ts` asks it. |
| How | The planner goes through ex-flow's first batch as before. At the first item that is refused it asks ex-flow for the order of all ready items, and goes on with those it has not looked at until the places are taken. A plan without a refusal so costs and answers as before, `reason`, `skipped`, order and event `metrics` included. |
| Not ready, but in the first batch | Found on the way: when A runs or is dropped, B waits for A and C waits for B, then C reached ex-flow without its dependency and used a place. It now uses none. It never started, and does not now. |
| Order | The next ready item in the planner's order takes the place; a cap never moves a later item before it. The whole order is asked for with a cap that leaves room for all, because ex-flow breaks ties in another way without a cap. |
| Named items | They are looked at in that order too, instead of through ex-flow's later batches (replaces the last sentence of "Whole graph" in 33.1). An item nobody named uses no place. The set of named items that starts changes only where the old order let a later one pass an earlier one or left a place empty. |
| `skipped`, `reason` | Every item that is looked at and refused is listed, so a plan with refusals may list more than the cap. When the places are taken the plan ends with `wip-full`, where it said `policy-blocked` before with places left empty. |
| Refusals in the event (EGF3) | The plan's answer always names every refusal. A methodology may ask for a short record (`PlannerOptions.shortRecord`; `drive` does): the `planner.resolved` event then holds the first 5 refusals in full and, only when it was cut, `skippedCount`, the number of all by reason. A plan that starts nothing and says the same as the event right before it (reason, shown ids and their reasons, counts) writes no event and returns the state it was given, so a host may poll without growing the file. The five built-in methodologies keep the full event of every plan: Kanban counts them, and their payload is published. |
| What a reader of short events loses | The ids and details of refusals after the fifth; how often a host asked in vain, and when, after the first time; a change of only the detail (a measured number, who holds the unit) or of only the ids that are not shown. `preview()` and `report()` answer for the present state. |
| `metrics` in the event | Still ex-flow's numbers for the whole graph under the caps, as if every item could start. |
| Aging | Unchanged. Kanban counts one round for every `planner.resolved` since the card entered its column, a refused card included: it did wait. Such a card rises in the order and is looked at first, but no longer costs the others a place. ex-flow's own deferral counts live inside one call and do not carry over. |
| Cost | 300 units: no measurable change without a refusal. With 290 of 300 units held and places free, one `next()` takes about 2.7 ms instead of 1.5, and its event holds all 290 reasons (31 KB instead of 1.5; under 1 KB with a short record). |
| Out of scope | A bound on the events of the built-in methodologies; a smarter choice among items that exclude each other. |

### 33.11 EGF1: the review's findings in the core (what a release or a drop must also reach)

Date: 2026-12-25. Input: the review of the core at `8d52186`. Each finding was reproduced at `252ff24` with a failing test. One cause behind the first three: `releaseItem` and `dropItem` did not reach a methodology's own bookkeeping and guards. No `state.json` field, schema document, event kind, error code, runtime export or CLI verb changes.

| Topic | Decision |
|---|---|
| The hook | `Methodology.afterLeave?(state, itemId, exit, now)`, optional, called by `releaseItem` and `dropItem` after the item has left and its events are written; it returns the state. `exit` (type `LeaveExit`) is `{run, charged}`: `run` says that a run ended whose usage nobody knows, `charged` that the open iteration has already paid its turn. A methodology charges only when `run && !charged`, so nothing is paid twice. This replaces the row "`afterComplete` after a release" of 33.2; `afterComplete` itself is still the hook of `complete()` only. |
| Waterfall | The core sees only committed items. An item added after kickoff, its questions and its follow-ups join the phase's `committed` list with the first run that ends, by completion or by release, and that run is charged. Before, such an item could be released and restarted without end under a turns budget. |
| `drive` | The same gap existed for an item added past the ceremonies and released with the core function: it never joined the job. It now joins the job's iteration and is charged one turn. The hook does only that: the modules still read the exit from the events at the next completion or ceremony (33.3), once. |
| Investigation | A release that uses the last of the budget closes the investigation as `partial` does: outcome `stopped`, the same reason, its open items dropped. Before, it stayed in `observe` with nothing to start. |
| Scrum, Kanban, Experimentation | No hook. In Scrum every item that can start belongs to the sprint, so the core charges it; the exhausted sprint stays `closing` until `review` or `cancel` (33.2). Kanban has no iteration. Experimentation refuses both calls for a candidate's item, and no other item of it can start. |
| Investigation: what cannot be dropped | While the investigation is open, `item.drop` is refused (`rule-violation`, rule `investigation-item-drop`) for its question and for the active experiment. The way out is named: the ceremony `stop`, which drops both. Other items, and everything before `intake`, can be dropped. |
| Investigation: question already dropped | Possible in an older state or through `moveItem`, which no rule sees. Run to the end: the investigation can still be concluded and ends `resolved`, its iteration `completed`, and the question item stays `dropped`, because a dropped item cannot move. The outcome is the record (`ext.investigation.outcome`), not the status of the item. Not repaired. |
| Scrum: questions and their work | `questionsOf` in `scrum/questions.ts` is the one answer to "which open questions go with these items": those raised by them or by such a question in turn, and those they wait for. `closeSprint` carries them to the backlog and `plan` and `commit` bring them back. Before, a question about a question stayed in the closed sprint and blocked its parents for ever; the next plan of the parent now repairs such a state too. The question of an uncommitted item is carried as well. |
| Scrum: questions nobody waits for | When a sprint closes, an open question of that sprint whose work was dropped, or finished without it, and that no open item waits for, is dropped (`item.dropped` by `system`, with the reason). Until then it can be answered or dropped by hand. A question that is running or holds an unrecorded run, was committed by itself or names no parent is carried instead. |
| `dropItem` and a hidden run | An item in progress is refused, but one taken out of its run by `raiseBlocker` or `raisePending` could be dropped with no trace of the run. The drop now records it as a release does: `item.released` (usage unknown) before `item.dropped`, one turn, `afterLeave` with `run: true`. It is not refused, because the only way out would be `clearBlocker`, which hides the run too. A run that its own completion ended (`blocked`, a human gate) is recorded already and not counted again. |
| The state lock: a late write | A write that starts after its `withStateLock` has ended is still refused, as since 33.9, but the error now says so and asks to await the write. Before, it blamed another process or a deleted file. |
| Random sequences | `test/random-sequences.e2e.test.ts` walks Investigation and Experimentation at random with fixed seeds, in under a second. After each step: `preview` equals `next`, also after a JSON round trip; every ended run costs one turn; an open investigation keeps its question and a startable experiment; a candidate's item is dropped only when its candidate has ended. |

| Out of scope | Closing a sprint over a running item still ends the run without a record (older than 33). Two more older faults named here at first, `raiseBlocker` then `clearBlocker` and a late Waterfall item that names the open phase itself, are fixed in 33.12. The claim that a killed process leaves behind (README). |

### 33.12 EGD: what happens to the items that wait for a dropped one

Date: 2026-12-25. Owner decision (question Q1 of the Shiftwork audit): whoever drops an item that others wait for says what happens to them; there is no silent default. Also here: finding S4 of the drive review and two older faults of 33.11. No `state.json` field, schema document, event kind, error code, runtime export or CLI verb changes.

| Topic | Decision |
|---|---|
| The choice | `dropItem(state, m, { item, by, reason, dependents })`, and the ceremony `drop` of `drive` with the same field. `dependents` is `"release"`, `"drop"` or `"keep"` for all, or an object with one of them per item id: `{ "B": "release", "C": "drop" }`. Type `DependentsChoice`. Without it, or when an open dependent is left out, the drop is refused (`invalid-transition`) and names those items. Done and dropped dependents need no choice. |
| `release` | The dropped id leaves `dependsOn`, as an `item.edit` that the methodology's rules see. The item's brief says in `invariants`: `Starts without the result of "A" (title), dropped: reason`. The line is read from the event, so the state gains no field. |
| `drop` | The item is dropped with the same reason, and so is what waits for it in turn, unless that item is named with another choice. Each one is a drop of its own: `item.drop` for the rules, its blockers and decisions closed, a hidden run recorded, `afterLeave`. |
| `keep` | Nothing changes: only `done` satisfies a dependency. `next()` and `preview()` name the item in `skipped` with reason `dependency` until `editItem` changes its `dependsOn`; `held` of `preview()` lists it and what waits behind it. The `planner.resolved` event does not repeat it, because no plan changes it. An item that came to wait for a dropped one past `dropItem` (`moveItem`, `editItem`) is in `held` only, as before. |
| All or nothing | An item in progress that would be dropped refuses the whole call and is named; so does a rule that refuses one of the steps. A choice for an item that the drop does not reach is `invalid-input`: it is a typing error or an outdated plan. |
| The event | `item.dropped` holds, where they apply, `dependents` (the choice made for each open item that waited) and `with` (the item it was dropped with). |
| Questions and follow-ups | Open questions stay and are named in a `dropped-item-questions` warning, now for each item that left. Follow-ups are items of their own; only `dependsOn` ties them. |
| `drive`: the modules | Each item that goes passes `beforeDrop`, and `settle` sees each exit once, so waiting reviews, usage, workspace duties and done rows follow a chain as they follow one unit. Claims need nothing: only running units hold them. |
| `drive`: reviews | A waiting review that lists the unit needs no choice; the unit leaves it (33.8). A review whose last unit goes, and that others wait for, goes in the same call (hook `leavesWith`), and those others need a choice. A running review is left alone. |
| `drive`: close and cancel | `close` names a kept unit with the dropped one it waits for. Cancelling a job leaves its open units as they are; a closed job takes no drop. |
| S4: work that could never start | `open` and `add` refuse a unit, and a completion refuses a follow-up (rule `drive-dropped-dependency`), whose `dependsOn` holds a dropped item, and name it. They take no choice: nothing waits yet, so the caller leaves the id out. Only in `drive`: in the other methodologies `addItem` answers as before. |
| Older fault: Waterfall charged twice | A late item whose own `iteration` names the open phase was charged by the core and again when it joined `committed`. Now it only joins. |
| Older fault: `clearBlocker` hid a run | An item taken out of its run by `raiseBlocker` went back to its queue with no trace of the run. When its last blocker is cleared, the run is now recorded as a release does: `item.released` (usage unknown, the blocker's reason) and one turn. |
| `clearBlocker(..., note?, methodology?)` | The new last argument is needed for `afterLeave` (a late Waterfall item, an Investigation at the end of its budget); `exwf unblock` passes it. Without it the core still records and charges what it sees; an Investigation whose budget that uses up is not closed at once, and `observe` then names `stop`. Experimentation counts such a run for its candidate. |

| Out of scope | A decision (`raisePending` past `complete()`, then `decide`) still ends a run without a record; a drop records it. CLI verbs for drop and release. |

| Out of scope | `raiseBlocker` then `clearBlocker` still ends a run without a record, also when the item is dropped afterwards, and so does closing a sprint over a running item (both older than 33). A Waterfall item added after kickoff whose own `iteration` names the open phase is charged twice by its first completion (older fault, a release charges it once). The claim that a killed process leaves behind (README). |

### 33.13 EGV1: a person answers a question, and what a decision ends

Date: 2026-12-25. Gap 1 of the bantamkit specification (section 10), note N8 of the drive review, and two older faults of the core. One new event kind, `item.answered`; no `state.json` field, schema document, error code, runtime export or CLI change.

| Topic | Decision |
|---|---|
| `resolve {item, text, by}` | A person answers a question item. It is done at once: no run, no accounting line, no charge, and no model is asked for. Before, only a completion could end it, which needs an allowed model and usage, and charged the reservation when the usage was unknown. |
| `by` | Any name. It is the author of the events and no role is looked up, so this is the one ceremony without a capability. The engine cannot see whether `by` is a person: the host must offer it to people only. |
| Where the answer goes | The event `item.answered` `{id, text}`. The brief of each item that depends on the question has it in `upstream`, as the handoff of a question: `{item, produced: [], notes: <text>}`. It replaces what an unfinished run of the question handed off before. `drive.changed` names the item only, so the text is stored once. |
| Refused by name | An item that is no question (`invalid-input`), a question that is done or dropped (`invalid-transition`), an empty `text` or `by` (`invalid-input`), a job that is closed. |
| A question in progress | Refused; the way out is named: `release` it, then answer. An agent is working on it and costs something, so its run must be recorded and the host must stop it. A drop has the same rule (33.2). A question that waits, also blocked, at a decision or behind a dependency, can be answered; its blockers and decisions close with it, and a run that was stopped past `complete()` is recorded as a drop records it. |
| Several questions | A unit starts when the last question it depends on is answered. An answer is an exit (`answered`), so the modules settle and a review that is due by time opens. |
| Review after a decision (N8) | `drive` has an `afterDecide`: after each decision the job settles and the review rule is asked. `settle` receives `mayAdd`, which says whether a module may add work: true after an exit or a decision, false while `close` runs and while an earlier exit is settled before a ceremony. In the second case the rule is asked after the ceremony. So neither `close` nor the ceremony `review` is refused because of a review that was opened in the same call and never stored. |
| Approving a review | An approval that finishes a review is refused, as its completion would be, while one of its units is open, or when its role or agent worked on one of them: `update` may have changed the list while it waited. The way out is to reject. |
| Older fault: a decision hid a run | `raisePending` on an item in progress, then `decide`, ended the run with no trace. `decide` now records it as `clearBlocker` does (33.12): `item.released` (usage unknown, the question as the reason), one turn, `afterLeave`. A rejection that blocks the item is not counted again when the blocker is cleared. |
| A decision that is no gate | In the core it moves no item, as before (changed in 33.15). In `drive` nobody else would, so the unit goes back to where its run was started from, whatever was decided, once no other decision about it is open. |
| Older fault: blocked while it waited for a decision | `clearBlocker` made such an item `todo` while its decision was still open. It could then finish, and the decision could no longer be approved: only a rejection was possible, which blocked the finished item. It now waits for its decision again. In every methodology. |
| Random walk | `test/drive-random.test.ts` also takes `resolve`, core `releaseItem`, `raiseBlocker`, `clearBlocker`, `raisePending` and `decide`, drops with each choice for what waits, other spellings of `job.repo`, and a cancel with completions after it. It found the last fault above and the approval of a review over an open unit. |
| Known limits | A host that calls `decide` without the methodology gets the record of the run, but no settling until the next exit or ceremony, and a unit stopped by a decision that is no gate stays in `awaiting_human` (changed in 33.15). Two open gate decisions about one item: approving the first may finish it (changed in 33.15). The note of a decision is in its event, not in a brief. |
| Out of scope | `resolve` for the other methodologies and the CLI, README and CHANGELOG, size budgets. |

### 33.14 EGV2: a job that began elsewhere, a schema for `drive`, type exports

Date: 2026-12-25. Branch `feat/drive-egv2`. Input: section 10, gaps 2 to 4, of the plan for `drive` in a host (the bantamkit specification). A host that moves a job into `drive` wrote accounting lines, spent, runs, `settled` and events by hand; it repeated rules that live here. New runtime exports: `importDrive` (`ex-workflow/drive`) and `driveStateSchema` (`ex-workflow/schema`). No event kind, error code, state field or CLI change.

| Topic | Decision |
|---|---|
| The call | `importDrive({job, units, config?, budget?, agreements?, runs?, handoffs?, lessons?, questions?, now, by?})` answers `{state, notes}`. It is pure: the same input gives the same bytes, the input is not changed or shared, and a refusal gives no state. `by` is `planner` when left out. |
| How | The job is opened with the ceremony `open`; then every past run is started and completed through `complete()` (or the ceremony `release`), in the order of time. So ids, lines, shares of a cumulative reading, evidence, spent and `settled` come from the code that makes them in a live job. A test walks a job by normal calls and compares. |
| What differs from a walked state | The events `planner.resolved` and `drive.changed` of the walk are missing (a drop and a lost run write theirs), one `drive.changed` with ceremony `import` stands at the end, and so event numbers and `settled` differ. Unknown usage is reserved at 0. A follow-up is a unit like any other: the event of its finder does not name it, and `parent` and tags are what the caller gives. An answered escalation is `partial` (below). A question's `item.added` event has no parent; the item has. |
| Units | `{item, unit?, status, reason?}`, `status` one of `todo`, `blocked`, `done`, `dropped`, and required: a unit without one would be started again unseen. A unit that was running is `todo`. The given status stands at the end whatever the runs say. A `done` unit whose runs do not end it is moved to `done` and noted. A question may name its parent although the parent waits for it. |
| Runs | The fields of the ceremony `usage` (33.5), with `item`, `role?`, `startedAt?` and `endedAt`. One total is `tokensIn` with `split: "unknown"`. Runs may be listed in any order; the order of their ends counts. |
| Runs that overlap on one unit | A start that lies before the end of the unit's run before, or after its own end, is moved to that end and noted. A run that ends after `now` is refused. |
| Usage not known | Such a run is `unknown` as in 33.5, but charged nothing: the budget holds what was spent, and a guess for each old run could end the job at its first call. It costs its turn, and its duration when that is known. `usage {run, ...}` still takes late figures. Without tokens, duration and handoff, and when it does not finish the unit, a run is a lost one: it is released. |
| Handoffs | A handoff as `complete()` takes it, every field but `item` optional, without follow-ups. A unit's handoffs belong to its last runs in order, because a tool that keeps only some keeps the newest. More handoffs than runs is refused: a run with only `item` and `endedAt` says that nothing else is known. |
| Verdicts | Only the last run of a `done` unit can end it. A `done` of any other run is recorded as `partial`, because a finished unit cannot start again in `drive`; so is an `escalate`, unless it is the last word of an open unit and no question about it is listed: then it raises its question as always. Both are noted. |
| Questions and lessons | `questions: [{text, item?}]` are the open ones: `<item>-q<n>` or `question-<n>`, for the role that takes escalations. The open unit it names waits for it. `lessons: [{text, scope, item?, status?, at?}]`; `raised` when left out, and then it holds the close as always. |
| The past is not judged | A model that `job.models` does not allow, a check without a result, a `done` with open questions, a review by the wrong role or agent, limits on parallel work: kept. The first three and a review by the wrong role are noted. No review opens during the import. |
| What is refused | Everything else a normal call refuses, with its code and text: unknown keys, items and roles, bad ids, figures and verdicts, a cycle, the agreement limit, workspace paths. Also a dropped unit that an open one waits for: the caller drops the dependency or the unit. |
| Afterwards | The job is as old as its oldest run or lesson. With `checks.feedback` the units finished before the import count as asked; with a review rule they still need a review: the next unit that ends opens it, or the ceremony `review`. A resumed agent is charged only for what its old readings do not hold. |
| Notes | Sentences, one per kind, that name the runs or units: `usage not known, so nothing is charged: A#1, B#2`. They are also in the event. |
| `driveStateSchema` | `workflowStateSchema` with `drive` as the only `methodology`, `config` as `DriveConfig` and `ext.drive` as `DriveState`. It takes a state before `open` too and refuses that of another methodology. It replaces the patched `MethodologyName` of 33.3 (rows "Storage" and "Schema"); the file adapter and the CLI still refuse `drive`. |
| Type exports | `DriveAccounting`, `DriveRun`, `RunFacts`, and the input types `DriveImport`, `ImportedUnit`, `ImportedRun`, `ImportedHandoff`, `ImportedLesson`, `ImportedQuestion`. |
| Size | `import.ts`, `import-input.ts` and `import-runs.ts` do nothing when they are loaded, and `driveStateSchema` is marked pure, so a bundler leaves them out for a user who imports neither. |
| Out of scope | Reading a foreign format; a unit in progress; old check results and cleanup results; a choice for the units that wait for a dropped one (33.12); README, CHANGELOG, budgets. |

| Out of scope | CLI verbs for drop and release. |

### 33.15 EGV3: the import as an entry of its own, and two gate decisions about one item

Date: 2026-12-25. Branch `feat/drive-egv3`. Input: the open points of 33.13 and 33.14. One new entry point; no event kind, error code, `state.json` field, schema document or CLI change.

| Topic | Decision |
|---|---|
| `ex-workflow/drive-import` | `importDrive` and its input types (`DriveImport`, `ImportedUnit`, `ImportedRun`, `ImportedHandoff`, `ImportedLesson`, `ImportedQuestion`) leave `ex-workflow/drive`, which was never published with them. A host imports a job once; before, every host loaded that code each time. The source of the entry is `drive/import.ts`. |
| What stays | The types of a run (`DriveAccounting`, `DriveRun`, `RunFacts`) in `ex-workflow/drive`, `driveStateSchema` in `ex-workflow/schema`. This replaces the entry named in 33.14 and its row "Size". |
| Not loaded | `ex-workflow/drive` loads no file of the import: `test/drive-entries.test.ts` follows the source imports, `check:dist` the built chunks. |
| `assertId` | Also exported from `ex-workflow/drive`, the same function as in the root entry: a host that names files after units checks an id before it writes, by the rule that `open` and `add` apply. |
| Two gate decisions about one item | A host can ask a second one with `raisePending` while the item waits. Before, the first approval moved the item on: the second could then not be approved on a finished item, and in a flow of several stages its approval skipped a stage. Now the item stays where it is, `awaiting_human`, until the last open gate decision about it is approved. Each approval writes its own `gate.passed`; a hidden run is recorded with the first (33.13). In every methodology. |
| A rejection | One is enough: the item goes back as its gate says (`onFail`), and the other open gate decisions about it are closed with `pending.dropped`, because they ask about work that will change. Kept, they could finish the item unchanged after the blocker is cleared. A gate asks again when the work comes back; what the host asked itself, it asks again if it still matters. |
| An answer that comes too late | A gate decision moves its item only while the item has waited, `awaiting_human` or `blocked`, ever since the question was asked. If it went on without the answer (it is running, queued, done or dropped, or it waits again for something else), the answer is recorded (`pending.decided`, `gate.passed` or `gate.failed`) and moves nothing, and other decisions about the item stay open. The event names a gate only when the decision itself does. So a state in which an older release moved the item on with the first of two approvals skips no stage, and a rejection cannot reopen what is finished. Such a late question does not hold back the approval of a current one. |
| A decision that is no gate | It does not hold the item: the last gate approval moves it on. When the last decision about an item is made and the item still waits, `decide` sends it back to work, after `afterDecide`, so a methodology that moves the item itself comes first. A stopped run goes back to where it was pulled from; an item that did not run gets the status it had; after a rejected gate its stage is done again by a role chosen anew; with an open blocker it is `blocked` in that place. Before, such an item stayed `awaiting_human` with nothing to decide, and the only way on was to raise and clear a blocker. `clearBlocker` and `decide` ask the same function (`core/items/waiting.ts`). |
| `drive` | Keeps its own step in `afterDecide`: its modules settle after the unit is back, and it always sends a unit to the queue of its last run as `todo`, also with an open blocker, which its `work` stage does not let start. |
| An import that drops a unit others wait for | The refusal says to take the unit out of their `dependsOn` or to import them as dropped too. It named `dependents`, which the import does not have. |
| Tests | `test/two-decisions.e2e.test.ts` compares two decisions with one, in both orders, in every stage of the six methodologies and with a human gate of either `onFail`. `test/decision-walk.e2e.test.ts` walks all six at random with gates, plain decisions, blockers, rejections and late answers; after every call no item is `awaiting_human` with nothing pending, none skips a stage, and no finished item changes. It also starts from `test/fixtures/two-gates/scrum.json`, written by the code of 1.4.2 (`scripts/gen-two-gates-fixture.mjs`). The random walk of `drive` asks up to two decisions about one item. |
| Size of the schema | `scripts/gen-schema.mjs` writes the four commonest leaves (a text, a number, a boolean, a list of texts) once and names them. The documents are the same, byte for byte as JSON; in memory equal leaves are now one object, so a host that changes a document in place clones it first. |
| Size of the code | The two commonest refusals have a function each (`failInput`, `failTransition`), and so have an unknown role (`core/roles/require.ts`) and the question whether an item is open (`isOpen`). No code, message or fix changes; when no role is registered, each place now says `(none)` where some said nothing. |

### 33.16 EGF6: what the first host asks of `drive`

Date: 2026-12-25. Input: the review of the first host (findings S4, S5 and the two rules written twice). Only `drive`. No event kind, error code, `state.json` field, schema document, runtime export or CLI verb changes; a stored state loads as before.

| Topic | Decision |
|---|---|
| A dropped unit that never ran | Its `temp` and `build` paths are in the removal plan and `cleanup` takes them as `removed`: a host may have made them before the first run, and nothing else would ever ask for them. `close` waits for them like for any other path of the plan. Its `worktree` still asks for a run, and so does every path of a unit that is `done`. |
| A kept path can go later | `drive({ listKept: true })` makes `report().workspace.remove` list the kept paths too, under the same conditions as the others; `cleanup` takes `removed` after `kept`. Without it the plan leaves them out as before, so a host does not try them at every call. `close` never owes them. It is a field of `DriveFacts`, not a second entry: `report` has no argument, and a host builds `drive(facts)` for each call anyway. |
| What stays protected | A path that holds a kept one is not listed, also with `listKept`: the inner one is reported `removed` first, then the outer one is listed. A kept `temp` or `build` path that holds a brief or a handed-off ref is not listed: its removal would be refused after the files are gone. |
| Cancel while a unit runs | `close {cancel: true}` is refused while an item is `in_progress` (`rule-violation`, rule `drive-close`), naming them, with the way out: release them, then cancel. A closed job takes no completion, so their work would have been lost without a word. A blocked or waiting item does not refuse it. Only `drive`: the other methodologies cancel as before. |
| `update` takes `depends_on` | `units.<id>.depends_on` replaces the unit's dependencies, so a host writes no cycle check of its own. The checks are those of a new unit: an unknown id (`unknown-item`), itself or a cycle, and a dropped unit (both `invalid-input`). All lists of one call are judged together. Only for an open unit that does not run now, also one that waits again after a run: a running or ended one is refused, unless the list is the one it has. An open review gets back the units it reviews (33.8). Each change is an `item.edited` event. |

## 34. 1.5.0 a short README and a guide

Date: 2026-12-25. Input: owner request before 1.5.0 is published. Documentation only: no code, schema, CLI or `state.json` change.

| Topic | Decision |
|---|---|
| README | At most about 200 lines: what the package is, the map of a run, the choice of a methodology, install, one quick start that runs as printed, `drive` with one example, where the state is kept, what the package does not do. It has an install section. |
| `docs/guide/` | Holds everything else, one topic a page, with an index. The text moved unchanged, except for the corrections listed in the pull request. |
| Links | Absolute from the README, because the npm package does not hold `docs/` and npm resolves no relative path. Relative between guide pages. |
| Footprint of a methodology | The same parts as before; CONTRIBUTING section 7 names the page of each. |

**Out of scope:** new claims, measurements, a documentation site.

## 35. 1.5.1 the rules a run is held to

Date: 2026-12-26. Input: a review of 1.5.0. A state that an earlier release wrote loads unchanged.

| Topic | Decision |
|---|---|
| Weight | `addItem` and `editItem` take only a finite number above 0, also for a follow-up, a lesson's item and an imported unit (`invalid-input`). A stored weight that is none counts as if it was left out: 1 for an estimate and the scheduler, 0 in the points of a sprint, no sample for later estimates (`core/weight.ts`). The `estimate-present` policy still takes it as an estimate, so an old item does not get stuck. |
| Token budget | Nothing starts when no token is left, however small the estimate, and an estimate below 0 or one that is no number gives nothing back. |
| A question is no work | `drive` refuses a handoff with a follow-up of type `question` (`rule-violation`, rule `drive-follow-up-question`): no check, claim or review looks at a question, so work under that name would pass them all. A worker asks with the verdict `escalate`, a planner adds a question with `add`. |
| A question needs an answer | In every methodology a question ends as `done` only with an answer in `notes` (`handoff-invalid`). A person's `resolve` already asks for a text. |
| Reserved role ids | `human` and `system` are no role ids (`assertRoleId`): gates and ceremonies trust `human` as a person, the engine writes `system`. `init`, `createState` and `registerRole` refuse them, and with them the roles file and `exwf role add` (`invalid-input`). A stored state with such a role loads; `next` and `complete` refuse work of that role with a sentence that names the way out: register the role under another id, release and edit its items, `retireRole`. |
| Number of the run | A brief has `run`: which run of the item it starts, from 1. A handoff may give it back; when it is not the run that is going on, the handoff is refused (`handoff-invalid`). So a worker that was released cannot finish the run of the next one, in every methodology. `run` is optional: without it a handoff is taken as before. The handoff schema has it; `state.json` does not. |
| A released agent in `drive` | A completion whose `run.agent_id` was released from the unit is refused while the run going on names another agent (`rule-violation`, rule `drive-released`). A run that names nobody still takes it, because a released agent may be resumed under its own id (33.5); there the number of the run tells. A handoff with the right number is always taken. An import does not ask. |
| ADLC contract | Its schema contains `Brief` and `Handoff`, so the fingerprint changes; `CONTRACT_VERSION` stays 1 for the reason in 33. |
| Text of a worker stays text | The title of a follow-up and of an escalated question is stored as one line; `parent.open_questions` keeps the questions as asked. Titles, reasons and agent ids that a brief writes into its own `invariants` are one line there, also from an older state (`core/one-line.ts`). |
| Who says so | What an earlier worker forbade stands in `Brief.do_not` as `From "A" (implementer): ...`, in one line; the role's own list and the job's stay as they are. `parent.do_not` and the events keep the words. Each entry of `Brief.upstream` has `by`: the role that handed off, or the name of the person who answered (`resolve`, `answerQuestion`). A role cannot be called `human`, so a reader can tell the two apart as far as the host names people truly. |
| Accounting of the handoff | `drive` refuses a completion whose accounting names another item or another role than the handoff (`rule-violation`, rule `drive-accounting`). So `job.models` always applies to the role that ran. The other methodologies take the item and role from the handoff, as before. |
| Length of a ref | At most 4,096 characters at every handoff of `drive` (`rule-violation`, rule `drive-workspace`), not only while a unit has a `temp` or `build` path. Before, a longer one was taken and no such path could be declared later. An import keeps one and notes it. |

**Out of scope:** the accounting of another item or role in the five other methodologies; a late handoff that gives neither `run` nor an agent.

## 36. 1.5.1 work that grows with its input

Date: 2026-12-26. Input: a review of 1.5.0 that counted executed blocks. No answer, event, error or stored state changes, except the row on a corrected model.

| Topic | Decision |
|---|---|
| Texts compared with workspace paths | The places a text may name are the same as in 33.6; they are read in one pass from the end of the text for each reading. Codes within codes: every step is still read whose names differ from those of the step before; a step that only shortens a code is left out. |
| Events of an item | Fresh evidence, completions, answers and releases by a drop are looked up in the index of the event log (`core/event-index.ts`), built once per log, not by a scan per item. A plan asks the log it started from: its own moves say nothing about the evidence of an item it has not moved. Evidence is looked at only when a policy asks. |
| Places in a stage | The planner counts the items of a stage once and adds what it starts. `next` collects the open bugs once for all its briefs, and the Kanban board counts the active cards of a column once per state. |
| Cumulative flow | Each day adds its first entries to the sum of the day before. |
| Units that wait for a claim | Who may not be passed is worked out once per call (`claim-rules.ts`). Of the units with the same claim only the earliest counts: whoever waits for a later one waits for it too. The reason and the unit it names are the same. |
| Lines of a run | The accounting lines of each item are listed once per book, so `report` and a completion do not search the book for each run. |
| A corrected model | `correctAccounting` of the package refuses a new model that `job.models` of a `drive` job does not allow for the role of the line (`accounting-invalid`), as the ceremony `usage` does. The core may not read `state.ext` (section 26), so the check is around it, in `src/interface/accounting.ts`. A correction of the figures alone asks nothing. The CLI holds no `drive` state, so nothing changes there. |

**Out of scope:** `next` that starts all units of a `drive` job at once: each started unit is a new state, and the rules look at all units of it (still about four times the work for twice the units); the schedule of `ex-flow`; a hook that reads the events for each start.

## 37. 1.5.1 the state folder

Date: 2026-12-26. Input: a review of 1.5.0. `state.json`, the schema, the exports and the CLI verbs do not change.

| Topic | Decision |
|---|---|
| Where a write may go | Every write of the file adapter and the lock stays in `.workflow/` (`adapters/folder.ts`, `adapters/write.ts`). `briefs` and `handoffs` must be folders, not links (`invalid-input`). A link in the place of a file is replaced by the file. `.workflow` itself may be a link to a folder inside the project; when it leads out, writes are refused and reading works. Who keeps the state elsewhere on purpose uses the folder that holds it as the root. |
| A folder replaced during a write | The folder is compared before content is written and again before the file gets its name. Node cannot open a name relative to an opened folder, so an empty file may still appear elsewhere (`docs/guide/limitations.md`, `state.md`). |
| What is read | Only regular files (`adapters/read.ts`): a pipe, device or folder is refused at once. The CLI reads `/dev/stdin` and `/dev/fd/<n>` when the user names them. |
| What an error shows | No text of a state file or manifest that is not JSON, and for a file reached through a link only that it was refused. |
| Mode | A write keeps the mode of the file it replaces; a new file follows the umask. |
| Leftovers | The next `withStateLock` removes the lock, the claim and the temp files of a process that has ended (`adapters/owner.ts`, `sweep.ts`). Ended is judged only for the same host name and, on Linux, the same boot and process namespace; any other lock is taken over after 60 s, as before. A lock or claim is removed only under a claim on its own content. |
| Role manifests | `loadState` refuses a manifest whose role id is `human` or `system` (section 35) and names the file. The other id rules still do not apply to a manifest (section 26). When the state holds such a role already, it loads as before and the core refuses the role's work. |

**Out of scope:** a heartbeat for the lock; programs that may write to `.workflow/` and do so against the user.

## 38. Experimental ADLC authorization and evidence, as built (C5, #61)

Date: 2026-12-27. Branch `feat/adlc`. Status: experimental and internal; no entry point, export, CLI command, schema document of an entry or size budget changes, and #61 stays open (limits, below). Input: [ADLC C5 (#61)](https://github.com/Ink01101011/ex-workflow/issues/61). The requirements, the full tables and the test of every negative (N) and positive (P) case are in `docs/adlc/specs/C5-spec.md`; this section records the decisions. It amends the grant row of section 32.

**Pinned.** Base: ex-workflow 1.5.1 (`590c6c0`). Compiler of the parity run: crabpot 1.0.0, with ex-flow 1.1.1 and exsorted 1.2.3. Parity (`scripts/adlc-parity/run.mjs`, Python 3.15 and 3.13, hash seeds 0 and 4242): 169 of 169 shared cases equal, one sha256 `1848bf500d2aec1fbf5833756c63cb4550fe20b4e73fd4a53976c3e4149fdd43`. It covers the pure files of `src/common/adlc/`; the state functions of `src/interface/` are tested on Node only.

**Where the build differs from what C5 first specified** (the code wins; the C5 spec now says the same): more events deny an approval (stage moves, retired agreements and roles, snapshots, dependency results, `drive` records, the hook `factsChanged`); `supersedeStale` and `requestAuthorization` report which ended grants were already used; the evidence book records dispatches and who delivered, and is compared with the event log; the run dispatched last decides a kind; an old risk assessment, or one of another artifact, no longer lowers the level; `untrustedPasses` is a file of its own and compares the settings of the pass.

| Topic | Decision |
|---|---|
| Approval identity | A grant and a record name brief digest (`inputDigest`), `profileRevision`, action, resource, actor, attempt, expiry and `use`. A record also has the item's run. `workflowRevision` is the event position of the decision: the lower bound of "what happened since", never compared for equality. Grants without the new fields are refused; `CONTRACT_VERSION` stays 1, the schema fingerprint moved. |
| Who may approve | `human`, or a registered role with `approve-gate` and the capability of the rule that never worked on the item, under no role or actor the engine knows, the evidence book included. An action the policy does not list needs `human`, once, at most 15 minutes. The right is checked again at the use. The only way to issue is `issueAuthorization`. |
| Relevance of approvals | Digest and event check, both. The engine returns canonical texts from a fixed list of fields and never hashes; the host hashes. After A → B → A the approval of A stays dead. An event that does not show that it changed nothing counts. `Brief.invariants` is in no text. |
| Linearization point | The stored state write of `consumeAuthorization`, under the state lock with a compare-and-swap. The effect may start only after it is acknowledged. A revoke or a relevant change stored first refuses; one stored later answers or shows that the effect may have started. An unknown outcome waits for a person. |
| Evidence | A report counts only for an attempt whose dispatch was recorded, with that worker, on the current commit and artifact recorded by the host. Only a `succeeded` result of a `succeeded` run passes. Staleness counts from the dispatch and is sticky: rework, a rejected gate, a new or integrated subject, a relevant edit, a config change, or a `repo.changed` in the report's scope (any, without a scope). For each kind the run dispatched last decides, by the position of its dispatch record; a run that ended badly speaks against the kinds it was started for. |
| Independence | A reviewer is a registered role that is no author's and no deliverer's, with an actor that never worked under such a role. Everyone sent into an author's run counts as an author, except another role sent for the review alone, so the gate may be on the author's own stage. Who delivered the present commit or artifact counts at any age. A run of an author without a recorded worker makes nobody independent. Names with a character nobody sees are refused. |
| Policy | `withTrustedEvidence` guards `complete()` (a rule) and `decide()` (`afterDecide`) for the gates it names, and only adds. High risk (or no current assessment) also needs an independent review and, by default, `human`. A guarded pass writes `gate.trusted` with the settings; `untrustedPasses` lists every pass without it. A gate approval authorizes no action, and a grant passes no gate. |

**Limits**

- Stock kanban and scrum have no stage gate, so the policy guards nothing there until a team defines a stage with a gate and names it.
- With their default roles only the author's role can `review`, so a high-risk gate needs one more role.
- Leaving `Brief.invariants` out (C5 D9) is wrong for experimentation: its base SHA and harness are facts of the caller and must be returned by `facts`.
- Without interception on the host ([bantamkit #377](https://github.com/Ink01101011/bantamkit/issues/377)) a grant is a record, not a barrier. A trusted host that lies is believed; `human` and actor ids are the caller's word; the state is not signed. Phase gates and moves by ceremonies are not guarded, only listed.
- One case has no test here: interception on a real host (N68, C1 and C3-H). Two real processes (N67) run in `test/adlc-races-grants.e2e.test.ts`. The issue is not closed on fake-host evidence.
- In `drive` an open authorization question holds back the start of every unit; the runtime of #62 has to handle it.

## 39. An approval waits for the open blockers

Found while the integrated runtime was reviewed (#62). An item may be asked about at a gate and be blocked at the same time: a blocker raised while the question is open, or a question raised on a blocked item. Until 1.5.1 an approval moved such an item to its next stage as `todo`, where `next()` started it, or to `done`. The blocker stayed open and held nothing.

`decide` now refuses an approval that would move an item with an open blocker: `gate-unmet`, rule `gate`, with the ids of the blockers in `fix`. Nothing is stored and the decision stays open. When the last blocker is cleared the item waits for the decision again, and the same answer is accepted.

- A rejection is accepted. One that sends the item back (`return-to`) leaves it `blocked` in that stage while a blocker is open, where it was `todo`; when the last one is cleared it is `todo` there, without a role.
- An answer that comes after the item went on is only recorded, as before (33.13).
- Rejected: to move the item and block it in the next stage. After the last gate there is no next stage, and the item would be `done` with its blocker open; units that depend on it would start.
- A person who sets a blocked item to work by hand (`moveItem`) still may. A state in which an earlier release moved the item on loads and stays as it is.
