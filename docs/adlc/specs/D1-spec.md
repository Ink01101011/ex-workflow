# D1 spec — versioned practice profiles (ex-workflow #63)

Issue: [ADLC D1 (#63)](https://github.com/Ink01101011/ex-workflow/issues/63). Charter: design spec section 31. Beside it: `C5-spec.md` (#61, approvals and evidence) and `C3-spec.md` (#62, runtime); their names are used as they are. Written on `b78ae4c`.

This spec binds units D1-1 to D1-5. Experimental and opt-in. A job without profiles behaves as today, byte for byte. Everything here is provable on a fake host only, so #63 stays open until #61 and #62 are closed. Nothing here says that a practice makes anybody faster or better: that is not measured.

## Words

- **Profile**: a JSON document with an `id` and a `version` that names practices for classes of work. Data, never code.
- **Practice**: one row of a profile. Its `kind` is from a closed list (section 2).
- **Guardrail**: a practice the engine checks: `acceptance`, `grounding`, `check`, `review`, `record`, `approval`, `action`. **Guidance**: `choice`, `constraint`, `advice`; it reaches the worker as text and nothing checks it.
- **Floor**: the guardrails that are in every plan, in code and not in any profile (D5).
- **Requirement**: a guardrail after combining, with everybody who asks for it.
- **Plan**: the combined result for one item, stored in the state. "Resolve" makes a plan, "record" stores it.
- **Operator**: the person or role that chooses a class or overrides, with a name and a reason.
- **Binding**: what one site sets and no profile may: gates, start stages, harness digests, trusted hosts.
- **Refuse**: as in C5: `{ ok: false, rejections }`, or an error of the engine where a hook has no other answer. The state is unchanged.

## 0. Decisions

"Probe" names a small script run against `b78ae4c` while this was written; the scripts are not kept, and the units turn each claim into a test.

| # | Decision | Reason | Refused |
|---|---|---|---|
| D1 | Practices are a closed union of ten kinds, each tied to one thing the engine has already | A practice nobody checks must be visible as such | A free list of practice names with a lookup table beside it: a name could promise more than its row does |
| D2 | `withProfiles` judges a gate by calling `withTrustedEvidence` with the settings of the item's plan | One gate engine. Probe `b`: two items of one job with different checks are judged each by its own settings, in all six methodologies | Own judging code; one set of options for the whole job, which asks a low-risk item for the checks of a release |
| D3 | `withTrustedEvidence` gets three optional fields: `checks[].from`, `review.from`, `reviews` (section 6). Without them its answers and its `gate.trusted` events do not change | It knows one list of checks for every level and one review for high risk. The level is known only inside it, and `untrustedPasses` compares the settings of a pass, so the settings must not depend on the level | Making the settings from the level outside: a pass could not be confirmed later. A second wrapper for each review: at a decision it would ask for a person at low risk too |
| D4 | A plan holds its requirements for **all** risk levels, each with `from`, the lowest level that asks for it. The gate picks by the level it finds | The level can change after the plan was made. Nothing has to be resolved again then, and an early low level cannot thin out a later gate | A plan for one level |
| D5 | The floor, at `high` and `critical` or with an irreversible factor: a person, and accepted, independent evidence of kind `security-review`. At every level: one deterministic check at least. The first is the unchanged default of `withTrustedEvidence` with `review.kind = "security-review"` | Ruling 4. No field of a profile, an operator or a binding reaches it | A profile `floor` that a site could edit |
| D6 | A plan is frozen for the item until it is recorded again. A newer version of a profile changes nothing by itself | Ruling 5, and #67 needs it: running work keeps its version, new work takes the approved one | Resolving at each call: activating a version would silently change running work |
| D7 | A plan cannot be recorded while the item is `in_progress` or `awaiting_human` | It is frozen for the attempt, and an open question was asked under the old plan | Replacing it and cancelling the run |
| D8 | On every use the plan is derived again from the pinned versions, the item and the operator's stored words, and must equal the stored one | Finds a profile that changed under the same version, a changed type or tag, and an edited plan. Editing `tags` is no relevant edit in C5 (probe `d`), so events alone would miss it | A digest in the profile: the engine does not hash |
| D9 | The plan is part of `profileText`, under a key that is left out when there is no plan. `profileRevision` stays the bare digest | Old texts and digests stay the same. `checkCurrent` compares a SHA-256 with the text, so a name in front of it (allowed by C5 D6) would break that. Name and version are inside the text | `facts`: it is the caller's, and could be forgotten |
| D10 | An item without a plan does not start, and does not pass a guarded gate | Never skip in silence | A default profile |
| D11 | The gate and the start policy are put in the stages by the wrapper at `init`, where the binding says. A state that lacks them is refused by `next()`, `preview()`, `init` and every completion | Stock Scrum, Kanban, Waterfall, Investigation and Drive have no stage gate (section 7) | Guessing the stage; going on without a gate |
| D12 | New entry `ex-workflow/profiles` | Section 8 | `ex-workflow/integrated` |
| D13 | A lower risk level comes only from an independent assessment. The operator can raise the level, never lower it | #35 and C5 D41 | `atMost` |
| D14 | No key for a model exists, and a text or name with a known model name is refused | Ruling 9 | Ignoring it |
| D15 | A plan that lacks or loosens a row of the plan it replaces needs an operator with a reason (N42) | Whoever may edit an item can give it another class. Without this the author of a feature whose review had failed made it `performance`, recorded the plan and passed with no review | Asking only for rows whose look failed: a worker would change the class before the look |
| D16 | The binding names the roles that review (`reviewers`), and a plan with a review needs one of them that is registered and does not work on the item (N44). Where a gate is on the stage of the author it needs as many of them as the plan has kinds of review (N44b) | Without an independent reviewer no review can pass, and each run is paid for nothing. The floor has a review, so this holds for every plan | "Another role is registered": Scrum and Kanban have such roles, and none of them reviews |

## 1. Types (`src/common/profiles/types.ts`)

```ts
export type TaskClass = "bug-fix" | "feature" | "refactor" | "investigation" | "performance"
  | "experiment" | "release";
/** Whole number, at least 1. */
export type ProfileVersion = Count;            // the integer alias gen-schema.mjs knows
/** "<id>@<version>" */
export type ProfileRef = string;

export type Practice =
  | { kind: "acceptance"; optional?: boolean }
  | { kind: "grounding"; optional?: boolean }
  | { kind: "check"; evidence: string; from?: RiskLevel; optional?: boolean }
  | { kind: "review"; evidence: string; from?: RiskLevel; optional?: boolean }
  | { kind: "record"; evidence: string; from?: RiskLevel; optional?: boolean }
  | { kind: "approval"; by: "human" | { capability: string }; from?: RiskLevel; optional?: boolean }
  | { kind: "action"; action: string; issuer: "human" | { capability: string };
      use: "once" | "attempt"; maxTtlMs: number }
  | { kind: "choice"; topic: string; value: string }
  | { kind: "constraint"; text: string }
  | { kind: "advice"; text: string };

export interface Profile {
  id: string;
  version: ProfileVersion;
  title: string;
  /** `from`: lowest level at which the guardrails of this profile are asked. Default "low". */
  applies: { classes: TaskClass[]; from?: RiskLevel };
  practices: Practice[];
}

/** One guardrail after combining; `key` is section 2's. */
export interface Requirement {
  key: string;
  practice: Exclude<Practice, { kind: "choice" | "constraint" | "advice" }>;  // `from`, `optional` filled in
  /** Who asks: "floor", "operator" or profile refs; sorted, no doubles. */
  sources: string[];
}
export interface Guidance { kind: "choice" | "constraint" | "advice"; text: string; sources: string[] }

export interface OperatorWord {
  by: string;
  reason: string;
  class?: TaskClass;
  /** This level is taken as reached, whatever the assessment says. */
  atLeast?: RiskLevel;
  /** Ids of offered profiles to use beside those of the class. */
  add?: string[];
  /** Keys of requirements that every source calls optional. */
  drop?: string[];
}
export interface ResolvedPlan {
  v: 1;
  item: string;
  class: TaskClass;
  /** The classes the item itself names (section 3), sorted. */
  named: TaskClass[];
  profiles: ProfileRef[];
  requirements: Requirement[];
  guidance: Guidance[];
  operator?: OperatorWord;
}
export interface PlanRecord {
  plan: ResolvedPlan;
  by: string;
  /** What was known then; for the reader, never compared. */
  found: { level: RiskLevel; assessment: string | null };
  seq: number;
  at: Timestamp;
}
/** state.ext["adlc-profiles"]; the last record of an item is its plan, the others stay for audit. */
export interface PlanBook { version: 1; items: Record<string, PlanRecord[]> }
```

`RiskLevel` is imported as a type. The order of the levels is a constant of `practices.ts`, and a Node test compares it with `RISK_LEVELS`: importing that value would bring `src/core/errors.ts` into the Python build.

**Schema.** `scripts/gen-schema.mjs` gets the group `PROFILES` (`src/common/profiles/types.ts`, roots `Profile`, `ResolvedPlan`) and writes `PROFILES_DEFINITIONS` to `src/schema/generated.ts`, as `ADLC` does. `ex-workflow/profiles` publishes `profileSchema` and `resolvedPlanSchema`. `ex-workflow/schema` does not import them and does not grow. The schema checks shape only; `readProfile` checks shape and the rules of section 2, and a test runs both on one corpus: whatever the schema refuses, `readProfile` refuses.

## 2. Practices

| `kind` | Key | What the engine does with it | Reused | Asked at |
|---|---|---|---|---|
| `acceptance` | `acceptance` | The item has acceptance criteria | stage policy `acceptance-written` through `evaluatePolicies` | start and gate |
| `grounding` | `grounding` | A fresh, independent context snapshot | `contextGroundedViolations`; the brief gets the snapshot through `withGroundingHooks` (#36) | start |
| `check` | `check:<evidence>` | Accepted, fresh evidence of a pinned harness, from the run dispatched last | `withTrustedEvidence` `checks` (#61) | gate |
| `review` | `review:<evidence>` | The same, by a verifier independent of every author | `withTrustedEvidence` `review`, `reviews` | gate |
| `record` | `record:<evidence>` | An evidence entry of that kind, fresh since the last rework. **The worker's word** | `GateEscalation.evidence` | gate |
| `approval` | `approval:human`, `approval:<capability>` | A gate requirement | `GateEscalation.requires` (#35) | gate |
| `action` | `action:<action>` | A rule of `AuthorizationPolicy` made stricter | `tightenPolicy` (section 6) | use of a grant |
| `choice` | `choice:<topic>` | Text in the brief | `invariants` | nothing checks it |
| `constraint` | the text | Text in the brief | `invariants` | nothing checks it |
| `advice` | the text | Text in the brief, marked as advice | `invariants` | nothing checks it |

An acceptance line that a profile wants to add is a `constraint`: writing it into `item.acceptance` would be an edit of the item, which makes approvals and evidence stale.

Rules of `readProfile`; each is a refusal with a JSON pointer:

| Rule | Code |
|---|---|
| Not plain data, a missing or empty field, an id that is not `[A-Za-z0-9][A-Za-z0-9._-]*`, a version that is no whole number of at least 1, no class, no practice | `invalid-shape` |
| A key, kind, class, level, topic or value that is not known, an inherited one included | `unknown-key` |
| The id `floor` or `operator` | `invalid-shape` |
| Two practices of one profile with the same key, or one evidence kind as both `check` and `review` | `invalid-shape` |
| `evidence` is a reserved kind (`risk-assessment`, `context-snapshot`, `policy:*`: `reservedKind`) | `invalid-shape` |
| `check:security-review`, `record:security-review`, or an `optional` `review:security-review` | `invalid-shape` |
| A name or text has a model name as a word of its own: `claude`, `gpt`, `gemini`, `llama`, `mistral`, `opus`, `sonnet`, `haiku`, any case (`MODEL_NAMES`) | `invalid-shape` |

Topics of `choice`, closed (`TOPICS`): `test-order` = `test-first` \| `test-after`; `behaviour` = `keep` \| `change`; `prototype` = `throw-away` \| `keep`; `design` = `one` \| `alternatives`. A new topic is a code change with a test.

What the issue lists, and where it goes:

| Practice of the issue | Written as |
|---|---|
| Spec and acceptance | `acceptance`, `grounding` |
| Test first | `check` with evidence `regression-test`: the pinned harness runs the test on the base (it must fail) and on the subject (it must pass). `choice` `test-order` only tells the worker |
| Baseline, prototype | `check` `benchmark` against the frozen base; `record` `prototype` |
| Design alternatives | `record` `design-alternatives`, `choice` `design` |
| Deterministic checks | `check` |
| Risk escalation | `from`, and the floor |
| Rework, review | the engine's own rework; `review` |

## 3. Class of an item

A fixed rule; no model is asked. The item names classes by its type (`bug` → `bug-fix`, `story` → `feature`; every other type names none) and by each tag `class:<class>`. A tag `class:<other>` is refused.

| The item names | Operator gives `class` | Result |
|---|---|---|
| nothing | no | Refused: `/class`, "say which class it is" |
| nothing | yes | That class |
| one | no | That class |
| two or more | no | Refused, with all of them |
| one or more | yes | The operator's class. The guardrails that are not optional of the profiles of **every named class** stay; their guidance does not |

The last row closes a way down: calling a `bug` a `refactor` does not lose its regression test. To correct a wrong type, edit the item; the edit is in the log and makes evidence stale. A `question` needs no plan: it is answered and passes no gate, as in C5.

## 4. Resolve and combine

`resolvePlan` is pure. Offered profiles are those the binding calls active (one version of an id), or, when a stored plan is derived again, exactly the versions it names.

1. Read every offered profile; two versions of one id are refused.
2. Find the class (section 3).
3. Take each profile whose `applies.classes` holds the class; those of the other named classes, guardrails only, without the optional ones; and those of `operator.add`. An `add` that is not offered is refused. No profile for the class is refused.
4. `from` of a guardrail = the higher of its own and of `applies.from`.
5. Combine with the floor by the table below.
6. `operator.drop`: a key that is not there, or a requirement that is not optional, is refused.
7. `operator.atLeast`: each requirement with `from` at or below that level gets `from: "low"` and the source `operator`.
8. No `check` with `from: "low"` left: refused (`/requirements`).
9. Sort by key, by UTF-16 code unit.

| Two rows with the same key | Result |
|---|---|
| Any guardrail | One requirement, all sources |
| `from` | The lower level |
| `optional` | Only when both are |
| `action` `issuer` | The same one, or `human` when they differ |
| `action` `use` | `once` when one of them is |
| `action` `maxTtlMs` | The smaller |
| The same `constraint` or `advice` text | One row, all sources |
| `choice`, same topic, same value | One row, all sources |
| `choice`, same topic, another value | **Refused**: `invalid-shape` at `/profiles`, the message names topic, both values and both profiles |

Different keys stand side by side. One evidence kind asked as `check` by one profile and as `review` by another is refused with both names. As `check` and `record` both stay: an accepted run also writes the plain entry.

The smallest playbook of an item is `activeAt(plan, level)`: the requirements whose `from` is at or below the level. The level comes from the evidence that is there: `riskEscalation` over the item's assessments, `critical` when there is none. `planView(plan, level)` gives it as lines for a person, each with who asks for it and with "nothing checks this" on guidance.

### Invariant

**I1. Adding a profile never weakens a plan.** For every set of profiles A and profile p for which both resolve: each requirement of A is in A + p, with a `from` that is not higher, not optional unless it was, and for an `action` with an issuer, use and lifetime that are not looser.

Argument: rows are grouped by key and no rule removes a key. In a group every field is combined by the minimum or maximum of a total order (`from`, `optional`, `use`, `maxTtlMs`), and `issuer` by the join of a lattice in which `human` is above every capability. Such an operation is commutative, associative and idempotent, so the order of profiles and practices cannot matter, and its result is never below one of its inputs. The only removal is `drop`, which acts on requirements that all sources call optional; the floor calls none optional.

**I2. The floor is in every plan and every gate.** It is no input of `resolvePlan`, and at the gate it is the default of `withTrustedEvidence`, which D1 gives no field to change.

A prototype held I1 and independence of the order over 20,000 random combinations of up to four profiles (probe `c`, fixed seed). D1-1 repeats that as a property test on the real functions, D1-4 one for I2 on the wrapped gate.

## 5. Stored plan and staleness

`recordPlan` (`src/interface/profile-plan.ts`) checks in this order: book readable → item exists, is open and is no question → status is `todo`, `blocked` or `review` (D7) → `by` and, when there is one, `operator.by` and `operator.reason` → resolve → every `check` has a harness in the binding, and an `approval` by capability only when every guarded gate is on a stage with `review: true`, and a reviewer for every review (D16) → the same plan as the present one returns the state unchanged → a plan that is weaker than the present one has an operator (D15) → write the record and one event `profile.resolved` `{ item, ...record }`.

- An approval by capability on the author's own stage could never pass: `checkGate` refuses the author. So it is refused when the plan is made.
- `operator.by` is `human`, or a registered role with `approve-gate` that has made nothing of the item: it is not in `workersOf`, it delivered no subject that counts, and it was not sent into a run of an author, not even for a review only (`assessorIn` of C5 D41a, asked without review kinds). When the log cannot say who was in those runs, every role that was ever at work on the item or sent to it is refused. An evidence book that cannot be read refuses every role. A person is the way out of each. Stock Kanban and Scrum have no role with `approve-gate`, so there only a person can override.
- **Weaker** (`weakened`, D15): a row of the present plan, mandatory or optional, is gone, or it is asked from a later level, is optional now, or is an `action` with a looser issuer, use or lifetime. The order is that of I1: joining the old row to the new one changes nothing. It does not matter why: another class, another version, an operator's `atLeast` or `add` that is not given again. Guidance does not count. The refusal is `grant-denied` at `/operator` and names the rows.
- Two ways lead out of that refusal. An operator gives a reason (`{ by, reason }` is enough), or the item is what it was before the edit, and then it has its plan already. The first plan of an item has nothing to be weaker than. The floor is in every plan, whatever an operator says.
- What the operator let go is `gone` in the record and in the event: the rows as they were. `planView(record.plan, level, record.gone)` shows them with the operator's name and reason. A record with `gone` and no operator is refused by the reader.
- So every kind that was ever asked is in the present plan, and a failed look of that kind counts (C5 D35b), unless an operator let it go.
- A plan does not name the harness of a check; the binding does, and no worker reaches the binding. Another check in its place is another key, so the old row is gone. Another digest for the same kind is a change of the site: `profilePasses` looks at the old passes again.
- `readPlanBook` compares every record with the event at its `seq`, and each `profile.resolved` with its record, as C5 D38a does. A difference refuses. A missing key is an empty book.

`planProblems(state, item, options)` is asked at the start, at the gate and at the decision: book readable, the item has a plan, and the plan derived again (D8) is the stored one. A profile version that is no longer in the binding refuses with its name.

| Change | Plan | Approval stale? | Evidence stale? |
|---|---|---|---|
| First plan of an item | New | Yes, by digest and by event | Yes, by event. There is none yet in the normal case |
| Another plan is recorded, a weaker one by an operator only | Replaced | Yes, both ways, also after A → B → A | Yes, `config-changed`. An older risk assessment no longer lowers the level |
| The same plan is recorded again | Unchanged | No | No |
| A new version is activated, the old one is still in the binding | Stays | No | No |
| Another content under the same version, or a version is taken away | Refused at start, gate and decision until a plan is recorded | Yes, once the new plan is recorded | As left |
| The item's type or `class:` tag is edited | Refused when the plan would differ | Type: yes, by C5. Tag: once the new plan is recorded | As left |
| A new risk assessment | Stays; the gate reads the level | No | No |
| Another item's plan | Stays | No | No |

An item that is at work when its plan is refused goes back with the verdict `partial` or `rework`, which pass no gate, where the methodology takes them; then a new plan is recorded. Experimentation takes neither: there `terminate` ends the candidate.

What changes in C5 code, all of it without effect on a state that has no plan:

| File | Change |
|---|---|
| `src/common/adlc/canonical.ts` | `ProfileInput.practices?: unknown`. `profileText` writes it as the key `practices`; `canonicalJson` leaves out `undefined`, so the old text stays |
| `src/interface/authorization-current.ts` | `currentTexts` gives the present plan of the item. A book that cannot be read refuses at `/current/profile` |
| `src/interface/config-events.ts` | `changesPlan(event, itemId)`: a `profile.resolved` of the item, or one whose payload cannot be read |
| `src/interface/authorization-events.ts` | `relevantEvent` counts `changesPlan` |
| `src/interface/evidence-state.ts` | `factsOf` puts these positions into `config`. No new `StaleReason`, so the shared contract stays |
| `src/interface/trusted-evidence.ts` | `lastChange` counts `changesPlan` |

Today none of these see the event or the book: `relevantEvent` does not know `profile.resolved`, and both texts stay the same when the book is there (probe `d`).

## 6. The wrapper and the gate

```ts
export interface ProfileBinding {
  /** Every version a stored plan may name. */
  profiles: Profile[];
  /** Refs that new plans use; one version of an id. */
  active: ProfileRef[];
  /** Stages in which work starts. */
  start: string[];
  /** Guarded gates and the stage each is on. */
  gates: { id: string; stage: string; integrated?: boolean }[];
  /** Evidence kind of a `check` -> digests of the harnesses that may produce it. */
  harness: Record<string, Digest[]>;
  /** Roles that review and do not work on the items they review. */
  reviewers: string[];
  trustedHosts: string[];
}
export function withProfiles<C, N extends string>(methodology: Methodology<C, N>,
  binding: ProfileBinding): Methodology<C, N>;
```

The binding is checked, copied and frozen once; anything missing, empty, twice or unknown is `invalid-input`. A stage has at most one guarded gate.

**Reviewers** (D16). `planFits` refuses a plan that has a review at any level, at `/binding/reviewers`, when no reviewer is a registered role, or when every registered one works on the item. Where a gate is on the stage of the author (`drive`, `investigation`, `experimentation`, or a second gate there), it also refuses when fewer registered reviewers that do not work on the item are named than the plan has kinds of review: a review inside the author's run frees its worker for that one kind only (C5 D34b). The highest level asks for every kind, so all of them count. The text says how many are missing and what to set. Who works on an item:

1. Each role that was at work on it in a stage up to the last guarded gate. A run in a guarded stage in which no work starts does not count: that is where a reviewer comes to. A rework does not take a role off the list.
2. Before the first run, the role the item is assigned to.
3. Without one, every role with `deliver`: any of them may get the item. When all reviewers can deliver, assign the item first, or name one that cannot.

`planFits` is asked again wherever the plan is (start, gate, decision), so an item whose only reviewer took over the work stops there until the binding names another one. The gate itself still takes a review of any registered role that is independent by C5 D34; `reviewers` does not narrow that.

| Member | What it does |
|---|---|
| `defaultStages` | Adds the custom entry policy `profile-plan` to each start stage, and the gate `{ id, requires: [], evidence: [], onFail: block }` to a named stage that has none. Refuses a stage that does not exist, a stage with a gate of another id, and a gate that comes before a start stage |
| `customPolicy` | Answers `profile-plan`: `planProblems`, `acceptance`, `grounding`, the last two at the level known at the start (below). Every other id goes to the inner hook |
| `candidates` | Throws `invalid-input` when the state lacks a named gate or start policy. `next()` and `preview()` both ask it (probe `e`, six methodologies) |
| `rules` | One rule `profiles`. On `init` and `item.complete`: the places are there. On a completion that asks to pass a guarded gate: `planProblems`, `acceptance`, then the `trusted-evidence` rule of the item's guard. A plan that the binding can no longer ask for (`planFits`) counts as no plan |
| `ceremonies` | In `experimentation` the ceremony `start` is refused (section 7): a built-in ceremony runs its rules with the methodology it belongs to, so a rule of the wrapper would not see it. After every other ceremony, a stage that asked for a plan still asks for one: the service delivery review of Kanban writes the entry policies of the column after the commitment point anew |
| `escalateGate` | The answer of the item's guard, plus `approval` and `record` rows that are active at the level in its `reason["trusted-level"]`, or at `high` when `trusted-factor` is not null. Adds `reason["profile-plan"]`, the refs. Without a good plan it asks for `human`; the rule has refused already |
| `afterComplete`, `afterDecide` | Those of the item's guard. An approval without a good plan throws `gate-unmet`, so the question stays open. `acceptance`, `approval` and `record` are asked again here, at the level found now: a question raised by hand carries nothing of the plan |
| `invariants` | The inner lines, then one line for each requirement with its `from`, and for each guidance, with who asks. `invariants` is in no canonical text (C5 D9); the plan is, through `profileText` |
| `briefContext` | `withGroundingHooks` |

**The level at the start.** The level of the gate is found on the artifact, and before the start there is none. So `profile-plan` takes the fresh, independent assessment that is there; without one the level is `critical`. A higher level or an irreversible factor counts whoever names it, as at the gate. `acceptance` and `grounding` have the `from` of their profile (`applies.from`), or `low` by `operator.atLeast`, and are asked at the start when it is at or below that level. So a row with a `from` above `low` is asked of every item that nobody assessed, and an assessment of `low` before the start takes it away for the start only: the gate finds its own level and asks `acceptance` again. `grounding` is not asked at the gate.

**Guard of an item**: `withTrustedEvidence(methodology, evidenceSettings(plan, binding))`, kept by the canonical text of the settings so that it is built once. A question and an item outside the guarded gates go to the inner hooks alone.

`evidenceSettings` gives: `gates` and `integratedGates` from the binding; `checks` = the `check` rows with their harness digests and `from`; `review` = `security-review` with the `from` of its row; `reviews` = the other `review` rows; `trustedHosts`; and no `highRisk`, so its defaults hold.

### Additions to `withTrustedEvidence`

```ts
checks: { kind: string; harness: Digest[]; from?: RiskLevel }[];   // default "low"
review: { kind: string; from?: RiskLevel };                        // default: high risk only, as today
reviews?: { kind: string; from: RiskLevel }[];                     // further independent reviews
```

- A row is asked when its `from` is at or below the level found, and also when the item is high risk by C5 D41 and `from` is at or below `high`. `review` is always asked at high risk, whatever its `from`.
- `from` adds no person. `highRisk.requires` stays tied to high risk.
- At least one check must have no `from`, or `low`. All kinds differ, also those of `reviews`.
- `gateSettings` has the new fields only when they were given, so settings from before compare as equal.
- `independentIn` and `trustedEvidence` take one review kind or a list. A run that was sent only for kinds of the list makes nobody an author. With one kind nothing changes.

### Actions

`tightenPolicy(base, profiles)` returns an `AuthorizationPolicy`: for each action named by an `action` row of any profile in the binding, the stricter of `actionRule(base, action)` and the row, by the table of section 4. An action the base does not list is already at its strictest (`human`, `once`, 15 minutes: probe `d`), so a profile can only shorten it. It works for the job, not for one item: the policy of C5 belongs to the job, and a rule that is too strict for one item costs a question. Each profile is read with `readProfile` first. One that does not read is `invalid-input` with its place (`/profiles/1/practices/3/use`): no row is dropped without a word. So `"push "` is refused, as in every profile: it looks like `push` and would make another action stricter.

### Passes that nobody confirmed

`profilePasses(state, binding, since)` is `untrustedPasses` for each plan: every record of an item is asked with its own settings, for the events from its `seq` to the next record. Events from before the first record, and items without one, are asked with settings nobody can meet, so every pass is listed. Rows without a readable item are always listed. A plan that the binding has no harness for confirms nothing. A new plan also ends the way back: an item that was past the gate, went back and goes up again after `profile.resolved` is listed, even when both plans give the same settings, because the evidence of that pass is stale since (`untrustedPasses`). Probe `b` shows the need: with the settings of one item the good pass of the other is listed.

### Composition

| Order or case | Result |
|---|---|
| `withRiskGate` or `withContextGrounding`, inside or outside | Same requirements; both only add. Probe `a` for `withRiskGate` |
| `withTrustedEvidence` of the host, inside or outside | Both must pass; each writes its own `gate.trusted` and confirms only its own settings |
| `withProfiles` twice | `invalid-input` when wrapping: the rule `profiles` is there already. Rules pass through every wrapper, so one in between does not hide it. Two bindings would disagree about one stored plan |
| `withProfiles` left out for a call | The engine cannot see it: a methodology is an argument. The policy `profile-plan` then holds the start, but a worker's entry `policy:profile-plan` would meet it (probe `e`). `profilePasses` lists the pass of the gate; the runtime refuses such a setup (section 8) |

## 7. Which gate exists where

Probed with a prototype wrapper: an item without a plan was not started; completion without evidence was refused; with the evidence of its own plan it passed (probe `b`). At high risk, with an independent `security-review`, the item waited for a person in all six; a role could not decide, and a person's approval moved it on (probe `g`).

| Methodology | Own stage gate | `start` | Gate on | Notes |
|---|---|---|---|---|
| Kanban | None | The column after the commitment point (`dev`) | `review` | |
| Scrum | None; Sprint Review is a ceremony | `in_progress` | `review` | |
| Waterfall | None on stages. Phase gates belong to the phase, not to an item | `work` | `review` | A phase gate id in `gates` is refused: no stage has it. The phase gate stays as it is, on top |
| Drive | None; the module `checks` has its own | `work` | `work` | The gate is on the author's stage: reviews run inside the run (C5 D34a), and an approval by capability is refused |
| Investigation | None; the review of the conclusion is a ceremony | `execute` | `execute` | Guards each experiment run. The conclusion is not guarded |
| Experimentation | `experiment-validation`, but the ceremony `validate` moves the item past it without `complete()` | `building` | `building` | The candidate goes through `next()` and `complete()`, then `validate` as before. The ceremony `start` would go around both, so it is refused |

The same task in Scrum and Kanban gets the same plan: `resolvePlan` does not know the methodology. Stages, pull, sprint and WIP differ (P1).

An existing state cannot take on profiles: nothing adds a gate to a stored stage. A new workflow is needed.

**Drive checks and plan checks.** `job.checks` of `drive` says which command must have passed on which tree, as recorded by the planner. A `check` of a plan is accepted evidence of a trusted host for a commit and a pinned harness. Neither replaces the other: both hold when both are set. `evidenceSettings` does not read `job.checks`, and no practice writes it.

## 8. Entry points

**`ex-workflow/profiles`, new, `@experimental`, on `feat/adlc` only.** A host without the runtime needs the wrapper, the plan and a way to fill the evidence book. `ex-workflow/integrated` would bring it a runtime of 298,891 bytes and ports it does not have.

- Values: `withProfiles`, `readProfile`, `resolvePlan`, `recordPlan`, `planOf`, `planView`, `profilePasses`, `profileGuard`, `tightenPolicy`, `profileSchema`, `resolvedPlanSchema`, and from C5 `recordDispatch`, `recordSubject`, `acceptExecution`. Without the last three no guarded gate could ever open.
- Types: section 1, `ProfileBinding`, `EvidenceGuard`, and the contract types those functions take.
- Built by itself, as `integrated` is, with `WorkflowError` from the root entry: in one build with the others it would split their chunks again and they would grow. It has its own row in `size-budget.json` at measured size.
- Without the runtime there are no grants: `tightenPolicy` gives a policy that only a caller of C5 can enforce.

**The runtime takes a guard and imports no profile code.**

```ts
// src/integration/options.ts
export interface EvidenceGuard<N extends string = string> {
  /** Canonical text of all it decides by; a change makes the runtime look at old passes again. */
  text: string;
  trustedHosts: readonly string[];
  wrap(methodology: Methodology<unknown, N>): Methodology<unknown, N>;
  passes(state: WorkflowState<N>, since: number): { item: string; gate: string; seq: number }[];
  /** Kinds that count as a review for this item. */
  reviewKinds(state: WorkflowState<N>, itemId: string): string[];
  /** Why no run may start for this item now: its plan does not hold. Not the start policy. */
  startProblems(state: WorkflowState<N>, itemId: string): string[];
  policy(base: AuthorizationPolicy): AuthorizationPolicy;
}
evidence: Omit<TrustedEvidenceOptions, "trustedHosts"> | "none" | { guard: EvidenceGuard<N> };
```

`profileGuard(binding)` makes one. With it `setupOf` uses `wrap` and `policy`; `planLaunch`, `verify.ts` and `ingest.ts` ask `passes`; `guardOf` hashes `text`; the actor rule uses `reviewKinds`, once for each kind the run is to bring; every start, and every start that waited, asks `startProblems`. The runtime refuses when `trustedHosts` of guard and options differ, and when the state has a plan book and `evidence` is no guard. Its bundle grows by these branches only, and its budget row is set again at measured size by the join unit.

`attempt.profileRevision` is stored at the dispatch already, from `currentTexts`; with the plan in the text, each attempt has its frozen plan with no further field.

## 9. What is there already

| Source | Gives | Used here |
|---|---|---|
| [#31](https://github.com/Ink01101011/ex-workflow/issues/31) generative tests (open, research) | New tests for each candidate by another agent; failures stay as regressions | `check` `generated-tests`, `check` `regression-test`. The loop that makes the tests is the host's. No methodology |
| [#32](https://github.com/Ink01101011/ex-workflow/issues/32) verification first (open, research) | Verifiers are named before the work | The plan is recorded before the start (D10) and frozen (D6) |
| [#33](https://github.com/Ink01101011/ex-workflow/issues/33) counterexamples (open, research) | A search for input that breaks an invariant | `check` `counterexample-search` with a pinned harness, or `review` when an agent searches |
| [#35](https://github.com/Ink01101011/ex-workflow/issues/35) risk | `risk-assessment`, `riskEscalation`, gates that only widen | The level; `from`; `escalateGate` |
| [#36](https://github.com/Ink01101011/ex-workflow/issues/36) context | `context-snapshot`, `contextGroundedViolations`, `repo.changed` | `grounding` |
| [#40](https://github.com/Ink01101011/ex-workflow/issues/40) team configurations | Identity and version of a configuration are the host's; no core change | Same idea of `id` and `version`. Topology, prompts and models stay out of a profile (D14) |
| #34 `compareRuns`, Experimentation | A comparison of runs with a frozen base | Nothing here; #65 and #67 use it to judge a profile |
| `drive` checks | Named checks on a tree | Beside it, section 7 |

The three open research issues stay open: this spec decides nothing about them beyond the rows above.

### pstack

Read for the idea only on 2026-12-28: [github.com/cursor/plugins, folder `pstack`](https://github.com/cursor/plugins/tree/aa9d1dfec8a1e0a24e6cd71fb4f85d8ce66e75cb/pstack), last commit of that folder `aa9d1dfec8a1e0a24e6cd71fb4f85d8ce66e75cb` (2026-12-04), version 0.15.51. Licence: MIT, stated in the folder's own `LICENSE` (Copyright (c) 2026 Lauren Tan) and in its manifest; GitHub shows no licence for the repository as a whole. No text, file, name of a file or asset was copied, and there is no dependency, so no notice is owed.

| Idea there | Here |
|---|---|
| A task is matched to one of several playbooks by its kind | Task classes and `applies`. There an agent chooses from a prompt; here a fixed rule or an operator does |
| Proof on the real artifact, named before the work starts | `check` rows bound to a commit and a harness; the plan comes before the start |
| A measured number needs a check of how it was measured | The `performance` class asks for a benchmark on a pinned harness |
| Competing designs before a decision without precedent | `record` `design-alternatives` |
| A model for each role | **Not taken** (D14) |
| Going on without asking a person where work can be undone | **Not taken**: approvals come from C5 and the floor |

## 10. Negative cases

Each names a way to weaken a guardrail. The test is red without its guard.

| # | Case | Expected | Unit |
|---|---|---|---|
| N1 | Unknown practice kind, class, level, topic, value or key; also `toString`, `__proto__` | `unknown-key` | D1-1 |
| N2 | Missing or empty field, wrong type, version 0, 1.5 or `"1"`, a getter, a function, a cycle | `invalid-shape`, no throw | D1-1 |
| N3 | A key `model`, a model name in a text, an id or an evidence kind | Refused; a longer word that contains one is not | D1-1 |
| N4 | `security-review` as `check`, as `record`, or optional | Refused | D1-1 |
| N5 | A reserved evidence kind | Refused | D1-1 |
| N6 | Two profiles with opposite values for one topic | Refused with both refs | D1-1 |
| N7 | One evidence kind as `check` in one profile and `review` in another | Refused with both refs | D1-1 |
| N8 | Random combinations: another order, one profile more | Same plan; nothing weaker (I1) | D1-1 |
| N9 | Two issuers with different capabilities for one action | `human` | D1-1 |
| N10 | `drop` of a requirement that one source calls mandatory, of the floor, or of an unknown key | Refused | D1-1 |
| N11 | The operator calls a `bug` a `refactor` | The regression test stays | D1-1 |
| N12 | The item names no class, or two, and no operator says one; an unknown `class:` tag | Refused | D1-1 |
| N13 | No profile for the class; `add` of one that is not offered; two versions of one id | Refused | D1-1 |
| N14 | No check left at low risk | Refused | D1-1 |
| N15 | An operator without a name or reason; a worker of the item; a role without `approve-gate` | Refused | D1-2 |
| N16 | A plan is recorded while the item is `in_progress` or `awaiting_human`, is done, or is a question | Refused | D1-2 |
| N17 | The stored book is malformed, lacks a record of the log, or has an edited one | Every reader refuses, `currentTexts` too | D1-2 |
| N18 | An approval of plan A, then plan B, then A again | Denied by digest at B, by event at A | D1-2 |
| N19 | Evidence and a low assessment from before another plan | `config-changed`; level `critical` | D1-2, D1-3 |
| N20 | `profile.resolved` with an unreadable payload | Counts as a change | D1-2 |
| N21 | Another content under the same version | Refused at start, gate and decision | D1-4 |
| N22 | The version of a plan is taken out of the binding | Refused with its name | D1-4 |
| N23 | A `class:` tag or the type is edited after the plan | Refused until a new plan | D1-4 |
| N24 | A check with `from: "medium"` at `medium`, `high`, and with an irreversible factor at `low` | Asked each time | D1-3 |
| N25 | A further review by an author, by the author's actor under another role, or missing | Refused | D1-3 |
| N26 | `checks` all with a higher `from`; a kind twice; an unknown level; `review.from: "critical"` at `high` | `invalid-input`; the last is asked all the same | D1-3 |
| N27 | Settings with and without the new fields | They do not confirm each other | D1-3 |
| N28 | High risk, whatever the profiles, the operator and the methodology: no `security-review`, one by an author, or a role that decides | Refused (I2); six methodologies | D1-4 |
| N29 | High risk and no assessment | As `critical` | D1-4 |
| N30 | An item without a plan: `next()`, a completion at the gate, a decision | Not started; refused; the question stays open | D1-4 |
| N31 | A state from before the wrapper; a gate id no stage has; a phase gate; a stage with another gate; a gate before the start | Refused at `init`, `next()` and `complete()`, or when the stages are made | D1-4 |
| N32 | `withProfiles` twice, also with another wrapper in between | `invalid-input` | D1-4 |
| N33 | `approval` by capability with the gate on the author's stage | Refused when the plan is recorded | D1-4 |
| N34 | A `check` with no harness in the binding | Refused when the plan is recorded | D1-4 |
| N35 | `experimentation`: the ceremony `start` | Refused | D1-4 |
| N36 | A completion with the unwrapped methodology, `moveItem` past the gate, a pass from before the first plan | Listed by `profilePasses`; a good pass under an earlier plan is not | D1-4 |
| N37 | A profile with a looser rule for an action than the policy, or one for an action the policy does not list; a profile that does not read | The stricter rule holds; `invalid-input` with its place | D1-4, E-T |
| N38 | A worker's `produced` names the kind of a `check` | Does not count | D1-4 |
| N39 | Runtime: a plan book and no guard; other trusted hosts in guard and options | Refused, nothing starts | D1-5 |
| N40 | Runtime: the binding changes after a clean look at the passes | Old passes are looked at again | D1-5 |
| N41 | An import of `src/profiles/` or `src/common/profiles/` from an existing entry or from `src/integration/` | The boundary test is red | D1-5 |
| N42 | A plan that lacks or loosens a row of the one before, without an operator: a feature whose `code-review` failed becomes `performance`; a bug whose `regression-test` failed becomes a task | Refused with the names of the rows; with an operator's reason recorded, and event and view have what went | D1-8 |
| N43 | The operator is a role that was sent into the run of the author, also for a review only, or that delivered the artifact; or the evidence book cannot be read | Refused; a role that made nothing, or a person, is taken | D1-8 |
| N44 | A binding without `reviewers`; a plan with a review when none of them is registered, or when all work on the item, as the default author in each of the six methodologies | `invalid-input`; refused when the plan is recorded and at every later use, with what to set. A second reviewer, or a registered one, leads out | D1-8 |
| N44b | The gate is on the stage of the author, and the plan has more kinds of review than the binding names registered reviewers that do not work on the item | Refused when the plan is recorded, before the first start, with both numbers and the kinds. One role more leads out. With a stage for reviews one reviewer is enough | D1-7 |
| N45 | A plan is recorded for each of many items | The book just written is known and frozen, not read again; from the file it is read, compared with the log, and the same | D1-8 |
| N46 | Runtime: a stage asks for a plan (`profile-plan`), and the options give no guard; also when a worker wrote that the policy is met | Refused, nothing starts. The guard and a plan lead out | D1-9 |
| N47 | Runtime: the plan of an item stops holding while it works, waits for a grant or stands at its gate: an edit of its type, or a guard with another binding | Asked at each start and again when a start that waited goes out: refused with what to do, no reservation, no order. A new plan or the right binding leads out. An item that needs no plan is not asked | D1-9 |
| N48 | Runtime: a person approves five times while the gate of the profile refuses, as nobody reviewed | No start, no line, no reservation, the same state. `verifyAgain` with an independent reviewer, then one approval, leads out (C3 D18) | D1-9 |
| N49 | Runtime: death at each write while a plan gets old, a start with a grant is denied, a new plan is recorded and the item goes on | One run and one line for each stage, no reservation left | D1-9 |

## 11. Positive cases

| # | Case | Expected | Unit |
|---|---|---|---|
| P1 | One feature in Scrum and in Kanban | Equal plans; the same evidence is asked; other stages and ceremonies | D1-4 |
| P2 | A low-risk bug with an independent assessment and its regression test | Done with no review and no person | D1-4 |
| P3 | A feature at medium | `code-review` is asked, no person | D1-4 |
| P4 | A release at high | A person, `security-review`, the integrated artifact; then done | D1-4 |
| P5 | `drop` of an optional requirement; `atLeast: "high"` on a low item | Gone; the whole high set is asked. Name and reason are in the record and the event | D1-1, D1-2 |
| P6 | The same plan recorded twice | Same state object, no event | D1-2 |
| P7 | A state without a plan: `profileText`, digests, gates, events | As before, byte for byte; the compat tests do not change | D1-2, D1-3 |
| P8 | Version 2 is activated while version 1 stays | A running item goes on with 1; a new plan has 2 | D1-4 |
| P9 | Back to version 1 for new plans | `active` names it again; the history stays | D1-4 |
| P10 | `withRiskGate`, `withContextGrounding`, `withTrustedEvidence` around or inside | Same requirements | D1-4 |
| P11 | The example profiles | Valid by schema and `readProfile`; each class has one | D1-1 |
| P12 | Shared cases on Node and Python | Equal | D1-2 |
| P13 | The runtime with a guard, on the fake host: a low item, then one at high | Done; `attempt.profileRevision` differs after another plan | D1-5 |
| P14 | A host with `ex-workflow/profiles` only, from the packed tarball, ESM and CJS | A gate opens on accepted evidence | D1-5 |

## 12. Example profiles

D1-1 writes one for each class to `docs/adlc/profiles/<id>.json`. Three of them:

```json
{
  "id": "bug-fix",
  "version": 1,
  "title": "Fix a reported fault",
  "applies": { "classes": ["bug-fix"] },
  "practices": [
    { "kind": "acceptance" },
    { "kind": "check", "evidence": "regression-test" },
    { "kind": "check", "evidence": "test-run" },
    { "kind": "review", "evidence": "code-review", "from": "medium" },
    { "kind": "choice", "topic": "test-order", "value": "test-first" },
    { "kind": "advice", "text": "Name the cause, not only the symptom." }
  ]
}
```

```json
{
  "id": "feature",
  "version": 1,
  "title": "Add behaviour that somebody asked for",
  "applies": { "classes": ["feature"] },
  "practices": [
    { "kind": "acceptance" },
    { "kind": "grounding", "optional": true },
    { "kind": "check", "evidence": "test-run" },
    { "kind": "record", "evidence": "design-alternatives", "from": "medium", "optional": true },
    { "kind": "review", "evidence": "code-review", "from": "medium" },
    { "kind": "choice", "topic": "behaviour", "value": "change" }
  ]
}
```

```json
{
  "id": "release",
  "version": 1,
  "title": "Hand a version to its users",
  "applies": { "classes": ["release"] },
  "practices": [
    { "kind": "acceptance" },
    { "kind": "check", "evidence": "test-run" },
    { "kind": "check", "evidence": "package-check" },
    { "kind": "check", "evidence": "rollback-check", "from": "high" },
    { "kind": "review", "evidence": "code-review" },
    { "kind": "approval", "by": "human", "from": "medium" },
    { "kind": "action", "action": "package.publish", "issuer": "human", "use": "once", "maxTtlMs": 600000 },
    { "kind": "constraint", "text": "Release only the commit that was checked." }
  ]
}
```

A `story` with `operator.class = "release"` and these three profiles; what its gate asks:

| Requirement | Low | Medium | High, critical | Asked by |
|---|---|---|---|---|
| `acceptance` | yes | yes | yes | feature@1, release@1 |
| `check:test-run` | yes | yes | yes | feature@1, release@1 |
| `check:package-check` | yes | yes | yes | release@1 |
| `check:rollback-check` | | | yes | release@1 |
| `review:code-review` | yes | yes | yes | feature@1, release@1 |
| `approval:human` | | yes | yes | floor, release@1 |
| `review:security-review` | | | yes | floor |

`grounding` and `record:design-alternatives` are optional in `feature` and the operator chose another class, so they are not in the plan (section 3).

## 13. Units

One after the other in this order: D1-3 needs `changesPlan` and the list of review kinds from D1-2. No file is in two units, apart from `test/api-surface.json` (COMMON). Files not named here are not changed.

### D1-1: profiles as data (180k)

Files: `src/common/profiles/{types,practices,read,combine,resolve,view}.ts` with tests; `scripts/gen-schema.mjs`, `src/schema/generated.ts`; `docs/adlc/profiles/*.json` and `test/profiles-examples.test.ts`. Cases N1–N14, P5 (resolve), P11.

```ts
// practices.ts
export const LEVELS: readonly RiskLevel[]; export const TOPICS: Readonly<Record<string, readonly string[]>>;
export const MODEL_NAMES: readonly string[]; export const SECURITY_REVIEW = "security-review";
export function keyOf(practice: Practice): string;
// read.ts
export function readProfile(value: unknown): Checked<Profile>;
// combine.ts: section 4, the floor included
export interface Share { source: string; practices: readonly Practice[]; from: RiskLevel }
export function combine(shares: readonly Share[]): Checked<{ requirements: Requirement[]; guidance: Guidance[] }>;
// resolve.ts
export interface ResolveInput { item: Pick<WorkItem, "id" | "type" | "tags">; offered: readonly Profile[];
  operator?: OperatorWord }
export function namedClasses(item: ResolveInput["item"]): Checked<TaskClass[]>;
export function resolvePlan(input: ResolveInput): Checked<ResolvedPlan>;
// view.ts
export function activeAt(plan: ResolvedPlan, level: RiskLevel): Requirement[];
export function planView(plan: ResolvedPlan, level: RiskLevel): string[];
```

Compile the folder with crabpot 1.0.0 before the report. A prototype of `combine` and of a reader with a regular expression, `Map`, `sort` with a comparator and `Object.hasOwn` compiled and gave the same bytes on both sides.

### D1-2: stored plan and staleness (190k)

Files: `src/common/profiles/book.ts`, `src/interface/profile-plan.ts`; `src/common/adlc/canonical.ts`; `src/interface/{authorization-current,authorization-events,config-events,evidence-state,evidence-independence}.ts`; their tests; `test/fixtures/adlc/cases.json`, `test/support/adlc-case-runner.ts`. Cases N15–N20, P5 (record), P6, P7, P12.

```ts
// book.ts
export function readPlanBook(value: unknown, log: readonly LogEvent[]): Checked<PlanBook>;
// profile-plan.ts
export const PROFILES_KEY = "adlc-profiles";
export interface PlanInput { item: string; by: string; operator?: OperatorWord }
export interface PlanSource { profiles: readonly Profile[]; active: readonly ProfileRef[] }
export function recordPlan<N extends string>(state: WorkflowState<N>, input: PlanInput, source: PlanSource,
  fits: (plan: ResolvedPlan) => Rejection[], now: Timestamp): Checked<{ state: WorkflowState<N>; plan: ResolvedPlan }>;
export function planOf(state: WorkflowState<string>, itemId: string): Checked<PlanRecord | undefined>;
export function planProblems(state: WorkflowState<string>, item: WorkItem, source: PlanSource): Rejection[];
```

`fits` is the check against the binding; D1-4 gives it, and the entry exports `recordPlan` with it filled in. New kinds of shared cases: `profile` (`readProfile`), `plan` (`resolvePlan`), `plan-book` (`readPlanBook`); `profile-text` gets cases with `practices`. `reviewKind` becomes `string | readonly string[]`.

### D1-3: levels and further reviews in the evidence policy (150k)

Files: `src/interface/{trusted-evidence,trusted-evidence-options}.ts` with tests. Cases N19 (assessment), N24–N27, P7. It changes code that three security reviews have read, so a security review of the diff is due before the join.

### D1-4: the wrapper (200k)

Files: `src/interface/{profiles,profile-binding,profile-stages,profile-settings,profile-rows,profile-gate,profile-passes,profile-policy}.ts` with tests and `profiles.fixtures.ts`; `test/profiles.e2e.test.ts`; `src/interface/untrusted-passes.ts` (the way back after a new plan). Cases N21–N23, N28–N38, P1–P4, P8–P10.

```ts
// profile-binding.ts
export function profileBinding(input: unknown): ProfileBinding;                         // checked, frozen
export function planFits(binding: ProfileBinding, state: WorkflowState<string>): (plan: ResolvedPlan) => Rejection[];
// profile-settings.ts
export function evidenceSettings(plan: ResolvedPlan, binding: ProfileBinding): TrustedEvidenceOptions;
// profile-passes.ts
export function profilePasses(state: WorkflowState<string>, binding: ProfileBinding, since?: number): Pass[];
// profile-policy.ts
export function tightenPolicy(base: AuthorizationPolicy, profiles: readonly Profile[]): AuthorizationPolicy;
```

### D1-5: guard of the runtime, entry, guide (200k)

Files: `src/integration/{options,current,launch,ingest,verify}.ts` with tests; `src/profiles/{index,guard}.ts`; `test/integration-boundary.test.ts`, `test/profiles-coverage.test.ts` (each N and P row cites a test); `package.json`, `tsup.config.ts`, `scripts/size.mjs`, `scripts/check-dist.mjs`; `docs/guide/{profiles,README,entry-points}.md`; `CHANGELOG.md` (unreleased, experimental). Cases N39–N41, P13, P14. `size-budget.json` is set by the join unit from the full build. When it nears its cap: stop after the guard and the entry, and leave the guide.

After D1-5: one security review of D1-3 and D1-4, then the join with the full gate and the parity run.

## 14. What others need

**#67 (E5, promotion)**

- A candidate is a `Profile` with a higher `version`. Promotion adds it to `profiles` and names it in `active`; rollback names the older one again. Both are changes of the binding, by an authorized person, outside the engine. Nothing in D1 writes a profile.
- "Existing runs keep their version, new runs take the approved one" is D6 with P8 and P9. The old version must stay in `profiles` while an open item has a plan of it.
- For "no automatic weakening": compare the candidate with the present version by the order of I1. #67 writes that comparison; `combine` gives it: the present version is not weakened exactly when combining both gives the requirements of the candidate, apart from `sources`.
- For the dry run: `resolvePlan` with other offered profiles, and `planView`.

**bantamkit**

- Keep the profile files and the binding outside the agent's reach; load them, check them with `readProfile`, and give the same `ProfileBinding` to every call.
- Produce the evidence: run each `check` on a pinned harness, report its digest, and set `kinds` of the dispatch (C5 D30a). A `regression-test` harness must run the test on the base as well.
- Show `planView` to the person before the start and at each question.
- Ask a person for the operator's word; `human` is only a word to the engine.
- Nothing new in the ports of `ex-workflow/integrated`: the guard is an option.

## 15. Limits

- `record`, `choice`, `constraint` and `advice` rest on the worker's word or on nothing. The view says so.
- The engine does not see whether a test was written first. The harness of `regression-test` shows that the test fails without the change, and that is all.
- `security-review` proves that an independent verifier answered, not that the look was good.
- The model name rule knows a list of words. A name that is not on it passes as text; it has no effect.
- Anybody who may edit an item can change its type or tags. The plan is then refused, a weaker one needs an operator (D15), and the floor holds in any case. Before the first plan nothing stops a wrong class.
- `gone` is what one plan let go of the plan before it. When a later plan is recorded, the view of that one does not repeat it; the book and the log keep it.
- Until somebody assesses the present artifact, the risk is `critical`. A low-risk item needs an independent role with `verify` or a person for that, once for each new subject.
- A stock role set has one role that can review, so a review needs one more role (C5 section 11).
- Waterfall phase gates, the conclusion of an investigation, and the selection and integration ceremonies of an experimentation are not guarded.
- An `approval` by a capability is given by the role that completes the item in the stage for reviews. When a role without that capability completes it, the gate refuses; it does not ask a second role.
- A role that has not worked on the item yet may assess it before the start and work on it later. That assessment counts for the start only.
- A new plan makes all evidence of the item stale, also what both plans ask for.
- A profile taken out of the binding stops its open items. That is meant: it is the way to withdraw a bad version.
- Whoever can write the state can write a plan that agrees with the log (C5 section 11).
- `exwf` does not know profiles. An item that it completes is listed by `profilePasses`.
- With the gate on the author's stage, a kind that was a `check` and becomes a `review` in a later plan frees the worker who was sent for it.
- An existing workflow cannot take on profiles: nothing adds a gate to a stored stage (section 7).
- An assessment names a role and no actor.
