# Trace-driven conditional procedures (#50)

Issue: [#50](https://github.com/Ink01101011/ex-workflow/issues/50), research proposal.
Status: proposed. Done: the gap reconfirmation against `05dc1b5`, the artifact definitions mapped to existing engine records, and a synthetic pilot of the mechanics ([`scripts/example-conditional-procedures.ts`](../../scripts/example-conditional-procedures.ts)). Not done: a pilot with a real model, any measurement of latency, runtime cost, evolution cost or human review time, and any change to `src/`, the exports, the CLI, the schema or `state.json`. Nothing here is approved for implementation.
Reference: [arXiv 2611.01840v1](https://arxiv.org/html/2611.01840v1), "Self-Evolving Agentic Workflows via Semantic Decomposition of Complex Tasks" (1 November 2026). Its evidence comes from three GLEE bargaining, negotiation and persuasion environments, not from software engineering.

## Decision and scope

Recommend **no engine change**. The loop the issue describes (explicit applicability condition, then a code or model procedure, then a trace, then a targeted revision, promoted only after independent held-out validation) runs in the host. Every artifact it needs can be carried by an existing engine record: procedure identity in an Experimentation candidate `sha`, traces in `Evidence.data`, model versus code routing in `Accounting.model`, the active version as a working agreement whose replacement is logged as `agreement.retired`, and held-out promotion through the shipped `compareRuns` with `mustPass`. The producer of candidate procedures is the one missing piece, and it belongs in the host.

Keep the issue open for a real pilot (see [Recommendation](#recommendation)).

## Gap reconfirmation (tree `05dc1b5`)

The issue's audit used `5543970`. Between `5543970` and `05dc1b5` the changes are the 1.4.0 owner follow-ups #47, #48, #49 (spec section 28) and the 1.4.0 compatibility fixtures; the only changes under `src/common/` are the context snapshot (#49), `workers.ts`, and the event index moving from `src/common/` into `src/core/event-index.ts`. None of them touches evaluation, promotion or procedures. Section 28 lists #50 under **Out of scope**.

| Area | What exists at `05dc1b5` | Producer of candidate procedures? |
| --- | --- | --- |
| [`compareRuns`](../../src/common/compare-runs.ts) (line 180), exported from [`src/policies/index.ts`](../../src/policies/index.ts) | Pure comparison of finished runs: scenario-weighted pass rate, `mustPass` regressions make a variant ineligible, then tokens, duration, interventions, id. Tests: [`compare-runs.test.ts`](../../src/common/compare-runs.test.ts) ("the report's example: V1 regresses on a must-pass scenario, so there is no winner", "without the must-pass regression, the cheaper variant within noise wins", "input order never changes the result, floats included", "G1-3 ..."). | No. Evaluation and ranking only; the scorer and the scenario suite are host-side (spec 27, #34 row). |
| Lessons [`src/core/lessons.ts`](../../src/core/lessons.ts) (`parseLessonInput`, `applyLessonInput` line 144), types [`src/core/types.ts`](../../src/core/types.ts) lines 263-277 | A lesson has `text`, `scope`, `status` (`raised`, `adopted`, `dismissed`) and an optional `suggestedChange`: `agreement`, `dod`, `backlog` or `skill` ("for the host: change a role prompt / memory"). Raised by Scrum `retro` ([`scrum/ceremonies.ts`](../../src/methodologies/scrum/ceremonies.ts) line 494), Kanban `service-delivery-review` ([`kanban/ceremonies.ts`](../../src/methodologies/kanban/ceremonies.ts) line 137), Waterfall `phaseRetrospective` ([`waterfall/retro.ts`](../../src/methodologies/waterfall/retro.ts) line 9), and by a handoff's `lessons`. | No. A lesson is text with an adoption decision; nothing turns a failure into an executable procedure or validates it (#27 closed on adoption only). |
| Agreements [`src/core/agreements.ts`](../../src/core/agreements.ts) | `applyAgreement({ text, replaces })` retires the old text and logs `agreement.retired { text, replacedBy }`; [`brief.ts`](../../src/core/brief.ts) line 111 appends every agreement to each brief's `invariants`. Tests: [`agreements.test.ts`](../../src/core/agreements.test.ts). | No, but it can carry the active version (see below). |
| Experimentation [`src/methodologies/experimentation/`](../../src/methodologies/experimentation/), record [`src/core/records/experimentation.ts`](../../src/core/records/experimentation.ts) | `freeze` fixes `baseSha`, `harness` and the candidates; `submit` and `validate` must match the frozen harness and the exact submitted SHA (`frozenChanges`); the validator may not be the author (`independenceConflicts`); `compare` selects by preregistered `score` and `direction`; `integrate` and `validate-integration` guard promotion. A SHA is 40 or 64 hex ([`config.ts`](../../src/methodologies/experimentation/config.ts) line 25). Tests: [`index.test.ts`](../../src/methodologies/experimentation/index.test.ts) ("rejects stale SHA, author validation, ...", "rejects ineligible harness provenance and exact selected-SHA mismatch", "nonreproducible candidate cannot win and failed integration stops"). | No. It compares candidates the host built; it does not build them. |
| Investigation [`src/methodologies/investigation/`](../../src/methodologies/investigation/), record [`src/core/records/investigation.ts`](../../src/core/records/investigation.ts) | `Experiment.procedureRef` and `replayOf` (a replay must keep the same `procedureRef`, checked with `frozenChanges` in `ceremonies.ts`), `Observation.provenanceRefs`, independent replay and review. Test: [`index.test.ts`](../../src/methodologies/investigation/index.test.ts) "scientific lifecycle requires competing predictions, provenance, replay, and independent review". | No. `procedureRef` is an opaque ref to a host procedure; nothing generates or revises one. |
| [`src/common/`](../../src/common/) | `compareRuns`, `frozenChanges`, `independenceConflicts`, `deepFreeze`, workers, `context/`, `risk/`. | No. |
| [`src/interface/`](../../src/interface/) | Registry, `readExt`/`writeExt` extension state, `withRiskGate`, `withContextGrounding`. | No. |
| Events log | Frozen event kinds in [`test/api-surface.json`](../../test/api-surface.json) (`eventKinds`); `Event { seq, at, type, by, payload }` (`types.ts` line 246). No kind names a procedure, trace, condition or rollback. | No. |
| Examples [`scripts/`](../../scripts/) | [`example-experimentation.ts`](../../scripts/example-experimentation.ts), [`example-investigation.ts`](../../scripts/example-investigation.ts). | No. |
| Tests [`test/`](../../test/) | The only "procedure" hit is `procedureRef: "probe.ts"` in [`new-methodologies.test.ts`](../../test/new-methodologies.test.ts); "trace" hits are Waterfall traceability. | No. |
| [README](../../README.md) | "Comparing runs" documents `compareRuns`; nothing on procedures, conditions or rollback. | No. |
| Design spec [section 24](../superpowers/specs/2026-10-19-ex-workflow-design.md#24-phase-8-implementation-addenda-110-investigation-37-and-experimentation-38), [27](../superpowers/specs/2026-10-19-ex-workflow-design.md#27-130-composable-policies-34-35-36), [28](../superpowers/specs/2026-10-19-ex-workflow-design.md#28-140-owner-follow-ups-47-48-49) | 24: the host executes, the engine records and checks provenance linkage; "a ref alone cannot prove external artifact contents". 27: `compareRuns` has no core change, no state field, no event; "a scenario-suite artifact type or scorer in the engine" is out of scope. 28: #50 is out of scope. | No. |
| Other reports | [Eval-driven improvement](eval-driven-improvement.md) (#34, adopted as `compareRuns`), [isolated experimentation](isolated-experimentation.md) (#38), [hypothesis-driven investigation](hypothesis-driven-investigation.md) (#37), [risk-adaptive autonomy](risk-adaptive-autonomy.md), [context-grounded planning](context-grounded-planning.md). | None proposes generating procedures. |
| Issues (`gh issue list --state all --limit 100`, 2026-12-02) | Neighbours: #34, #27, #37, #38 closed as above; #40 open (versioned team configuration, topology); #55 open (transferring a proven technique across targets; its body names #50 as distinct); #53 open (error propagation across handoffs); #31, #32, #33 open (test generation, verification-first, counterexamples). | No duplicate found. |

A text search of `src/`, `README.md`, `docs/` and `scripts/` for `applicab`, `fallback`, `held-out`, `holdout`, `rollback` and `revert` finds only the planner's `fallbackTokensPerWeight` and the Waterfall "fallback deliverer" comment; there is no rollback record anywhere. There are no CI workflow definitions in the repository (`.github/` holds issue templates only); examples are run by the release checklist (CONTRIBUTING section 8).

**Verdict.** No producer of candidate procedures from observed failures exists. The engine already provides evaluation (`compareRuns`), frozen-harness independent validation and guarded promotion (Experimentation), opaque procedure refs with replay and provenance (Investigation), adoption records (lessons, agreements) and a structured evidence and accounting trail. It provides no rollback record and no notion of an applicability condition.

## Artifact definitions (host-side shapes)

The shapes below are host data. The third column names the existing engine record that can carry or reference each one; every field named was read in the source at `05dc1b5`. No new field is proposed.

| Artifact | Host shape | Existing engine carrier |
| --- | --- | --- |
| Versioned applicability condition | `{ id, version, when, procedure }`: `when` is an explicit, side-effect-free predicate over the case (in the pilot, `{ kind }`); `version` increases on every split, merge or revision of that condition. | Part of the procedure version's content, so covered by its identity. When the condition is the subject of an investigation: `Experiment.procedureRef` (`records/investigation.ts` line 11). |
| Procedure identity | `sha256` of the canonical JSON of every condition, its procedure body and the fallback (a host that ships code hashes the source). Deterministic, 64 hex. | `ExperimentCandidate.sha` and `validation.sha` (`records/experimentation.ts`), which accept 40 or 64 hex (`experimentation/config.ts` line 25; a probe of the shipped example with 64-hex SHAs integrated). `Evidence.ref` on an item. The active version as an agreement text (`WorkflowState.agreements`, `types.ts` line 369), which `synthesizeBrief` copies into every brief's `invariants` (`brief.ts` line 111), so a run's briefs all name the same identity. |
| Trace provenance | One record per decision: `{ case, identity, condition: "<id>@<version>" \| null, route: "code" \| "fallback", decision }`. | `Evidence { kind, ref, by, at, data }` on the item (`types.ts` line 23; `data` is free structured content), added with `addEvidence`, which logs `item.evidence`. `Accounting.model` names who answered (`code:<condition>` or the model id) with `tokensIn`, `tokensOut`, `durationMs` (`types.ts` line 233); `compareRuns` reads these. `Observation.provenanceRefs` when an investigation consumes the traces. |
| Fallback | `fallback: "model"` in the version: any case no condition matches goes to a model call, recorded as such in its trace. | `Accounting.model` and the trace `route`. No engine field marks a fallback as such; the host's trace does. |
| Rollback | Re-point the active version to the previously promoted identity, then re-run with it. | `applyAgreement({ text: active(previous), replaces: active(current) })`: the replacement logs `agreement.retired { text, replacedBy }`, so the promotion and rollback history is in the events log. Alternatively a new Experimentation run whose integration names the previous identity (`integration.selectedSha`). There is no dedicated rollback record. |
| Held-out suite | A frozen suite with its own identity, disjoint from the replay set. | `ExperimentationState.harness` (frozen at `freeze`; `validate` refuses a different harness through `frozenChanges`); the `scenario` ids of `compareRuns` run records. |

## Boundary

Generation, execution, scoring and the replay and held-out data stay in the host. The engine stays pure ([`docs/principles.md`](../principles.md) rule 1: no I/O, no randomness, one clock read) and records what the host did: evidence, accounting, agreements, Experimentation ceremonies. A ref the engine stores is an assertion (spec 24); it cannot prove that a procedure body or a trace is what the host says.

Candidates for `src/common/` later, only after a real pilot shows the loop is worth keeping: a pure check in the style of `frozenChanges` and `independenceConflicts` that returns the ids of a frozen held-out suite found in the inputs of a revision, and perhaps a helper that turns traces into `compareRuns` records. Not now, because (a) no pilot has shown benefit, (b) the only consumer would be this example, (c) a new export is a minor release and the current milestone is a patch, and (d) CONTRIBUTING section 2 requires a spec decision first.

## Held-out discipline

The pilot keeps evaluation data out of the revision loop by structure, not by convention:

1. Two frozen sets with disjoint ids: the replay set (training) and the held-out suite.
2. Diagnosis and revision take only the replay set and the replay traces, and refuse any id outside it (`replayOnly`). Everything they are given is captured, and the example asserts that no held-out id appears in it, in the diagnosis or in the revised versions.
3. The held-out suite is read only by validation, which compares the incumbent and the candidate on the whole suite with `compareRuns`, every held-out case in `mustPass`.
4. A real host adds what the example cannot: the held-out suite stored where the revising agent has no access, the validation run by a role that did not author the revision (`independenceConflicts`, as Experimentation `validate` does), and the suite's identity frozen as the Experimentation `harness`, so a validation against a different suite is refused.

The engine cannot prove that a reviser never read the held-out data; access control is the host's.

## Pilot

The issue's five steps and what [`scripts/example-conditional-procedures.ts`](../../scripts/example-conditional-procedures.ts) does for each:

1. **Bounded task.** Document completeness checking over synthetic documents (`rfc`, `runbook`, `changelog`, `memo`), each with sections and a word count. Reference labels come from a fixed rule (an `rfc` also needs 300 words).
2. **Frozen sets.** A replay set of 10 cases and a held-out suite of 8, deep-frozen.
3. **Baseline versus conditional procedures.** `v0` sends every case to the model stand-in (10 calls on replay, 8 on held-out). `v1` has two conditions (`rfc`, `changelog`) with code rules and falls back to the stand-in for `runbook` and `memo` (3 calls on replay). Each version has a sha256 identity, frozen for the run; every decision leaves a trace carrying that identity.
4. **Diagnosis and revision between runs.** `v1` fails replay cases `r02` and `r04`. Diagnosis, from replay failures only, finds the section every complete replay `rfc` has and no false positive has: `risks`. Two revisions: `v2a` adds `risks` to `rfc@2`; `v2b` does the same and also moves runbooks from the model to the smallest rule that separates the two replay runbooks (`purpose`, `rollback`). Both pass every replay case.
5. **Independent validation and promotion.** On the held-out suite, `compareRuns` (baseline `v0`, every held-out case must pass) rejects `v2b` with `winner: null` and reason `must-pass regression: v2b-... (h05)` (a runbook without `steps` judged complete), and promotes `v2a` (pass rate 1, 4 model calls instead of 8, mean tokens 500 instead of 1,000). The active version is an agreement; promotion replaces `v0`'s with `v2a`'s. A later reviewed case (`l01`, a complete-looking `rfc` of 120 words) shows `v2a` wrong where the model is right; the host rolls back by replacing the agreement with the one the last `agreement.retired` event names, re-runs with `v0` and gets the reference answer.

The script asserts every outcome above, the identity's determinism, one identity per run, the absence of held-out ids from every revision input, and the total of 40 stand-in calls across the whole pilot (baseline, evolution, validation and rollback runs). Running it twice gives byte-identical output.

What it cannot show:

- **No model was run.** The stand-in answers with the reference label, so the baseline is accurate by construction and procedures can only tie or lose on accuracy; real model error, which is where procedures could gain accuracy, is not modelled.
- **Not measured:** latency (`durationMs` is 0 everywhere), runtime cost, evolution cost (the effort to diagnose and write revisions) and human review time. Tokens are fixed synthetic constants (1,000 per model call, 0 per code decision).
- **Toy scale.** 10 replay and 8 held-out cases; the diagnosis and the runbook learner are written for this data. The `v2b` regression shows why a revision that is perfect on replay still needs held-out validation, and the `l01` case shows that a finite held-out suite can miss a failure too.
- **External validity.** The paper's evidence is from three GLEE environments, not software engineering; nothing here transfers its numbers.

## Acceptance criteria

| Criterion (issue #50) | State | Evidence |
| --- | --- | --- |
| Reconfirm the gap against current source, tests, docs and workflow definitions; link exact evidence | Met | [Gap reconfirmation](#gap-reconfirmation-tree-05dc1b5), against `05dc1b5`; no CI workflow definitions exist to check. |
| Define versioned applicability conditions, procedure identity, trace provenance, fallback and rollback artifacts | Met | [Artifact definitions](#artifact-definitions-host-side-shapes), each mapped to an existing record; rollback has no dedicated record and uses agreement replacement. |
| Keep generation/execution in the host; preserve pure engine boundaries | Met | No `src/` change; [Boundary](#boundary). |
| Reuse shipped compareRuns and existing Experimentation where applicable; do not recreate #34/#38/#40 | Partly met | The pilot uses `compareRuns` with `mustPass` and the agreement mechanism. Experimentation is mapped (identity as candidate SHA, held-out suite as harness) and the 64-hex SHA path was probed, but the example does not drive the Experimentation ceremonies. Nothing from #34, #38 or #40 is re-implemented. |
| Prevent held-out evaluation data from entering the revision loop | Met for the pilot | [Held-out discipline](#held-out-discipline); asserted in the example. Access control in a real host is not demonstrated. |
| Demonstrate a reproducible pilot, independent validation and explicit regression rejection | Partly met | Reproducible and asserted, with explicit rejection by `compareRuns`. Synthetic only: no real model, and "independent" means a separate frozen suite and a separate validation function, not a separate role. |
| Report total cost and limitations; close without implementation if the pilot adds no value | Partly met | Model calls are counted (40 in total); latency, runtime cost, evolution cost and human review time are not measured. Limitations are listed above. Value cannot be judged from synthetic data. |

## Recommendation

Keep #50 open for a real pilot; do not implement anything in the engine. The real pilot should replace the stand-in with a model, take its replay and held-out cases from real documents or issues with human labels, run validation as a role that did not write the revision, drive the Experimentation ceremonies with the procedure identity as candidate SHA, and measure latency, runtime cost, evolution cost and human review time. If it shows no benefit over the always-model baseline once evolution cost is counted, close #50 without implementation, as the issue requires.
