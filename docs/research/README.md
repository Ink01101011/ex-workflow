# Methodology research

> **Status (2026-10-28): superseded.** These reports recommended composing both protocols on an existing methodology for a pilot. The owner chose standalone methodologies instead, shipped in 1.1.0 as `ex-workflow/investigation` and `ex-workflow/experimentation`; see the [design spec, section 24](../superpowers/specs/2026-10-19-ex-workflow-design.md#24-phase-8-implementation-addenda-110-investigation-37-and-experimentation-38). Kept as the research record; the walkthroughs below describe the proposals, not the shipped API.

Research against local revision `a8bd646` (1.0.1), 2026-10-28. These reports
complete the investigation deliverables, not design approval or runtime implementation.
The examples are proposed walkthroughs; their outcomes are illustrative, not measured results.

| Priority | Issue | Report | Recommendation |
| --- | --- | --- | --- |
| P3 — Exploratory | [#37](https://github.com/Ink01101011/ex-workflow/issues/37) | [Hypothesis-driven investigation](hypothesis-driven-investigation.md) | Composable investigation protocol, validated by the host |
| P3 — Exploratory | [#38](https://github.com/Ink01101011/ex-workflow/issues/38) | [Isolated experimentation](isolated-experimentation.md) | Composable execution adapter and promotion policy |

P2 reports, against `75e2af5` (1.1.1), 2026-11-03. Research only; nothing implemented.

| Priority | Issue | Report | Recommendation |
| --- | --- | --- | --- |
| P2 — Strong interest | [#34](https://github.com/Ink01101011/ex-workflow/issues/34) | [Eval-driven improvement](eval-driven-improvement.md) | Reuse Experimentation with methodology variants as candidates; add a scenario suite and `compareRuns` |
| P2 — Strong interest | [#35](https://github.com/Ink01101011/ex-workflow/issues/35) | [Risk-adaptive autonomy](risk-adaptive-autonomy.md) | Composable gate policy: requirement resolved from a risk assessment, stricter only |
| P2 — Strong interest | [#36](https://github.com/Ink01101011/ex-workflow/issues/36) | [Context-grounded planning](context-grounded-planning.md) | Composable entry policy plus a stale-context rule driven by host `repo.changed` |

Host-side research, against `05dc1b5` (1.4.0), 2026-12-02 (design spec, section 29). Research only; nothing under `src/` changes, no real model was run, and each example prints synthetic numbers.

| Priority | Issue | Report | Recommendation |
| --- | --- | --- | --- |
| Research | [#40](https://github.com/Ink01101011/ex-workflow/issues/40) | [Versioned team configurations](versioned-team-configurations.md) | Host-side versioned contract and identity; reuse Experimentation and `compareRuns`; no core change |
| Research | [#50](https://github.com/Ink01101011/ex-workflow/issues/50) | [Trace-driven conditional procedures](trace-driven-procedures.md) | Host-side loop on existing records (`compareRuns`, Experimentation SHA, evidence, agreements); no engine change; real pilot pending |

ADLC research, against `d9e17c5` (`feat/adlc`), 2026-12-29. Research only; nothing under `src/` changes, and no model was run for #31, #32 and #33: the owner accepted their recommendations on 2026-12-29. Their examples use planted faults and measure no effect on real work.

| Issue | Report | Recommendation |
| --- | --- | --- |
| [#31](https://github.com/Ink01101011/ex-workflow/issues/31) | [Generative tests](generative-tests.md) | Composable policy: a pinned generator as `check`, a loop that the host runs, and an independent review when a model writes the tests |
| [#32](https://github.com/Ink01101011/ex-workflow/issues/32) | [Verification first](verification-first.md) | Composable policy: a `check` whose harness needs red on the base and green on the subject |
| [#33](https://github.com/Ink01101011/ex-workflow/issues/33) | [Counterexample search](counterexample-search.md) | Composable policy: the loop of #31 with invariants in place of a reference |
| [#53](https://github.com/Ink01101011/ex-workflow/issues/53) | [Handoff error propagation](handoff-error-propagation.md) | Pilot run: no gain; the baseline left no room |
| [#54](https://github.com/Ink01101011/ex-workflow/issues/54) | [Clarification questions](clarification-questions.md) | Pilot run: no gain; more decisive facts found, not shown to change plans |
| [#55](https://github.com/Ink01101011/ex-workflow/issues/55) | [Technique propagation](technique-propagation.md) | None yet: preregistered, not run |
| [#58](https://github.com/Ink01101011/ex-workflow/issues/58) | [Distributed ownership](distributed-ownership.md) | None yet: preregistered, not run |
| [#64](https://github.com/Ink01101011/ex-workflow/issues/64) | [Playbook pilot](adlc-playbook-pilot.md) | None yet: preregistered, not run; its budget is not approved |

The reports for #37 and #38 cover implementation/test/documentation fit, transitions, roles,
artifacts, stop conditions, an end-to-end example, evaluation criteria and a
standalone-versus-composition decision. No new methodology name, CLI command,
schema field or public export is proposed for the initial pilot.

## Shared implementation evidence

| Existing behavior | Source | Existing validation | Consequence for research |
| --- | --- | --- | --- |
| Dependencies must finish before dispatch; concurrency and budget constrain dispatch | [planner.ts](../../src/core/planner.ts) | [planner.test.ts](../../src/core/planner.test.ts): dependency, resource/concurrency caps and remaining-budget tests | Can order experiments and bound engine dispatch; cannot kill a running process |
| Briefs include upstream refs, prior handoffs and agreements | [brief.ts](../../src/core/brief.ts) | [brief.test.ts](../../src/core/brief.test.ts): upstream and prior-handoff tests | Can carry experiment instructions and earlier findings |
| Evidence policies match kinds; custom policies match `policy:<id>` | [policies.ts](../../src/core/policies.ts) | [policies.test.ts](../../src/core/policies.test.ts): every policy kind and satisfied policies | A matching ref is an assertion, not validation of the referenced contents |
| Completion records evidence/accounting; rework, blockers and escalation have distinct paths | [complete.ts](../../src/core/complete.ts) | [complete.test.ts](../../src/core/complete.test.ts): verdicts, follow-ups and escalation | Can record investigation outcomes without adding statuses; question items bypass policies/gates |
| Completion rules inspect the handoff before reduction | [methodology.ts](../../src/core/methodology.ts), [complete.ts](../../src/core/complete.ts) | [complete.test.ts](../../src/core/complete.test.ts): `item.complete` rule rejection (B02) | A future SDK wrapper can add pure validation; rules cannot read external files in core |
| Gates enforce evidence and approver capability; rework invalidates earlier evidence | [gates.ts](../../src/core/gates.ts), [items/evidence.ts](../../src/core/items/evidence.ts) | [gates.test.ts](../../src/core/gates.test.ts): author conflict, human decision and B10 freshness | Separate approval from authorship; do not reuse evidence from a previous attempt |
| Methodology names and CLI factory selection are fixed | [types.ts](../../src/core/types.ts), [commands.ts](../../src/cli/commands.ts) | [API freeze](../../test/api-surface.test.ts), [compatibility](../../test/compat.test.ts) | A new built-in methodology entails wider API/schema/CLI work |

The [README](../../README.md) and the [guide](../guide/README.md) document the engine/host split, handoff contracts,
custom roles, persistence and known limitations. The [design record](../superpowers/specs/2026-10-19-ex-workflow-design.md)
provides the original architecture. None of the existing tests establishes the
effectiveness of the two proposed protocols; the pilots below must do that.

## Pilot boundary

Use SDK orchestration with an existing methodology for a pilot. A configured
Kanban board can require evidence kinds, but the CLI cannot install arbitrary
rules or execution adapters. The host must validate artifacts and own execution.
Do not treat a `question` item as a guarded deliverable: complete it only for
escalation, and keep the reviewed conclusion/promotion on a normal task item.

Before implementation approval, agree the artifact contracts and pilot thresholds,
then run the pilots and record actual results. GitHub issue status is unchanged
by these local reports.
