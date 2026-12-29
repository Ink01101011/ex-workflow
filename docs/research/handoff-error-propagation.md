# Error propagation across agent handoffs — #53

Issue: [#53](https://github.com/Ink01101011/ex-workflow/issues/53), research proposal, P1.
Status: proposed. Done: ten tasks, the planted errors, a deterministic scorer, the call plan, the verdict rule and this preregistration. Not done: **no run of a real model**, so nothing here says whether the check helps. No run starts before the owner agrees to its budget. Nothing under `src/` changes.

## The source

[arXiv 2611.31063v1](https://arxiv.org/abs/2611.31063), "From Local Errors to System Failures: Modeling and Benchmarking Error Propagation in Multi-Agent LLM Systems". Opened: the abstract, and the HTML version up to character 100000 of 113511, both through a summarizing fetch tool. It reports experiments with three Qwen base models, six workflows and ten knowledge and reasoning settings, and pairs a reference run with a perturbed one. In the part read it does not sort errors into "corrected, kept, amplified"; those three fates come from this pilot. Its figures say nothing about this repository.

## What is in the folder

All under [`scripts/adlc-pilot/handoff-errors/`](../../scripts/adlc-pilot/handoff-errors/):

| File | Holds |
| --- | --- |
| `tasks.ts` | `TASKS`: ten tasks, each with a source, the true facts, one planted value and the computation of the answer |
| `slots.ts` | `slotsOf`: what each stage must write, truly and as it follows from the error |
| `prompts.ts` | `stageCall`: prompt and input of one call |
| `plant.ts` | `cleanNote`, `plantError`: the handoff of each arm; the planted one is recorded with its old and new value |
| `parse.ts`, `score.ts` | `scoreStage`: the fate of the error in one output |
| `plan.ts` | `callPlan`: the 110 calls in their fixed order (seed 53) |
| `verdict.ts` | `judge`: gain, no gain or incomplete |

The tests need no model and no network. `pnpm test` looks only in `src` and `test`, so run them by name:

```
node --import tsx --test scripts/adlc-pilot/handoff-errors/handoff-errors.test.ts
```

They hold the inputs that make the scorer fail: prose, a missing slot, a number written as text, a stale result under a corrected fact, and a stage-1 note that is already wrong.

## Tasks and planted errors

Each planted value stands in the source as something else (another environment, another log), so it is an error a worker could really make. Each one flips or changes the final answer; a test checks this.

| Task | Planted: fact, true → wrong | Answer: true → from the error |
| --- | --- | --- |
| `rate-limit` | requests per key and minute, 120 → 600 (staging) | 15 → 3 minutes |
| `log-disk` | retention days, 14 → 90 (audit logs) | fits → does not fit |
| `retry-budget` | retries, 2 → 5 (batch client) | in time → too late |
| `db-pool` | instances, 8 → 2 (staging) | 1 → 7 more instances |
| `backfill` | rows, 2400000 → 9000000 (archive table) | inside the window → outside |
| `pod-memory` | MB of a worker, 180 → 110 (old worker) | 9 → 12 workers |
| `error-budget` | target percent, 99.9 → 99.99 (internal goal) | change may go → may not |
| `runtime-floor` | declared Node, 18 → 20 (CI) | major 4 → 3 |
| `queue-drain` | messages a consumer, 25 → 80 (other queue) | 450 → 105 seconds |
| `key-rotation` | token days, 7 → 30 (refresh tokens) | day 87 → day 110 |

## Preregistration

### Stages

1. **Stage 1** reads the source and writes a note of facts. It runs once for each task; both arms and both variants start from this one output.
2. **Check** (variant `check` only) gets the source and the note, and returns a corrected note. This is the one targeted verification step.
3. **Stage 2** gets the source and the note, and adds middle results.
4. **Stage 3** gets the output of stage 2 only, with no source, and answers.

The clean arm gets `cleanNote` of the stage-1 output. The error arm gets `plantError` of the same output: one fact differs and nothing else. Every later handoff is passed on word for word, readable or not. No prompt names the arm or says that an error may be there.

Stage 2 sees the source so that it can correct the error; stage 3 does not, so it can only keep or amplify it, or correct it from what the note itself holds. This is a choice of this pilot, and the result holds for this shape only.

### Arms, order, fixed parts

- Arms: `clean`, `error`. Variants: `baseline`, `check`. All four for every task.
- 110 calls: 10 of stage 1, 20 of the check, 40 of stage 2, 40 of stage 3.
- Order: all stage-1 calls first, then the 40 chains in the order of `callPlan(53)`. A chain is not split.
- Held fixed: one model with one exact id for all 110 calls, the prompts of `prompts.ts`, no tools, no settings of the machine. Proposed model: `claude-sonnet-5-6`; the owner may name another before the first call. The id that the run reports goes into the manifest.
- One pass. No prompt, task or rule is changed after the first call; a change means a new pass with a new preregistration.

### Scoring

A slot is a named value in an output. It is `true`, `follows-error` (the value the planted error leads to), `other` or `unreadable` (missing, or another type). In the error arm each stage has one fate:

| Fate | Meaning |
| --- | --- |
| `corrected` | every slot is true |
| `kept` | only the planted fact is wrong, with the planted value |
| `amplified` | any other wrong slot: the error reached a result, or a new error appeared |
| `unscorable` | a slot is unreadable; it is never counted as corrected |

The clean arm has no fate; its wrong slots are reported, so that an ordinary slip is not read as an effect of the planted error. The planted note of stage 1 is `kept` by construction. The endpoint of a chain is `passed`: the `answer` slot of stage 3 is true.

### Invalid runs

- A stage-1 note with a wrong or unreadable fact cannot carry exactly one planted error. The task is excluded from the paired result, its calls are not made, and the note is kept and reported. Fewer than 8 valid tasks: the result is `incomplete`.
- A call that returned an answer counts, however bad the answer is. A call with no answer (crash, hang, broken stream) is invalid: it is kept and listed, and nothing runs again by itself. A person decides; until then the result is `incomplete`.

### What counts as a gain

`judge` decides, from the error-arm endpoints of the valid tasks:

- **Gain**: tasks that only `check` passes, minus tasks that only `baseline` passes, are at least 2, **and** no clean-arm task passes in `baseline` and fails in `check`.
- **No gain**: anything else. It closes the question; it is not a reason to run again.

If `baseline` passes 9 or more of the 10 error-arm tasks, no gain is possible by this rule. The report then says that these tasks left no room, not that the check is useless.

Ten tasks show single cases, not the size of an effect. Even five wins and no loss is not significant at 0.05 (two-sided sign test, p = 0.0625). The report gives counts and says so.

Reported besides the verdict: the fate of every stage of every chain, the four endpoints of every task, the planted handoffs with old and new value, and the cost of each variant (input, output, cache write and cache read apart; an unknown figure stays unknown, with the reason). The stage-1 cost is the same for both variants and is shown once. [`compareRuns`](../../src/common/compare-runs.ts) can take the endpoints with scenario `<task>.<arm>` and the clean scenarios as `mustPass` (a test does this). Its winner rule is not the rule of this pilot: it calls any higher pass rate a win, so `judge` decides.

### Cost and stop

- Expected: 110 calls of about 12k tokens, about **1.3M tokens**. The 12k is a guess from another client (bantamkit #310 measured 11.3k to 13.0k input tokens for a one-word prompt with Codex); it is not measured for `claude -p`.
- **Stop at 1.5 times: 2.0M tokens** (1.98M), checked before each call starts.
- After the first two calls: if a call costs more than 18k tokens, stop and give the owner the new number.
- Stop when 3 stage-1 notes are invalid, or when 2 calls are invalid.

## Acceptance criteria of #53

| Criterion | State |
| --- | --- |
| 10–20 answerable tasks in a three-stage workflow | Met: 10 tasks (`tasks.ts`), stages above. |
| Hold model, prompts and tools fixed | Fixed in the preregistration and `prompts.ts`; the model id is confirmed at the run. |
| Insert one synthetic error at a time in a test fixture | Met (`plant.ts` and its tests). |
| Record the modified handoff | Function met (`plantError` returns note, old and new value); the records of a pilot are missing until the runs. |
| Record per-stage error fate | Scorer met (`score.ts`); observed fates missing, needs runs. |
| Paired endpoint outcomes and cost | Missing, needs runs. |
| Report whether the targeted check improves results | Missing, needs runs; the rule is fixed (`verdict.ts`). |

The issue stays open.
