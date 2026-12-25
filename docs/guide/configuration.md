[Guide](README.md)

# Configuration

## Scrum (`ScrumConfig`)

| Key | Meaning |
|---|---|
| `sprintBudget` | `{ tokens?, turns?, wallclockMs? }`, at least one. `turns` counts one per completion. The planner gates on every dimension set |
| `productGoal` | the goal every sprint serves |
| `definitionOfDone` | policies an item must meet to be done, e.g. `{ kind: "evidence", evidenceKind: "test-output" }` |
| `refinementSharePct`, `allowMidSprintAdd` (`never` \| `po-only` \| `any`), `inProgressWipLimit?` | refinement share, mid-sprint additions, optional WIP cap |
| `autoClose` (default `true`) | close the sprint when its budget is spent and nothing is in flight; `false` keeps it in `closing` until `review` or `cancel` |
| `estimateMode` (`per-weight` default, or `per-call`) | how candidates are priced: median tokens per weight unit, or median tokens per completion (for hosts that bill one total per call) |
| `fallbackTokensPerWeight` (default 20000) | pricing when there is no history |

## Kanban (`KanbanConfig`)

| Key | Meaning |
|---|---|
| `columns` | ordered columns with `wipLimit`, `commitmentPoint` and entry/exit `policies`; the default board is options, ready (commit, WIP 4), dev (WIP 3), review (WIP 2), done |
| `classesOfService` | per class (`expedite`, `fixed-date`, `standard`, `intangible`): `sle: { percentile, targetMs }` and `wipBypass` |
| `fairness` | `{ aging, maxDeferralRounds }` anti-starvation |
| `cadences` | `{ <cadence>: { everyTurns } }`; `exwf status` reports which are due |
| `throughputWindowMs`, `maxExpedite` | metrics window, cap on simultaneous expedites |

## Waterfall (`WaterfallConfig`)

| Key | Meaning |
|---|---|
| `phases` | ordered phases with deliverables, delivering role and gate; the default is the six classic phases |
| `humanGates` | `"all"` (default) or the phase ids whose gate needs a human |
| `changeControl` | `{ requiresImpactAnalysis, approvers }`; with impact analysis required, a change-request without one is refused at `add` |
| `traceability` | `{ from, to[] }` phase ids: every item of `from` must trace to an item of each `to` phase before that gate |
| `fallbackTokensPerWeight` | as in Scrum |

## Investigation (`InvestigationConfig`)

| Key | Meaning |
|---|---|
| `question` | the question the investigation answers; it heads every brief's invariants |
| `maxRounds` | positive integer; a round is one preregistered experiment |
| `budget` | `{ tokens?, turns?, wallclockMs? }`, at least one, every value finite and positive; when it is spent no further run is dispatched and the investigation closes `stopped` |

All three keys are locked after `init` (`config set` refuses them).

## Experimentation (`ExperimentationConfig`)

| Key | Meaning |
|---|---|
| `objective` | what the score measures |
| `direction` (`minimize` default, or `maximize`) | how scores rank |
| `tieBreak` (`candidate-id`, the only value) | equal scores rank by candidate id |
| `concurrencyCap` (default 2), `maxCandidates` (default 4) | candidates running at once, candidates per run; the cap cannot exceed the maximum |
| `candidateBudget` (default `{ turns: 10 }`), `totalBudget` (default `{ turns: 40 }`) | `{ tokens?, turns?, wallclockMs? }` of positive integers, per candidate and for the whole run including control, validation and integration overhead |

Every key is locked after `init`; an unknown key is refused.

## drive (`DriveConfig`)

Every key may be left out. A limit that is left out does not apply. The config cannot change while the job is open.

| Key | Meaning |
|---|---|
| `concurrency` | units that may run at once |
| `maxAgreements` (default 20) | working agreements the job may hold |
| `claims` | `{ heavySlots?, lightSlots?, minFreeMemoryBytes?, minIdleCpuPercent?, maxWaitMs? }`. The machine limits hold `heavy` and `alone` units. After `maxWaitMs`, units that came later no longer pass one that waits |
| `usage` | `{ overEstimate? }` (default 2): a unit that used more than this many times its estimate is flagged |
| `workspace` | `{ minFreeDiskBytes? }`: nothing starts below it |
| `checks` | `{ feedback? }` (default off): each finished unit must answer `lessons` and `brought_nothing`, an empty list included |
| `review` | `{ everyMerges?, everyMs? }`: open a review after this many finished units without one, or when the oldest has waited this long. With neither, none opens by itself |

Every config is validated at `init` (`config-invalid` names the key and an example value).
