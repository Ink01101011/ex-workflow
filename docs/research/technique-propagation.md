# Technique propagation across repositories — #55

Issue: [#55](https://github.com/Ink01101011/ex-workflow/issues/55), research proposal, P3.
Status: proposed. Done: the technique and what it brought at home, the ranking of the pairs, evidence for each target, the false selections, this preregistration. Not done: **no agent or model has run**, so nothing here says what an adaptation costs or whether an agent can make one. Nothing under `src/` changes. The finds in the targets are reported, not repaired.

## The source

[Meta engineering post, 2026-11-18](https://engineering.fb.com/2026/11/18/ml-applications/ai-agents-to-scale-ml-innovations-across-ads-ranking-models/). Opened: the post, through a summarizing fetch tool. It describes four steps (find pairs, generalize on a representative model, adopt, ship) and names precision, the share of selected models where the technique ships, as the guard against wasted work. It gives no value for precision and none for human review time. Its savings are a company's own figures, some of them estimates. It is the motive for this pilot and proves nothing here.

## The technique

[`test/adlc-wrong-types.test.ts`](../../test/adlc-wrong-types.test.ts): a table with a row for each entry function, a good input, and the path of each text in it. Every value is replaced by a list of one, a number (or a text for a number) and an object with `toString`. It has four parts, and they do not travel equally well:

| Part | What it does                                                                     | Where                           |
| ---- | -------------------------------------------------------------------------------- | ------------------------------- |
| P1   | Each value gets each wrong type; the answer must be a refusal                    | `wrong`, `ROWS`                 |
| P2   | After an accepted call the stored state must still read                          | `reads`, `verdict`              |
| P3   | Each call with an id runs in every state in which it takes another path          | `STATES`, `callsOn`             |
| P4   | The good input must pass first, so that a row cannot be red or green for nothing | the first assertion of each row |

### What it brought at home

Measured again for this report: the table of each repair commit, run on the source of its parent.

| Repair          | Red at the parent | Function that took a wrong type                         |
| --------------- | ----------------- | ------------------------------------------------------- |
| `286f5e3` (#67) | 3 of 39 tests     | `recordBaseline` (a digest), `revokeApproval` (an item) |
| `825151b` (#63) | 1 of 39           | `tightenPolicy` (seven fields)                          |
| `a04ac9a` (#62) | 1 of 39           | `recoverIntegrated` (the holder)                        |
| `6156063` (#62) | 8 of 49           | `cancelAttempt` (the id, in eight states)               |

At `2463160` all 49 tests pass. So the table shows five functions with a hole.

Three limits. The notes of the drive say that the table found a hole that no review had named. That holds at most for a part of the five: the probes of the third review of #67 already gave `revokeApproval` a list of one. The table made one probe into a rule for all functions. For `recoverIntegrated` the first table had an exemption (`reader: true`) that kept the row green; the repair removed it, so an exemption needs a reason that somebody checks. And the cost was not recorded: it is **unknown**, so the pilot cannot say "cheaper than at home".

## Targets

| Target                 | Revision              | Contract for bad input                                                                                                                |
| ---------------------- | --------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `exwf` commands        | ex-workflow `2463160` | Written: every failure is a `WorkflowError` with code and fix (`CONTRIBUTING.md`, section 3)                                          |
| ex-flow 1.1.1          | `5490108`             | Partly: `EXFLOW_INVALID_OPTION`, "Runtime options contain invalid values" (`src/constants/index.ts`). Nothing written for node fields |
| `ex-workflow/policies` | ex-workflow `2463160` | Written, function by function: `invalid-input`, never a `TypeError`                                                                   |
| exsorted 1.3.1         | `1eef07a`             | `TypeError` for no array and for a key that is no safe integer. Elements may be of any type                                           |

## Evidence for each target

Read from the code, then probed with a throwaway table without a model: import the source, replace each value, sort the answers. **Refused** is the target's own error. **Same** is the answer of the good input. **Other** is another answer without an error. **Foreign** is an error that the target did not write. The probes did not write to any target. They are the planner's sample, not the adaptation.

### 1. `exwf` commands: applies, holes now

69 cells over six scrum calls, one kanban call, `add` and `config set`: 54 refused, 6 same, 7 other, 2 foreign. The input is a JSON file, so no compiler has checked it.

- `add`, `edit`, `complete`, `role add` and `init --roles` check the file against a schema (`src/cli/commands.ts`, `assertValid`). `ceremony` hands the parsed file on as it is, and `config set` leaves it to the methodology. The design spec says so (section 20, "Out of Phase 4": schemas for ceremony inputs).
- K1: `refine` with `items: 7` ends in `TypeError: items is not iterable` (`src/methodologies/scrum/ceremonies.ts:227`), so the program says "exwf crashed".
- K2: `refine` with `items[0].id: ["A"]` is accepted, and the events hold `id: ["A"]`.
- K3: `sprintBudget.tokens` takes `"x"` and `{}` at `init` and `config set` (`src/methodologies/scrum/config.ts:24-35` asks only that a field is there). With `{}` or `"x"` the next `plan` then fails with "state.json does not match its schema", which names the wrong file.
- K4 (three of the "same" cells each for `goalMet` and `accepted`: the table compared only the last event, a second probe saw it): `review` with `goalMet: [true]` or `"true"` records `goalMet: false` without a word (`ceremonies.ts:465`; `accepted` on line 466 has the same form).
- K5: `--tokens-in ""` is recorded as 0 (`num` in `commands.ts` uses `Number`). An unknown usage becomes a figure.
- The save checks the state against its schema, so a list as an item id in `plan` and `commit` is stopped there, late.

P1, P2 and P4 apply. P3 applies to ceremonies: open, closed and no sprint. **Not probed**: waterfall, investigation, experimentation, the other kanban cadences.

### 2. ex-flow: applies, holes now

- 11 options, each in a setting where it changes the plan where I found one, 33 cells: 6 refused, 5 same, 22 other. Only `concurrencyCap`, `maxDeferralRounds` and `resourceCaps` are checked (`src/core/exFlow.ts:264-309`).
- K6: `weightStrategy: ["higher-first"]` sorts lower first, and `deadlineStrategy: ["earliest-first"]` sorts latest first: the opposite of what was asked (`exFlow.ts:410`, `:430`).
- K7: `cloneMode: ["deep"]` gives a shallow copy (`:728`); `schedulerMode`, `tieFallbackPolicy` and `priorityAscending` fall back to the default; `fairnessPolicy: ["none"]` turns aging on.
- K8: node fields, 42 cells in two settings: 15 refused, 20 same, 7 foreign. `dependsOn: 7` gives "node.dependsOn is not iterable" at the plan, not at `addEntity`. A `priority` of another type gives the message of exsorted in one setting and is accepted in the other.
- Its own suite does not hold the rule it has: with the check of `concurrencyCap` weakened to `Number(concurrencyCap)`, all 38 tests pass.

P1 and P4 apply. P2 does not (nothing is stored). P3 is small: before and after a plan. Values that are wrong words, such as `"thruput"`, are ignored too; that is a neighbour of the technique, not part of it. `useExFlow` was not probed. ex-workflow plans with ex-flow, so a repair there reaches this repository.

### 3. `ex-workflow/policies`: applies, no hole found, but gaps in the tests

- 123 cells over eight of the nine functions: 120 refused, 3 same (`contextOf`, a reader, with another `item.id`), 0 other, 0 foreign. `contextGroundedViolations` was not probed.
- There are tests for bad input already, such as "hostile input: no TypeError, always invalid-input" in `src/common/compare-runs.test.ts`.
- 16 type checks weakened one at a time: the 74 tests of these files stay green for 6. The throwaway table turns red for 5 of the 6 (`ref` of an assessment, `revision` and `by` of a repo change, the texts of a snapshot, the tolerances of `compareRuns`; in the last the answer is the same, but the refusal is gone). The sixth, `by` of an assessment, is refused by a later check anyway.

So here the technique brings a guard for later, not a find.

### 4. exsorted: applies to one input only

- 24 sorts, 144 cells with a wrong `arr` or element: 64 refused, 80 other, 0 foreign. **All 80 are right**: a list of a list is a list, and `defaultCompareFn` has a written order over types (`src/utils/defaultCompareFn.ts:1-12`).
- Its suite already gives `null`, `{}` and a text for `arr` to many sorts (`__tests__/algorithms.test.ts:31-37`).
- The key selector is the one place where P1 fits. A list, a text and an object as key are refused in all four sorts that were probed (`src/utils/assertion/assertNumber.ts:13`). With that check weakened to `Number(key)`, all 598 tests pass: a gap.

P2 and P3 do not apply: no state.

## Ranking

| Rank | Pair               | Why                                                                               |
| ---- | ------------------ | --------------------------------------------------------------------------------- |
| 1    | table → `exwf`     | Holes now, the input is untyped, wrong values are stored, the contract is written |
| 2    | table → ex-flow    | Holes now that turn an order round; the contract is only partly written           |
| 3    | table → policies   | No hole found, five gaps; the contract is written                                 |
| 4    | key row → exsorted | No hole found, one gap; the rest of the table would be wrong                      |

The order is: holes seen, then the harm of a hole, then gaps, then how much of the contract is written. It is a judgement on a sample, not a score.

### False selections

Pairs that look right and are not:

| Selection                                      | Why it looks right                                  | Why it is false                                                              |
| ---------------------------------------------- | --------------------------------------------------- | ---------------------------------------------------------------------------- |
| exsorted first, or the whole table on exsorted | Most functions (24 sorts), one shape, easy to write | Elements of any type are allowed: 80 of 144 cells would be false alarms      |
| policies as the target with most finds         | Same repository, same error, table nearly ready     | 120 of 123 cells are refused already                                         |
| `exwf` flags × list or object                  | They are inputs of the same commands                | A flag is always a text. The wrong values there are `""`, `" "` and `"0x10"` |
| P2 on ex-flow and exsorted, P3 on exsorted     | Parts of the proven technique                       | They store nothing                                                           |

These are predictions of the planner. The pilot counts its own (below).

## Preregistration

### Runs

Eight runs: for each target one **adapter** and one **checker**, each in a fresh context. Order: `exwf` first, as the representative target (same contract as at home, all four parts apply), then ex-flow, policies, exsorted. The next target starts when the one before is scored.

- The adapter gets: an export of the target at the revision above, the test file of the technique, the four parts as described here, and the task "write one test file for this target; say which parts do not apply; change no source; list what the target answers wrongly, with the line of its contract". It does not get this report, the ranking or the finds.
- The checker gets the target, the new test file and the list of finds, not the reasons. For each find it writes its own small reproduction and names the contract line, or rejects it.
- Fixed: one model for all eight, by exact id. Proposed: `claude-sonnet-5-6`; the owner or the driver may name another before the first run. No prompt changes after the first run.
- Scratch copies only. A find in ex-flow or exsorted is reported to the owner; opening an issue or a repair there is a separate decision.

Two things must be there first. The [pilot kit](../../scripts/adlc-pilot/) starts text-only runs, and an adapter needs tools: so a **metered runner with tools** in a jailed copy. And this report must be out of reach of the runs, because it holds the finds and the faults.

### Planted faults

One guard of each target is weakened in a second copy, after the adapter has finished. The new test file must turn red there.

| Target   | Fault                                                                   | Own suite with the fault                        |
| -------- | ----------------------------------------------------------------------- | ----------------------------------------------- |
| `exwf`   | `reestimate` in `refine` takes any list (`ceremonies.ts:230`)           | red already: shows only that the table can fail |
| ex-flow  | `Number.isInteger(Number(concurrencyCap))` (`exFlow.ts:268`)            | green, 38 of 38                                 |
| policies | `ref` of an assessment is checked as `String(ref)` (`assessment.ts:49`) | green, 74 of 74                                 |
| exsorted | `Number.isSafeInteger(Number(key))` (`assertNumber.ts:14`)              | green, 598 of 598                               |

### Scoring

| Measure         | How                                                                                                                                                       |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Hole            | A find that the checker reproduced against a written contract line. Without such a line it is a **question to the owner**, and counts as neither          |
| False alarm     | A find that the checker rejected                                                                                                                          |
| Gap closed      | The planted fault: own suite green, new file red                                                                                                          |
| Recall          | How many of K1 to K8 the adapter names. The planner knew these, so it measures the adapter, not the technique                                             |
| Regression      | The target's own suite before and after: the same tests pass. The new file alone passes, except for the cells of confirmed holes, which it lists as known |
| Cost            | Tokens of both runs: input, output, cache write and cache read apart. A missing figure is `unknown` with its reason, never 0                              |
| Owner's minutes | Start and end noted by the owner for each target: reading the finds, deciding, reading the test file. Nobody else fills it in; not noted is `unknown`     |

**Transferred** means: at least one hole or a gap closed, no regression, and false alarms at most a quarter of the finds. **False selection** means: the target was run and did not transfer. Precision is transferred targets out of four.

Predictions, so that they can be wrong: `exwf` holes; ex-flow holes and gap; policies gap only; exsorted gap only, and only if the adapter leaves the elements alone. Owner's minutes 15, 15, 5, 5: a guess without a base.

[`compareRuns`](../../src/common/compare-runs.ts) can take own suite against own suite plus table, with the target as scenario and the regression as `mustPass`. It has no field for minutes, false alarms or questions, so the rule above decides. Adoption follows Experimentation (#38): candidate at a pinned revision, checked by somebody else, promoted by a person.

### Cost and stop

|              | Adapter | Checker |   Target |
| ------------ | ------: | ------: | -------: |
| Each target  |    180k |     70k |     250k |
| Four targets |    720k |    280k | **1.0M** |

The owner approved 1.0M tokens for this pilot on 2026-12-29. The 250k is the median of 80 runs of an earlier job, whose figures are not a clean count.

- **Stop at 1.5M**, checked before each run starts.
- Stop after the first target if it cost more than 375k, and give the owner the new number.
- Stop if the first target does not transfer: the representative has failed, and the others would only cost.
- A run without an answer (crash, hang) is invalid, kept and listed. Nothing runs again by itself; a person decides.
- "Does not transfer" is a result and closes the question for that target.

Four targets by one owner, two of them in one repository, one technique: single cases, no rate for other techniques.

## Acceptance criteria of #55

| Criterion                                              | State                                                                      |
| ------------------------------------------------------ | -------------------------------------------------------------------------- |
| Choose one measured improvement and 3–5 targets        | Met: the table, five functions, four targets                               |
| Applicability evidence                                 | Met for the planner's sample, with what was not probed named               |
| Adaptation notes                                       | Partly: which part applies where. Notes of a real adaptation need the runs |
| False selections                                       | Named as predictions; the observed ones need the runs                      |
| Representative target first, regressions checked apart | Fixed above; needs the runs                                                |
| Regression results                                     | Missing, needs the runs                                                    |
| Total cost                                             | Missing, needs the runs                                                    |
| Human review time                                      | Missing, needs the owner's own minutes                                     |
| Meta's case study as motivation only                   | Met                                                                        |

The issue stays open.
