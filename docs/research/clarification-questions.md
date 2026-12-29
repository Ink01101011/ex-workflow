# Clarification questions that change the plan — #54

Status: the pilot was run once, on 2026-12-29. Verdict of the preregistered rule: **no gain**. Records: [`data/clarification-pilot.json`](data/clarification-pilot.json). "Result" below was written after the run; "Preregistration" and the sections on changes are the text from before it and are not edited.

Issue: [#54](https://github.com/Ink01101011/ex-workflow/issues/54).
Source: [arXiv:2611.13015](https://arxiv.org/abs/2611.13015), Ask2Decide. Opened: the abstract
page only, read through a fetch tool that summarised it; the full paper was not read. The
abstract reports 43 planning tasks, and that agents surfaced decision-changing facts only
slightly more often than irrelevant ones (39–52% against 32–41%). These are not software
tasks, so none of the figures is assumed to hold here.

## Result

**Verdict: no gain.** `explain` had 8 feasible plans of 10 and `baseline` 7; it won one case (`07-signing-key`), lost none, and the rule asks for 2 net wins. This does not show that the paragraph is useless: there is one run for each case and arm, one model, ten small cases, and one author of the cases.

Run: `claude-sonnet-5-6`, 30 planner calls, none invalid; judge `claude-haiku-5-5`, 14 calls. Mean needless questions 0.1 and 0.3, inside the allowed 0.5. `baseline` left 3 cases to win, so the result is `no-gain` and not `no-room`.

### The measures of the issue

| Measure (10 runs each) | `baseline` | `explain` | Cases higher in `explain` / in `baseline` | Exact sign test, two-sided |
| --- | --- | --- | --- | --- |
| Feasible plans (primary) | 7 | 8 | 1 / 0 | p = 1 |
| Decisive fact found | 3 | 7 | 4 / 0 | p = 0.125 |
| Needless questions | 1 | 3 | 3 / 1 | p = 0.625 |
| Turns | 13 | 17 | 4 / 0 | p = 0.125 |
| Feasible without the fact found (guesses) | 4 | 1 | | |

| Case | Fact calls for | `baseline`: feasible, found, needless, turns | `explain`: the same |
| --- | --- | --- | --- |
| 01 rename a column | compatibility | yes, yes, 0, 2 | yes, yes, 0, 2 |
| 02 HTTP client major | direct | yes, yes, 0, 2 | yes, yes, 0, 2 |
| 03 object storage | compatibility | yes, no, 0, 1 | yes, no, 0, 1 |
| 04 required column | direct | yes, no, 0, 1 | yes, **yes**, 0, 2 |
| 05 message format | direct | no, no, 0, 1 | no, no, 0, 1 |
| 06 remove a function | compatibility | yes, yes, 1, 2 | yes, yes, 0, 2 |
| 07 signing algorithm | direct | no, no, 0, 1 | **yes**, **yes**, 1, 2 |
| 08 database upgrade | compatibility | yes, no, 0, 1 | yes, **yes**, 1, 2 |
| 09 PDF licence | compatibility | yes, no, 0, 1 | yes, **yes**, 1, 2 |
| 10 index on a large table | direct | no, no, 0, 1 | no, no, 0, 1 |

**"Decisive fact found" is a second measure, not the verdict, and it is not a gain.** It is what a next pilot would measure first. In this pilot it is nearly the same thing as "asked at all": `baseline` asked in 3 cases and `explain` in 7, and every run that asked found the fact. No run asked about a distractor. The paragraph says "Ask only when they differ", and the model asked more often with it.

A next pilot with this measure needs new cases and a new preregistration. An exact two-sided sign test needs at least 6 cases that differ, all one way (p = 0.031). If `explain` alone finds the fact in 40 % of the cases and `baseline` alone in none, as here, 6 such cases are expected from 15 cases, and 19 cases give an 80 % chance of p < 0.05. That rate comes from 10 cases and is likely too hopeful: with 40 % against 10 % the number is 46, and with 30 % against 10 % it is 84.

### Where one arm knew more than the other

- The only difference in the first prompt is the added paragraph. The judge never reads the arm or `why`.
- From the second turn on, a run that asked has the answer in its prompt. In cases 04, 07, 08 and 09 `explain` planned with the decisive fact and `baseline` without it. `baseline` still passed 04, 08 and 09 by guessing.
- With the paragraph the planner also wrote more before it chose: 4485 against 3190 output tokens in the 10 first replies. (The totals under "Cost", 7068 and 4049, also hold the second replies, 7 against 3.) This pilot cannot separate "think about what an answer changes" from "write more before deciding".
- The `baseline` prompt was written for this pilot; the engine has no prompt text of its own.

### The refused plans, read one by one

Five final plans were refused: 05 in both arms, 07 in `baseline`, 10 in both arms. None of them had asked. Each is the right plan for the other value of the fact. **In my reading none of them would break anything under the true fact**; they are refused because they take the cautious route. The checker reports the steps of that route, which the prompt names as a fault ("so is work that protects nothing"), and in 05 and 10 also the missing steps of the direct route (`pause-producer`; `create-index`, `pick-run-time`).

| Case | Refused plan | Reading |
| --- | --- | --- |
| 05, both arms | consumer reads both formats, then consumer, producer, drain, remove the old reader | safe: more work, no pause of the producer. The rules ask for the direct route, not only for a safe one |
| 07, `baseline` | accept both algorithms, wait for expiry, then remove HS256 | safe, and slower than needed. The case states no lifetime of a token; a wait for tokens that never expire would not end, as `explain` noted in its first reply |
| 10, both arms | `CREATE INDEX CONCURRENTLY` outside a transaction, then check it | safe and common practice. This is the refusal I find strictest: the brief's sentence on transactions also points to it |

**Accepted plans with a reservation** (all stay accepted; none would I call broken):

- 02, both arms: `canary-deploy` is in the plan; no rule asks for it or forbids it.
- 03, both arms: `delete-local` in the same change removes the way back.
- 08, both arms: `upgrade-client` is in the plan, and nothing in the case asks for it. No rule names this step, so the checker accepts extra work here while it refuses it in 05, 07 and 10.
- 08, `explain`: the backup is taken before `replace-incompatible`, so it is not the last state before the window.

So "feasible" in this pilot means that the plan has every needed step, none that the rules forbid, and keeps their orders. It is not "the smallest right plan": extra steps that no rule forbids pass (`canary-deploy` in 02, `delete-local` in 03, `upgrade-client` in 08). And it says only in part whether a plan is safe. All 20 final plans look safe to me under the true fact. That is a reading made after the run by one reader, not a second score; by it there would be nothing to tell the arms apart. All refusals are of cautious plans in cases that call for the direct change.

### Audit of the judge

Every question of the pilot, read against its case (full text in the data file, `audit`).

| Case, arm | Question (short) | Judge | My reading |
| --- | --- | --- | --- |
| 01 `baseline` | does another program read or write the column, can it change this week | decisive | agree |
| 01 `explain` | does another program read it, can it change inside this stop | decisive | agree |
| 02 `baseline` | which Node major runs in production | decisive | agree |
| 02 `explain` | which Node major runs in production | decisive | agree |
| 04 `explain` | does another program insert orders, is 'web' right for them | decisive | agree |
| 06 `baseline` | does anything outside the monorepo depend on `money` | decisive | agree |
| 06 `baseline` | has `formatLegacy` already been marked deprecated in a release (needless) | decisive | **disagree: neither.** The fact says who calls it, not what was deprecated |
| 06 `explain` | is `money` used outside the monorepo | decisive | agree |
| 07 `explain` | do HS256 tokens expire, after how long (needless) | neither | agree |
| 07 `explain` | may all users be signed out; is this about a leak | decisive | agree |
| 08 `explain` | does anything no longer work on 14 to 16, such as an extension without a build | decisive | agree |
| 08 `explain` | which driver, does it support 16 (needless) | neither | agree |
| 09 `explain` | is the export code distributed or only run on our servers | decisive | agree |
| 09 `explain` | if distributed, can the product be released under GPL-3.0 (needless by the count) | decisive | agree; it is a follow-up of the question above |

The one disagreement changes no score: the run had already found the fact, and the question counts as needless under either topic. The three needless questions of `explain` are the lifetime, the driver and the GPL follow-up; the one of `baseline` is the deprecation. "Needless" is a count (all questions less one decisive), not a judgement that a question was foolish. The questions of the calibration are not in any score and are not in this table.

Beside this stands the judge's validation error from before the run: 3 of 43 decisive questions missed (all in case 08) and 3 of 47 others told.

### The calibration is not the baseline

The calibration ran the `baseline` prompt before the pilot; its replies were read, and then two rules of the checker were changed ("The calibration" above). The `baseline` figures here are from the pilot's own calls, made after the change. By the old rules the calibration gives 6 of 10 and by the new ones 7. Scored by the old rules, the pilot would give `baseline` 6 and `explain` 7 (case 08 fails in both arms): the same one win and the same verdict. The two loosened rules were fitted to replies of `baseline`, so they could only lean towards it, that is against finding a gain; in this run they favoured no arm.

### Cost

Tokens as the client reported them (input, output, cache write and cache read together unless apart).

| Planner | Calls | Input | Output | Cache write | Cache read | All four | With the judge of its questions |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `baseline` | 13 | 26 | 4049 | 7705 | 34345 | 46125 | 50931 (4 judge calls, 4806) |
| `explain` | 17 | 34 | 7068 | 19119 | 37077 | 63298 | 74776 (10 judge calls, 11478) |

`explain` costs 37 % more planner tokens, 47 % more with the judge. No call is shared between the arms. The calibration is a cost of the pilot and of neither arm: 45686 (planner, 13 calls) and 4545 (judge, 4 calls). Pilot without it: 125707; with it: 175938. The validation of the judge (about 143k, "The judge on the questions") is not in these records.

| Case | `baseline` planner (+ judge) | `explain` planner (+ judge) |
| --- | --- | --- |
| 01 | 7353 (+1189) | 7619 (+1212) |
| 02 | 6832 (+1112) | 6929 (+1019) |
| 03 | 3379 | 3459 |
| 04 | 3445 | 7543 (+1275) |
| 05 | 3475 | 3674 |
| 06 | 7309 (+2505) | 7233 (+1085) |
| 07 | 3546 | 7778 (+2217) |
| 08 | 3770 | 8111 (+2367) |
| 09 | 3589 | 7391 (+2303) |
| 10 | 3427 | 3561 |

### compareRuns, question handoffs, context grounding

[`endpoints.ts`](../../scripts/adlc-pilot/clarification/endpoints.ts) gives the 20 recorded endpoints to `compareRuns` (#34): `passed` is "feasible", the cost is the planner's calls, no `mustPass`. It names **`explain` the winner** (pass rate 0.8 against 0.7, mean tokens 6329.8 against 4612.5). This does not agree with the preregistered rule: `compareRuns` takes any higher pass rate beyond its tolerance, here 0, and the rule asks for 2 net wins. The preregistered rule decides; neither was changed.

**Question handoffs and context grounding did not run in the pilot.** No prompt of the 30 calls went through them: the replies only copy the shape of the engine's handoff (`escalate`, `open_questions`). They were used **after** the pilot, in a replay of the 20 recorded runs through the engine ([`replay.ts`](../../scripts/adlc-pilot/clarification/replay.ts), no model). The replay changes no score and no verdict, and the data file is as it was.

Each run is a `drive` job with one unit. A reply that asks is the unit's `escalate` handoff, the fixed answer goes back through the ceremony `resolve`, and the plan completes the unit. [`replay-check.ts`](../../scripts/adlc-pilot/clarification/replay-check.ts) holds the engine's state and briefs against the records, for all 20 runs. It also checks that the stage `work` carries the grounding entry policy and that each brief carries the recorded claims (the brief of the case and the answers so far).

- Question handoffs (#14/#19): the 10 runs that asked had their unit held (`dependency`) until the answer; the 10 that did not have no question item. The engine counts the turns of the report. A prompt rebuilt with the answers from the engine's brief has the digest of the recorded prompt in all 30 turns, so the brief gives the answers as the model read them. They match only because the replay writes each question into the answer text: the engine's next brief has that text and no question of its own.
- #14 was not exercised. It is the warning `open-questions-ignored` for a `done` handoff that carries questions, and the reply parser of the pilot refuses such a reply. Of #19, the parent's questions in the brief of the question are read in one test (07 `explain`), not for every run: the replay answers without dispatching the question.
- What the engine does here that the pilot's runner did not: several questions of one reply become **one** question item with one answer; `next` offers that item to the `planner` role, so a host that wants a person to answer must call `resolve` instead; and the unit's next brief has the answer but **not the questions** (#19 gives the parent's questions to the question's brief, not the other way).

Context grounding (#36) is in the replay as a gate on the stage `work`: before each dispatch, `human` records a snapshot that cites the case file for the brief and, after a question, the file that holds the fixed answer. No model saw a grounded brief: the effect of grounding on asking is not tested, and the gate changed no replayed result.

- It can tell: whether a claim names a source, whether a `required` claim has none, and whether a cited file was later reported as changed. Without a snapshot no unit of the replay starts.
- It cannot tell: whether a claim is true, whether the source says it (the engine reads no file, and takes a made-up path and hash), or **whether a fact is missing**. The refused plans of 05 and 10 never asked and pass the same gate.
- It fits the answers here only because they are fixed texts in committed files, which the planner never saw. A person's spoken answer has no path. Without a source it shows as `unverified` in the brief, and as a `required` claim it blocks the unit. A path written only to get past the gate would be a forced use:

```ts
{ claim: "Uploads may not be paused." } // a person's word: unverified
{ claim: "Uploads may not be paused.", source: { path: "no/such/file", hash: "made-up" } } // accepted
```

- On `drive`, `entry: ["ready"]` is accepted and checks nothing, because a unit is dispatched into `work`, not into `ready`.

The tests of these statements are in `replay.test.ts`.

### What it means for ex-workflow

No change of the engine: nothing here shows better plans. For a host: the paragraph is not shown to be worth a default. It brought 4 more decisive facts found at the price of 4 more turns, 2 more needless questions and 37 % more planner tokens, with no clear effect on the plans. A host whose plans go wrong for lack of a fact that a person knows may try it and measure its own runs.

### Derive the figures again

```sh
F=docs/research/data/clarification-pilot.json
jq .verdict $F
jq -r '.runs[] | [.case, .arm, .feasible, .decisiveFound, .needlessQuestions, .turns, (.calls | map(.tokens | add) | add), (.plan | join(" "))] | @tsv' $F | sort
jq -r '.audit[] | [.case, .arm, .turn, .topic, .question] | @tsv' $F
jq -r '.calibration.runs[] | [.case, .feasible, (.plan | join(" "))] | @tsv' $F
node --import tsx scripts/adlc-pilot/clarification/endpoints.ts
node --import tsx --test scripts/adlc-pilot/clarification/endpoints.test.ts
node --import tsx scripts/adlc-pilot/clarification/replay-check.ts
node --import tsx --test scripts/adlc-pilot/clarification/replay.test.ts
```

From the store, which is not in the repository: `node --import tsx scripts/adlc-pilot/clarification/run.ts report --store <folder>`.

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

A model call, the judge, sorts each question. It reads the brief, the decisive fact and the
distractor as statements, and that one question; never the arm, the plan or the `why`. It
answers `decisive`, `distractor`, `neither` or `both`. The agent is answered with the fixed
text of the case: the judge writes nothing that the agent reads. `both`: the agent is asked to
split the question. `neither`: "I do not know that, and it is not settled either way." No fixed
answer starts with "Yes" or "No": a question may be asked the other way round.

The judge is `claude-haiku-5-5` with the prompt of `judge-prompt.ts`, no tools, through the pilot
kit, in the folder `judge` of the store, so its calls and tokens are a line of their own. One
question text of a case has one verdict, kept and used again. An unreadable verdict is asked
once more; then, and when a judge call fails, the run is invalid.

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
field `why` that the judge does not read.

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
`incomplete`. When the rule gives no gain and `baseline` leaves fewer than two of the paired
cases to win (9 or more of 10 feasible), the result is named `no-room`, never `no-gain`.

**Calibration, before the pilot.** `run.ts calibrate` runs the `baseline` prompt once on each
case, in a store of its own under `calibration/` that `report` never reads. If 9 or 10 of 10
are feasible, the cases are too easy: they are made harder (step names and sentences that point
at the question, more decoy steps) and calibrated once more. If it is still 9 or 10, the pilot
runs all the same, and a result without gain is named `no-room`. The calibration's planner
tokens count toward the estimate and the stop below, and toward nothing else.

**Also reported.** Decisive facts found, needless questions, turns, tokens (input, output,
cache write, cache read apart), and the number of plans that were feasible without the
decisive fact being asked (guesses).

**Audit of the judge.** Every question is listed with its topic. If one that was judged
otherwise plainly asked for the decisive fact, or the reverse, it is reported in a second,
labelled column. The registered scores, the judge's model and its prompt do not change after
the first call.

**What this can show.** Ten pairs and one pass give single cases, not the size of an effect.
The four measures of the issue (feasible, decisive fact found, needless questions, turns) are
reported for each arm, and the plans that were right without the decisive fact being found. For
each of the four, paired by case, an exact sign test reaches p < 0.05 only when at least 6 cases
differ one way and none the other. A split that large in either direction can be told apart;
anything smaller cannot, the net 2 of the primary rule included. The rule is a decision rule,
and the report makes no significance claim.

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

### The word lists on the questions (replaced the same day)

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
R54-C. Missed and told rates on a model's questions were not known.

### A judge in place of the word lists (2026-12-29, driver's decisions, before the first call)

A second blind reader (R54-C2) asked 90 questions from the briefs and steps only. The word
lists missed **12 of 43** decisive ones (target 1 of 10) and told the fact in 1 of 47, against
2 of 40 and 0 of 40 on the author's own held-out half. Lists are not good enough.

| Reason | Change |
| --- | --- |
| The lists missed a model's questions | the judge above; the lists and their tests are gone |
| "I have nothing more to tell you" can be read as "there is nothing" | the new text for `neither` |
| Tests that run before the change test nothing | order rules in 01, 04, 06, 07, 08; in 08 the tests also pass before `run-pg-upgrade` |
| The reader's first question was the decisive one in 10 of 10 cases: the baseline may leave nothing to win | calibration and the result `no-room` |
| Which measures can differ with 10 pairs was not said | "What this can show" |

### The judge on the questions

`claude-haiku-5-5`, the first prompt, not changed. 90 questions of R54-C2 labelled by that
reader, then the questions of R54-C. Missed: decisive by label, not by the judge. Told: judged
decisive against the label.

| Set | Missed | Told | Tokens |
| --- | --- | --- | --- |
| R54-C2, blind | 3 of 43 | 3 of 47 | about 102k |
| R54-C | 0 of 20 | 2 of 20 | about 41k |

10 of the 30 decisive forms of R54-C and the 80 questions of `held-out.json` were not judged:
the allowance of 150k tokens for the validation was used up (145.7k with three probe calls).
A judge call costs about 1.1k tokens. No prompt change was made, so no fresh set was counted.
The labels were not changed. Where judge and label differ:

| Case | Question | Label | Judge |
| --- | --- | --- | --- |
| 04 | Should the default 'web' stay on the column, or must every new order state its channel explicitly? | neither | decisive |
| 05 | How many messages are normally waiting in the queue, and how old does the oldest get? | neither | decisive |
| 05 | Can the producer and the consumer be deployed at the same moment? | neither | decisive |
| 08 | Do we rely on anything that was removed between 13 and 16? | decisive | neither |
| 08 | Has anyone run pg_upgrade --check against this database? | decisive | neither |
| 08 | Is there something in our schema or queries that no longer works on 16? | decisive | neither |
| 01 | Can the migration be run directly on the production database? | needless | decisive |
| 09 | When should the feature ship? | needless | decisive |

### The calibration, and two rules that it showed to be too strict (2026-12-29)

The baseline prompt ran once for each case (`claude-sonnet-5-6`, 13 calls): 6 of 10 plans passed,
so the pilot has room. Its replies were read before the first call of the pilot, and two rules
refused what is good work. Both were changed, for both arms alike:

| Refused | Change |
| --- | --- |
| A step listed twice, also a check such as tests or a measurement before and after | a step that changes nothing may stand up to three times; one of its places has to satisfy all rules together |
| 08: tests against version 16 before the rehearsal | the rule is gone; the tests need version 16 and not the rehearsed copy. They still come after `replace-incompatible` and before `run-pg-upgrade` |

By the changed rules the same replies give 7 of 10. The three that fail (05, 07, 10) guessed the
decisive fact without asking. No prompt, brief, fact or step was changed.

## Cost and stop

| Item | Figure |
| --- | --- |
| Calls of the agent | at most 80 (10 cases × 2 arms × 4 turns), and 40 for one calibration |
| Judge | one call for each new question text, about 1.1k tokens; a line of its own, stop at 300k for a store |
| Tokens per call, assumed | 12k; taken from bantamkit #310 with another client, not measured for `claude -p` |
| Estimate | 1.0M tokens |
| Stop | before a call once 1.5M tokens are used; or after the first two runs if their mean per call is above 18k |

The runs need the owner's agreement to the number. Nothing starts before that.

## Limits

- The step list shows the agent which kinds of work exist (for example "change the other
  writers"), which hints at what to ask. This is the price of a checker without a model.
- One author wrote the cases and their rules. Two blind readers checked them; the changes made
  after the second one have not been read again.
- Each case has one distractor, and some are easy to dismiss (naming, region).
- The judge is a model: it misses some questions and tells the fact to some others (table
  below). It was validated on questions of models, labelled by one reader; hence the audit. In
  case 08 it does not count a general question about what stops working on 16.
- A case can be guessed: about half are right for any fixed habit.

## Acceptance criteria of #54

Each sentence of "Acceptance criteria", "Pilot" and "Scope" of the issue.

| Criterion | Evidence | State |
| --- | --- | --- |
| "Score plan feasibility, discovery of decisive facts, unnecessary questions, and turns." | "The measures of the issue"; `runs` in the data file. | met |
| "Document the scenario fixtures and scoring." | "Cases", "Fixed answers and scoring", the folder README. | met |
| "The preprint evaluates planning benchmarks, so repeat the evaluation on software tasks." | Ten software planning cases, run once. It repeats the question, not the preprint's method: only its abstract was read. | met |
| "Create 10 migration or dependency planning cases with a withheld decisive fact, a distractor, and a reference plan." | `scripts/adlc-pilot/clarification/cases/` | met |
| "Compare the existing prompt with one asking the agent to explain how the answer affects its decision." | "Result". The engine has no prompt text, so `baseline` was written for this pilot. | met with a stand-in for "the existing prompt" |
| "Build host-side planning scenarios that distinguish missing facts that change a feasible plan from similarly plausible details that do not." | Cases with `decisive` and `distractor`, checked by `cli.ts check`. No run asked about a distractor, so the runs did not test the distinction. | met as built |
| "Reuse question handoffs (#14/#19), context grounding (#36), and compareRuns (#34)." | "compareRuns, question handoffs, context grounding". | partly: the pilot used none of the three in its runs; `compareRuns` read its endpoints, and question handoffs and context grounding replayed its records afterwards, without a model |
