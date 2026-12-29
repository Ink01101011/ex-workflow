# Counterexample search (#33)

Issue: [#33](https://github.com/Ink01101011/ex-workflow/issues/33), P1. Sister report: [generative tests](generative-tests.md) (#31). It holds the loop, the roles, the artifacts and the example that both share; this one says what differs.
Status: decision accepted by the owner on 2026-12-29, no engine change. Research against `d9e17c5` (`feat/adlc`), 2026-12-29. Nothing under `src/` changes, no model was run, and nothing here is approved for implementation. The shared example is built and asserts its outcomes; it shows the loop, not an effect on real work.

## Decision

**A composable policy that shares the loop of #31, and no engine change now (accepted by the owner on 2026-12-29).** The difference is the question, not the process:

| | #31 generative tests | #33 counterexample search |
| --- | --- | --- |
| Question | Does it answer as the contract says? | Can one of these rules be broken? |
| Needs | An expected answer for each input: a reference or a full contract | A short list of invariants, and a way to check each |
| Says when it is dry | No wrong answer found in *n* tries | No broken rule found in *n* tries; **wrong answers that break no rule are not seen** |
| A rate can be claimed | With an audit over a listed population | The same, for the listed rules only |
| Best for | Parsers, state machines, APIs with a reference | Authorization, business rules, limits, where nobody has a reference |

Use #33 when there is no reference. Use both when wrong answers matter as well as broken rules. A separate methodology would double the loop of #31 for one other oracle.

## What the sources say

The paper the issue cites, [arXiv 2610.02952v1](https://arxiv.org/html/2610.02952v1) (what was opened is listed in the [sister report](generative-tests.md#what-the-source-says)), is about generated tests. It gives this issue three things: shortening of failing inputs that keeps the same failure (section 3.1, appendix B; its own experiment kept **any** disagreement, section 6, so this was not tried there), finds kept as regression tests (section 2.3), and a tester that is adversarial in its aim (section 3.2). It compares each candidate with a **reference implementation**. It does not test a search for broken invariants without one, so its figures are no evidence for #33.

It names counterexample-guided inductive synthesis as the older form of the idea (section 1.2). Those works were not opened, and no claim rests on them.

## What is there already

| Part | In ex-workflow | Enough? |
| --- | --- | --- |
| A row for it | [D1-spec](../adlc/specs/D1-spec.md) line 397: `check` `counterexample-search` with a pinned harness, **or** `review` when an agent searches | Yes. One kind cannot be both ([`read.ts`](../../src/common/profiles/read.ts) lines 129 to 132) |
| Independent challenger | `review` compares role and actor with every author ([`evidence-independence.ts`](../../src/interface/evidence-independence.ts) line 162; tests N40, N41 and N91 in [`trusted-evidence.test.ts`](../../src/interface/trusted-evidence.test.ts)) | Yes for `review`. A `check` does not ask |
| Pinned harness | `check` only. A `review` without any harness digest passes ([`trusted-evidence.ts`](../../src/interface/trusted-evidence.ts) lines 301 to 312) | One or the other in a row |
| What the challenger found | Accepted evidence with a result; `rework` with notes ([`complete.ts`](../../src/core/complete.ts) line 234) | Yes |
| "I found nothing" | `succeeded`, the same word for one try and for a million | **No.** The gate does not see the effort |
| A stop rule | None for `rework`. `maxRounds` and a budget exist in Investigation ([`ceremonies.ts`](../../src/methodologies/investigation/ceremonies.ts) line 233), where invalid runs count too | **No**, the host counts |
| From a counterexample to a test | Done once here by hand: TLC breaks 22 weakened models, and [`adlc-formal-traces.test.ts`](../../test/adlc-formal-traces.test.ts) plays each trace on the real code ([README](../adlc/formal/README.md)) | A pattern to copy, not a tool |

The formal work gives two lessons and has one difference. A search that ran out of time is `inconclusive`, exit 2, "this is no good result". And a checker is shown able to fail by switching rules off, one at a time. The difference: those counterexamples are of models broken on purpose, and the code refuses the bad step. In #33 the find is in the code.

**Why not Investigation?** It has rounds, limits, replay by somebody else and review. But it asks why something happens, wants competing hypotheses, and does not guard the delivery of an item ([D1-spec](../adlc/specs/D1-spec.md) section 7: "The conclusion is not guarded"). Use it when a find cannot be explained, not to look for finds.

## The policy

Which row, by who searches:

| Challenger | Rows |
| --- | --- |
| A seeded program | `check` `counterexample-search`, `check` `regression-test` |
| An agent | `review` `counterexample-search`, `check` `regression-test`, and at least one `check` that runs its proposed inputs on the pinned harness |

With an agent, **the agent proposes and the harness decides**. An agent's word that a rule is broken is a proposal until the harness has replayed it. In `drive`, send the review and the check as two runs ([why](generative-tests.md#the-policy)).

### Roles and artifacts

As in the [sister report](generative-tests.md#roles), with these changes:

- **Challenger** in place of the tester. It gets the invariants, the interface and the commit, not the coder's reasons. It tries to break a named rule and gets nothing for style remarks.
- **Owner of the invariants**: whoever wrote the acceptance criteria, never the coder. They are fixed before the first candidate. Write them into the item's acceptance criteria: then changing one is an edit that makes the evidence stale ([`acceptance.ts`](../../src/common/adlc/acceptance.ts) line 325).
- **Invariant list**: an id, one sentence, a check that a program can run, and for each a **planted break** that the harness must catch. A rule without one is not searched, only written down.
- **Counterexample**: rule id, commit, seed or proposer, the shortest input that still breaks the **same rule at the same operation**, and the state before and after.

### States

The states of the [shared loop](generative-tests.md#states), with one more between "searching" and "returned":

| From | When | To | In the engine |
| --- | --- | --- | --- |
| searching | The challenger names an input | claimed | - |
| claimed | The harness replays it twice and the rule breaks both times | returned | Result `failed`, `rework`; shortened and kept |
| claimed | It does not break, or the input is not allowed by the contract | searching | Counted as a failed try, so that empty claims use up the limit |
| claimed | It breaks in one replay only | stopped | `inconclusive`, `escalate` |
| claimed | The coder says that the **rule** is wrong | stopped | `escalate` to the owner of the invariants; the coder does not decide |

### Stop rule

The rules of the [sister report](generative-tests.md#stop-rule), and:

1. **Dry is counted for each rule.** *D* batches without a find count for a rule only when the inputs reached it. A trace with no `release` in it says nothing about a rule on releases. A rule that was not reached is `inconclusive`. The example calls a rule reached when **one** trace in a batch of 40 puts it to the test, which is a weak demand: a rule can then be dry after three such traces. A real host fixes a minimum of inputs for each rule.
2. **An agent is dry** after *R* rounds without a confirmed claim, with *R* and its token limit fixed before. This is weaker than a dry generator, because nobody knows the share of inputs it tried. Write it as "R rounds, no confirmed claim", never as a rate.
3. **The first confirmed find ends the search on that commit, for every rule**, as in #31. A rework may then repair one break and leave another, which costs a round. In return there is one rule for both, and nothing runs again on a red commit.

## Shared example

The [example](generative-tests.md#shared-example) runs the same candidates with a second oracle: `held >= 0`, `used >= 0`, `held + used <= 3`, and "a refused operation changes nothing".

| Step | What it shows for #33 |
| --- | --- |
| `c1` | "held is never below 0" breaks; shortened to `release 2` |
| `c2` | "held and used stay within the limit" breaks; shortened to 4 operations |
| `c3` | The kept counterexample is red at once |
| `c4` | Dry for each rule; the gate opens |
| `shy-release` | **The search is dry although 858 of 7,776 traces answer wrongly**; the reference of #31 finds it. The example asserts both |

In the example both oracles gave the same finds for `c1` to `c4`, because these two faults break a rule. That is a property of the chosen faults, not a sign that invariants are enough.

One case more for the harness: with the check of the limit rule switched off, its planted break is missed, and the run ends `inconclusive`. Evidence of that harness is also refused at the gate, because its digest is not the pinned one.

## How success is measured

| Measure | Line in the example |
| --- | --- |
| Rules with a planted break that was caught | All, else no search starts |
| Planted faults that break a rule, found | Both, with the main seed |
| Counterexamples that replay, and break the same rule after shortening | All |
| Kept counterexamples green on the accepted candidate | All |
| Unreached rules reported as dry | 0 |

The example has no `claimed` state, because its challenger is a program. With an agent, count also the unconfirmed claims that caused a rework; the line is 0.

For real work, also report confirmed claims against all claims, tokens for each confirmed find, and breaks found after acceptance. A pilot was not run and is not needed for this decision. If the pilot of [#31](generative-tests.md#how-success-is-measured) is approved, a fourth arm (invariants only, with an agent) adds 6 runs, about 0.9M tokens on the same weak base. It is scored on planted faults the challenger has not seen. It has a gain when it finds at least one fault more than the seeded search in 2 of 3 tasks.

## Limits

- Invariants are only as good as their list. A missing rule is never broken.
- The gate sees `succeeded`, not the effort. The person who approves should be shown the number of tries and the rules reached.
- The gate does not stop a second search on a red commit; the host must ([sister report](generative-tests.md#what-is-there-already)).
- A challenger with the same model as the coder may share its blind spots. The engine compares role and actor, not models.

## Acceptance criteria of #33

| Criterion | State |
| --- | --- |
| Validate against implementation, tests and docs before design approval | Met: [What is there already](#what-is-there-already) |
| Define state transitions, roles, artifacts and stop conditions | Met: [The policy](#the-policy), with the shared parts in the sister report |
| One end-to-end example and measurable evaluation criteria | Met: [`scripts/example-challenge-loop.ts`](../../scripts/example-challenge-loop.ts) runs both oracles and asserts the outcomes. Not in it: the `claimed` state, a coder who disputes a rule, and an agent as challenger |
| Standalone methodology or composable policy | Recommended: composable policy, sharing the loop of #31. **Accepted** by the owner on 2026-12-29 |
