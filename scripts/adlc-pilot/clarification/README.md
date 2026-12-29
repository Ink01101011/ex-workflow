# Clarification pilot (#54): cases, checker, answers

Ten software planning cases for the question "does explaining how an answer affects the plan
help an agent ask the right thing?". Preregistration: `docs/research/clarification-questions.md`.
The tests start no model.

```sh
node --import tsx --test scripts/adlc-pilot/clarification/*.test.ts   # not part of pnpm test
node --import tsx scripts/adlc-pilot/clarification/cli.ts check
node --import tsx scripts/adlc-pilot/clarification/cli.ts score 01-rename-column replies.json topics.json
```

`replies.json` is a JSON array with the text of each reply of one run, in order; `topics.json`
names the topic of each question in them.

| File | Holds |
| --- | --- |
| `cases/*.json` | brief, step list, the withheld decisive fact, a distractor, rules, reference plan, the other value of the fact with its plan |
| `check-plan.ts` | `checkPlan(steps, rules, plan)`: the faults of a plan; none means feasible |
| `answer.ts` | `answerFor(case, topic)`: the fixed answer for a topic |
| `reply.ts` | `parseReply(text)` |
| `score.ts` | `scoreRun(case, replies, topicOf)`: feasible, decisive fact found, needless questions, turns |
| `prompt.ts` | `buildPrompt(case, arm, asked, turn)`, arms `baseline` and `explain` |
| `drive-run.ts` | `driveRun(case, arm, call, judge)`: the turns of one run |
| `check-cases.ts` | `caseFaults(case)`, `setFaults(cases)` |
| `gives-away.ts` | `givenAway(case)`: titles and steps that give the decisive fact away |
| `judge-prompt.ts`, `judge.ts` | the judge that names the topic of a question: its text and its calls |
| `paid.ts`, `calibrate.ts` | the stores and the budgets; the room check before the pilot |
| `validate-judge.ts` | counts the judge on labelled questions (`held-out.json`, `forms-r54c.json`) |
| `replay.ts`, `replay-grounding.ts` | the recorded runs through the engine's question handoffs and context grounding, made after the pilot |
| `replay-check.ts` | `replayFaults(data, run, replayed)`: the engine's state against the records; as a command, all 20 runs |

A case is rejected when one plan could be right under both values of the decisive fact, when
the reference plan is not feasible, when the other plan is, when the brief contains the
decisive answer, when a title or a step gives it away, or when a fixed answer starts with yes
or no.

## Run it

```sh
P=scripts/adlc-pilot/clarification/run.ts
node --import tsx $P plan                      # the 20 driven runs and the limits; starts nothing
node --import tsx $P calibrate --model <full id> --store <folder> --max-calls 40   # first
node --import tsx $P run --model <full id> --store <folder> --max-calls 1
node --import tsx $P report --store <folder>   # JSON; starts nothing
node --import tsx --test scripts/adlc-pilot/clarification/*.test.ts   # stand-in only
```

The options, exit codes and the lock are those of `../handoff-errors/README.md`; `--max-calls`
counts calls, not driven runs, and a driven run goes on where it stopped. Stops: `budget` (1.5M
tokens kept), `per-call` (the first two driven runs cost more than 18k tokens a call) and
`unknown-cost`.

`--model` is the model of the agent; the judge's model is fixed. `calibrate` prints how many of
10 baseline plans are feasible (`noRoom` at 9 or more). Both commands take the same `--store`.
