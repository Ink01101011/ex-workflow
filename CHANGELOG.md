# Changelog

## 1.5.3 (2026-12-29)

A security release. Update if input that you did not write yourself, such as the reply of an agent, reaches `refine`, `editItem`, `addItem` or `complete`. The design is in the spec, section 40.

**Security**

- The `refine` ceremony of scrum (`items[].patch`, also through `exwf ceremony refine`), `editItem` and `addItem` take only the fields of an edit or of a new item. Before, `refine` with `patch: { status: "done", stage: "done" }` finished an item with no evidence, and a patch could write `evidence` or `blockers` itself. `exwf edit` refused such a patch already.
- An edit cannot turn work into a question, or a question into work. Before, a patch with `type: "question"`, through `refine`, `editItem` or `exwf edit`, let an item become `done` with an answer alone: no evidence, no exit policy, no gate. Other changes of the type, such as task to bug, work as before.
- `refine` cannot split an item into a question. Before, the item was dropped and its question ended `done` with an answer alone. A question that is added by itself, with `addItem` or `exwf add`, works as before.
- The `role` of an item in progress cannot be edited. Before, the role that finished such a run could also approve its own work at a gate, because the gate knew only the role that was sent. End the run first: complete it, with the verdict `partial` if it is unfinished, or, in a program, call `releaseItem`. Then change the role. `retireRole` names the same way. A candidate of an experiment keeps its author: end its run with the `terminate` ceremony.
- In waterfall, an edit cannot make a change-request of other work, or the reverse, and `parent` cannot move an item to another phase. Before, either one could take an item out of the checks of a phase gate. This check is a rule, like the one for `phase`: `exwf edit` and `applyAction` ask it, a bare `editItem` does not.
- `complete` takes only a text as `item`. Before, a program that passed the list `["A"]` with the verdict `rework` stored the rework under the list, and the evidence from before the rework still counted. The command line compared the id with its argument and was not open to this.
- An item that `refine` splits off starts in the Product Backlog. Before, one with `stage: "sprint"` and the `iteration` of the open sprint was started without `commit`.
- A scrum Definition of Done with an entry that is no policy, such as `{ "kind": "nope" }`, is refused by `init`, `config set` and `retro`. Before, such an entry asked for nothing in a program that uses the SDK. The command line refused to save it already, but blamed `state.json`.

**Fixed**

- A ceremony input of the wrong type, such as `refine` with `items: 7`, is refused with a `WorkflowError` and a fix, not a `TypeError`.
- An item id that is not a text is refused by every function that looks up an item, and by `next` with `items`. An actor (`by`) that is not a text, or that a JavaScript program leaves out, is refused by every ceremony and wherever an event is written. Before, a list such as `["A"]` passed as the id `A` and was stored as a list.
- An item field of the wrong type is refused by `editItem` and `addItem`. Three are not checked there: `impactAnalysis`, and a text in `type` or `classOfService` that is none of the known ones. A state with such a value cannot be saved, as before.
- `editItem` and `addItem` treat `type`, `acceptance` and `dependsOn` as left out when they are `undefined`, and `editItem` also `title`. Before, the next `plan` or `next` could end in a `TypeError`.
- In a scrum budget, a limit that is negative, `null` or not a finite number is refused by `init` and `config set`. So is another number of a scrum config, or a `percentile` of kanban, that is not finite. A config that an earlier release stored with such a budget, or with a policy that is refused now, does not stop `config set` of another key.
- A flag of the sprint review that is neither `true`, `false` nor `null`, such as `goalMet: "true"`, is refused. Before, it was recorded as `false`. `null` still means left out.
- `exwf` refuses an empty or blank figure, such as `--tokens-in ""`. Before, it recorded 0. It also refuses a ceremony input file that does not hold an object.

**Not closed:** an edit may still change `acceptance`, `dependsOn`, `weight` and `classOfService` of an item at work, as in earlier releases. Section 40 of the spec lists what the engine decides from each field. Let only a person or a role that you trust edit items.

**Compatibility:** a state written by any earlier release loads unchanged. No change to `state.json`, the schema documents, the event kinds, the error codes, the names that are exported or the commands. `validateConfig` of a methodology gets the stored config as a second argument when a config is changed; one that takes a single argument works as before, one with a second parameter of its own does not, and a wrapper has to pass the second argument on. A kanban policy may have a blank `description`, as one of scrum may. Behaviour change: input that the documents never allowed now gets an error, and so do the edits under Security. A host that gives `addItem` a whole stored item, or `editItem` a patch with fields that the engine sets, must send only the fields of a new item or of an edit. An item that an earlier release finished without evidence stays `done`: look for `ceremony.refine` events, and for `item.edited` events with `type` in `changed`, if that matters to you. `VERSION` is `1.5.3`.

## 1.5.2 (2026-12-29)

One fix to how gates and blockers work together. Update if you approve gates of items that can also be blocked. The design is in the spec, section 38.

**Fixed**

- Approving a gate no longer moves an item past an open blocker. `decide` and `exwf decide` refuse the approval with `gate-unmet` and name the blockers. The decision stays open: clear the blockers, then approve again. Before, `exwf next` started the next stage of the item, or the item became `done`.
- Rejecting a gate that sends the item back leaves the item `blocked` there while a blocker is open. It was `todo`, so `exwf next` could start it.

**Compatibility:** a state written by any earlier release loads unchanged, and an item that an earlier release already moved on stays where it is. No change to `state.json`, the schema documents, the event kinds, the error codes, the exports or the commands. Behaviour change: a host that approves the gate of a blocked item gets an error where it got a moved item. `VERSION` is `1.5.2`.

## 1.5.1 (2026-12-26)

A security and reliability release. Update if you run `exwf`, or the file adapter, in a repository that somebody else prepared. The design is in the spec, sections 35 to 37.

**Security**

- Writes stay inside `.workflow/`. In 1.5.0 and earlier, a `briefs` or `handoffs` folder that is a link made `exwf next` or `exwf complete` write outside the project and could overwrite a file there. A linked folder is now refused, and a link in the place of a file is replaced while its target stays as it is. `.workflow` itself may be a link to a folder inside the project; one that leads out of it can be read but not written, and the error names the way out.
- Only regular files are read as state, briefs and manifests. An error no longer quotes a file that is not a state file.
- A write keeps the mode of the file: a private `state.json` stays private.

**Fixed: the rules hold against a worker's text**

- The weight of an item must be above 0. An item that an earlier release stored with another weight counts as 1.
- A question needs an answer before it is `done`. `drive` refuses a follow-up of type `question`.
- `human` and `system` are reserved role ids. A project whose only trace of such a role is a manifest in `.workflow/roles/` must rename it; the error names the file.
- `drive` refuses accounting of another item or role, and a ref of more than 4,096 characters. `correctAccounting` refuses a model that the job does not allow.
- A brief keeps titles and agent ids on one line and names who forbade what: `From "A" (implementer): ...`.

**Fixed: time**

- A long or nested `produced.ref` no longer stalls a `drive` handoff.
- `next`, `report`, replenishment and the Kanban metrics grow with the job, not with its square.
- Lock, claim and temporary files of a killed process are removed by the next command that writes.

**Added**

- `Brief.run` and the optional `Handoff.run`: a handoff that carries the number of an earlier run is refused. Send it, so that a released worker cannot answer for a new one.
- `Brief.upstream[].by`: the role, or the person who answered.

Compatibility: a state written by any earlier release loads unchanged. CLI commands and flags, error codes and runtime dependencies are unchanged. `VERSION` is `"1.5.1"`.

## 1.5.0 (2026-12-25)

A sixth methodology, `drive`: one job of many units with a dependency graph. The core gains ways to choose what starts and to end a run that does not complete, and several old faults are fixed for all methodologies. No issue; the decisions are in the design spec, section 33.

**Added: `drive`**

