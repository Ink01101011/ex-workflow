[Guide](README.md)

# Composable policies

`ex-workflow/policies` holds policies you opt into per run by wrapping a methodology. A wrapped methodology keeps every other member, its `name` included, so it runs on the same core and its state persists through the file adapter like the plain one's. The policies are SDK-only: `exwf` runs the built-in factory with only the context-grounding hooks added, so it judges a `context-grounded` stage by the snapshots an SDK host recorded (see [Known limitations](limitations.md)).

## Risk-adaptive gates

A gate's requirements are static: the same approval for a typo fix and a production change. `withRiskGate` lets the item's recorded risk add to them, never take away:

```ts
import { addItem, complete, decide, init, next } from "ex-workflow";
import { kanban } from "ex-workflow/kanban";
import { recordRiskAssessment, withRiskGate } from "ex-workflow/policies";

const m = withRiskGate(kanban(), { gates: ["code-review"] }); // only these gate ids escalate
// ... init with a review stage carrying gate { id: "code-review", requires: [{ capability: "review" }], ... }

// after the work, an independent role with capability verify (or "human") assesses the item
state = recordRiskAssessment(state, m, {
  item: "CART-12",
  level: "high", // "low" | "medium" | "high" | "critical"
  factors: ["prod-infra", "secrets"], // free strings
  ref: "risk/CART-12.md", // the host's assessment artifact
  subject: "3f2c1e0", // optional: the SHA or ref assessed
  by: "risk-reviewer",
}).state;

// the reviewer completes as usual: low passes on the static gate, high raises a human pending
const done = complete(state, m, handoff, accounting);
```

