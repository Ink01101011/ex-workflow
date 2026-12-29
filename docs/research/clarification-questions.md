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
that." No answer is written during a run.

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
more than 0.5 above `baseline`. Anything else is "no gain", which also closes the issue.

**Also reported.** Decisive facts found, needless questions, turns, tokens (input, output,
cache write, cache read apart), and the number of plans that were feasible without the
decisive fact being asked (guesses).

**Audit of the matcher.** All unmatched and double-matched questions are listed. If one plainly
asked for the decisive fact, it is reported in a second, labelled column. The registered scores
and the word lists do not change after the first call.

**What this can show.** Ten pairs and one pass give single cases, not the size of an effect.
With ten pairs an exact sign test reaches p < 0.05 only at 6 wins and no loss, so the report
states counts and makes no significance claim.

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
- Word lists can miss an unusual wording; hence the audit.
- A case can be guessed: about half are right for any fixed habit.

## Acceptance criteria of #54

| Criterion | State |
| --- | --- |
| 10 migration or dependency cases with a withheld decisive fact, a distractor and a reference plan | met: `scripts/adlc-pilot/clarification/cases/` |
| Compare the existing prompt with one asking to explain how the answer affects the decision | prompts and procedure ready (`prompt.ts`, `drive-run.ts`); **missing: the runs** |
| Score plan feasibility, discovery of decisive facts, unnecessary questions, turns | scorer met (`score.ts`); **missing: scores of real runs** |
| Document the scenario fixtures and scoring | met: this report and the folder README |
| Repeat the evaluation on software tasks | tasks met; **missing: the evaluation** |
