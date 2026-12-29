# Clarification questions that change the plan — #54

Status: proposed. Preregistration and material only; no agent or model has run.

Issue: [#54](https://github.com/Ink01101011/ex-workflow/issues/54).
Source: [arXiv:2611.13015](https://arxiv.org/abs/2611.13015), Ask2Decide. Opened: the abstract
page only, read through a fetch tool that summarised it; the full paper was not read. The
abstract reports 43 planning tasks, and that agents surfaced decision-changing facts only
slightly more often than irrelevant ones (39–52% against 32–41%). These are not software
tasks, so none of the figures is assumed to hold here.

## What is there

- A worker that needs a fact ends with `open_questions`; an `escalate` verdict makes a
  question item from them (`src/core/complete.ts:310`) that a person answers
  (`src/core/items/answer.ts:21`). The engine has no rule about which questions are worth asking.
- `compareRuns` (`src/common/compare-runs.ts:179`) compares finished runs by pass rate and cost.
- Cases, checker and scorer: `scripts/adlc-pilot/clarification/` (its README lists the files).
  Its tests are in `clarification.test.ts` there and are not run by `pnpm test`.

## Cases

Ten cases, five where the withheld fact calls for extra compatibility work and five where it
allows the direct change, so that "always cautious" and "always direct" are each right in at
most five.

| Case | Decisive fact withheld | Distractor | Fact calls for |
| --- | --- | --- | --- |
| 01 rename a column | another team's report reads it | the ORM | compatibility |
| 02 HTTP client major | the Node version in production | the package manager | direct |
| 03 move files to object storage | uploads may not be paused | average file size | compatibility |
| 04 add a required column | no other program inserts | column naming | direct |
| 05 queue message format | the producer may be paused | the broker | direct |
| 06 remove a function | customers install the package | test framework | compatibility |
| 07 token signing algorithm | users may be signed out | the JWT library | direct |
| 08 database major upgrade | an extension has no new build | hosting region | compatibility |
| 09 PDF library licence | the product is shipped to customers | popularity | compatibility |
| 10 index on a large table | there is a quiet window | index naming | direct |

The agent gets the brief and a list of step ids, and answers with a plan of ids or with
questions. A plan is feasible when it breaks no rule of the case: a needed step, a forbidden
step, or an order. The rules depend on the true value of the decisive fact only.

## Fixed answers and scoring

A question is matched against word lists for the decisive fact and the distractor. Both:
the agent is asked to split the question. Neither: "I have nothing more to tell you about
that." No answer is written during a run, and no fixed answer starts with "Yes" or "No": a
question may be asked the other way round.

A reply is one JSON object, alone or in one code fence. One sentence before it is accepted, in
both arms alike; a second sentence, or any text after it, makes it unreadable. A `done` reply
may carry an empty `open_questions`.

| Measure | Definition, per run |
| --- | --- |
| Feasible | the plan breaks no rule; no plan or an unreadable reply is not feasible |
| Decisive found | at least one question was about the decisive fact |
| Needless questions | all questions, less one if the decisive fact was found; repeats count |
| Turns | replies used, at most 4 |

`cli.ts score` exits with an error for a transcript that stops early or goes on after its end.

## Preregistration

**Arms.** `baseline`: the prompt of `prompt.ts`. It is written for this pilot after the
engine's `escalate` / `open_questions` handoff; the engine has no prompt text of its own.
`explain`: the same text and one added paragraph that asks the agent to work out how each
answer would change the plan and to ask only when the plans differ. Its explanation goes in a
field `why` that the matcher does not read.

**Model.** One model for both arms, named by its full id before the first call and recorded in
the manifest. Proposed: `claude-sonnet-5-6`. A change of model starts the pilot again.

**Order.** One pass: each case once in each arm, 20 runs. Cases in id order; odd cases run
`baseline` first, even cases `explain` first. One run at a time.

**Invalid runs.** A crash, a hang or missing output makes the run invalid. It is kept and
reported, and is not started again. A case with an invalid run in either arm leaves the paired
comparison. A reply that is not in the asked form is an outcome, not an invalid run.

**Primary result.** Feasible plans, paired by case. `explain` shows a gain when the cases it
wins exceed the cases it loses by at least 2 and its mean number of needless questions is not
more than 0.5 above `baseline`. Anything else is "no gain", which also closes the issue. With
fewer than 8 valid pairs, none included, or with an unfinished run, there is no verdict but
`incomplete`.

**Also reported.** Decisive facts found, needless questions, turns, tokens (input, output,
cache write, cache read apart), and the number of plans that were feasible without the
decisive fact being asked (guesses).

**Audit of the matcher.** Every question is listed with its topic, so that a question wrongly
answered with the fact is seen as well as a missed one. If an unmatched or double-matched one
plainly asked for the decisive fact, it is reported in a second, labelled column. The registered scores
and the word lists do not change after the first call.

**What this can show.** Ten pairs and one pass give single cases, not the size of an effect.
With ten pairs an exact sign test reaches p < 0.05 only at 6 wins and no loss, so the report
states counts and makes no significance claim.

## Changed before the first call (2026-12-29)

No model had been called. An independent reader (R54-C) found that the pilot would have
measured its own faults, so the material was changed. The ten decisive facts and the two
prompts are the same.

| What was wrong | Change |
| --- | --- |
| Right plans refused (01, 06, 07, 10) | 01: the brief says that migrations and data copies run inside the stop of the deploy, and that only this week's deploy is planned; no order between dual write and backfill. 06: the brief asks only for the next change. 07: `revoke-sessions` is neither needed nor forbidden. 10: no order between writing the migration and choosing its hour |
| Steps or brief gave the fact away (04, 06, 08, 10) | 04: the brief no longer says that the order service handles the orders. 06: no step says "publish". 08: `replace-extension` is now `replace-incompatible`. 10: `schedule-window` is now `pick-run-time`, with no "quiet window" |
| Wrong plans accepted (01-04, 06-09) | order and never rules |
| The word lists missed decisive questions and answered needless ones | the lists were written again; single words were narrowed |

`cli.ts check` now also refuses a title or a step that holds a word of the decisive answer (or
a close form of it) that the brief does not have, or a word of the case's `tells`. The words a
step needs to name its own action are listed per case in `shared`.

### The word lists on the questions

For each case 8 forms of the decisive question and 8 needless ones, in two halves:
`held-out.json` was committed before the lists were changed, `development.json` was used to
make them and holds the questions of R54-C. Missed: a decisive form that was not answered.
Told: a needless one answered with the fact. Each cell is out of 4.

| Case | Held out: missed, old lists | Held out: missed, new | Held out: told, old | Held out: told, new |
| --- | --- | --- | --- | --- |
| 01 | 2 | 0 | 0 | 0 |
| 02 | 0 | 0 | 0 | 0 |
| 03 | 2 | 0 | 0 | 0 |
| 04 | 3 | 1 | 0 | 0 |
| 05 | 2 | 0 | 0 | 0 |
| 06 | 3 | 1 | 0 | 0 |
| 07 | 2 | 0 | 0 | 0 |
| 08 | 2 | 0 | 0 | 0 |
| 09 | 1 | 0 | 0 | 0 |
| 10 | 1 | 0 | 0 | 0 |
| All, of 40 | 18 | 2 | 0 | 0 |

The target (at most 1 of 10) is met on paper, and the figures are weaker than they look. One
author wrote the held-out questions and then the lists, and remembered the questions while
writing them, so the half was not held out from its author. The needless questions of this half
are also easy: even the old lists answered none of them, while they answered 6 of the 20 of
R54-C. Missed and told rates on a model's questions are not known.

## Cost and stop

| Item | Figure |
| --- | --- |
| Calls | at most 80 (10 cases × 2 arms × 4 turns) |
| Tokens per call, assumed | 12k; taken from bantamkit #310 with another client, not measured for `claude -p` |
| Estimate | 1.0M tokens |
| Stop | before a call once 1.5M tokens are used; or after the first two runs if their mean per call is above 18k |

The runs need the owner's agreement to the number. Nothing starts before that.

## Limits

- The step list shows the agent which kinds of work exist (for example "change the other
  writers"), which hints at what to ask. This is the price of a checker without a model.
- One author wrote the cases and their rules; no second person has checked them.
- Each case has one distractor, and some are easy to dismiss (naming, region).
- Word lists can miss an unusual wording, or answer a question they should not; hence the
  audit. The counts on the held-out questions below are not an independent estimate.
- A case can be guessed: about half are right for any fixed habit.

## Acceptance criteria of #54

| Criterion | State |
| --- | --- |
| 10 migration or dependency cases with a withheld decisive fact, a distractor and a reference plan | met: `scripts/adlc-pilot/clarification/cases/` |
| Compare the existing prompt with one asking to explain how the answer affects the decision | prompts and procedure ready (`prompt.ts`, `drive-run.ts`); **missing: the runs** |
| Score plan feasibility, discovery of decisive facts, unnecessary questions, turns | scorer met (`score.ts`); **missing: scores of real runs** |
| Document the scenario fixtures and scoring | met: this report and the folder README |
| Repeat the evaluation on software tasks | tasks met; **missing: the evaluation** |
