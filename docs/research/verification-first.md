# Verification-first execution — #32

Issue: [#32](https://github.com/Ink01101011/ex-workflow/issues/32), P1 — High interest.
Status: proposed. Research only; nothing under `src/` changes, no real model was run, and the numbers of the example are of planted faults.
Reference of the issue: [IEEE document 11679552](https://xplorestaging.ieee.org/document/11679552), **not opened**. The staging address answered 502, the public address `ieeexplore.ieee.org/document/11679552` gave an empty page (tried again on 2026-12-29), and a search did not find it. Nothing below rests on it, and nothing here says what it proposes.
Written against `d9e17c5` (1.5.2 and the ADLC work of `feat/adlc`). Profiles are experimental and in no release.
Example: [`scripts/example-verification-first.ts`](../../scripts/example-verification-first.ts), run with `node --import tsx scripts/example-verification-first.ts`.

## Decision

**A composable policy, not a methodology.** One profile with a `check`, the harness of that check pinned in the binding, and a harness that reports success only when the verifier was red on the base and is green on the subject. No engine change is proposed.

- The order of the stages does not change, only what has to be there before the start and at the gate. Profiles already ask for that in all six methodologies ([`profiles.test.ts:152`](../../src/interface/profiles.test.ts)).
- A new methodology would add a name, roles, ceremonies and a schema, and would leave Scrum and Kanban users without the practice.
- "Red before the work starts" can be asked for today in Kanban only, and by kind only. That is a gap, not yet a reason for a new row: see [Gaps](#gaps).

## What it is

1. **Cut the work by outcome.** One item has one outcome that a program can judge without reading the worker's notes. If no such program can be named, the item is cut again, or it is an investigation.
2. **Define the verifier before the work**, from the acceptance criteria.
3. **Show that it can fail.** It runs on the base and must be red there. A verifier that the base passes says nothing about the change.
4. **Work.** The worker does not choose or change the verifier.
5. **Verify before promotion.** The same verifier runs on the exact artifact. Only an accepted, fresh report opens the gate.

It differs from a Definition of Done in steps 2 and 3: a DoD is read at the end, and nobody asks whether it could have failed.

## Fit with the code

| Need | What is there | Shown by | Gap |
| --- | --- | --- | --- |
| The check is named before the start | An item without a plan gets no brief ([D1-spec](../adlc/specs/D1-spec.md) D10; `customPolicy` in [`profiles.ts:122`](../../src/interface/profiles.ts)) | N30, [`profiles.test.ts:152`](../../src/interface/profiles.test.ts); example, part 1 | None |
| A check without a program is refused early | `recordPlan` refuses a `check` with no harness in the binding | N34, [`profile-binding.test.ts:167`](../../src/interface/profile-binding.test.ts); example, part 1 | None |
| The plan does not change under the work | Not while the item is at work (D7, [`profile-plan.ts:125`](../../src/interface/profile-plan.ts)); a weaker plan needs an operator with a reason (D15, line 151) | N16, [`profile-plan.test.ts:221`](../../src/interface/profile-plan.test.ts) | The plan holds the **kind** of the check, not its program: G1 |
| Only the named verifier counts | Another harness digest is refused at the gate ([`trusted-evidence.ts:286`](../../src/interface/trusted-evidence.ts)) | N39, [`trusted-evidence.test.ts:337`](../../src/interface/trusted-evidence.test.ts); example, part 2 | None, as long as the binding stays: G1 |
| The verifier was red on the base | D1-spec section 2 asks it of the `regression-test` harness; section 15 says the engine does not see it | Example: the harness answers `inconclusive`, and the gate refuses | The engine stores one result, not two: G2 |
| Red before the work starts | Kanban: the policies of the commitment column also guard the start ([`stages.ts:13`](../../src/methodologies/kanban/stages.ts)) | Example, part 1 | The other five have fixed entry policies: G3 |
| Verified before promotion | The run dispatched last decides, and a stale one never counts ([`trusted-evidence.ts:222`](../../src/interface/trusted-evidence.ts)) | [`profiles.e2e.test.ts:137`](../../test/profiles.e2e.test.ts); example, part 2 | None |
| Cut by outcome | `acceptance` asks that criteria exist ([`policies.ts:50`](../../src/core/policies.ts)) | - | Nothing judges whether they can be verified. This stays with the planner |

The likely answer noted before this work was "profile rows, and at most a red-first row". The first half holds. For the second half the evidence is mixed: the gate already refuses a verifier that was never red, if the harness is honest, so a new row would save wasted work and not stop a wrong result.

## States

No new stage and no new status. In Kanban:

| From | To | Condition | Who |
| --- | --- | --- | --- |
| `options` | `ready` | Acceptance criteria are written | Service request manager |
| `ready` | `dev` | A plan that holds, dependencies done, fresh `verifier-red` | Engine, in `next()` |
| `dev` | `review` | The work is handed in | Worker |
| `review` | `done` | Accepted, fresh `outcome-check` = succeeded on a pinned harness, and the floor for the risk level | Engine; a person at high risk |
| `review` | `dev` | Verdict `rework`. The red run is evidence too, so it is old now and the verifier is run on the base again | Reviewer, then host |

## Roles

| Role | Does | Must not |
| --- | --- | --- |
| Planner | Cuts the work, writes the acceptance criteria | - |
| Verifier author | Writes the verifier from the criteria | Work on the item. **Nothing in the engine checks this** |
| Host | Computes digests, runs the verifier on base and subject, stores the reports | Take a digest or result from the worker |
| Worker | Does the work | Change the verifier |
| Reviewer | Reads the verifier: does it ask enough? | Be an author (the engine checks this for a `review` row) |
| Operator | Lets go of a row, with a reason | Be a worker of the item |

## Artifacts

| Artifact | Where it is kept |
| --- | --- |
| Verifier: cases and runner | The repository or the host. Its digest is in `binding.harness`. The digest must cover the runner and the base commit too; that of the example covers the cases only |
| Plan | `state.ext["adlc-profiles"]` and the event `profile.resolved` |
| Red run | Evidence `verifier-red`; the `ref` names the base and the red cases |
| Verification | An accepted report in the evidence book, with commit, artifact and harness digest |
| Pass | The event `gate.trusted`, with the harness digests it was judged by ([`trusted-evidence.ts:336`](../../src/interface/trusted-evidence.ts), [`trusted-evidence-options.ts:192`](../../src/interface/trusted-evidence-options.ts)) |

## Stop conditions

| When | Then | Enforced by |
| --- | --- | --- |
| No verifier can be named | Do not start; cut the item again or open an investigation | Engine: no plan |
| The verifier is green on the base | Do not start: it is vacuous, or the work is done already. A person decides which | Kanban policy; elsewhere the host |
| The verifier turns out wrong during the work | Stop the item, correct the verifier, show it red, record who changed it and why, verify again | Host. The worker does not do this alone |
| The same verifier fails after an agreed number of reworks (proposal: 3) | Escalate; the cut or the verifier is wrong | Host |
| The budget is used up | As today | Engine |

## The example

A migration splits a name into two fields. The verifier is data, the workers are fixed functions, and every outcome is asserted.

| Step | Outcome |
| --- | --- |
| The binding has no harness for the check | No plan, no brief |
| The base passes the verifier | No brief |
| Red on the base in 3 of 4 cases | The work starts |
| Gate without evidence | Refused: `"outcome-check" is missing` |
| A candidate that drops people with one name | Refused: `says failed` |
| The same candidate, judged by a weaker verifier brought after the work | Refused: `harness that is not pinned` |
| Rework | No brief until the verifier is red on the base again |
| The right candidate | Done |

Then each of three verifiers judges three wrong candidates and a right one:

| Verifier | Wrong ones accepted, green only | Wrong ones accepted, red and green | The right one accepted, red and green |
| --- | --- | --- | --- |
| Full | 0 of 3 | 0 of 3 | 1 of 1 |
| Weak: one ordinary case | 3 of 3 | **3 of 3** | 1 of 1 |
| Vacuous: green on everything | 3 of 3 | 0 of 3 | 0 of 1 |

So red first finds a verifier that asks nothing. It does **not** find one that asks too little. That needs a reader, more cases ([#31](https://github.com/Ink01101011/ex-workflow/issues/31)) or a search for counterexamples ([#33](https://github.com/Ink01101011/ex-workflow/issues/33)). The faults were planted to show this; the table is no rate of anything.

## Gaps

| # | Gap | Evidence | What to do today | If it is to be closed in the engine |
| --- | --- | --- | --- | --- |
| G1 | A plan does not name the program of its check. A binding with a weaker verifier, put in after the start, lets a wrong candidate pass | Example, part 3 (engine only; the integrated runtime was not tried) | Keep the binding out of the worker's reach and store the one of the start. `profilePasses` with that binding lists the pass; the example asserts it | Store the harness digests in the plan record and compare them at the gate |
| G2 | The engine cannot tell "red, then green" from "green": both are one `succeeded` | D1-spec section 15 | Trust in the harness. Test it with a vacuous verifier, as the example does | A second result in the evidence, for the base |
| G3 | Red before the start can be asked by configuration in Kanban only | Fixed entry policies: [scrum](../../src/methodologies/scrum/stages.ts), [waterfall](../../src/methodologies/waterfall/stages.ts), [drive](../../src/methodologies/drive/stages.ts), [investigation](../../src/methodologies/investigation/stages.ts), [experimentation](../../src/methodologies/experimentation/stages.ts) | The host checks before it calls `next()`; or the verifier is an item of its own and the work depends on it ([`planner.test.ts:100`](../../src/core/planner.test.ts)). The second way was not run here | A row that is asked at the start |
| G4 | `verifier-red` is a word: the entry policy reads the kind ([`policies.ts:42`](../../src/core/policies.ts)), so a claim starts the work | Example, part 3: the harness still stops it at the gate | Let only the host write that kind | As G3, on accepted evidence |

G1 matters most, because it alone lets a wrong result through; the others cost work or rest on the harness. It deserves an issue of its own. None is approved here.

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
| Validate against implementation, tests and docs before design approval | **Met**: [Fit with the code](#fit-with-the-code), and four gaps. The reference of the issue could not be read, so nothing is validated against it |
| Define state transitions, roles, artifacts and stop conditions | **Met**: the four sections of those names |
| One end-to-end example and measurable evaluation criteria | **Met**: the example runs and asserts its outcomes; the criteria are in [How to measure it](#how-to-measure-it). The effect on real work is not measured |
| Decide: standalone methodology or composable policy | **Met as a recommendation**: composable policy. The owner's approval is open |