- New entry `ex-workflow/drive`: `drive(facts?)`, `driveBrief`, `validateDriveConfig`, `assertId`. Stages `ready`, `work`, `done`; roles `planner`, `implementer`, `reviewer`; one iteration per job. Ceremonies `open`, `add`, `update`, `agree`, `release`, `drop`, `resolve`, `close`. `update` takes `depends_on` for an open unit that does not run now, with the checks of a new unit; a job is not cancelled while units run. It is not pre-registered and, as any custom methodology, is SDK-only.
- Claims and slots: a unit's `touches`, `touches_scope` and `slot`; `config.claims` limits heavy and light units and can ask for free memory and idle CPU.
- Usage: a run can carry `agent_id`, a cumulative reading and a basis. Unknown usage is shown as unknown and charged at the estimate. `job.models` limits the models of a role. Ceremonies `assign` and `usage`.
- Workspace: a unit declares its paths; `report().workspace.remove` lists what may be deleted and the ceremony `cleanup` records what the host did. A dropped unit that never ran is listed with its `temp` and `build` paths; `drive({ listKept: true })` lists the kept paths again, so that one can be removed later. `config.workspace.minFreeDiskBytes`.
- Checks: named checks per tree hash, with a mutation run for a checker; rows of the definition of done; `lessons` and `brought_nothing` that are answered before the close. Ceremonies `check`, `measure`, `feedback`, `answer`.
- Reviews: one review unit covers a batch of finished units; `config.review` opens it by count or by age. Ceremony `review`.
- Import: the new entry `ex-workflow/drive-import` has `importDrive`, which builds the state of a job that began elsewhere. `ex-workflow/drive` does not load it.
- `ex-workflow/schema` has `driveStateSchema`.

**Added: all methodologies**

- `next()` and `plan()` take `items` to start only the named ones. `preview()` says what `next()` would start, what waits and why, and writes nothing.
- A sixth verdict, `partial`: the work is unfinished and goes on later. `notes` are required. `exwf complete` accepts it. Experimentation refuses it.
- `releaseItem()` takes back a running item whose worker will not hand off. `dropItem()` drops an open item with a reason; `dependents` says what happens to the items that wait for it (`release`, `drop` or `keep`). Experimentation refuses both calls for a candidate's item, and an open investigation cannot drop its question or its active experiment. Types `ReleaseInput`, `DropInput`, `DependentsChoice`, `Held`, `Preview`.
- For custom methodologies: the optional hook `afterLeave` (type `LeaveExit`) and the planner options `tokensOf` and `shortRecord`.

**Changed: all methodologies**

- An item that is held back no longer uses a place in the plan. Who notices: a run with a concurrency cap, a role cap or `max`. `next()` may now start items where it started none or fewer, `skipped` may list more items than the cap, and the `reason` may be `wip-full` where it was `policy-blocked`.
- An item whose run ends in `escalate` or `blocked` goes back to where it was pulled from, a review included. Who notices: Kanban and Waterfall, where an escalated or unblocked review is now `review` and not `todo`, and Scrum, which no longer pulls a waiting review into `in_progress`.
- `clearBlocker` leaves an item where it is when it is no longer blocked. An item that was moved to another stage while blocked no longer stays `blocked`, and one with an open decision waits for it again. Who notices: hosts that call `unblock` after they moved the item.
- A run that was stopped by `raiseBlocker` or `raisePending` on a running item is now recorded, when the blocker is cleared or the decision is made: an `item.released` event with unknown usage and one turn. Who notices: hosts that use these calls under a turns budget. Pass the methodology to `clearBlocker` (new last argument) and to `decide`.
- `correctAccounting` without `line` (`exwf account` without `--line`) is refused for an item that has a released run. Who notices: a host that corrects the last line of an item after such a run. Name the line.
- The state lock: only the holder of a lock removes it. `saveState`, `saveBrief` and `saveHandoff` inside `withStateLock` fail `invalid-input` and write nothing when the lock was lost or the call had ended. Who notices: commands that run longer than 60 s, and code that does not await a write.
- Scrum: a sprint that closes carries the questions of carried items with their own questions, and drops a question that no open item waits for.
- Waterfall: a late item is no longer charged twice when its `iteration` names the open phase.
- Two gate decisions about one item: it stays `awaiting_human` until the last open one is approved. One rejection sends it back and closes the others (`pending.dropped`). Who notices: a host that asks a second decision with `raisePending`. Before, the first approval moved the item on, and the second could skip a stage or could not be approved.
- A gate decision moves its item only while the item has waited since it was asked. An answer that comes after the item went on, was finished or was dropped is recorded and moves nothing. Who notices: a host that answers late, also in a state that 1.4.2 left with a second gate decision open; before, an approval could skip a stage or was refused, and a rejection blocked a finished item.
- The last decision about an item, when it is no gate, sends the item back to its queue, or to `blocked` while a blocker is open. Who notices: a host that asks with `raisePending` and kind `decision`; before, the item stayed `awaiting_human` until a blocker was raised and cleared.
- In the schema documents, equal parts are now one shared object. The JSON is the same. Who notices: a host that changes a document in place. Clone it first.
- `Verdict` and `Skipped["reason"]` have new values. Who notices: TypeScript code with an exhaustive switch over them.

