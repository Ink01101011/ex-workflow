# Verification-first execution — #32

Issue: [#32](https://github.com/Ink01101011/ex-workflow/issues/32), P1 — High interest.
Status: decision accepted by the owner on 2026-12-29, no engine change. Research only; nothing under `src/` changes, no real model was run, and the numbers of the example are of planted faults.
Reference of the issue: [IEEE document 11679552](https://xplorestaging.ieee.org/document/11679552), **not opened**. The staging address answered 502, the public address `ieeexplore.ieee.org/document/11679552` gave an empty page (tried again on 2026-12-29), and a search did not find it. Nothing below rests on it, and nothing here says what it proposes.
Written against `d9e17c5` (1.5.2 and the ADLC work of `feat/adlc`), corrected on `2463160` and `c4de96b` after two independent reviews. Profiles are experimental and in no release.
Example: [`scripts/example-verification-first.ts`](../../scripts/example-verification-first.ts), run with `node --import tsx scripts/example-verification-first.ts`.

## Decision

**A composable policy, not a methodology (accepted by the owner on 2026-12-29).** One profile with a `check`, the harness of that check pinned in the binding, and a harness that reports success only when the verifier was red on the base and is green on the subject. No engine change is proposed.

- The order of the stages does not change, only what has to be there before the start and at the gate. Profiles already ask for that in all six methodologies ([`profiles.test.ts:152`](../../src/interface/profiles.test.ts)).
- A new methodology would add a name, roles, ceremonies and a schema, and would leave Scrum and Kanban users without the practice.
- "Red before the work starts" can be asked for today in Kanban only, and by kind only. That is a gap, not yet a reason for a new row: see [Gaps](#gaps).

## What it is

1. **Cut the work by outcome.** One item has one outcome that a program can judge without reading the worker's notes and without the result of another item. If no such program can be named, the item is cut again, or it is an investigation. A worked cut is [below](#the-cut-one-migration-at-high-risk).
2. **Define the verifier before the work**, from the acceptance criteria.
3. **Show that it can fail.** It runs on the base and must be red there. A verifier that the base passes says nothing about the change.
4. **Work.** The worker does not choose or change the verifier.
5. **Verify before promotion.** The same verifier runs on the exact artifact, sent by the host after the commit is recorded, to a worker that is not the author, and not again on a commit it has failed. Only an accepted, fresh report opens the gate.

It differs from a Definition of Done in steps 2 and 3: a DoD is read at the end, and nobody asks whether it could have failed.

## Fit with the code

| Need | What is there | Shown by | Gap |
| --- | --- | --- | --- |
| The check is named before the start | An item without a plan gets no brief ([D1-spec](../adlc/specs/D1-spec.md) D10; `customPolicy` in [`profiles.ts:122`](../../src/interface/profiles.ts)) | N30, [`profiles.test.ts:152`](../../src/interface/profiles.test.ts); example, part 1 | None |
| A check without a program is refused early | `recordPlan` refuses a `check` with no harness in the binding | N34, [`profile-binding.test.ts:167`](../../src/interface/profile-binding.test.ts); example, part 1 | None |
| The plan does not change under the work | Not while the item is at work (D7, [`profile-plan.ts:125`](../../src/interface/profile-plan.ts)); a weaker plan needs an operator with a reason (D15, line 151) | N16, [`profile-plan.test.ts:221`](../../src/interface/profile-plan.test.ts) | The plan holds the **kind** of the check, not its program: G1 |
| Only the named verifier counts | Another harness digest is refused at the gate ([`trusted-evidence.ts:286`](../../src/interface/trusted-evidence.ts)) | N39, [`trusted-evidence.test.ts:337`](../../src/interface/trusted-evidence.test.ts); example, part 2 | Only as long as the binding stays: G1. Pinned for a kind, not for an item: G7 |
| The verifier was red on the base | D1-spec section 2 asks it of the `regression-test` harness; section 15 says the engine does not see it | Example: the harness answers `inconclusive`, and the gate refuses | The engine stores one result, not two: G2 |
| Red before the work starts | Kanban: the policies of the commitment column also guard the start ([`stages.ts:13`](../../src/methodologies/kanban/stages.ts)) | Example, part 1 | The other five have fixed entry policies: G3 |
| Verified before promotion | The run dispatched last decides, and a stale one never counts ([`trusted-evidence.ts:222`](../../src/interface/trusted-evidence.ts)) | N51 and "stale evidence is refused", [`trusted-evidence.test.ts:411` and `:419`](../../src/interface/trusted-evidence.test.ts); example, part 2 | A green run after a red one on the same commit passes: G5. Nobody asks who brought the check: G6, or whether it was sent after the commit was recorded: G8 |
| Cut by outcome | `acceptance` asks that criteria exist ([`policies.ts:50`](../../src/core/policies.ts)); dependencies order the items ([`planner.test.ts:100`](../../src/core/planner.test.ts)) | Example, part 5 | Nothing judges whether they can be verified. This stays with the planner |

The likely answer noted before this work was "profile rows, and at most a red-first row". The first half holds. For the second half the evidence is mixed: the gate already refuses a verifier that was never red, if the harness is honest, so a new row would save wasted work and not stop a wrong result.

What the engine does not do is as important: it does not stop a second run after a failure, it does not ask who ran the check, and it does not compare when the check was sent with when the commit was recorded. These are rules for the host, see G5, G6 and G8.

## States

No new stage and no new status. In Kanban:

| From | To | Condition | Who |
| --- | --- | --- | --- |
| `options` | `ready` | Acceptance criteria are written | Service request manager |
| `ready` | `dev` | A plan that holds, dependencies done, fresh `verifier-red` | Engine, in `next()` |
| `dev` | `review` | The work is handed in | Worker |
| `review` | `done` | Accepted, fresh `outcome-check` = succeeded on a pinned harness; from medium risk an independent `code-review`; at high risk also the `security-review` and the person of the floor | Engine; a person at high risk |
| `review` | `dev` | Verdict `rework`. The red run is evidence too, so it is old now and the verifier is run on the base again | Reviewer, then host |

## Roles

| Role | Does | Must not |
| --- | --- | --- |
| Planner | Cuts the work, writes the acceptance criteria | - |
| Verifier author | Writes the verifier from the criteria | Work on the item. **Nothing in the engine checks this** |
| Host | Computes digests, has the verifier run on base and subject, stores the reports | Take a digest or result from the worker; send the author to run the check; run the check again on a commit it has failed; send it before the commit is recorded. **Nothing in the engine checks the last three** (G6, G5, G8) |
| Worker | Does the work | Change the verifier |
| Reviewer | Reads the verifier: does it ask enough? | Be an author (the engine checks this for a `review` row) |
| Operator | Lets go of a row, with a reason | Be a worker of the item |

## Artifacts

| Artifact | Where it is kept |
| --- | --- |
| Verifier: cases and runner | The repository or the host. Its digest is in `binding.harness`. The digest must cover all that decides: cases, runner and base commit. That of the example covers the cases, the answers of the base and the text of the two functions that judge; a harness without the red run has another digest |
| Plan | `state.ext["adlc-profiles"]` and the event `profile.resolved` |
| Red run | Evidence `verifier-red`; the `ref` names the digest of the verifier and the red cases. The engine does not compare it (G4) |
| Verification | An accepted report in the evidence book, with commit, artifact and harness digest |
| Pass | The event `gate.trusted`, with the harness digests it was judged by ([`trusted-evidence.ts:336`](../../src/interface/trusted-evidence.ts), [`trusted-evidence-options.ts:192`](../../src/interface/trusted-evidence-options.ts)) |

## Stop conditions

| When | Then | Enforced by |
| --- | --- | --- |
| No verifier can be named | Do not start; cut the item again or open an investigation | Engine: no plan |
| The verifier is green on the base | Do not start: it is vacuous, or the work is done already. A person decides which | Kanban policy; elsewhere the host |
| The verifier turns out wrong during the work | Stop the item, correct the verifier, show it red, record who changed it and why, verify again | Host. The worker does not do this alone |
| The verifier says `failed` | No other run on this commit. Rework, and a new commit | Engine: the gate refuses. **Host**: no second run, whoever brought the first (G5) |
| The verifier says `inconclusive`, or the candidate crashes it | Ask a person, or wait for a new commit | Engine: the gate refuses. **Host**: no second run unasked (G5) |
| A run was sent and nobody knows how it ended, or the host itself broke | A person decides; it is not run again by itself | **Host** (G5). The engine takes a run without a report for no run |
| The same verifier fails after an agreed number of reworks (proposal: 3) | Escalate; the cut or the verifier is wrong | Host |
| The budget is used up | As today | Engine |

## The example

A migration splits a name into two fields. The workers are fixed functions, the check is brought by a verifier that is not the author, and every outcome is asserted. Parts 1 and 2 take it as one item at low risk:

| Step | Outcome |
| --- | --- |
| The binding has no harness for the check | No plan, no brief |
| The base passes the verifier | No brief |
| Red on the base in 3 of 4 cases | The work starts |
| Gate without evidence | Refused: `"outcome-check" is missing` |
| A candidate that drops people with one name | Refused: `says failed` |
| The same candidate, with a green report of a weaker verifier brought after the work | Refused: `harness that is not pinned` |
| Rework | No brief until the verifier is red on the base again |
| The right candidate | Done |

Part 3 asserts the limits in [Gaps](#gaps). In part 4 each of three verifiers judges three wrong candidates and a right one:

| Verifier | Wrong ones accepted, green only | Wrong ones accepted, red and green | The right one accepted, red and green |
| --- | --- | --- | --- |
| Full | 0 of 3 | 0 of 3 | 1 of 1 |
| Weak: one ordinary case | 3 of 3 | **3 of 3** | 1 of 1 |
| Vacuous: green on everything | 3 of 3 | 0 of 3 | 0 of 1 |

So red first finds a verifier that asks nothing. It does **not** find one that asks too little. That needs a reader, more cases ([#31](https://github.com/Ink01101011/ex-workflow/issues/31)) or a search for counterexamples ([#33](https://github.com/Ink01101011/ex-workflow/issues/33)). The faults were planted to show this; the table is no rate of anything.

### The cut: one migration at high risk

Part 5 cuts the same migration into four items. Each has one outcome, and a verifier with fixed rows, so that none needs the result of another item:

| Item | Outcome | Its verifier gives | After |
| --- | --- | --- | --- |
| `FILL` | Each row has both new fields and keeps the old one | Old rows, expects both forms | - |
| `READ` | The reader prints the full name from the new fields alone | Rows **without** the old field, expects the names | `FILL` |
| `ROLLBACK` | The old row can be made from the new fields | New rows, expects the old ones | `FILL` |
| `DROP` | The old field is gone and nothing else is | Rows in both forms, expects the new one | `READ` and `ROLLBACK` |

What the run asserts:

- Each verifier is red on the base of its item, and finds the fault planted in that item. `READ` shows why red first helps to cut: with the old field still in its rows, the present reader would be green.
- The order is `FILL`, then `READ` and `ROLLBACK`, then `DROP`. The one step that cannot be undone waits for the proof that there is a way back.
- At risk `high` a green check is not enough. The gate asks for `code-review` (a row of the profile) and `security-review` (the floor), refuses both when the author brings them, and then waits for a person. So for each of the four items.

What it costs and what it leaves open:

- Four items at high risk are four checks, eight reviews and four decisions of a person. A finer cut has to be worth that. Whether it is was not measured.
- Four green outcomes are not the outcome of the whole. The name `"Plato "`, with a space at the end, is in the rows of no verifier and does not come back as it was; the example asserts it. A real cut needs one more item, a rehearsal of the whole way there and back on a copy, before `DROP`. No engine rule asks for it.
- For a refactoring the outcome of an item is "the same answers as before" plus the one thing that is to change, because a check of sameness alone is green on the base. For a deployment it is a probe of the running version, and the way back is an item of its own. Neither was run here.

## Gaps

| # | Gap | Evidence | What to do today | If it is to be closed in the engine |
| --- | --- | --- | --- | --- |
| G1 | A plan does not name the program of its check. A binding with a weaker verifier, put in after the start, lets a wrong candidate pass | Example, part 3 (engine only; the integrated runtime was not tried). A written choice: [D1-spec](../adlc/specs/D1-spec.md) section 5, "the binding does, and no worker reaches the binding" | Keep the binding out of the worker's reach and store the one of the start. `profilePasses` with that binding lists the pass; the example asserts it | Store the harness digests in the plan record and compare them at the gate |
| G2 | The engine cannot tell "red, then green" from "green": both are one `succeeded` | D1-spec section 15 | Trust in the harness. Test it with a vacuous verifier, as the example does | A second result in the evidence, for the base |
| G3 | Red before the start can be asked by configuration in Kanban only | Fixed entry policies: [scrum](../../src/methodologies/scrum/stages.ts), [waterfall](../../src/methodologies/waterfall/stages.ts), [drive](../../src/methodologies/drive/stages.ts), [investigation](../../src/methodologies/investigation/stages.ts), [experimentation](../../src/methodologies/experimentation/stages.ts) | The host checks before it calls `next()`; or the verifier is an item of its own and the work depends on it ([`planner.test.ts:100`](../../src/core/planner.test.ts)). The second way was not run here | A row that is asked at the start |
| G4 | `verifier-red` is a word: the entry policy reads the kind ([`policies.ts:42`](../../src/core/policies.ts)), so a claim starts the work, and so does a red run of another verifier than the pinned one | Example, part 3, both; the claimed one is stopped by the harness at the gate | Let only the host write that kind, and only for the pinned digest | As G3, on accepted evidence |
| G5 | The run dispatched last decides (C5-spec D35). After `failed`, `inconclusive` or a crash, a green run of the same verifier on the same commit passes, so a flaky check can be repeated until it is green | Example, part 3, also for a run that was sent and never reported. A written choice: N51 says "a later pass repairs it" | The host does not run a check again on a commit after `failed`. After `inconclusive`, a crash or a run without a report it asks a person or waits for a new commit. It counts every run of the check on the commit, whoever was sent, and writes down the dispatch before it runs anything. The host of the example reads this from the log and refuses; a candidate that throws is stored as `crashed`, a fault of the host is not | A failure of a check that only another commit answers |
| G6 | A `check` does not ask who brought it. That of the author passes; only a `review` must be independent ([`trusted-evidence.ts:280`](../../src/interface/trusted-evidence.ts)) | Example, part 3 | The host sends the check to a worker that is not the author, and refuses otherwise. A harness that the host itself runs weakens the need, not the rule | An option of the `check` row that asks for independence |
| G7 | A harness is pinned for a kind of evidence, not for an item. With a verifier for each item in one binding, that of `READ` opens the gate of `FILL` | Example, part 5 | One harness that holds the cases of all items and picks them by the item, as the cut does; or a kind for each item, which needs a profile for each | Harness digests for an item, in the plan record, with G1 |
| G8 | Nobody compares the position of the dispatch with that of the commit. The host records another commit without a rework, and the report of a run that was sent before names the new commit: the gate passes. The log holds both positions, so it can be audited | Example, part 3; the same in [generative tests](generative-tests.md) | The host records the commit first, sends the check after it, and ties the report to the commit of its dispatch. Then the engine refuses the late report, because it names another commit; the example asserts that too | Refuse evidence whose dispatch is older than the subject |

Five of them let a wrong result through when the host does not keep its rule: G1, G5, G6, G7 and G8. G5 needs the least: no bad will, only a flaky check and a retry. G2 rests on the harness; G3 and G4 cost work that the gate refuses later. G1 and G5 are written choices of the specs, so a change is a decision there first. None is approved here.

## How to measure it

Not run. It needs real agents, and no budget is agreed.

| Measure | How | Gain | Stop or reject |
| --- | --- | --- | --- |
| Wrong work accepted | Held-out cases, unknown to verifier author and worker, judge what passed the gate | At least 30% fewer than the control | Not fewer |
| Vacuous verifiers | Share of first verifiers that are green on the base | Reported, no threshold | - |
| Right work refused | The held-out cases pass and the gate refused | At most 5% | More than 10% |
| Cost | Tokens and wall clock for each accepted item, verifier included | At most 1.5 times the control | More than 2 times |
| Verifier changes after the start | Count, with reasons | Reported, no threshold | - |

Arms: the same tasks, model and budget, with the check written after the work (control) and before it, shown red (treatment). Proposal: 12 tasks from refactoring, data migration and deployment, 3 repeats, 72 runs, the order of the arms alternating by task. At an **assumed** 60,000 tokens a run that is about 4.3 million tokens; the assumption has no measurement behind it, so two runs come first to correct it. The thresholds are proposals to be fixed before the first run. `compareRuns` ([`compare-runs.ts`](../../src/common/compare-runs.ts)) can hold the comparison.

## Acceptance criteria of the issue

| Criterion | State |
| --- | --- |
| Validate against implementation, tests and docs before design approval | **Met**: [Fit with the code](#fit-with-the-code), and eight gaps. The reference of the issue could not be read, so nothing is validated against it |
| Define state transitions, roles, artifacts and stop conditions | **Met**: the four sections of those names. The host's part of the stop conditions is not enforced by the engine |
| One end-to-end example and measurable evaluation criteria | **Met**: the example runs and asserts its outcomes, one item at low risk and a cut of four at high risk; the criteria are in [How to measure it](#how-to-measure-it). The effect on real work is not measured |
| Decide: standalone methodology or composable policy | **Recommended**: composable policy. **Accepted** by the owner on 2026-12-29 |
