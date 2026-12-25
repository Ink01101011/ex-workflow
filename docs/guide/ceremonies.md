[Guide](README.md)

# Ceremonies

`ceremony <name> [input.json] --by <role>`; the caller needs the ceremony's capability.

**Scrum**
- `refine { reestimate?: string[] }` confirms backlog weights.
- `plan { goal, items: string[] | "auto" }` commits a sprint; `auto` fills the budget from priority and history.
- `commit { items }` / `uncommit { items }` adjust the sprint (a closing sprint can only shrink).
- `daily` reports progress; `review { accepted, goalMet }` closes the sprint; `cancel` abandons it.
- `retro { lessons?, adopt?, dismiss?, retire?, dodChanges?, allowWeaken? }`. A lesson is `{ text, scope, from?, item?, suggestedChange? }`; `suggestedChange` may add an `agreement` (optionally `replaces` an earlier one), append a `dod` policy, queue `backlog` work, or leave a `skill` note for the host. `retire` removes agreements by exact text. Dropping a Definition of Done policy is refused unless `allowWeaken: true`.

**Kanban**
- `replenishment { items }` moves options to the commitment column (the only push on the board).
- `delivery-planning { items }` (non-empty) plans the release of done cards.
- `service-delivery-review { wip?, policies?, sle?, lessons?, adopt?, dismiss?, retire? }` tunes the board; lessons follow the Scrum retro semantics.
- `operations-review { assign?: [{ item, blocker, owner }] }` reviews blockers and aging WIP.
- `risk-review { staleAfterMs? }` reports fixed-date risk, stale blockers and active expedites.
- `strategy-review { classesOfService?, maxExpedite? }` changes classes of service.

**Waterfall**
- `kickoff { phase }` opens the next phase.
- `gateReview { phase }` checks deliverables and traceability, then raises a pending gate decision; `decide … approve` baselines the phase.
- `changeControlBoard { change, decision, note? }` approves or rejects a change-request; an approval reopens the phases its impact analysis names.
- `phaseRetrospective { lessons?, adopt?, dismiss?, retire? }`; `adopt` entries are `[{ id }]`. Only `agreement` suggestions apply (baselines and config are locked); others are stored for the host.

**Investigation** (`investigator` unless noted; every input also takes `by`; every record is a closed object, an unknown key is refused)
- `intake { item }` names the question item and opens the investigation.
- `hypotheses { hypotheses: [{ id, claim, falsifiedBy }], singleHypothesisRationale? }` registers unique, falsifiable, competing hypotheses; a single hypothesis needs the rationale.
- `preregister { experiment: { id, procedureRef, predictions: [{ hypothesis, prediction }], replayOf? } }` creates the run item; `replayOf` names an earlier valid experiment with the same procedure and predictions, and is executed by a role that did not run it. Refused once `maxRounds` or the budget is spent; `stop` closes the investigation.
- `observe { experiment, result: { id, valid, summary, provenanceRefs } }` records the outcome once the run item is `done` with `experiment-output` evidence; an invalid run stays recorded.
- `update-belief { result, assessments: [{ hypothesis, assessment, reason }], next }` with `assessment` `supported` | `refuted` | `uncertain` and `next` `round` | `conclusion`.
- `conclude { outcome, summary, evidenceRefs, supportedHypothesis? }` with `outcome` `resolved` | `inconclusive`; `resolved` needs a supported hypothesis, valid supporting evidence and a valid replay.
- `review-conclusion { approve, reason, replayRefs?, next? }` by `conclusion-reviewer`, who may not have contributed a run; a rejection returns to `round` or `conclusion`.
- `stop { reason }` closes the investigation `stopped`.

**Experimentation** (SHAs are full lowercase 40- or 64-character hex; `spent` is `{ tokens?, turns?, wallclockMs? }`, cumulative for the candidate)
- `freeze { baseSha, harness, candidates: [{ id, item, author }] }` by `coordinator` freezes the baseline and harness and registers each candidate (an existing item and its builder role); nothing runs before the freeze.
- `provision { candidate, workspace, baseSha, isolated: true }` by `coordinator` records the host-created isolated workspace at the frozen base; the candidate becomes `ready`.
- `start { candidate }` by the builder marks the dispatched candidate `running`.
- `submit { candidate, sha, score, baseSha, workspace, harness, command, log, spent }` by the builder records the exact commit, the benchmark result and the usage.
- `validate { candidate, sha, harness, passed, reproducible, evidence, spent }` by a `validator` other than the author, at the submitted SHA and frozen harness; a failed or nonreproducible candidate is ineligible. A candidate the planner dispatched (`next`) is validated after its builder's `complete`; one the host started by ceremony needs no completion.
- `compare` by `coordinator` ranks the eligible validated candidates by score, then candidate id, and selects the winner; with none eligible the run stops without a winner.
- `integrate { selectedSha, targetSha, integrationSha, spent }` by `integrator` records the exact selected SHA merged into the current target.
- `validate-integration { sha, targetSha, harness, passed, evidence, spent }` by a validator independent of the author and the integrator; a pass closes the run `integrated`, a fail stops it.
- `terminate { candidate, status, reason, spent, log }` with `status` `failed` | `timed-out` | `cancelled` records a terminal attempt with its final usage; required for every dispatched, running or submitted candidate before `stop`.
- `stop { reason, spent }` by `coordinator` closes the run; candidates that never started are cancelled automatically.
- `cleanup { workspaces }` by `coordinator`, after closure, records the host-confirmed release of workspaces.

**drive** (the caller is `planner` or `human`, except for `resolve`)
- `open { job, budget?, agreements?, units? }` opens the one job. `add { units }` adds more. `update { job?, budget?, units? }` changes them; `units` maps an item id to the fields to set; `depends_on` there replaces the dependencies of an open unit that does not run now (an unknown id, a cycle or a dropped unit is refused).
- `agree { text?, replaces?, retire? }` adds, replaces or retires a working agreement.
- `release { item, reason }` takes back a running unit. `drop { item, reason, dependents? }` drops an open one.
- `resolve { item, text }` answers an open question at no cost. `by` may be any name, so offer it to people only. A running question is released first.
- `assign { item, agent_id?, model?, note? }` names who runs a running unit. `usage { run, ... }` sets late or corrected figures of one run, named `<item>#<n>`.
- `cleanup { results: [{ item, path, outcome, bytes?, reason? }] }` records what the host did: `removed` needs `bytes`, `kept` needs `reason`.
- `check { check, tree, passed?, mutants? }` records a run of a named check on a tree, with `mutants: { made, caught }` for a checker.
- `measure { row, n, value?, closes? }` says where a row of the definition of done stands.
- `feedback { item, lessons?, brought_nothing? }` takes a unit's report. `answer { adopt?, dismiss?, brought_nothing?: [{ id, answer, because, unit? }] }` answers it; `answer` is `done`, `unit` or `no`.
- `review` opens the review of all finished units without one.
- `close { cancel?, reason? }` closes the job. `cancel` needs a reason and is refused while a unit is in progress.

`drive(facts).report(state)` has one section each for `claims`, `usage`, `workspace`, `checks` and `review`.
