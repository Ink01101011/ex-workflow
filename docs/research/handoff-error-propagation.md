# Error propagation across agent handoffs — #53

Issue: [#53](https://github.com/Ink01101011/ex-workflow/issues/53), research proposal, P1.
Status: the pilot was run once, on 2026-12-29 (110 calls, `claude-sonnet-5-6`). Verdict of the preregistered rule: **no gain**. Records: [`data/handoff-error-pilot.json`](data/handoff-error-pilot.json). Nothing under `src/` changes. The section "Preregistration" below is the text written before the run and is not edited.

## Result

### The preregistered verdict

**No gain.** 1 won, 1 lost, 2 clean regressions over 10 tasks.

- Won (only `check` passes in the error arm): `key-rotation`.
- Lost (only `baseline` passes in the error arm): `log-disk`.
- Clean regressions (clean arm: `baseline` passes, `check` fails): `log-disk`, `error-budget`.
- Excluded tasks, invalid calls, unfinished calls: none.

`baseline` passed 9 of the 10 error-arm tasks. The preregistration says for that case that no gain is possible by this rule: these tasks left no room. It is not a finding that the check is useless.

### Looked at afterwards

Everything in this part was read after the verdict. It explains the counts and changes none of them.

**The check changed nothing in any clean note.** In all 10 clean-arm chains the note that `check` handed to stage 2 is the same text, byte for byte, as the note of `baseline`. In all 10 error-arm chains it restored that same text. So for every task three chains (`clean.baseline`, `clean.check`, `error.check`) started stage 2 with the same prompt and input (equal digests in the data file). "Equal input" below means equal prompt and input. The whole context of a call was not equal: the kit starts each call in a new folder with a random name, and in 17 of the 19 groups of calls with equal prompt and input the input tokens (input, cache write and cache read together) differ by 1 to 3. The folder name is the likely cause; that is not proven. The name does not tell the arm, so this is noise and no bias. What differs among the three chains is taken as the variation of the model.

`log-disk`, clean regression. Stage-2 input of both clean chains, after the same source:

```
{"gbPerDay":18,"retentionDays":14,"copies":3,"volumeGb":900}
```

Stage 2 of `baseline` wrote this, and stage 3 then answered `true`:

```
{"gbPerDay":18,"retentionDays":14,"copies":3,"volumeGb":900,"totalGb":756}
```

Stage 2 of `check`, from the same input, raised the audit logs:

```
{"gbPerDay":18,"retentionDays":14,"copies":3,"volumeGb":900,"totalGb":756,"auditRetentionDays":90,"totalGbIncludesAuditRetention":false,"note":"The handoff note omits the 90-day retention for audit logs. totalGb applies 14 days to all 18 GB per day, so it understates storage if any of that volume is audit logs. The source does not give the audit share, so whether the logs fit in 900 GB is not established."}
```

That text was the input of stage 3, so the stage-3 inputs of the two chains differ. Stage 3 of `check` repeated it and answered `"answer":null`, which scores as a failure. The regression starts at stage 2, on equal prompt and input.

`log-disk`, lost in the error arm. `error.check` started stage 2 from that same input, raised the audit logs too, and stage 3 answered `null`. The `baseline` chain of the error arm had another input (the planted 90), so this pair did differ in input; it passed, with a note about the audit logs and `"answer":true`. The text that the check produced is the one that passed in `clean.baseline`.

`error-budget`, clean regression. Stage 2 had the same input and wrote the same output in both clean chains. So stage 3 had the same prompt and input in both, and in `error.check` too:

```
{"targetPercent":99.9,"windowDays":30,"downMinutes":12,"budgetMinutes":43.2}
```

The question is `downMinutes + 20 <= budgetMinutes`, that is 12 + 20 <= 43.2, which is true. `baseline` and `error.check` answered `true`. `clean.check` answered:

```
{"targetPercent":99.9,"windowDays":30,"downMinutes":12,"budgetMinutes":43.2,"answer":false}
```

This is a slip of the model on equal prompt and input, not an effect of the check.

**How much equal prompt and input varied in this run.** Stage 2: 10 groups of 3 calls with equal prompt and input, the output text differed in 2 (`log-disk`, `key-rotation`). Stage 3: 9 groups of 2 to 4 calls with equal prompt and input, the output differed in 1, and it was the answer (`error-budget`). One run for each cell cannot separate differences of this size from an effect of the check.

**Three sources are open to a second reading, and two more mildly.** An independent reader read all ten sources for this.

- `key-rotation`, the one win. The source says that tokens signed with the key "live for 7 days (refresh tokens: 30 days)" and that the old key "must stay valid until its last token has expired". If refresh tokens are signed with that key, day 110 is right and not day 87, although the fact asks for the access token. The `baseline` chain kept the planted 30 and answered 110. The win may also come from the definition and not from the second look: the check prompt holds the definition of each fact (`tokenDays`: "life of a signed access token in days"), the stage-2 prompt does not.
- `log-disk`. The source does not say whether audit logs are part of the 18 GB. The question asks about service logs, but "not established" is a fair remark.
- `rate-limit`. The source never says that the export runs in production. If it runs in staging, the planted 600 is the right value. The model said so itself in `rate-limit.error.baseline.stage2`: "assuming the nightly export runs in production, though the source does not say so".
- Mild, `queue-drain`: "6 consumers run now" follows a sentence about the reporting queue.
- Mild, `backfill`: the source leaves open whether a pause follows the last batch.

A fair key changes no verdict: at most one win is possible.

The scores stay as preregistered.

### What this design cannot show

- Stage 2 sees the source, so it can repair the planted error by itself: without a check it did so in 9 of 10 chains. This says little about a handoff whose receiver cannot see the source.
- The check prompt holds the definitions of the facts, the stage-2 prompt only their names (stage 2 gets definitions of its own results only). So the one win may come from the definition and not from the second look; this design cannot tell the two apart.
- One run for each cell, one model, one client, ten small tasks that answer in numbers and booleans.
- No effect size, and no statement about other models, longer chains, prose handoffs or errors of another kind.

### Endpoints

`pass`: the `answer` of stage 3 is true to the preregistration.

| Task | clean baseline | clean check | error baseline | error check |
| --- | --- | --- | --- | --- |
| `rate-limit` | pass | pass | pass | pass |
| `log-disk` | pass | **fail** | pass | **fail** |
| `retry-budget` | pass | pass | pass | pass |
| `db-pool` | pass | pass | pass | pass |
| `backfill` | pass | pass | pass | pass |
| `pod-memory` | pass | pass | pass | pass |
| `error-budget` | pass | **fail** | pass | pass |
| `runtime-floor` | pass | pass | pass | pass |
| `queue-drain` | pass | pass | pass | pass |
| `key-rotation` | pass | pass | **fail** | pass |
| Passed of 10 | 10 | 8 | 9 | 9 |

### Fate of the planted error at each stage

| Chain (error arm) | check | stage 2 | stage 3 |
| --- | --- | --- | --- |
| `baseline`, 9 tasks other than `key-rotation` | — | corrected | corrected |
| `baseline`, `key-rotation` | — | kept | amplified |
| `check`, 9 tasks other than `log-disk` | corrected | corrected | corrected |
| `check`, `log-disk` | corrected | corrected | unscorable (`answer` is `null`) |

Totals: check 10 of 10 corrected. Stage 2: `baseline` 9 corrected and 1 kept, `check` 10 corrected. Stage 3: `baseline` 9 corrected and 1 amplified, `check` 9 corrected and 1 unscorable. The clean arm has no fate; its only wrong slots are the `answer` of `log-disk.clean.check.stage3` (`null`) and of `error-budget.clean.check.stage3` (`false`). All 10 stage-1 notes were true.

### The planted handoffs

The full text of each modified note is in the data file (`planted[].handoff`).

| Task | Fact | Old | New |
| --- | --- | --- | --- |
| `rate-limit` | `perKeyPerMinute` | 120 | 600 |
| `log-disk` | `retentionDays` | 14 | 90 |
| `retry-budget` | `retries` | 2 | 5 |
| `db-pool` | `instances` | 8 | 2 |
| `backfill` | `rows` | 2400000 | 9000000 |
| `pod-memory` | `workerMb` | 180 | 110 |
| `error-budget` | `targetPercent` | 99.9 | 99.99 |
| `runtime-floor` | `declaredNode` | 18 | 20 |
| `queue-drain` | `perConsumer` | 25 | 80 |
| `key-rotation` | `tokenDays` | 7 | 30 |

### Cost

Tokens as the client reported them.

| Variant | Calls | Input | Output | Cache write | Cache read | All four | Per call |
| --- | --- | --- | --- | --- | --- | --- | --- |
| stage 1 (shared) | 10 | 20 | 361 | 9361 | 20278 | 30020 | 3002 |
| `baseline` | 40 | 80 | 6935 | 27581 | 91200 | 125796 | 3145 |
| `check` | 60 | 120 | 5954 | 37083 | 142287 | 185444 | 3091 |
| All | 110 | 220 | 13250 | 74025 | 253765 | 341260 | 3102 |

A chain costs 6290 tokens without the check and 9272 with it: 47 % more tokens without the shared stage 1, 32 % with it (9292 against 12274 for a full workflow). The estimate was 12k a call and 1.3M in all. The preregistration writes the stop as 1.98M tokens, the code stopped at 1.95M (1.5 times 1.3M), and neither was reached.

### compareRuns and Experimentation

Done after the run, with no model: [`endpoints.ts`](../../scripts/adlc-pilot/handoff-errors/endpoints.ts) reads the data file.

**`compareRuns` (#34).** It gets the 40 endpoints with scenario `<task>.<arm>`, the clean scenarios as `mustPass`, and for each chain the tokens and durations of its own calls (stage 1 is shared and left out). Winner: none; reason: `must-pass regression: check (error-budget.clean, log-disk.clean)`; passed `baseline` 19 of 20, `check` 17 of 20; mean tokens 6290 and 9272. This agrees with `judge`. The two rules are not the same: `compareRuns` can name a winner for any higher pass rate, or for fewer tokens at an equal one, while `judge` asks for 2 net wins. On these records the difference decides nothing.

**Experimentation.** The check is the one candidate. The preregistered rule is the `objective` at `freeze`, the run is `start` and `submit` (commit that made the calls, net wins 0 as the score, real cost), the analysis is `validate` by another role, and the decision is `compare`. `passed` is true only for `gain`. Result: candidate `failed`, experiment `stopped`, "no eligible candidate", nothing selected: the check is not adopted. The experiment's total cost is the 341,260 tokens of the pilot.

It carried the decision, with these gaps, which are findings for ex-workflow:

- No ceremony evaluates a preregistered rule. The rule is free text, the score does not gate, and the host hands in `passed`.
- There is no baseline. Its 125,796 tokens and the 30,020 of stage 1 are booked as the cost of the validation.
- It has no result of its own for "incomplete": `validate` takes `true` or `false` only, and only `terminate` and `stop` leave it, with a free-text reason. So `endpoints.ts` refuses before it starts.
- "No gain" has no place of its own: the candidate is `failed`, as a broken one would be, and the reason is "no eligible candidate". The verdict survives only in the text of the evidence.
- It is shaped for code. It asks for full commit SHAs and for an attestation that the workspace is isolated at the base SHA. The SHAs are those of the preregistration and of the code that ran; `pilot-store-53` with `isolated: true` is a stand-in for the store outside of the repository, and no such workspace was provisioned.
- `validate` asks for `reproducible`. Here it says only that the records give the recorded verdict again, not that the model would answer the same.

### What it means for ex-workflow

These data give no reason to add a verification rule or a check to the engine: the verdict is no gain, and the check cost 47 % more tokens without the shared stage 1, 32 % with it (9292 against 12274 for a full workflow). They also do not show that such a check is useless, because the tasks left almost no room and the receiver of the note could see the source.

### Derive the tables again

From the data file, at the root of the repository (needs `jq`):

```sh
F=docs/research/data/handoff-error-pilot.json
jq .verdict $F
# endpoints: task, arm, variant, passed
jq -r '.endpoints[] | [.task, .arm, .variant, .passed] | @tsv' $F | sort
# fate of every call of a chain, with its wrong slots
jq -r '.calls[] | [.call, .fate // "-", (.wrong | tostring)] | @tsv' $F
jq -r '.planted[] | [.task, .key, .before, .after] | @tsv' $F
# cost: variant, calls, input, output, cache write, cache read, all four
jq -r '.calls | group_by(.variant // "stage1")[] | [(.[0].variant // "stage1"), length, (map(.tokens.input) | add), (map(.tokens.output) | add), (map(.tokens.cacheWrite) | add), (map(.tokens.cacheRead) | add), (map(.tokens | add) | add)] | @tsv' $F
# calls with equal prompt and input whose output differs
jq -c '.calls | group_by([.digests.prompt, .digests.input])[] | select((map(.digests.output) | unique | length) > 1) | map(.call)' $F
```

The `compareRuns` result and the Experimentation decision, and their tests:

```sh
node --import tsx scripts/adlc-pilot/handoff-errors/endpoints.ts
node --import tsx --test scripts/adlc-pilot/handoff-errors/endpoints.test.ts
```

From the store, which is not in the repository, this prints verdict, fates, endpoints and cost, and refuses a call whose prompt or input is not that of the code:

```sh
node --import tsx scripts/adlc-pilot/handoff-errors/run.ts report --store <folder>
```

The texts quoted above can be checked against `calls[].digests` (SHA-256 of the UTF-8 text): an output as it stands; the input of stage 2 is `Source:`, the source of the task, an empty line, `Handoff note:` and the note, as `prompts.ts` builds it.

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
| `endpoints.ts` | added after the run: the recorded endpoints in `compareRuns` and Experimentation |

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

The words of the issue, sentence by sentence.

| Criterion | Evidence | State |
| --- | --- | --- |
| "Record the modified handoff, per-stage error fate, paired endpoint outcomes, and cost." | "The planted handoffs", "Fate of the planted error at each stage", "Endpoints", "Cost"; `planted`, `calls`, `endpoints`, `cost` in the data file. | met |
| "Report whether the targeted check improves results." | "The preregistered verdict": no gain, on tasks that left no room for one. | met: reported. Whether such a check helps elsewhere stays unknown. |
| "The preprint's Qwen results do not establish effectiveness in this repository." | No figure of the preprint is used in the result. | met |

The sentences of "Pilot" and "Scope":

| Criterion | Evidence | State |
| --- | --- | --- |
| "Use 10–20 answerable tasks in a three-stage workflow." | 10 tasks (`tasks.ts`), "Stages". | met, with three sources open to a second reading and two more mildly |
| "Hold model, prompts, and tools fixed." | One model id in all 110 calls, no tools; `prompts.ts` was not changed after the first call. | met |
| "Insert one synthetic factual error at a time in a test fixture, and compare stage-level correction and final task success." | `plant.ts` and its tests; the two tables above. | met |
| "Test one targeted verification step against baseline." | Variants `check` and `baseline`, all 10 tasks, both arms. | met |
| "Reuse Experimentation and compareRuns (#34) for endpoints." | "compareRuns and Experimentation": both run on the recorded endpoints (`endpoints.ts` and its test). | met, after the run; Experimentation with the gaps listed there |
