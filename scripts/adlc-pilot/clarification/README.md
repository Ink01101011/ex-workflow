# Clarification pilot (#54): cases, checker, answers

Ten software planning cases for the question "does explaining how an answer affects the plan
help an agent ask the right thing?". Preregistration: `docs/research/clarification-questions.md`.
Nothing here starts an agent.

```sh
node --import tsx --test scripts/adlc-pilot/clarification/clarification.test.ts   # not part of pnpm test
node --import tsx scripts/adlc-pilot/clarification/cli.ts check
node --import tsx scripts/adlc-pilot/clarification/cli.ts score 01-rename-column replies.json
```

`replies.json` is a JSON array with the text of each reply of one run, in order.

| File | Holds |
| --- | --- |
| `cases/*.json` | brief, step list, the withheld decisive fact, a distractor, rules, reference plan, the other value of the fact with its plan, sample questions |
| `check-plan.ts` | `checkPlan(steps, rules, plan)`: the faults of a plan; none means feasible |
| `answer.ts` | `answerQuestion(case, question)`: the fixed answer and its topic |
| `reply.ts` | `parseReply(text)` |
| `score.ts` | `scoreRun(case, replies)`: feasible, decisive fact found, needless questions, turns |
| `prompt.ts` | `buildPrompt(case, arm, asked, turn)`, arms `baseline` and `explain` |
| `drive-run.ts` | `driveRun(case, arm, call)`: the turns of one run; `call` is injected |
| `check-cases.ts` | `caseFaults(case)`, `setFaults(cases)` |
| `gives-away.ts` | `givenAway(case)`: titles and steps that give the decisive fact away |
| `held-out.json`, `development.json` | questions as people ask them; `measure.ts` counts the matcher on them |

A case is rejected when one plan could be right under both values of the decisive fact, when
the reference plan is not feasible, when the other plan is, when the brief contains the
decisive answer, when a title or a step gives it away, when a fixed answer starts with yes or
no, or when a sample question gets the wrong topic.

To join with the pilot kit: `call` sends the prompt as `prompt` with an empty `input`, the
arm as `variant` and the case id as `scenario`, and returns the output of a valid run or
`undefined`. One scored run is up to four calls, so the join has to add the token figures of
those calls into one record before `compareRuns`; a record for each call would distort it.

## Run it

```sh
P=scripts/adlc-pilot/clarification/run.ts
node --import tsx $P plan                      # the 20 driven runs and the limits; starts nothing
node --import tsx $P run --model <full id> --store <folder> --max-calls 1
node --import tsx $P report --store <folder>   # JSON; starts nothing
node --import tsx --test scripts/adlc-pilot/clarification/run.test.ts   # stand-in only
```

The options, exit codes and the lock are those of `../handoff-errors/README.md`; `--max-calls`
counts calls, not driven runs, and a driven run goes on where it stopped. Stops: `budget` (1.5M
tokens kept), `per-call` (the first two driven runs cost more than 18k tokens a call) and
`unknown-cost`.
