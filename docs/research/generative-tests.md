# Generative tests for each candidate (#31)

Issue: [#31](https://github.com/Ink01101011/ex-workflow/issues/31), P1. Sister report: [counterexample search](counterexample-search.md) (#33), which uses the loop and the example described here.
Status: decision accepted by the owner on 2026-12-29, no engine change. Research against `d9e17c5` (`feat/adlc`), 2026-12-29. Nothing under `src/` changes, no model was run, and nothing here is approved for implementation. The [shared example](#shared-example) is built and asserts its outcomes; it shows the loop, not an effect on real work.

## Decision

**A composable policy, not a methodology, and no engine change now (accepted by the owner on 2026-12-29).** The rows exist: `check` `generated-tests` and `check` `regression-test`, in a profile. The loop that makes the tests belongs to the host. When a model writes the tests, add one `review` row, because a `check` does not ask who brought it.

- **Not standalone.** The loop adds no planning, role or stage. It is work, a gate that refuses, `rework`, and the gate again, and each methodology with a guarded gate has that ([D1-spec](../adlc/specs/D1-spec.md) section 7). A methodology of its own would take the policy away from teams on Scrum or Kanban.
- **Not nothing.** Without the row, nobody has to show that a candidate met inputs its author had not seen.
- **Start with a seeded property generator, not with a testing agent.** This is a judgement on cost and trust, not a finding of the paper: a pinned generator costs no tokens for each batch and needs no trust in a second agent. The paper saw no detectable difference between testing agents and a **fixed** property set, which does not say that they are equal, and it did not test what is advised here, new seeds for each candidate. Use an agent where nobody can write a generator.

## What the source says

[arXiv 2610.02952v1](https://arxiv.org/html/2610.02952v1), "GTDD: Generative Test-Driven Development for AI Coding Agents with Adversarial Testing", Masahiro Kato, 2 October 2026. Opened: the abstract and, of the full HTML text, sections 1.2 to 3, 4.1 (first half), 4.5 (second half), 6, 7, 8 and appendices A, B, C and E. The proofs and the numerical analysis of section 5 were not read, and nothing here rests on them.

The method, for each round: the coder ends; the harness commits the candidate by digest; a separate tester proposes inputs **without expected outputs**; a trusted reference computes these; failures are shortened and at most *k* go back to the coder; all valid inputs stay as regression tests. Acceptance is a separate matter: a **fresh random sample**, drawn after the commitment from a population fixed before development, whose cases no agent ever sees.

What its experiment found (one key-value store with 61 commands, 30 blocks, 4 coding rounds, one small model, single requests without tools):

| Finding | Figure | What it means here |
| --- | --- | --- |
| Tests made again each round against LLM tests made once | Mean failure rate 0.274 and 0.279 against 0.405; difference −0.131, 95% interval −0.228 to −0.050. The median difference is only −0.044: three blocks carry much of the mean | For the issue's idea, with a smaller typical effect than the mean shows |
| The same against a **fixed** property-based set | −0.024 and −0.019; both intervals include 0 | **Against** the need for a testing agent, but no proof that both are equal. The set was drawn once, from the generator of the evaluation, so it is a strong baseline. A property generator with **new** seeds for each candidate was not tested |
| Tester sees the source or not | −0.005, interval −0.044 to +0.034 | No reason to show the tester the source |
| Why regeneration helped | The set made once asked for 400 traces, the others for 600, and in 4 of 30 blocks it had no valid generated test. With equal numbers the difference is −0.047, interval −0.121 to +0.037. Four conditions added after the first results, so exploratory; no single step is detectable | The gain cannot be put down to regeneration, to more tests or to history |
| How good the code became | 1 of 150 trajectories reached a failure rate of 0.01 or less; 13 of 600 candidates were within 5% | The loop improves code. It does not make it acceptable by itself |

It is one task and one author's preprint. It says nothing about cost for a team, nor about code without a reference implementation.

## What is there already

| Part of the method | In ex-workflow | Enough? |
| --- | --- | --- |
| Tests belong to one exact candidate | A report must name the recorded commit and artifact ([`report.ts`](../../src/common/adlc/report.ts) line 346, `wrong-artifact`); a new subject or a rework makes evidence stale ([`acceptance.ts`](../../src/common/adlc/acceptance.ts) line 314; test "stale evidence is refused with its reasons" in [`trusted-evidence.test.ts`](../../src/interface/trusted-evidence.test.ts)) | Yes |
| A generator that the coder cannot change | The digest of the harness is pinned in the binding ([`profile-binding.ts`](../../src/interface/profile-binding.ts) lines 24 and 208); another or no digest is refused (test N39) | Yes, if the host computes it honestly |
| **Another agent** makes the tests | A `check` asks for host, result and harness, not who ran it ([`trusted-evidence.ts`](../../src/interface/trusted-evidence.ts) lines 280 to 288). Evidence brought by the item's own worker passes | **No** for a `check`; yes for a `review` (lines 301 to 312) |
| Tests made **after** the candidate was fixed | The log holds the positions of dispatch and subject ([`evidence-book.ts`](../../src/common/adlc/evidence-book.ts) line 77), but no rule compares them. A run dispatched before the subject was recorded passes | **Not asked.** It can be audited from the log |
| The seed | No field. It can be text in `ref`, which the gate does not read, or part of the harness digest, as in the example; then it is known before the commit | **Not asked** |
| A find blocks | A `failed` or `inconclusive` result is refused (lines 185 to 194; test N50) | Yes |
| A find cannot be run away | The run dispatched last decides (line 223; test N51: "a later pass repairs it"). **A second run on the same commit with a luckier seed opens the gate** | **No.** The host has to forbid it |
| Finds stay as tests | `check` `regression-test`: red on the base, green on the subject ([D1-spec](../adlc/specs/D1-spec.md) line 157). The engine does not see the base (line 661) | Yes, with the base defined as below |
| A limit on rounds | `rework` has no maximum ([`complete.ts`](../../src/core/complete.ts) lines 234 to 238). A budget holds new starts only while an iteration is open that has one ([`planner.ts`](../../src/core/planner.ts) lines 249 and 250). Kanban opens no iteration, so there **nothing in the engine limits rework**. Investigation has `maxRounds`, for hypotheses | **No.** The host counts |

The bold rows were also tried on `d9e17c5` with the fake host of [`profiles.fixtures.ts`](../../src/interface/profiles.fixtures.ts) in Kanban: the author's own evidence, the early dispatch, and the green run after a red one on the same commit all passed. The [example](#shared-example) asserts all three at the gate and prints them as LIMIT, with the host's rule that refuses each.

So the guess "a `check` with a pinned generator, seed and candidate SHA" holds for generator and SHA. The seed can be pinned too, as part of the harness, but then it is known before the commit. **Pin the rule that draws the seed, not the seed** ([stop rule](#stop-rule)).

## The policy

Rows of a profile (`feature` or `bug-fix`):

```json
[
  { "kind": "check", "evidence": "generated-tests" },
  { "kind": "check", "evidence": "regression-test" },
  { "kind": "review", "evidence": "test-generation", "from": "low" }
]
```

The third row is only for tests written by a model. Its reviewer is the testing agent or somebody who looked at its run, and it states that the tests were made for this commit, by somebody else, and can fail. Three things to know:

- One evidence kind cannot be a `check` and a `review` ([`read.ts`](../../src/common/profiles/read.ts) lines 129 to 132), and a `review` row pins no harness. "Pinned **and** independent" therefore takes two rows.
- In `drive`, send **two runs**, one for each row. A run sent into the author's run for a check as well counts as a helper of the author ([`evidence-independence.ts`](../../src/interface/evidence-independence.ts) lines 82 and 91), and its review is refused. Tried: one run for both passes in Kanban and is refused in Drive; two runs pass in both.
- With the gate on the author's stage, each kind of review needs a reviewer of its own ([guide](../guide/profiles.md), "Evidence").

### Roles

| Who | Does | Must not |
| --- | --- | --- |
| Coder (the item's worker) | Makes the candidate; gets shortened finds | See the audit cases; change generator, reference or kept tests |
| Tester (seeded generator or another agent) | Proposes inputs for a commit, never expected outputs | Edit the candidate |
| Oracle (reference or fixed contract) | Decides right or wrong | Be written from the candidate |
| Host | Records the commit, then draws the seed by the pinned rule, dispatches to somebody who is not the author, runs, shortens, keeps finds, counts rounds, reports | Report a limit as a pass |
| Reviewer or person | Answers when a limit ends the loop, and when a find is disputed | Be the coder |

### Artifacts

| Artifact | Holds | Carried by |
| --- | --- | --- |
| Harness | All that decides: oracle and rules, generator, runner, shortening, limits, and the rule for the seed. A harness with one rule switched off, or with a reference that answers otherwise, must have another digest. A digest over source text does not see the second when a factory makes the reference: hash its answers or its faults too | `harnessDigest`; pinned in the binding |
| Batch record | Commit, seed, inputs asked, valid, repeated, failed | A file; its digest in the evidence `ref` |
| Kept tests | Each shortened find with the commit it was found on. **Input of the harness, not part of its digest**: otherwise each find would need a new binding. Stored where the coder cannot write, or compared with such a copy | `ref` of `regression-test` |
| Audit record | Population, size, seed; private to the host | `ref`, without the cases |

A kept test must be red on the commit **where it was found**. "Red on the base" says little for a feature, because the base lacks the feature and every test is red there.

### States

These are states of the host's loop, not of the engine.

| From | When | To | In the engine |
| --- | --- | --- | --- |
| candidate | The host recorded the commit | proving | `recordSubject`, then `recordDispatch` |
| proving | The generator finds the planted fault in a known bad candidate | regression | - |
| proving | It does not | stopped | `inconclusive`: the harness is blind, which says nothing of the candidate |
| regression | A kept test fails | returned | `regression-test` `failed`, verdict `rework` |
| regression | All pass | searching | `regression-test` `succeeded` |
| searching | A find, confirmed by a second run | returned | `generated-tests` `failed`, `rework`; the shortened find is kept |
| searching | *D* batches in a row without a find | audit, or passed without one | - |
| audit | No failure in the sample | passed | `generated-tests` `succeeded`; the gate judges it |
| audit | A failure | returned | `failed`; tell the coder only that it failed |
| returned | A **new** commit | candidate | The old evidence is stale |
| any | A limit is reached, a find does not happen again, the run breaks, or the oracle is disputed | stopped | `inconclusive`, verdict `escalate` |
| stopped | A person answers, or a **new** commit comes | as the person says, or candidate | Nothing runs again on that commit by itself |

### Stop rule

Fix all numbers before the first candidate, inside the harness. The seed is drawn **after** the commit is recorded, by a fixed rule that leaves the host no choice and that the coder cannot work out, for example from the commit id and a secret of the host. The harness pins that rule.

1. **A find ends the search on that commit for good.** The first confirmed find ends it, for every rule and oracle. Only another commit can answer it, which counts as a new candidate. No second seed on a red commit. In the example a host holds one oracle and two hosts share no memory, so each oracle was run on its own host: there a find ends the search for every rule of that oracle. A host with both oracles has to carry a red commit from one to the other, which was not built.
2. **Dry**: *D* batches in a row of *n* new valid inputs without a find, kept tests green. Repeated and invalid inputs do not count, or a poor generator would look dry.
3. **Limits** for candidates, batches, and tokens or time. The first one reached ends the loop as `inconclusive`. A limit is never a pass; the gate refuses it.
4. **The same find on two candidates in a row**, at any point of the run, or a coder who disputes the oracle: stop and ask a person. The contract may be wrong. In the example "the same find" is a kept test that was red on the candidate before; the dispute was not built.
5. **After any end without a verdict** (a limit, a flaky find, a crash, a blind harness) nothing runs again on that commit by itself. A person answers, or a new commit comes. The host has to remember it: the gate takes a later good run.

**Dry is not correct.** It says that this generator found nothing in this many tries. An error rate can be claimed only from the audit: a uniform sample, drawn after the commit, from a population listed before. With 500 cases and one candidate, 54 clean cases bound a failure rate above 5% at 5% risk; with 2,000 cases and 4 rounds it takes 83 (paper, sections 4.5 and 6.3; both recomputed for this report). Where the inputs cannot be listed, skip the audit and claim no rate.

## Shared example

Built: [`scripts/example-challenge-loop.ts`](../../scripts/example-challenge-loop.ts), run with `node --import tsx scripts/example-challenge-loop.ts`. It has no model, clock or network, uses fixed seeds and asserts every outcome. It serves #31 with a reference as oracle and #33 with invariants as oracle.

**Domain.** A quota with limit 3 and the state `{ held, used }`. `reserve k` is allowed while `held + used + k <= 3`; `commit k` moves `k` from held to used, and `release k` gives it back, both only while `k <= held`. A refused operation changes nothing. `k` is 1 or 2, a trace has 5 operations, so the population is 6^5 = 7,776 traces and the true failure rate can be counted.

**Planted faults**, counted over all traces by the script:

| Fault | Wrong traces, reference | Wrong traces, invariants | For |
| --- | ---: | ---: | --- |
| `over-release`: release does not look at `held` | 5,482 | 5,482 | An easy find |
| `stale-limit`: reserve forgets `held` once `used` is 2 | 60 | 60 | A rare find: a batch of 40 misses it with 73%, three batches with 39% |
| `shy-release`: refuses to release 2 when exactly 2 are held | 858 | **0** | What invariants cannot see (#33) |

**Candidates**, in fixed order: `c1` has the first two faults; `c2` still has `stale-limit`; `c3` repairs that and brings `over-release` back; `c4` is right.

**Run**: batches of 40, dry after 3, at most 12 batches in all. With seed 7:

1. `c1`: found in the first batch, shortened to `release 2`, kept.
2. `c2`: found after one dry batch, shortened to `reserve 1, reserve 2, commit 2, reserve 1`, kept.
3. `c3`: a **kept test** is red before any new input is made.
4. `c4`: three dry batches, 6 in total. The audit passes: 85 cases bound a rate above 5% over 4 candidates at 5% risk. The gate opens.

The script counts these figures again and asserts them. `c4` is a program of its own, not the reference, so "0 wrong traces" can fail.

**A false pass, with seed 1.** The whole loop accepts `c2`: the search is dry and the audit of 85 cases is clean, although 60 of 7,776 traces are wrong. That is 0.8%, far below the 5% that the audit can exclude. So a passed audit bounds the rate and does not say that the candidate is right.

Seed 1 is no rare bad luck. Of seeds 1 to 500, **105 pass `c2`** through search and audit; 311 return it at the search, 77 at the audit, and 7 stop because the find on `c1` is red on `c2` as well. The exact chance that 120 searched and 85 audited cases all miss the 60 wrong traces is 0.202.

**Independent tester.** The engine part runs in a wrapped Kanban flow with a tester role and actor other than the worker's. The tester gets the contract and the commit, not the coder's notes. The brief of the item does hold them, in `priorHandoffs`, so the host empties `priorHandoffs` and `upstream` before it hands the brief over.

**The seed is pinned in the example**, so whoever reads the binding knows the audit before the commit. The script prints this as LIMIT; a real host follows the [stop rule](#stop-rule).

**It also shows failure**, each as an assertion. A LIMIT is what the gate lets through, not a pass of the work:

| Case | Asserted |
| --- | --- |
| A generator that only reserves | Misses the planted fault: `inconclusive`, gate refuses |
| Seed 1: `c2` is dry and passes the audit although 60 traces are wrong | Printed as LIMIT, a false "dry": the reason for the wording above |
| The batch limit is reached | `inconclusive`, gate refuses |
| A second seed on a red commit | LIMIT: the gate accepts it; the host's rule 1 refuses it |
| A flaky candidate, or one that crashes | `inconclusive`, gate refuses. Judged again, the host refuses (rule 5). LIMIT: the gate accepts a later good run |
| A harness with the limit rule switched off | Has another digest; the gate refuses its evidence as not pinned |
| A harness with a wrong reference, whose text is that of the right one | Has another digest, from its answers on all 7,776 traces; the gate refuses its evidence as not pinned |
| The same kept test red on `c3` and then on `c3b` | `inconclusive`, gate refuses: ask a person (rule 4) |
| Checks brought by the author | LIMIT: the gate accepts them; the host dispatches checks to somebody else |
| Runs dispatched before the commit was recorded | LIMIT: the gate accepts them; the host records the commit first |
| The worker brings the evidence for the `review` row | Gate refuses |
| A kept test is deleted | The harness refuses the list |

## How success is measured

In the example, where the truth is known:

| Measure | Line |
| --- | --- |
| Planted faults found before "dry" | Both, with the main seed |
| Finds kept, red where found and green on the last candidate | All |
| Old fault that comes back | Stopped by a kept test, without a new input |
| Wrong traces left in the accepted candidate, by full count | 0 |
| Limits, blind generators or crashes that passed | 0 |
| Two runs of the script | The same output |

For a pilot with real agents, **which is not needed for this decision and was not run**:

- **What**: 3 tasks with a hidden population, 3 arms (a fixed property set; the same generator with new seeds for each candidate; a testing agent), 2 repeats: 18 runs.
- **Scored** by the failure rate on the hidden population. Also reported: valid and repeated inputs, finds, rounds, tokens of both agents, and disputes about the oracle.
- **A gain** for the agent arm is a lower rate than the fixed property set in at least 2 of 3 tasks, at no more than twice the tokens. Otherwise the property set stays the advice.
- **Cost**: about 2.7M tokens, at 150k for each run. That base is weak (one earlier estimate for delivery and review). Stop and ask again when the first two runs pass 225k each.

## Limits

- The gate trusts the host for the digest, the seed, the order and the count of rounds.
- A wrong oracle makes right code fail and wrong code pass. The loop cannot see it.
- Flaky code breaks the method: a find has to fail twice, and disagreement is `inconclusive`.
- Profiles are `@experimental`, and an existing workflow cannot take them on ([D1-spec](../adlc/specs/D1-spec.md) section 15).

**Possible later rows**, each a separate decision: a `check` that also asks for an independent actor; a `check` whose dispatch must come after the subject; a failed check that only a new commit can answer. None is proposed now, because the host can hold all three and nobody has used the loop yet.

## Acceptance criteria of #31

| Criterion | State |
| --- | --- |
| Validate against implementation, tests and docs before design approval | Met: [What is there already](#what-is-there-already) |
| Define state transitions, roles, artifacts and stop conditions | Met: [The policy](#the-policy) |
| One end-to-end example and measurable evaluation criteria | Met: the example runs and asserts its outcomes; the criteria are in [How success is measured](#how-success-is-measured). The effect on real work is not measured |
| Standalone methodology or composable policy | Recommended: composable policy, no engine change. **Accepted** by the owner on 2026-12-29 |