**Documentation:** the README is now short, with one quick start that runs as printed; the details moved to [`docs/guide/`](https://github.com/Ink01101011/ex-workflow/blob/v1.5.0/docs/guide/README.md), one topic a page (design spec, section 34).

Compatibility: `state.json` gains no field, and a `.workflow/state.json` written by any earlier release loads unchanged. Schema documents: eleven, `driveStateSchema` is new, and `handoffSchema` accepts `partial`. Event kinds: 75, new are `drive.changed`, `item.answered`, `item.dropped` and `item.released`. Exports: additions only (`dropItem`, `preview`, `releaseItem`, `driveStateSchema`, the entries `ex-workflow/drive` and `ex-workflow/drive-import`). CLI commands and flags: unchanged. Error codes: unchanged. Runtime dependencies: unchanged (`ex-flow`, `exsorted`). `VERSION` is `"1.5.0"`. The deliberate behaviour changes are the ones above.

## 1.4.2 (2026-12-02)

Documentation release: pictures for the README and for the 1.4.1 compatibility work (#30). No issue; the decisions are in the design spec, section 30.

<picture>
  <source media="(prefers-color-scheme: light)" srcset="https://raw.githubusercontent.com/Ink01101011/ex-workflow/v1.4.2/docs/img/compat-fixture-depth-light.png">
  <img src="https://raw.githubusercontent.com/Ink01101011/ex-workflow/v1.4.2/docs/img/compat-fixture-depth.png" alt="Bar chart: the 40 compatibility fixtures hold 177 events in 1.4.0 and 1,108 events in 1.4.1; the fixture files grow from 257 kB to 895 kB." width="100%">
</picture>

**State files from every earlier release are now tested as projects in flight: the 40 compatibility fixtures hold 1,108 events, up from 177.**

- In plain words: a project file written by any earlier version is tested to open and to keep working in this one, not only to open. The count is over the 40 state files written by the published CLIs of 11 releases; the cost is 895 kB of fixtures in the repository, up from 257 kB, and nothing in the installed package.

<picture>
  <source media="(prefers-color-scheme: light)" srcset="https://raw.githubusercontent.com/Ink01101011/ex-workflow/v1.4.2/docs/img/compat-fixtures-light.png">
  <img src="https://raw.githubusercontent.com/Ink01101011/ex-workflow/v1.4.2/docs/img/compat-fixtures.png" alt="Before and after flow: a compatibility fixture used to stop after init, adding items and a first ceremony, and the test checked that the old state loads. Now the fixtures also hold completed work, a blocked item, lessons and a pending gate, and the test loads the old state and continues it with today's engine." width="100%">
</picture>

- README: a map of a run at the top (host, engine, agents, state, the human who approves gates) and the before and after flow of a compatibility fixture under Compatibility and versioning. The Scrum, Kanban and Waterfall fixtures hold completed work and lessons; the blocked item is in Scrum and Kanban, the pending gate in Waterfall only; the Investigation and Experimentation fixtures are unchanged.
- Measurement: `docs/img/compat-fixture-depth.data.json` holds the counts (events, accounting records, bytes) at `05dc1b5` (1.4.0) and at `v1.4.1`, measured 2026-12-02. Not measured: anything about runtime, package size or the research of #40 and #50, which get no picture.
- Pictures are built from the specs beside them in `docs/img/` (`*.chart.json` with the `readme-showcase` chart builder, the other `*.json` with the `infographic-diagram` builder); CONTRIBUTING section 7 says how.

Compatibility: no code, schema, CLI or `state.json` change. Exports and event kinds unchanged. `VERSION` is `"1.4.2"`. A `.workflow/state.json` written by any earlier release loads unchanged.

## 1.4.1 (2026-12-02)

Milestone 1.4.1: the compatibility fixtures become projects in flight (#30), and two research issues get their reports and synthetic examples (#40, #50). Nothing under `src/` changes except the `VERSION` string. The decisions and the reproduction are in the design spec, section 29.

- Compatibility fixtures (#30): `scripts/gen-compat-fixtures.mjs` drives the published CLI of every release (0.1.0-stage to 1.4.0) through `next` and `complete`, a blocked item, a retrospective and, for Waterfall, a gate approval (baseline) and a design `gateReview` that writes `traceability.computed` and leaves the decision pending. A Scrum, Kanban or Waterfall fixture now holds 23 to 50 events with accounting, evidence and lessons; Scrum and Kanban fixtures carry an open or cleared blocker, and every fixture has an adopted agreement except Kanban before 1.0.0, which could not adopt lessons. Before, every fixture held 3 to 7 events and none of those records.
- Compatibility test (#30): `test/compat.test.ts` gains one test per Scrum, Kanban and Waterfall fixture (30). Each asserts the records and continues the loaded state with today's engine: Scrum completes the dispatched item, Kanban clears the blocker and pulls the card again, Waterfall approves the pending gate and takes a second baseline. Every fixture loaded and continued without a change to the loader or the reducers.
- Generator (#30): `node scripts/gen-compat-fixtures.mjs [--out <dir>] [version ...]` regenerates only the named versions, or writes outside the repository; an unknown version or option and a missing `--out` directory are refused. Run `pnpm format` after it; the fixtures are never edited by hand.
- Research (#40): `docs/research/versioned-team-configurations.md` audits Experimentation and `compareRuns` for versioned AI team configurations (status: proposed) and recommends a host-side contract with no core change. `scripts/example-team-configurations.ts` carries three synthetic configuration identities through existing fields and ranks nine runs with `compareRuns`.
- Research (#50): `docs/research/trace-driven-procedures.md` reconfirms that the engine has no producer of conditional procedures from traces (status: proposed) and maps the artifacts to existing records. `scripts/example-conditional-procedures.ts` is a synthetic pilot of the mechanics: replay-only diagnosis, held-out validation with `compareRuns` and `mustPass`, one revision promoted, one rejected, a rollback through agreement replacement.
- Both research examples use made-up numbers and a deterministic stand-in where a model would be called. No real model, agent or harness was run, and nothing about cost or benefit was measured.

Compatibility: no code change. `state.json` unchanged (no new field), and a `.workflow/state.json` written by any earlier release loads unchanged (`test/compat.test.ts` replays the fixtures through 1.4.0; 1.4.1 has the same code as 1.4.0 and gets no fixture of its own). Schema documents: unchanged (ten). Event kinds: unchanged (71). Exports: unchanged (`test/api-surface.json` has no diff). CLI: unchanged. Error codes: unchanged. Runtime dependencies: unchanged (`ex-flow`, `exsorted`). No behaviour change. `VERSION` is `"1.4.1"`.

## 1.4.0 (2026-11-09)

Owner follow-ups of 1.3.0: three independence holes closed, each failing closed (a check that passed in 1.3 may refuse in 1.4, never the reverse): a worker self-attesting `context-grounded` (#47), a gate approved by an earlier author (#48), and a later snapshot dropping a required claim (#49). The decisions, the reproductions and the release-gate rows are in the design spec, section 28. The owner chose a minor release for these tightenings; the migration for each is below.

- Reserved policy `context-grounded` (#47): `evaluatePolicies` no longer accepts evidence `policy:context-grounded` for it. When no `customPolicy` hook answers it, the policy fails `policy:custom:context-grounded`, and the fix names `withContextGrounding` and `recordContextSnapshot`. A worker can therefore no longer attest the policy through `handoff.produced`. Every other custom policy keeps the 1.2 evidence check.
- CLI and context grounding (#47): every `exwf` command runs the registry methodology with the grounding hooks added (internal `withGroundingHooks`, which `withContextGrounding` now builds on). `exwf next`, `complete` and `brief` judge a `context-grounded` stage by the snapshots an SDK host recorded. No command or flag changes.
- Ceremonies (#47, gate): `withContextGrounding` refuses, with `invalid-input`, a stage whose policies a built-in ceremony checks without the hook: the Kanban first column's exit (`replenishment`), the Scrum `backlog` exit (Sprint Planning) and the Experimentation `building` entry. A policy there could never pass.
- Conflict of interest (#48): `checkGate`, `decide` and the Waterfall rule `approver-not-author` refuse an approval by any author of the item, not only the last one. The authors are every role dispatched from a stage before the gated one since the last rework, plus earlier work the rework did not send back, plus `authorOf`. A dispatch from a stage not in `state.stages` counts. A reviewer dispatched into the gated stage is still not an author. The fix names only non-authors, or says to register one.
- Planner (#48): a review goes to a reviewer that did none of the work when one exists, else to the first reviewer (whom the gate then refuses until a non-author approver is registered). One item can no longer fail the whole `next`.
- Context snapshots (#49): `contextOf` carries the `required` claims of every other valid fresh snapshot of the item (earlier or later), whoever recorded it. A carried claim the latest snapshot lacks is reported unverified, so `context-grounded` fails. Only an `item.rework` clears carried claims.
- Internal: `authorOf` and `lastDispatchBefore` move from `src/core/gates.ts` to `src/core/authors.ts` (still exported from the root entry), and the event index moves from `src/common` to `src/core`.
- Size: owner approved 2026-11-09 (spec 28), measured. `core+scrum` 61884 → 63954 B; every `core+<methodology>` and `core+registry` grows about +2070 B. `core+policies` 56597 → 58726 B, `dist/index.mjs` 1364 → 1398 B, `dist/{waterfall,registry}/index.mjs` +30 B each. `dist/policies/index.mjs` ratchets down 19820 → 9115 B. The version bump changed no size.

**Behaviour changes and migration.**

- **`context-grounded`:** without the hook, an item that passed on `policy:context-grounded` evidence is now skipped by `next` (reason `entry-policy`) and refused by `complete` (`policy-unmet`). Plan and complete through `withContextGrounding(m, { entry })` (or `exwf`), and record a qualifying snapshot with `recordContextSnapshot` (by `human` or a registered role that did not work on the item). If one of your own custom policies is named `context-grounded`, rename it.
- **Conflict of interest:** a role that worked on an item in any earlier stage (for example the developer or the tester before a `code-review` gate) may no longer approve its gate. Register another role with the gate's capability and `canApprove`, or decide as `human`.
- **Snapshots:** a later snapshot that drops a required claim no longer grounds the item. Repeat the claim with a source, or rework the item.

Compatibility: `state.json` unchanged (no new field), and a `.workflow/state.json` written by any earlier release loads unchanged (`test/compat.test.ts` replays the fixtures through 1.3.0). Schema documents: unchanged (ten). Event kinds: unchanged (71). Exports: unchanged (`test/api-surface.json` has no diff; `authorOf` and `lastDispatchBefore` keep their root export). CLI: unchanged (`USAGE`, commands, flags). Error codes: unchanged. Runtime dependencies: unchanged (`ex-flow`, `exsorted`). The deliberate behaviour changes are the three above; there is none for a run where no author approves its own item, no `context-grounded` policy rests on evidence, and snapshots repeat their required claims. `VERSION` is `"1.4.0"`.

## 1.3.0 (2026-11-06)

Composable policies: three opt-in policies a host adds to any methodology by wrapping it, risk-adaptive gates (#35), context-grounded entry (#36) and run comparison (#34), shipped from the new entry `ex-workflow/policies`; core gains only optional hooks that do nothing when unused. The decisions are in the design spec, section 27. Every change is additive.

- Entry point: `ex-workflow/policies` (ESM, CommonJS, `.d.ts`) exports `withRiskGate`, `recordRiskAssessment`, `riskEscalation`, `DEFAULT_RISK_TABLE`, `withContextGrounding`, `recordContextSnapshot`, `recordRepoChange`, `contextOf`, `contextGroundedViolations` and `compareRuns`, with the types `RiskLevel`, `RiskTable`, `RiskAssessmentData`, `RiskAssessmentInput`, `RiskGateOptions`, `ContextGroundingOptions`, `ContextSnapshotInput`, `RepoChangeInput`, `CompareRunsOptions`, `RunRecord`, `RunMetrics`, `VariantResult` and `RunComparison`. The root entry exports no new runtime name, so core plus one methodology does not carry the policies. The policies are SDK-only; the CLI is unchanged.
- Core hooks: `Methodology` gains three optional members, `escalateGate(state, item, gate)` (returns a `GateEscalation`), `customPolicy(state, item, policy)` (answers a `custom` stage policy) and `briefContext(state, item)` (fills the new optional `Brief.context`). `Evidence` gains the optional `data` (structured content a policy reads). `evaluatePolicies` and `assertPolicies` take an optional trailing methodology; their 1.1 signature stays the last overload. New root types `GateEscalation`, `BriefContext`, `ContextAssumption`, `ContextSnapshotData` (type-only).
- Risk-adaptive gates (#35): `recordRiskAssessment` records evidence `risk-assessment` (`data: { level, factors, subject? }`, action `risk.assess`) by `human` or an independent role with `verify`. `withRiskGate(m, { gates, table? })` makes the listed gates add the requirements of the strictest valid fresh assessment's level (`DEFAULT_RISK_TABLE`: `high` and `critical` add `"human"`; a missing, invalid or non-independent assessment counts as `critical`); a custom table must be monotone. Escalation only ever appends to the static gate (principles rule 17). `complete()` appends the new event **`gate.resolved`** `{ item, gate, requires, evidence, reason }` before `gate.passed` or `pending.raised`, and `decide()` (also `exwf decide`) judges a pending against the resolution recorded with it, so a role cannot approve a pending escalated to a human. `riskEscalation` is the resolver on its own.
- Context-grounded entry (#36): `recordContextSnapshot` records evidence `context-snapshot` (`data: { revision, assumptions }`, each assumption a `claim` with optional `required` and `source { path, lines?, hash }`, action `context.snapshot`); `recordRepoChange({ revision, paths })` appends the new event **`repo.changed`** (action `repo.change`) and warns `context-stale` for each in-flight item whose snapshot it made stale. `withContextGrounding(m, { entry, exit? })` adds the custom policy `context-grounded` to those stages: an item needs a fresh, non-stale qualifying snapshot (at least one sourced assumption, recorded by `human` or a registered role that did not work on the item) with every `required` claim sourced; `next` skips it otherwise with reason `entry-policy`, and its brief carries `context` (what was verified, what went stale, what is unverified). `contextOf` and `contextGroundedViolations` answer on their own. Paths are repository-relative POSIX paths as Git lists them (`git diff --name-only -z`), matched exactly.
- Run comparison (#34): `compareRuns(runs, { baseline, mustPass?, passTolerance?, costTolerance? })` derives per run tokens, duration, turns, human interventions, reworks, escalations and items done, ranks the variants (scenario-weighted pass rate, then cost) and names a winner only when an eligible variant beats the baseline beyond the tolerances, else `winner: null` with the reason. Scenario suites, running variants and scoring stay host-side.
- Principles: rule 5 adds the snapshot stale rule (a later `repo.changed` citing a source path, by event order); new rule 17 "Gate escalation only tightens".
- Tests: 1.2.0 compatibility fixtures (all five methodologies) load unchanged.
- Size: owner approved 2026-11-06 (spec 27), measured: `core+scrum` 61031 → 61884 B, `core+kanban` 68951 → 69804 B, `core+waterfall` 69379 → 70232 B, `core+investigation` 53566 → 54419 B, `core+experimentation` 57058 → 57911 B, `core+registry` 159765 → 160618 B (+853 B each: the three core hooks, `gate.resolved` and the `decide` lookup), `schema` 28942 → 28987 B (`Evidence.data`), `dist/index.mjs` 1330 → 1364 B, `dist/{investigation,experimentation,registry}/index.mjs` +30 B each (one more shared chunk import); `dist/policies/index.mjs` (19820 B) and `core+policies` (56597 B) seeded at measured size. The version bump changed no size.

Fixed (release gate of 1.3.0, spec 27 rows F1/F2), in code new in this release:

- Independence: both policies compare the assessor or snapshot recorder with every role dispatched on the item since its last rework, its `role` and its author (G1-1, G2-12), counting the transitions blockers append (G5-1); a snapshot qualifies only with a sourced assumption and a non-worker `human` or registered recorder, at record and at read time (G1-2, G2-1, G2-2).
- `decide` reads the `gate.resolved` recorded with its pending in one backward scan, so a resolution appended later cannot relax it and a long log costs no more than in 1.2 (G3-1, G2-5); a malformed requirement is skipped, never a `TypeError` (G1-7, G2-4).
- `recordRepoChange`, `contextOf` and the planner read the log through a cached per-log index: 10,000 in-flight items 9.6 s → 24 ms (G3-2 to G3-5, G2-6); `contextOf` returns copies (G2-9).
- Paths: control, bidirectional and non-NFC characters, surrounding whitespace and paths over 4096 characters are refused (G2-8, G4-4, G4-5).
- Risk options: one validator for `withRiskGate` and `riskEscalation` (no `TypeError` on `{}`), a monotone table required with requirements and evidence kinds compared apart, own properties only (G1-4, G1-6, G2-10, G5-4, G5-5).
- `compareRuns`: scenario-weighted pass rate (G1-3), non-finite totals refused and inputs read as own properties only (G2-7, G4-8).
- The `ex-workflow/policies` barrel is `src/policies/index.ts` (G4-3); 1.2.0 compatibility fixtures added (G4-2).

Compatibility: additive. `state.json` gains one optional field, `Evidence.data`, written only by the policy recorders; a `.workflow/state.json` written by any earlier release loads unchanged (`test/compat.test.ts` replays the fixtures through 1.2.0). No downgrade: 1.2.x cannot load a state carrying `Evidence.data`, because its schema closes `Evidence` (README Known limitations). Schema documents: still ten; `workflowStateSchema` gains the optional open `data` on `Evidence`. Event kinds: 69 → 71 (`gate.resolved`, `repo.changed`); existing payloads unchanged. Exports: the new entry `ex-workflow/policies` (ten runtime exports above); the root entry and `ex-workflow/types` gain the types `GateEscalation`, `BriefContext`, `ContextAssumption` and `ContextSnapshotData`; `Methodology` gains the optional `escalateGate`, `customPolicy` and `briefContext`, `Brief` the optional `context`; `evaluatePolicies` and `assertPolicies` an optional trailing parameter (1.1 signature last); nothing is removed (`test/api-surface.json` gains rows only). CLI: unchanged (`USAGE`, commands, flags); `exwf decide` honours an escalation an SDK run recorded, `exwf complete` checks the static gate, and without the wrapper a `context-grounded` stage falls back to the 1.2 `policy:context-grounded` evidence check. Error codes: unchanged (the recorders and options refuse with `invalid-input`; an unmet widened gate fails `gate-unmet`). Behaviour changes: none for a methodology without the hooks, so none for the built-ins and the CLI on states they wrote; `decide` on a pending raised under an escalation requires what the escalation added. Runtime dependencies: unchanged (`ex-flow`, `exsorted`). `VERSION` is `"1.3.0"`.

## 1.2.0 (2026-11-03)

Layered architecture: the engine is split into four code layers (core → common → interface → methodologies) under one written set of principles, so a methodology, built-in or custom, is a composition of shared pieces; the decisions are in the design spec, section 26. Every change is additive.

- Principles: `docs/principles.md` lists the engine invariants as numbered rules, each naming the file that enforces it and the test that pins it.
- Layout: the kernel moves to `src/core/`, the five methodologies to `src/methodologies/<name>/`; `src/common/` and `src/interface/` are new. `src/core/items.ts` and `src/core/roles.ts` are split into one responsibility per file (`items/{stage,record,move,evidence,blockers}.ts`, `roles/{lookup,registry,guards}.ts`); the Investigation and Experimentation record types move to `src/core/records/` and are re-exported from their entries unchanged. Package `exports` and `dist/<entry>/index.*` paths are unchanged.
- Layer check: `scripts/check-layers.mjs` (`pnpm run check:layers`, run by `pnpm run ci` and the pre-commit hook) reads every module specifier with TypeScript's parser (static and type-only imports, `export … from`, dynamic `import()`, `require()`, `import("…")` types; comments and strings never hide or create one) and fails on an import that goes to a higher layer, naming both files (the resolved file, extensionless specifiers included) and both layers, or on a `node:` built-in or package other than `ex-flow` and `exsorted` (the exact name or a real subpath; `ex-flow/../x` fails) imported from `src/core`, `src/common`, `src/interface` or `src/methodologies`; it reads every `.ts`, `.mts`, `.cts`, `.tsx`, `.js`, `.mjs` and `.cjs` file under `src/` (declaration files and tests excepted) and warns above five runtime exports per file (the generated `src/schema/generated.ts` excepted). In the same four directories `pnpm lint` refuses `Date.now`, `Math.random`, `fetch`, `process`, `crypto`, `performance`, `setTimeout` and `setInterval` (an oxlint override), so rule 1 of `docs/principles.md` ("Core is pure") is checked for imports and these globals; it states what stays unchecked. `CONTRIBUTING.md` section 9 gains the layer, placement and file rules; a root `AGENTS.md` links to it.
- Custom methodology names: `WorkflowState`, `Methodology`, `Rule`, `Ceremony`, `ApplyResult`, `NextResult`, `PlanResult`, `LessonOutcome`, `InitInput` and `CreateStateInput` take an optional name parameter `N extends string = MethodologyName`; the default is the 1.1 type exactly, and `MethodologyName` itself is unchanged. Kernel functions that return a state are generic in `N`; `createState` and `init` keep the 1.1 signature as their first overload, every now-generic public kernel function repeats its 1.1 signature as its last overload, and so does every read-only kernel function that takes `WorkflowState<string>` (`getItem`, `checkGate`, `openIteration`, `canDo` and the 18 other exported readers), so `Parameters<typeof fn>` and `ReturnType<typeof fn>` of every exported function read the 1.1 types and a wrapper typed through them compiles unchanged. `test/types-compat.test.ts` proves both, and that a `Methodology<Cfg, "triage">` runs `init`, a ceremony, `next` and `complete`.
- Extension state: `WorkflowState.ext` (optional), read and written through the new root exports `readExt(state, key)` and `writeExt(state, key, value)` (type `LegacyExtRecords`). Investigation and Experimentation store their record in `ext.investigation` / `ext.experimentation` and mirror it to the top-level `state.investigation` / `state.experimentation`, now deprecated, for SDK code that reads those fields. The mirror is in memory and for SDK readers; on disk only `ext` is written: `saveState` leaves the legacy field out when `ext.<name>` exists and `loadState` sets it back to the same record (when a file carries both, `ext` wins). The mirrors are read-only: once `ext.<name>` exists, a write to the legacy field is ignored. A state without `ext` is read through the legacy field. The state schema validates `ext.investigation` / `ext.experimentation` as their records (new type `WorkflowExt`); other `ext` keys hold any JSON value.
- Registry: the new entry `ex-workflow/registry` exports `registerMethodology`, `methodologyFactory` and `registeredMethodologies`, with the five built-ins pre-registered (types `MethodologyFactory`, `MethodologyRegistry`). A taken or unknown name fails `invalid-input`; the unknown-name fix lists the known names. The CLI resolves `exwf init <name>` and a loaded state's methodology through it. It is its own entry so that core plus one methodology does not carry the other four.
- Common checks: `independenceConflicts(verifiers, workers)` and `frozenChanges(frozen, supplied, keys?)`, exported from the root entry, replace the inline independence and frozen-input checks of Investigation and Experimentation; error codes, messages and fixes are unchanged.
- Dependency: `ex-flow` `^1.1.0` → `^1.1.1`, which detects a long dependency cycle instead of overflowing the stack ([ex-flow#2](https://github.com/Ink01101011/ex-flow/issues/2)); `next` on a state whose items form a cycle of thousands of nodes now throws `WorkflowError` `planner-error` instead of a `RangeError`.
- Known limitation: no downgrade for Investigation and Experimentation; 1.1.x cannot load a state 1.2 wrote for them, because the 1.1 state schema rejects `ext`.
- Known limitation: a state whose `methodology` is a custom name cannot go through `saveState`, `loadState` or any `exwf` command, because the state schema keeps `methodology` as the five built-in names; a host running a custom methodology persists its state itself.
- Size: budgets re-recorded at measured size, owner approved (layering 2026-11-03, fix wave 2026-11-04): `dist/index.mjs` 1189 → 1330 B, `dist/kanban/index.mjs` 818 → 848 B, `dist/waterfall/index.mjs` 964 → 994 B, `dist/investigation/index.mjs` 216 → 276 B, `dist/experimentation/index.mjs` 385 → 445 B, `core+scrum` 60085 → 61031 B, `core+kanban` 67785 → 68951 B, `core+waterfall` 68220 → 69379 B, `core+investigation` 52521 → 53566 B, `core+experimentation` 56091 → 57058 B, `schema` 28690 → 28942 B (the accessors, the two common checks, the schema annotations and `WorkflowExt`, then the fixes listed below: stricter `assertId`, own-property lookups, loaded-state guards, the registry factory check, frozen default constants, the `writeExt` and `frozenChanges` edge cases, the registry's wrapped factory error); `dist/registry/index.mjs` (542 B) and `core+registry` (159765 B) seeded at measured size.

Fixed (security and robustness review of 1.2.0, spec 26 rows "U12"):

- `loadState` validates `ext.investigation` and `ext.experimentation`: a crafted record (`rounds: null`, `candidates: null`) fails `invalid-input` instead of a later `TypeError` in `status`, `metrics`, `stop` or `report`.
- `state.json` no longer stores the Investigation / Experimentation record twice (see Extension state above), which halves its size and its schema validation for those runs.
- Kanban `metrics` and `operations-review` no longer crash on a column whose id is an `Object.prototype` member name (`toString`); the Kanban replenishment rule, Waterfall metrics and config defaults, the Scrum daily report and the role-manifest merge in `loadState` look ids up as own properties too.
- Ids: `assertId` (items, roles, candidates, columns, phases, ext keys, methodology names) also refuses ids longer than 128 characters, Windows device names (`CON`, `PRN`, `AUX`, `NUL`, `COM1`-`COM9`, `LPT1`-`LPT9`, any case, with or without an extension) and every `Object.prototype` member name (`toString`, `valueOf`, `hasOwnProperty`, ...), with `invalid-input`. No id in the compatibility fixtures or the tests is affected. The rules apply to an id being created: an id a 1.1 repo already holds (a stored item, a role manifest) is not re-checked when it is loaded, gets a brief or a handoff.
- File adapter: a stale lock that cannot be removed fails `invalid-input` naming the lock after the retries instead of looping forever. These also fail `invalid-input`: `mkdir` / `open` failures of the lock, an item stored under a key other than its id, a deeply nested value (instead of the stack-overflow `RangeError`; any other `RangeError` is rethrown as it is), a `saveBrief` / `saveHandoff` id that is not a safe file name (empty, `/`, `\`, NUL, `..`, a leading `.`, or a path outside `.workflow/`: `a/b`, `a..b`; an id such as `my item`, which 1.1.1 dispatched, still gets its brief and handoff). A role manifest with id `__proto__` is skipped, as in 1.1.1, so it neither pollutes `roles` nor fails a command, and a handoff `seq` that is not a non-negative integer. `saveBrief` refuses an item id that differs from an existing brief's only in letter case, because the two files are one on macOS and Windows; `exwf next` checks every brief name of the batch before writing any, so such a clash writes no brief and leaves the state unchanged.
- CLI: `exwf complete --duration-ms` must be a number of milliseconds that dates the start (`1e17` and `1e300` fail `invalid-input` instead of a `RangeError`; a fraction such as `1.5` is accepted as before, and a negative value still fails `accounting-invalid`); `exwf validate` with an action file that is not an object with a string `type` fails `invalid-input` instead of a `TypeError`.
- Investigation and Experimentation: a damaged or hand-edited state (a phase with no round, a round with no result, no `investigation` iteration, a review with no conclusion, a `replayOf` naming no round, a `selected` naming no candidate) fails `invalid-input` naming the inconsistency instead of a `TypeError`.
- `registerMethodology` calls a custom factory once and refuses a result that is not a `Methodology` named as registered (`invalid-input`); a factory that throws fails `invalid-input` with its original message (a `WorkflowError` it throws passes through); a thrown null-prototype value no longer escapes as a raw `TypeError`.
- Exported defaults are frozen with the same values and types: `ZERO_SPENT`, `SCRUM_VOCABULARY`, `KANBAN_VOCABULARY`, `WATERFALL_VOCABULARY`, and deeply `DEFAULT_COLUMNS`, `KANBAN_CADENCES`, `CLASSES`, `DEFAULT_PHASE_IDS`, `DEFAULT_DELIVERABLES`, `DEFAULT_DELIVER_BY`; a validated Kanban config gets a deep copy of the default columns.
- `writeExt(state, key, undefined)` on a state with no `ext` no longer adds an empty `ext: {}`.
- `frozenChanges` reads only own fields of the supplied record, so an inherited member equal to the frozen value no longer passes as unchanged; its documentation now states the missing-field rule it applies (a missing field reads as `undefined`, a change unless the frozen value is `undefined` too). The engine's own calls are unaffected.
- Investigation `plan` / `next` read the investigation record once per call instead of once per item (`candidates` on 10,000 items: 1.48 → 1.07 ms median).
- `docs/principles.md`: rule 1 names what checks it (imports and the lint override) and what does not; rule 6 names `checkGate` as the enforcer of the author check, since the `conflict-of-interest` entry in `src/core/rules.ts` applies only to a direct `validateAction` call with action type `complete`.
- Regression test for the ex-flow cycle fix: a 5,000-item cycle closed through `editItem` makes `next` fail `planner-error`.

Compatibility: additive. `state.json` gains one optional field, `ext`; Investigation and Experimentation write their record there and, in memory, to the legacy `investigation` / `experimentation` fields (dual-write); on disk only `ext.<name>` is written and `loadState` restores the mirror, so a 1.2 `state.json` of those two methodologies has no top-level legacy field once a ceremony has run (a file that has both loads with `ext` winning). The legacy fields stay in the state type and the schema and are marked deprecated; 2.0 removes them. The mirrors serve SDK code reading `state.investigation` / `state.experimentation`; they do not let 1.1.x load a state 1.2 wrote for those two methodologies, because the 1.1 root schema rejects `ext` (no downgrade). A `.workflow/state.json` written by any earlier release loads unchanged; `test/compat.test.ts` loads the 1.1.1 fixtures, which have no `ext`, runs a ceremony, saves, reloads and finds the legacy field to be the `ext.<name>` record, with no legacy key in the file. Schema documents: still ten; `workflowStateSchema` gains `ext` (definition `WorkflowExt`: `investigation` and `experimentation` validated as their records, any other key open) and `deprecated: true` on the two legacy fields, and `JsonSchema` gains the optional annotation `deprecated`, which the validator ignores. Event kinds: unchanged (69). Exports: the root entry gains `readExt`, `writeExt`, `independenceConflicts` and `frozenChanges` (and the type `LegacyExtRecords`); the new entry `ex-workflow/registry` exports `registerMethodology`, `methodologyFactory` and `registeredMethodologies`; nothing is removed. CLI: `USAGE` is unchanged and an unregistered `init` name still prints the usage (exit 2); `complete --duration-ms` now refuses a value whose start time `Date` cannot hold (`1e17`, `1e300`; a fraction is still accepted) and `validate` requires an object action with a string `type` (both `invalid-input`, where 1.1 crashed). Input validation is tighter, as listed under Fixed: `assertId` refuses over-long ids, Windows device names and `Object.prototype` member names for ids being created (a `.workflow/` written by 1.1 loads and dispatches as before; the refusals left are an item id that is not a safe file name (`/`, `\`, NUL, `..`, a leading `.`, empty, which 1.1.1 also could not write safely) and, in one `exwf next` batch, ids that differ only in letter case, which 1.1.1 let overwrite one brief silently and 1.2 refuses before writing any), and `registerMethodology` checks the factory's result; every new refusal uses the existing code `invalid-input`, so the error codes are unchanged. Exported default constants are frozen: a write to one throws in strict mode instead of changing the default process-wide. Types: new `WorkflowExt` (the type of `ext`). No behaviour change for any built-in methodology; `Parameters<typeof fn>` and `ReturnType<typeof fn>` of every exported function read the 1.1 types (each generic or widened function repeats its 1.1 signature as its last overload); a check of every exported function of every entry against the 1.1.1 types finds no difference. Runtime dependencies: `ex-flow` `^1.1.0` → `^1.1.1`; `exsorted` unchanged. `VERSION` is `"1.2.0"`.

## 1.1.1 (2026-10-30)

Fix wave for the ten findings of the 1.1.0 code review (Investigation and Experimentation); the decisions are in the design spec, section 25. No new ceremony, key, export, event kind or schema document.

- Investigation records are closed objects (R1): a `hypotheses` entry, the `experiment` and its `predictions` entries, the `result` and an `assessments` entry with an unknown key are refused `invalid-input` naming the key. 1.1.0 copied them into `state.json`, which `saveState` then rejected with an error pointing at the state file. Stored records are copied field by field.
- `preregister` after the round limit or the budget is spent is refused `invalid-input` with the fix naming `stop` (R6); 1.1.0 discarded the experiment, closed the investigation `stopped` and answered `ok: true`.
- `intake` refuses a workflow of another methodology and runs through the rules like every other ceremony (R7); 1.1.0 could graft an investigation record and iteration onto a Scrum, Kanban or Waterfall state.
- Experimentation ceremonies accept an input property whose value is `undefined` (R2), as `JSON.stringify` drops it; a host forwarding `{ by, now: options.now, ...input }` was refused `ceremony input must be JSON-safe`.
- `validate` of a candidate the planner dispatched (`next`) is refused `invalid-input` while its item is still `in_progress`, with the fix naming `complete` (R3): validating first moved the item to `done`, so the builder's `complete` failed and its accounting was never recorded. A candidate the host started by ceremony (`start`) is validated as before.
- A closed experiment keeps the `endedAt` and `outcome` of its iteration (R5); in 1.1.0 every later ceremony (`cleanup`) re-stamped them.
- The two `item.dispatch` checks of the `experimentation-lifecycle` rule are removed (R4): no action of that type exists, so they never ran; `candidates()`, `provision` and `start` already refuse dispatch on a stopped or exhausted experiment.
- Internal: the investigation ceremonies build their methodology once per factory (R9); experimentation spent totals and config are computed once per ceremony instead of once per budget dimension (R8).
- Finding 10 (the investigation `roleFor` throws `missing-capability` from `next` when no independent deliver role exists) is kept: core `assignRole` throws the same code in the same situation for every methodology, and the error names the item and the fix.

Compatibility: no `state.json`, schema document, event kind, export or CLI change; `VERSION` is `"1.1.1"`. Behaviour changes, all for inputs 1.1.0 accepted and then lost or mis-recorded: an unknown key in an investigation record is refused; `preregister` when exhausted is refused instead of closing the investigation; `intake` on a foreign workflow is refused; `validate` of a planner-dispatched candidate waits for the builder's completion; `now: undefined` is accepted; `endedAt` no longer drifts after closure. Size budgets re-recorded at measured size.

## 1.1.0 (2026-10-28)

Two standalone methodologies, Investigation (#37) and Experimentation (#38); the decisions are in the design spec, section 24. The research reports in `docs/research/` were the input; the standalone decision supersedes their composition recommendation.

- Investigation (`ex-workflow/investigation`, #37): `investigation()` with config `{ question, maxRounds, budget }`, roles `investigator`, `replay-worker`, `conclusion-reviewer`, stages `intake`, `execute`, `observed`, and the ceremonies `intake`, `hypotheses`, `preregister`, `observe`, `update-belief`, `conclude`, `review-conclusion`, `stop`. Competing falsifiable hypotheses, preregistered runs executed as items through `next` and `complete`, recorded observations (invalid runs included), belief updates, independent replay and an independent conclusion review before a conclusion is `resolved`; `inconclusive` and `stopped` are first-class outcomes; rounds and budget are bounded.
- Experimentation (`ex-workflow/experimentation`, #38): `experimentation()` with config `{ objective, direction, tieBreak, concurrencyCap, maxCandidates, candidateBudget, totalBudget }`, roles `coordinator`, `builder`, `validator`, `integrator`, stages `candidate`, `building`, `validation` (gate `experiment-validation`), `done`, and the ceremonies `freeze`, `provision`, `start`, `submit`, `validate`, `compare`, `integrate`, `validate-integration`, `terminate`, `stop`, `cleanup`. Frozen baseline SHA and harness, isolated workspaces recorded by identity, bounded per-candidate and total budgets, independent validation at the exact submitted SHA, deterministic ranking (score, then candidate id), exact-SHA promotion and fresh validation of the integration SHA; all-fail produces no winner.
- CLI: `exwf init investigation` and `exwf init experimentation`; `ceremony`, `next`, `complete`, `status`, `metrics` and the persistence commands work unchanged.
- Schema: `investigationConfigSchema` and `experimentationConfigSchema` in `ex-workflow/schema`; `workflowStateSchema` covers the new optional lifecycle records, so `loadState` validates them.
- Planner: `PlannerOptions.reservedTokens` (optional) deducts tokens reserved for in-flight work from the iteration remainder; Experimentation sets it for running candidates; omitted, dispatch is unchanged.
- Examples: `scripts/example-investigation.ts` and `scripts/example-experimentation.ts`, synthetic and asserted, run with `pnpm exec tsx`.
- API-surface test: event kinds are now collected from the TypeScript AST instead of a regex; the 1.0.0 list carried one false positive (`needs-review`, a verdict string, never an event), so the real count moves from 51 to 69.

Compatibility: additive. `MethodologyName` gains `investigation` and `experimentation`; `WorkflowState` gains the optional `investigation` and `experimentation` records, written only by those methodologies; the schema documents go from eight to ten; 18 event kinds are added (`investigation.*` 7, `experimentation.*` 11); `PlannerOptions` gains `reservedTokens`. A `.workflow/state.json` written by 1.0.x loads unchanged. Scrum, Kanban and Waterfall behaviour, payloads and messages are unchanged; their minified single-entry bundles grow by 59 B each for the planner hook (budgets at measured). `VERSION` is `"1.1.0"`.

## 1.0.1 (2026-10-24)

Documentation release; no code, schema, CLI or `state.json` change.

- README rewritten for users of the package: a contents table, a methodology comparison (roles, flow, ceremonies, metrics), the run loop, quick starts for Scrum, Kanban and Waterfall, the `.workflow/` layout, the full CLI reference, configuration keys per methodology, every ceremony with its input shape, the item, brief, handoff and accounting contracts, the error shape with every code, the JSON Schema entry point, the package entry points, the compatibility promise and the known limitations written as what happens and what to do.
- Removed from the README: the workflowAI layer roadmap, the per-stage status history, the development gate, the publishing notes and the internal reasoning behind each accepted limitation; the design spec and CHANGELOG keep that history.
- `VERSION` is `"1.0.1"`.

## 1.0.0 (2026-10-24)

First stable release, published to `latest`. Phase 7 fixes the five engine gaps the workflowAI S2 dogfood raised (#23-#27) and closes the 1.0 definition; the decisions are in the design spec, section 23.

- Trace and reopen ids (#23): a Waterfall `item.add` or `item.edit` is refused (`rule-violation`) when a `traces` id does not name an existing, non-dropped item, or when a change-request's `impactAnalysis.reopen` names a phase that is not configured; the fix lists the ids or phases that are valid.
- Impact analysis at add (#24): with `changeControl.requiresImpactAnalysis: true`, a change-request without an impact analysis is refused at `item.add` and `item.edit`, and a present one is shape-checked (`summary`, `reopen`, `weight`).
- Coverage recount (#25): the traceability matrix no longer counts change-requests; `waterfallMetrics.requirementsTraced`, `requirementsTotal` and `requirementCoverage` are computed from the same matrix as `status.report.coverage`, so the two agree.
- `readyForGate` (#26): `readyForGate` is true as soon as the gate would pass; `PhaseReportRow` gains `missingTraces`, and the generated `traceability-matrix` counts as present for the last traced phase when nothing is missing.
- Kanban lessons (#27): `service-delivery-review` takes `lessons`, `adopt`, `dismiss` and `retire` with the Scrum retro semantics for agreements; the `cadence.service-delivery-review` payload gains five arrays (`lessons`, `adopted`, `dismissed`, `agreements`, `retired`).
- Shared lesson helper: the Scrum `retro`, the Waterfall `phaseRetrospective` and the Kanban review share one core helper (`src/lessons.ts`), so a malformed `lessons[]` or `adopt[]` entry on the Scrum retro is refused `invalid-input` (`retro.lessons entries need a text and a scope`) where it was silently accepted before; valid inputs, payloads and messages are unchanged.
- Compatibility test: `test/compat.test.ts` loads `state.json` fixtures written by the published 0.1.0, 0.2.0, 0.3.0, 0.4.0 and 0.6.0 stage releases (`test/fixtures/compat`, regenerated by `scripts/gen-compat-fixtures.mjs`) and runs `status`, `metrics` and `next` on each; 0.5.0-stage was never published.
- API-surface freeze: `test/api-surface.test.ts` compares the runtime exports of the five entry points, the CLI `USAGE` lines (10), the schema documents (8) and the event kinds (52) with `test/api-surface.json`; a removal is now a major version, an addition a minor one.

Migration: from any 0.N.0-stage a `.workflow/state.json` loads unchanged; the compatibility test proves it for every stage release. Coming from an earlier stage, the behaviour changes of 0.5.0 and 0.6.0 listed below apply. New in 1.0.0: a Waterfall `add` or `edit` is refused for an unknown `traces` or `reopen` id and for a change-request without an impact analysis when the config requires one (#23, #24); `status.report.coverage` and `metrics.requirements*` no longer count change-requests and agree with each other (#25); `readyForGate` is true as soon as the gate would pass (#26); Kanban `service-delivery-review` takes lessons (#27); a malformed `lessons[]`, `adopt[]` or `dismiss[]` entry on the Scrum `retro` is refused `invalid-input` (shared helper); `PhaseReportRow.missingTraces` is added and the `cadence.service-delivery-review` payload gains five arrays. No schema document, event kind or `state.json` change. Versioning from here: semver, `latest`.

## 0.6.0-stage (2026-10-24)

Pre-release under the `stage` dist-tag. Phase 6 (backlog zero) fixes or explicitly accepts all 24 items the 1.0 definition named; the decisions are in the design spec, section 22, and the accepted limitations are in the README.

- Stale-lock takeover (B01): the lock is re-stat'd (inode and mtime) immediately before `unlink`; a lock changed between the staleness check and the unlink is not taken over; the takeover is retried and the lock-held error follows after the retry cap. The residual window between the stat and the unlink is accepted.
- Completion rules (B02): `complete()` runs the methodology rules through `applyAction` with action type `item.complete` after validation, so rule hooks see completions; `checkGate` still answers `gate-unmet` for a conflict of interest.
- Gate approval (B05): `decide(approve)` honours a `needs-review` verdict from the item's last `item.completed` event and advances to the review stage.
- Scrum status (B04): `exwf status` reports a `report` for Scrum (`{ closing, sprint, reason, inFlight }`), so a sprint left in `closing` is flagged.
- Scrum closing (B07): the `sprint-closing` rule refuses `ceremony commit` into a closing sprint; `uncommit` stays allowed.
- Scrum stage ids (B06): `init` refuses a Scrum config whose stages lack `backlog`, `sprint` or `review` (`config-invalid`).
- CLI write order (B08): `next` and `complete` write briefs and handoff files before the state.
- Evidence freshness (B10, semantic change, own commit): policies and gates count only evidence recorded after the item's last `item.rework` event; revert that commit alone to restore append-only evidence.
- Test gaps (B15): `writeAtomic` failure path, `decide` reject and unknown-pending cases, and a usage exit-2 test per command group.
- Planner budgets (B20): `plan auto` applies the `tokens` and `turns` limits together.
- Carryover (B22): a carryover blocked or awaiting human in the review stage resumes at review, as `review` already did.
- Waterfall fallback (B18): `WaterfallConfig.fallbackTokensPerWeight` (optional) feeds the planner like Scrum's `fallbackTokensPerWeight`.
- Waterfall lessons (B21): phase retrospective lessons carry `from` and `item`, as in Scrum (`from` defaults to the retro's `by`).
- Valueless flags (B24): a value-taking flag given without a value is `invalid-input` naming the flag; `--estimate` is the only boolean flag.

Compatibility: no `state.json` schema change and no new event kind; every `.workflow/state.json` written by an earlier stage loads unchanged. The generated `WaterfallConfig` schema document gains one optional key, `fallbackTokensPerWeight`. Behaviour changes, all deliberate: rules run on `item.complete` (B02); custom rules on `item.complete` can refuse a completion (`rule-violation`) and their warnings are returned; `decide(approve)` honours `needs-review` (B05); `ceremony commit` is refused into a closing sprint (B07); a freshly reworked item needs fresh evidence before it passes (B10); a blocked or awaiting-human carryover in review resumes at review (B22); `plan auto` applies tokens and turns together (B20); a value-taking flag without a value is refused (B24); Scrum's `status.report` is no longer `null`.

## 0.5.0-stage (unreleased; never published, shipped inside 0.6.0-stage)

Pre-release under the `stage` dist-tag. Phase 5 closes the engine gaps the workflowAI scrum-master dogfood raised (issues #8–#21); the decisions are in the design spec, section 21.

- Planner budget gates and `closing` (#16): the planner gates on `turns` and `wallclockMs` as well as `tokens`; in-flight items are counted by the iteration's committed list as well as `item.iteration`; a spent dimension skips each ready item with reason `budget` and answers `budget-exhausted`; an iteration in `closing` answers `budget-exhausted`, not `no-candidates`. `ScrumConfig.autoClose: false` keeps an exhausted sprint in `closing` until `review` or `cancel` closes it.
- Estimate mode, fallback and CLI flag (#21): `ScrumConfig.estimateMode` (`per-weight` or `per-call`) and `ScrumConfig.fallbackTokensPerWeight`; `exwf next --fallback-tokens-per-weight n`.
- Zero accounting and `exwf account` (#9): `complete()` refuses 0 tokens unless the handoff is declared an estimate (`exwf complete --estimate`); `correctAccounting` and `exwf account` correct one line of an item's accounting, adjust the owning sprint or phase, and record `accounting.corrected`; Scrum metrics fold corrections made after a sprint closed into its frozen `spent`.
- `metrics.current` (#15): mid-sprint figures for the open sprint (spent, committed and done weight, cost per point, budget utilisation), all zero when no sprint is open.
- `changeConfig` / `exwf config set` (#8): change the methodology config between iterations, re-validated and recorded as `config.changed`; keys a methodology locks (Kanban `columns` and `classesOfService`, Waterfall `phases`, `traceability` and `humanGates`) are refused.
- `exwf unblock` (#17): clears a named blocker (`--blocker`) or every open one, with an optional `--note`.
- Open-questions warning and `status.openQuestions` (#14): a `done` or `needs-review` completion that carries open questions warns `open-questions-ignored`; `exwf status` lists the questions still open.
- Question brief `parent` (#19): a brief for a question item carries its parent's last completion (handoff, produced, open questions, do-not).
- Review carryover (#10): an item carried over from the review stage re-enters at `review` on the next `plan` or `commit` and is not re-estimated.
- `refine.reestimate` (#11): confirm a backlog item's weight without changing it; satisfies the carryover re-estimate rule.
- `plan auto` skipped (#18): `plan auto` skips a candidate that fails the backlog exit policy or does not fit the remaining budget, keeps walking, and reports each skip in `sprint.opened`.
- `dod-not-weakened` at retro (#20): a retro between sprints that drops a Definition of Done policy is refused unless `allowWeaken: true`; `dodChanges` replaces the whole list, `suggestedChange { kind: "dod" }` appends one.
- Agreements replace and retire (#12): a retro lesson's agreement may `replaces` an earlier one, and `retire` lists agreements to remove, matched by exact text; Waterfall's phase retrospective shares the helper.
- Lesson `from` and `item` (#13): a retro lesson is attributed to a role (or `human`) and may name an item; `from` defaults to the retro's `by`.
- Events and hooks: `Methodology.lockedConfigKeys` and `afterConfigChange`; `estimateTokens(state, weight, fallback, mode)`; new event kinds `agreement.retired` and `item.reestimated`; payload additions `item.completed.open_questions`, `sprint.opened.skipped` / `resumed`, `sprint.committed.resumed`, `blocker.cleared.note` and retro `retired`.

Compatibility: every `.workflow/state.json` written by an earlier stage loads unchanged (every new field is optional). Behaviour changes, all deliberate: a 0-token completion now needs `--estimate`; `plan auto` no longer aborts on an incomplete candidate and keeps walking past one that does not fit; a review-stage carryover re-enters at `review`; a retro that drops a DoD policy between sprints needs `allowWeaken: true`; `next` reports `budget-exhausted` for a spent turns budget and for a sprint in `closing`.

## 0.4.0-stage (2026-10-23)

- Schema entry (`ex-workflow/schema`): JSON Schema (draft-07) documents generated from the TypeScript types for `WorkflowState`, `Role` (manifest), `NewItem`, `Handoff`, `ScrumConfig`, `KanbanConfig`, `WaterfallConfig`, plus a dependency-free `validate` / `assertValid` for the subset the generator emits. `pnpm schema:check` fails the build when the types and the committed schema drift.
- Adapters: `loadState` validates `.workflow/state.json` and every `roles/*.json` manifest against the schema after the version check; a state that fails is never returned.
- CLI: `exwf add`, `exwf complete` and `exwf role add` validate their input file before the engine sees it; errors name the file, the JSON pointer and the expected shape.
- Compatibility: a `.workflow/state.json` written by any earlier stage loads unchanged (every field added since 0.1.0-stage is optional). Two inputs that used to be accepted are now refused, with the file and JSON pointer named: extra keys in `state.json` or in an item (every object is closed), and `roles/*.json` manifests that carry only an `id` (a manifest is a full `Role`). `saveState` refuses to write a state the loader would reject, and `exwf edit` / `exwf init --roles` validate their files.
- Size: `dist/schema/index.mjs` and `schema` budgeted at measured size; `core+scrum`, `core+kanban`, `core+waterfall` unchanged.

## 0.3.0-stage (2026-10-23)

Pre-release under the `stage` dist-tag.

- Waterfall module (`ex-workflow/waterfall`): ordered phases with deliverables and gates, kickoff / gateReview / changeControlBoard / phaseRetrospective ceremonies, human-approved baselines with versions (`state.baselines`), change-requests with impact analysis that reopen exactly the listed phases (and suspend a later open phase), bidirectional traceability with an engine-generated `traceability-matrix`, seven rules, and phase metrics from events (completion, budget variance, requirement coverage, defects per phase, change-request counts, rework weight).
- Core: `WorkItem.phase` / `impactAnalysis`, `Phase.budget` / `produced`, `WorkflowState.baselines`, planner hook `roleFor`, `Methodology.afterDecide` with `decide(..., methodology?)`, `item.added` payload carries `phase` and `parent`.
- CLI: `exwf init waterfall`; `add` and `edit` run through the methodology rules; `decide` runs the methodology's `afterDecide`; `status` prints the phase report.
- Size: `core+waterfall` measured and budgeted next to `core+scrum` and `core+kanban` (set at measured size; see size-budget.json).

## 0.2.0-stage (2026-10-22)

Pre-release under the `stage` dist-tag.

- Kanban module (`ex-workflow/kanban`): configurable columns with WIP limits and explicit policies, commitment and delivery points, classes of service (expedite with WIP bypass, fixed-date, standard, intangible), six cadences, seven rules, a board view, cadences-due report, and flow metrics from events (lead and cycle time, throughput, WIP, flow efficiency, aging WIP, cumulative flow, SLE compliance, blocker time).
- Core: planner hooks `dispatchStage` (per-item function), `priorityOf`, `tieBreaker`, `wipCounts`, `wipLimitOf`; `Methodology.report`; `canDo` / `requireCap` exported.
- Core: `blocker.raised` / `blocker.cleared` events carry the item transition they made (`transition`, or `null`).
- Core: `plan()` / `next()` report `skipped` (ready cards not pulled, with reason and detail) and the same list is in the `planner.resolved` payload; the CLI `next` output includes it. New plan reason `policy-blocked`.
- Kanban: class-band ordering (question, expedite, fixed-date, standard, intangible) with aging promotion governed by `fairness.maxDeferralRounds` (default 5); the commitment column's policies gate the pull out of it.
- CLI: `exwf init kanban`; `exwf status` prints the methodology report.
- Size: `core+kanban` measured and budgeted next to `core+scrum` (both set at measured size; see size-budget.json).

## 0.1.0-stage (2026-10-19)

Pre-release for integration testing, published under the `stage` dist-tag.

- Core: data-driven methodology engine (state, roles, items, gates, budgets, handoffs, escalation) on top of ex-flow.
- Scrum: sprint planning, daily, review, retro, carryover, DoD and agreements, velocity and cost-per-point metrics.
- Adapters subpath (`ex-workflow/adapters`): file-based state, briefs and handoffs with atomic writes and locking.
- `exwf` CLI (`ex-workflow/cli`): drive a workflow from the shell.
- 112 tests covering core, Scrum, adapters and CLI.
- Known backlog: see the "Known backlog" section of the README.
