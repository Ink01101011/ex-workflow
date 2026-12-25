# Versioned team configurations for Experimentation (#40)

Issue: [#40](https://github.com/Ink01101011/ex-workflow/issues/40), research (no priority label).
Status: proposed. Done: the duplication audit, the gap and boundary analysis, a host-side contract and a synthetic example ([`scripts/example-team-configurations.ts`](../../scripts/example-team-configurations.ts)). Not done: any change under `src/`, any new export, CLI command, schema document, state field, event kind or methodology; the pilot itself. No real model or agent was run for this report, and every number the example prints is synthetic. Owner decision (2026-12-02, design spec section 29): issue #40 is closed on this evidence; no pilot is scheduled.
Reference: [arXiv:2610.32686](https://arxiv.org/abs/2610.32686) (OpenDraco, 23 October 2026). The paper's claims are taken from the issue text; the paper itself was not read for this report.

Audited tree: `05dc1b5` (`main`, 1.4.0). Links are relative to the repository root as of that commit.

## Decision and scope

Recommend **no core change and no new methodology**. A team configuration is a
host-side, versioned document. Its identity is a hash the host computes; the
engine carries that identity in fields it already has. Each configuration runs
as an Experimentation candidate at the same frozen base SHA, harness, budget and
model, and `compareRuns` ranks the finished runs. The example shows this end to
end with synthetic outcomes.

Why: [#34](https://github.com/Ink01101011/ex-workflow/issues/34) already decided
the shape (variants as Experimentation candidates, `compareRuns` in
`ex-workflow/policies`, variant manifest and scoring host-side; design spec
section 27, rows "#34 `compareRuns`" and "#34 Scope"). What #40 adds is a
concrete contract for multi-agent topologies and one case #34 did not cover: in
a bug-fix pilot the candidate SHA is the fix commit, so the configuration hash
cannot "take the candidate SHA's place" as the #34 Scope row allows for
evaluation variants. The identity has to travel in other existing fields
(section "Minimal versioned contract").

## Duplication audit

Sources read at `05dc1b5`:
[`src/methodologies/experimentation/`](../../src/methodologies/experimentation/) (config, record, ceremonies, rules, metrics, roles, stages, `index.test.ts`),
[`src/core/records/experimentation.ts`](../../src/core/records/experimentation.ts),
[`src/core/types.ts`](../../src/core/types.ts) (`Role`, `WorkItem`, `Evidence`, `Handoff`, `Accounting`, `WorkflowExt`, `LessonChange`),
[`src/core/complete.ts`](../../src/core/complete.ts), [`src/core/accounting.ts`](../../src/core/accounting.ts), [`src/core/budget.ts`](../../src/core/budget.ts),
[`src/common/compare-runs.ts`](../../src/common/compare-runs.ts) and its test, [`src/common/frozen.ts`](../../src/common/frozen.ts), [`src/common/independence.ts`](../../src/common/independence.ts),
[`src/interface/ext.ts`](../../src/interface/ext.ts), [`src/policies/index.ts`](../../src/policies/index.ts), [`src/schema/index.ts`](../../src/schema/index.ts),
[`src/cli/commands.ts`](../../src/cli/commands.ts) (usage lines),
[`scripts/example-experimentation.ts`](../../scripts/example-experimentation.ts),
the guide ([Standalone investigation and experimentation](../guide/investigation-and-experimentation.md), [Comparing runs](../guide/policies.md#comparing-runs), [Known limitations](../guide/limitations.md)),
the [design spec](../superpowers/specs/2026-10-19-ex-workflow-design.md) sections 24, 27 and 28,
[`docs/principles.md`](../principles.md), the other reports in this directory, and the
titles of all 36 issues returned by `gh issue list --state all --limit 100`
(bodies read for #40 only).

| Capability the issue names | Verdict | Where it exists | What is missing |
| --- | --- | --- | --- |
| Team topology (who does which step) | Partly supported | Roles are data: `Role` in [`types.ts`](../../src/core/types.ts) (`capabilities`, `modelTier`, `inputs`, `outputs`, `constraints`); `registerRole` adds roles. An Experimentation candidate has one `author` ([`records/experimentation.ts`](../../src/core/records/experimentation.ts)). | No record of the ordered steps inside one candidate attempt. A builder→reviewer team is one candidate whose author is the builder role; the team's reviewer or tester is host-internal. The Experimentation `validator` is the independent validator, not the team's reviewer ([`ceremonies.ts`](../../src/methodologies/experimentation/ceremonies.ts) `validate` refuses the candidate author via `independenceConflicts`). |
| Prompt, model and tool references | Partly supported | `Accounting.model` (required non-empty by `complete`, [`complete.ts`](../../src/core/complete.ts)); `Role.modelTier` (a tier, not a model id); `LessonChange` kind `skill` is a note to the host about a role prompt. | No field for a prompt reference or a tool list. |
| Runtime parameters | Absent, except budget | `ExperimentationConfig.candidateBudget` / `totalBudget` ([`config.ts`](../../src/methodologies/experimentation/config.ts)), enforced at `start`, `submit` and `compare`. | Temperature, turn limits per step and similar parameters have no field; unknown config keys are refused (`config-invalid`). |
| Configuration identity | Partly supported (decided, not specified) | Spec 27 row "#34 Scope" and [eval-driven-improvement.md](eval-driven-improvement.md) ("Variant manifest: methodology name, config/roles hash, model per role") put the manifest and its hash host-side. Candidate ids and `RunRecord.variant` accept any valid id (`assertId`). | No canonical form, no identity format, no example. The core cannot hash (no `crypto` below the outer layer, [principles.md](../principles.md) rule 1). |
| Provenance on candidates and results | Supported for code; partly for configuration | Frozen `baseSha` and `harness`, owned `workspace`, submitted `sha`, `command`, `log`, validation bound to the exact SHA and harness (`frozenChanges`), terminal logs. Tests in [`index.test.ts`](../../src/methodologies/experimentation/index.test.ts): "requires host provenance matching the frozen workspace and harness", "rejects ineligible harness provenance and exact selected-SHA mismatch", "rejects stale SHA, author validation, early compare, repeated submission and workspace reuse". | No defined place for the configuration identity; the free-text carriers listed below work but are a convention, not a checked contract. |
| Repeatable comparison | Supported | Experimentation `compare` (eligible only, score by `direction`, tie-break by candidate id; test "parallel candidates independently validate and winner integrates at a changed target", "failed and timed-out candidates produce no winner"). `compareRuns` (ranking, `mustPass`, tolerances, repeated scenarios; tests in [`compare-runs.test.ts`](../../src/common/compare-runs.test.ts): "input order never changes the result, floats included", "repeated runs of one scenario: …", "mixed methodologies compare on the same metrics"). | `compareRuns` reads one whole state per run, so one state holding three candidates cannot be split per configuration. Its `tokens` come from `state.accounting` only: Experimentation `overhead` and the `spent` of ceremonies are not counted. `humanInterventions` is a count, not review time. |

Other places checked, with nothing equivalent: the CLI has `exwf init experimentation` and the ceremony commands, no comparison command (`compareRuns` is SDK-only, spec 27 row "#34 Owner decisions (2026-11-06)"); `src/schema/` has `experimentationConfigSchema` and no team or variant manifest document; `src/interface/` has the extension-state accessors and the policy wrappers only.

Issues: #34 (closed) is the direct predecessor and decided the approach; #38 (closed) produced Experimentation; #53 (open, "REPA: Measure error propagation across agent handoffs") and #55 (open, "technique propagation") concern multi-agent work but, by title, not configuration identity; no other issue proposes a team configuration contract. Spec 28 lists #40 as out of scope for 1.4.

**Verdict.** Not a full duplicate: the mechanisms exist (Experimentation, `compareRuns`, accounting, budgets), and #34 already chose to keep the variant manifest host-side, but no contract, identity format or example for team configurations exists, and the bug-fix case needs the identity outside `ExperimentCandidate.sha`. With this report and the example, nothing remains that needs code; #40 can close as answered by existing mechanisms once the owner accepts the host-side contract.

## Gap and implementation boundary

Missing: (1) a documented team-configuration shape, (2) a canonical form and identity format, (3) a convention for where the identity is recorded, (4) a demonstration. Prompt references, tool lists and runtime parameters have no engine field, and they do not need one: the engine never runs a model ([README](../../README.md) "How a run works", step 3).

| Option | Where | Cost | Verdict |
| --- | --- | --- | --- |
| A. Host-side contract plus example | `docs/research/` and `scripts/example-team-configurations.ts` | None to the package surface | **Recommended** |
| B. Adapter helper (`teamConfigurationId`) | `src/adapters/` (outer layer, may use `node:crypto`) | New export: minor release, API surface row, size re-measure | Only if hosts disagree on the canonical form |
| C. Core extension (optional `configuration` field on `ExperimentCandidate`) | `src/core/records/experimentation.ts` | State shape, schema and compat changes; minor release | Only if a pilot shows the free-text carriers are misused |
| D. New methodology | `src/methodologies/` | Large; renames Experimentation | Rejected (acceptance criterion 5) |

Recommendation: **A**. Every field the identity needs exists today; hashing must happen outside the pure core; and the frozen surface of a patch release cannot change. B and C stay available as additive minor changes if a measured pilot shows a need.

## Minimal versioned contract

A host-side document; nothing here is an engine type.

```ts
interface TeamConfiguration {
  contract: "team-configuration/1"; // version of this contract
  name: string; // valid id characters: letters, digits, - _ .
  version: string; // version of this configuration, e.g. "1.0.0"
  model: string; // frozen model reference, the same string as Accounting.model
  topology: { step: string; role: string; prompt: string; tools: string[] }[]; // ordered
  parameters: Record<string, number | string | boolean>; // e.g. temperature, maxTurnsPerStep
}
```

- **Canonical form**: JSON with object keys sorted at every level, arrays in order (the topology order matters).
- **Digest**: `sha256:` plus the 64 hex digits of the SHA-256 of the canonical form.
- **Identity**: `<name>.v<version>.<first 16 hex digits of the digest>`, e.g. `single-agent.v1.0.0.5edebec60e1a2312`. It must pass `assertId` ([`errors.ts`](../../src/core/errors.ts): at most 128 characters, `[A-Za-z0-9][A-Za-z0-9._-]*`, no `..`, not a reserved name), so it can be a candidate id and a `compareRuns` variant.
- Any change to any field (including `version`, a prompt reference or a parameter) changes the digest and the identity; key order does not.

Existing fields that carry the identity and provenance (each checked in the source at `05dc1b5`):

| Record | Field | Carries | Constraint in the source |
| --- | --- | --- | --- |
| `ExperimentCandidate` ([records/experimentation.ts](../../src/core/records/experimentation.ts)) | `id` | identity | `assertId`, unique within `freeze` |
| `ExperimentCandidate` | `command` | `… --config <identity> --digest <digest>` | non-empty string at `submit` |
| `ExperimentCandidate` | `log`, `validation.evidence`, `terminalLog` | host log refs naming the identity | non-empty strings |
| `ExperimentationState` | `baseSha`, `harness` | frozen inputs, the same for every configuration | `freeze`; `provision`, `submit` and `validate` refuse a mismatch |
| `WorkflowState` | `config` (`candidateBudget`, `totalBudget`) | frozen budget | locked config keys |
| `WorkItem` ([types.ts](../../src/core/types.ts)) | `tags`, `description` | identity, digest | set at `addItem` |
| `Evidence` via `Handoff.produced` | `{ kind: "team-configuration", ref: <digest> }` | digest on the item | `complete` adds every `produced` entry as evidence |
| `Evidence` | `data` (since 1.3) | the full manifest, if the host wants it in the state | a 1.2.x reader rejects it ([Known limitations](../guide/limitations.md)) |
| `Accounting` | `model`, `role` | frozen model id; the candidate author | `model` non-empty; `role` equals the dispatched role |
| `RunRecord` ([compare-runs.ts](../../src/common/compare-runs.ts)) | `variant`, `scenario`, `state`, `passed` | identity, bug id, the run's state, resolved | `assertId` on `variant` and `scenario`; `passed` boolean |

Not recommended as carriers: `ExperimentCandidate.sha` (it is the fix commit in a bug-fix pilot); extra keys in ceremony input (stored in the event payload by `structuredClone`, but not a documented field); a host key under `state.ext` (`WorkflowExt` accepts any key, but the README documents `ext` for methodology records only).

## Pilot design

Proposed, not run.

- **Arms**: three configurations that differ only in `topology`: single agent; builder then reviewer; builder then tester. `model`, prompt references per role, `parameters` and `version` scheme are fixed before the first run.
- **Frozen**: one base SHA per bug, one harness (its identity in `harness`), one `candidateBudget` and `totalBudget`, one model id.
- **Bug set**: a fixed list of bugs, each a scenario. One Experimentation workflow per (configuration, bug), one candidate in it, because `compareRuns` compares whole states. Repeat each pair at least three times to measure noise; `compareRuns` accepts repeated scenarios.
- **Recorded**: resolved = independent validation passed and reproducible; cost per resolved issue = total tokens of the arm divided by resolved runs (from `VariantResult.mean.tokens × runs / passed`); human review time measured by the host per run (the engine has no field for it; `humanInterventions` counts `pending.raised` and `blocker.cleared` events only).
- **Decision rule**, fixed in advance: baseline = single agent, `passTolerance` and `costTolerance` set from the noise runs, `mustPass` if some bugs must not regress.

What the example shows: identities stable across two computations and across key order, changed by one parameter; the same base SHA, harness, budget config and model in all nine runs (asserted); the identity in the candidate id, `command`, item `tags` and a `team-configuration` evidence entry; each final state valid against `workflowStateSchema`; a `compareRuns` ranking (builder-tester, single-agent, builder-reviewer for the synthetic scores) with no winner, because a one-in-three difference is inside the declared `passTolerance` of 0.34; cost per resolved issue computed from the comparison.

What it does not show: a real model, agent, workspace, Git operation or harness run; human review time; per-step usage inside a team; repeated runs and noise estimation; integration of a selected fix.

## Trade-offs and limitations

- **Cost**: a two-step team spends more tokens per attempt. Cost per resolved issue can still be lower or higher than a single agent's; only measurement decides. The example's figures are invented.
- **Quality**: resolved rate on a harness measures one thing. Review findings, regressions outside the harness and patch size are not in the comparison unless the host scores them into `passed` or `mustPass`.
- **Review time**: the engine does not record it; the host must measure and report it beside `compareRuns`.
- **No assumed winner**: a multi-agent configuration is not presumed better. The paper's 12 of 77 SWE-bench issues resolved is preliminary evidence from one baseline, not a result about topologies. With three bugs the example cannot separate the arms and says so (`winner: null`).
- **Usage attribution**: one candidate has one completion, so `compareRuns` sees one accounting line per run (`turns` is 1 for every arm) and the host must put the team's total usage in it; per-step usage is lost unless the host keeps it elsewhere. Experimentation `overhead` (validation cost) is not in `compareRuns` tokens.
- **Trust**: the identity proves which configuration text the host declared, not that the host ran it. The engine checks strings and provenance linkage, as for every host-reported artifact (README Known limitations, "The host executes").
- **Model drift**: a frozen model id does not freeze provider-side behaviour; repeated runs at different times may differ.

## Acceptance criteria

| Criterion | State | Evidence |
| --- | --- | --- |
| Complete the duplication audit with concrete file/test references; close as duplicate if already supported | Met | Section "Duplication audit": not a full duplicate; close as answered by existing mechanisms once the contract is accepted |
| Document the gap and implementation boundary before coding | Met | Section "Gap and implementation boundary": option A, no `src/` change |
| Demonstrate reproducible configuration identity and comparable results using existing Experimentation mechanisms | Partly met | `scripts/example-team-configurations.ts` demonstrates both with synthetic outcomes only; no real run |
| Document cost, quality, review-time trade-offs and limitations without assuming multi-agent configurations outperform a single agent | Met | Section "Trade-offs and limitations"; no measured data |
| Do not add a new methodology merely to rename existing candidate experimentation | Met | No methodology, export, CLI command, schema or state change |