- **The assessment** is evidence `risk-assessment` with `data: { level, factors, subject? }`, recorded through `applyAction` (action `risk.assess`, so your rules see it). `recordRiskAssessment` refuses `invalid-input` for an unknown key or level, a non-string factor, an empty `ref`, an assessor that is neither `human` nor a role with capability `verify`, and an assessor that worked on the item: any role that dispatched it since its last rework (every stage, not only the last), its assigned role, or its author.
- **Which assessment counts:** only fresh ones (recorded after the item's last rework), with well-formed `data`, by a qualified and independent assessor (re-checked when the gate is resolved). The strictest one wins, so a later, lower assessment does not relax an earlier one; only rework does. With none, the level is `critical`.
- **The table** says what each level adds to the static gate. `DEFAULT_RISK_TABLE`:

  | Level | Adds |
  |---|---|
  | `low`, `medium` | nothing |
  | `high`, `critical` | `"human"` |

  Pass your own as `withRiskGate(m, { gates, table })`: every level needs a row `{ requires: GateRequirement[]; evidence?: string[] }`, and a stricter level must include everything the level below it adds, so a missing or rejected assessment (`critical`) never asks for less than a `low` one. E.g. `medium: { requires: [{ capability: "security-review" }], evidence: ["sbom"] }` with `high` and `critical` both `{ requires: [{ capability: "security-review" }, "human"], evidence: ["sbom"] }`. Invalid options fail `invalid-input` when you wrap.
- **`gate.resolved`**: on a gated completion, `complete()` appends `gate.resolved { item, gate, requires, evidence, reason }` before `gate.passed` or `pending.raised`, with the requirements actually checked and `reason: { level, why, assessment, by }` (`why` is `assessed`, `missing`, `invalid` or `not-independent`). A gate the policy does not name records the static gate with `reason: {}`.
- **`decide`** judges a pending gate against the `gate.resolved` that `complete()` recorded with that pending (a resolution appended later does not apply; with none, the static gate applies), so a role cannot approve an escalation to a human, also through `exwf decide`.
- **Any methodology** may implement the hook itself: `Methodology.escalateGate(state, item, gate)` returns `{ requires, evidence, reason }` or `undefined`. Core only appends what it returns to the static gate, so a hook can tighten a gate but never loosen it. `withRiskGate` keeps an existing hook and widens with both.
- `riskEscalation(state, item, gate, options)` is the resolver on its own, for hosts that want the answer without wrapping; it validates `options` the same way (`invalid-input`).

## Context-grounded entry

A worker that starts from a stale picture of the repository builds on assumptions nobody checked. `withContextGrounding` lets an item enter a stage only with a fresh context snapshot that cites at least one source and that `human` or a registered role other than the item's workers recorded:

```ts
import { next } from "ex-workflow";
import { kanban } from "ex-workflow/kanban";
import {
  recordContextSnapshot,
  recordRepoChange,
  withContextGrounding,
} from "ex-workflow/policies";

const m = withContextGrounding(kanban(), { entry: ["dev"] }); // optional: exit: ["dev"]
// init with m: the dev column's entry policies gain { kind: "custom", id: "context-grounded" }

// a scout (a registered role that does not work on the item, or "human") records what it verified
state = recordContextSnapshot(state, m, {
  item: "CART-12",
  revision: "4f2c1e0",
  assumptions: [
    {
      claim: "cart totals are integer cents",
      required: true,
      source: { path: "src/cart.ts", lines: [10, 24], hash: "9b1d…" },
    },
    { claim: "no caching layer in front of the cart" }, // no source: unverified
  ],
  ref: "ctx/CART-12.json", // the host's snapshot artifact
  by: "scout", // a role registered in the state
}).state;

const { briefs } = next(state, m); // brief.context: what was verified, where, what went stale

// the host reports what each new revision changed
const changed = recordRepoChange(state, m, {
  revision: "a71b2d9",
  paths: ["src/cart.ts"], // as `git diff --name-only -z` lists them
  by: "ci",
});
changed.warnings; // context-stale for each in-flight item whose snapshot cites a changed path
```

- **The snapshot** is evidence `context-snapshot` with `data: { revision, assumptions }`, recorded through `applyAction` (action `context.snapshot`). An assumption is `{ claim, required?, source?: { path, lines?: [from, to], hash } }`; one without a `source` is unverified. `recordContextSnapshot` refuses `invalid-input` for a snapshot with no sourced assumption and for a `by` that is neither `human` nor a registered role, or that worked on the item (dispatched it since its last rework, is assigned to it, or authored it). The engine compares paths and hashes, it never reads a file.
- **Paths** are repository-relative POSIX paths as Git lists them, compared exactly (case included): `src/cart.ts`, not `./src/cart.ts`, `/src/cart.ts` or `src\cart.ts`. They must also be Unicode NFC (macOS file systems may hand you NFD), at most 4096 characters, with no control or bidirectional formatting character and no leading or trailing whitespace. Read them from `git diff --name-only -z` (NUL-separated and unquoted) or with `git -c core.quotePath=false`: by default Git prints a non-ASCII name quoted and escaped (`"caf\303\251.ts"`), which is refused. Both recorders refuse any other spelling with `invalid-input`.
- **`repo.changed`**: `recordRepoChange` (action `repo.change`) appends `repo.changed { revision, paths }`. A snapshot is stale when a later `repo.changed` lists a path it cites (event order, not timestamps; the revision alone does not decide). No item status changes: an item in `in_progress`, `review` or `awaiting_human` gets a `context-stale` warning in `ApplyResult.warnings` when this change made its snapshot stale, and a `todo` item is re-checked by its entry policy when the planner reaches it.
- **The policy** (`contextGroundedViolations`, rule `policy:custom:context-grounded`) fails an item with no qualifying fresh snapshot, with a stale one, or with a `required` assumption that has no source. A snapshot qualifies when its data is valid, it has at least one sourced assumption and `human` or a registered role that does not work on the item recorded it; the latest qualifying one counts, so a snapshot a worker wrote into the state by hand never replaces an independent one, and one recorded by a role that later works on the item stops counting. Rework drops every snapshot. `next` reports such a `todo` item under `skipped` with reason `entry-policy` and the message. A qualifying snapshot whose required claims are all sourced passes; unverified optional claims are listed in `brief.context.unverified`.
- **`brief.context`** is `contextOf(state, item)`: `{ revision, assumptions, snapshot, by, stale, unverified }`.
- **Any methodology** may answer custom policies itself: `Methodology.customPolicy(state, item, policy)` returns the violations, or `undefined` for the default check (evidence `policy:<id>`); `Methodology.briefContext(state, item)` fills `brief.context`. `withContextGrounding` keeps existing hooks for every other policy id and composes with `withRiskGate` in either order.

## Comparing runs

`compareRuns` compares finished runs of two or more variants (a variant is whatever the host changed: a role's model tier, a config, a methodology). It is a pure function over `WorkflowState` values; the scenario suite, running each variant and scoring stay with the host.

```ts
import { loadState } from "ex-workflow/adapters";
import { compareRuns } from "ex-workflow/policies";

const result = compareRuns(
  [
    { variant: "V0", scenario: "bug-fix-1", passed: true, state: await loadState(dirV0Bug1) },
    { variant: "V1", scenario: "bug-fix-1", passed: true, state: await loadState(dirV1Bug1) },
    // ... one record per variant and scenario run; a scenario may run more than once
  ],
  { baseline: "V0", mustPass: ["bug-fix-1"], passTolerance: 0.1, costTolerance: 0.05 },
);
result.winner; // "V1", or null when no eligible variant beats the baseline beyond the tolerances
result.reason; // why
result.variants; // ranked VariantResult[]: { variant, runs, passed, passRate, mean, regressions, missing, eligible }
```

- **`passed`** is your scorer's verdict for that run. The engine derives the rest from the state: `mean` holds, per variant, the mean of `tokens` (accounting `tokensIn + tokensOut`, after corrections), `durationMs`, `turns` (accounting lines), `humanInterventions` (`pending.raised` plus `blocker.cleared` events), `reworks`, `escalations` and `itemsDone`.
- **`passRate`** weighs each scenario once: the mean over the scenarios the variant ran of the share of that scenario's runs that passed, so more runs of an easy scenario do not raise it; `runs` and `passed` count runs.
- **Eligible** means no `mustPass` scenario has a failing run (`regressions`) and the variant ran every scenario the baseline ran and every `mustPass` one (`missing`).
- **Ranking**: eligible first, then `passRate` descending, then mean tokens, mean duration and mean human interventions ascending, then the variant id in code-unit order. The input order of `runs` never changes the result.
- **Winner**: the first ranked eligible variant other than the baseline whose `passRate` is at least the baseline's minus `passTolerance` and that is better, by a `passRate` above the baseline's plus `passTolerance` or by mean tokens below the baseline's times `1 - costTolerance`. Tolerances are fractions in `[0, 1]`, default `0`.
- **Refused with `invalid-input`**: no runs, a non-array `runs`, an id that is not a valid id (`__proto__`, `toString` and the like included), a baseline or `mustPass` scenario no run names, a tolerance outside `[0, 1]`, a non-boolean `passed`, a state without `events`, `accounting` and `items`, a non-finite or negative token or duration figure, and token or duration totals or means that overflow to infinity. Only own properties of the options, run records and states are read (an inherited `{ __proto__: … }` value counts as absent). Variants of different methodologies compare on the same metrics.
