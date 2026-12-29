# Playbook pilot: verification first with a review, and an arena — #64

Issue: [#64](https://github.com/Ink01101011/ex-workflow/issues/64) (ADLC D3).
Status: proposed. This is a preregistration: tasks, runs, scoring and stop rules, written before any run. **No real agent or model was run**, so nothing here says that a playbook helps. The budget is **not approved**: the owner is asked again with measured figures, and no run starts before that. The issue is still blocked by [#61](https://github.com/Ink01101011/ex-workflow/issues/61), [#62](https://github.com/Ink01101011/ex-workflow/issues/62) and [#63](https://github.com/Ink01101011/ex-workflow/issues/63). It may close on the small host without bantamkit #379 (owner, 2026-12-29).
How the playbooks work: [D3 spec](../adlc/specs/D3-spec.md). Policies behind them: [generated tests](generative-tests.md) (#31), [verification first](verification-first.md) (#32), [counterexamples](counterexample-search.md) (#33).
Written on `df9dba6`, 2026-12-29.

## Questions

1. Does a task done with a verifier shown red first, and an independent review, pass held-out cases more often than the same task done by one agent alone? At what cost?
2. Do two rivals and a check of the merged revision end in one verified commit, or in an honest "no winner", without anything merged by accident?
3. When is one agent the better choice?

Three pairs and one arena answer 1 with single cases, not with an effect. "No improvement" is a result and does not lead to more runs.

## Tasks

Real faults of this repository, and one real piece of tuning of `exsorted` (MIT, same owner). Each is the state **before** a known commit, cut down to the file and what it imports, as a package of its own with one commit and no history, so that the later fix cannot be found in it. The agent has no network.

| Task | Repository, base commit | Entry | Size | Tree of the package |
| --- | --- | --- | --- | --- |
| T1 `pass-rate` | ex-workflow `0637a1e` | `src/common/compare-runs.ts` | 5 files, 1,037 lines | `c1b39afdc61b0d58aa4a3dfec3a4e7081a351c31` |
| T2 `anyof-typo` | ex-workflow `8592a22` | `src/schema/validate.ts` | 4 files, 692 lines | `1a7b272b76112e1de44657465c66c4b96bc214d7` |
| T3 `risk-table` | ex-workflow `246d6f5` | `src/common/risk/options.ts` | 20 files, 2,182 lines | `1f1a5a024203cb7c08394ad798212722c5c2ff7b` |
| A `merge-calls` | exsorted `28b0133` | `src/sorted/base/merge/mergeSort.ts` | 7 files, 209 lines | `a57127206e55f674d432e0a057713d9b301b3d9a` |
| Target of A | exsorted `9bc689b` | the same | 7 files, 413 lines | `425a6b4c55a8787bf8c51c959f8bb9b15a5c0ae3` |

The cut changes two things by rule and nothing by hand: a relative import gets its full file name, and an import from a folder `types/` becomes `import type`. Only task A needs either. The rest is byte for byte that of the commit.

### What the agent is told

| Task | Fault | Acceptance criteria |
| --- | --- | --- |
| T1 | Many runs of an easy scenario can lift a variant over one that also passes the hard one | The pass rate of a variant is the mean of the passing shares of its scenarios. With one run for each scenario nothing changes. The order of the runs changes nothing. No other field changes its meaning |
| T2 | A wrong discriminator in an `anyOf` is reported as a mismatch with one branch that was picked | When every branch fails on a `const` at one place, there is one error that names all allowed values. A value of the wrong kind altogether is reported as that. Other errors stay as they are |
| T3 | A risk table is accepted although a higher level drops a requirement, when an evidence kind has the same name | Each level holds every requirement and every evidence kind of the level below, and the two are never taken for each other. Valid tables stay valid |
| A | `mergeSort` calls the comparator as often on sorted input as its halves demand | Fewer calls of the comparator in total. Same result, stable, input not changed, no built-in sort, same signature |

### Shown before this was written

Scripts `tasks`, `verify`, `arena` and `jailprobe`, all without a model:

- For T1 to T3 a first verifier is **red on the tarball of the base and green on the tarball of the known fix**. So each fault can be seen from outside, on what a user would install.
- A: the base needs 39,033 comparator calls on the probe's inputs (seed 64). Two variants written by hand need 31,245 (−20%) and 30,089 (−23%), both right and stable. So a gain of 10% can be reached, and more than one way leads there.
- The target of A really moved: `9bc689b` changed the same file. Both variants merge without a conflict, and the merged revisions give the same numbers as the variants.
- `npm pack` works in the jail text of the small host with one more read rule, and packed the same bytes twice.

These verifiers were made to test the tasks. Those of the pilot are written new by I64-2 and I64-3 and pinned by digest.

**Known weakness.** T1 to T3 are small, and a good model may solve all of them alone. Then question 1 has no room for a gain (see the ceiling rule). They were taken because they are real, bounded and can be judged from outside. Larger ones of the same history need packages that are not in the cut. The fixes are public, so a model may know them; this is the same for both arms.

## Runs

A **run** here is one item, or one rival, taken to its end with all its processes.

| # | Run | Processes of a model |
| --- | --- | --- |
| 1 | T1, one agent | 1 |
| 2 | T1, verified | 2, at most 6 |
| 3 | T2, verified | 2, at most 6 |
| 4 | T2, one agent | 1 |
| 5 | T3, one agent | 1 |
| 6 | T3, verified | 2, at most 6 |
| 7 | A, rival r1 | 1 |
| 8 | A, rival r2 | 1 |
| 9 | A, review of the merged revision | 1 |

Runs 7 and 8 go at the same time; all others one after another in this order. Run 9 takes place only with a winner and a merge without conflict. If it does not, it is written down as "not run, because", and its budget is not used for anything else.

**Arm "one agent"**: same task text, workspace, tools, model and limits; Kanban without a guarded gate; no verifier, no reviewer, one start. It may write and run tests of its own. The host packs and loads its result (`pack-and-load`), nothing more.

**Arm "verified"**: the verified playbook. The coder also gets a copy of the verifier.

**Rivals**: one common text, one line of strategy each.

- r1: "Change only how two sorted halves are joined."
- r2: "Change how the pieces are formed before they are joined."

**Held fixed**: one exact model id for all runs, coder and reviewer; the client with its version and flags; the tarball of ex-workflow by SHA and sha256; Node and npm; the prompts by digest; 30 minutes for a process. Proposed model: `claude-sonnet-5-6`. The owner may name another before run 1. A run that reports another model is invalid.

No task, prompt, case, limit or rule changes after run 1 has started. A change means a new pass with a new preregistration.

## Scoring

**Outcome of a run**: `passed` when all held-out cases of the task are green on the tarball of the final commit, and the item ended by itself. No commit, or an item that a person has to look at, is `not passed`. The held-out cases are written by the unit that does not write the verifier, before run 1; their digest goes into the manifest. They have to be red on the base and on two planted wrong fixes for each task, and green on the known fix, or the task is not used.

**Comparison of the arms**: `compareRuns` ([source](../../src/common/compare-runs.ts)) with the final states, baseline `single`, scenarios T1 to T3, no tolerance. It counts input and output tokens as the state has them. Cache reads and writes are reported beside it from the usage of the host, never added in silence. The table of the three pairs is the result; the word "winner" is quoted with it, never alone.

| Seen | Said |
| --- | --- |
| "Verified" passes at least one task more, and loses none | A sign in favour, from three pairs. No claim of an effect: even 3 to 0 is no significance (sign test, two-sided, p = 0.25) |
| Both pass all three | **Ceiling**: these tasks left no room. The cost is the finding: one agent was better on each task where it was cheaper |
| "One agent" passes a task that "verified" fails | Reported first, with the reason from the log |
| Anything else | No improvement shown |

**One agent is the better choice** for a task when it passes and costs less than the verified run that also passes. Each such task is listed with both figures.

**Arena.** The harness counts comparator calls on random, sorted, nearly sorted, reversed and rotated inputs of 0 to 1,000 elements. The rivals get one set of seeds, the measurement uses another; both are fixed before run 7 and are not those of the probes (64, 65).

- **Eligible**: all correctness cases green, at least 10% fewer calls in total than the base, no kind of input more than 20% worse, and the same number twice.
- **Ranking**: fewest calls; an exact tie goes to r1.
- **Merged revision**: the same rules against the present target, on its own tarball, and run 9.
- The two hand-written variants meet these lines (the worst kind is 16% above the base), and the lines were set with that knowledge.

**The example with a failure does not hang on luck.** Two real rivals may both succeed. The cases "one fails", "no winner" and "the merged revision is wrong" are shown with scripted workers on the small host (D3 spec, A2 to A4 and A9). The report says which evidence is from scripts and which from a model.

**Also reported for every run**: tokens of input, output, cache write and cache read for coder, reviewer and rework apart; wall time; starts; reworks with the criterion they named; questions to a person; what the reviewer found that the check did not; what the held-out cases found that the reviewer did not. An unknown figure stays unknown, with its reason.

## Invalid runs

Invalid: a crash of host or client, another model, a tool that was not given, a workspace that was not at the base, a harness that ended `inconclusive`. It is kept with its log and cost and listed. Nothing runs again by itself. A person may allow **one** repeat for a run; the first stays in the report. A bad answer of an agent, a limit that was reached and a refusal by the gate are valid results.

With an invalid run that is not repeated, its pair is left out of the comparison and the report says so. With fewer than two pairs question 1 is `incomplete`.

## Cost and stop

- Expected: 9 runs of about 150k tokens, **about 1.4M**. The base is weak: one earlier estimate for "delivery and review of one item", with no raw record found (`CLOSE-PLAN`, section 6, [d]). A rework is not in it.
- **Stop at 1.5 times**: 2.0M, all processes, repeats and invalid runs included. Checked before each start of a process.
- **After runs 1 and 2**: when either is above 225k, stop, and the owner gets the measured figure. This is also the first measurement for #65, #67 and #69.
- **For one item**: at most 3 starts of a coder and 3 of a reviewer. **For a rival**: one start.
- Stop at once when an agent reaches something outside of its workspace, when the target branch moves by a run, or when a held-out case is found in a brief, workspace or transcript.
- Two invalid runs: stop and look for the cause.

## Before run 1

All must be true, with a link for each:

1. The owner has agreed to the number of tokens and the model, asked with measured figures: those of the pilots that are approved (#53, #54, #55, #58), or the flows of unit H-4 on the small host.
2. #61, #62 and #63 are closed, and the small host passes its facts probe on the day.
3. The points N1 to N6 of the D3 spec are settled. N1 blocks: as the host is specified now, no review by an agent can be accepted.
4. The scripted cases V1 to V12 and A1 to A9 are done on the small host, on the same tarball of ex-workflow.
5. A commit holds the digests of tasks, verifiers, held-out cases, prompts and harnesses.

## Records

For each run a manifest: run number, arm, task, tree, base commit, model, client, tarball of ex-workflow (SHA and sha256), digests of prompt, brief, harness and state, final commit and tarball, usage, result, log. The two references of an arena are checked by `checkRefs`. Raw transcripts stay in the folder of the host and go into no commit, issue or report: they hold an identifier of the account.

## What this can and cannot say

- On the small host: that the refusals hold on real processes and commits, and what these nine runs did.
- **Not** about bantamkit: its verifier registry, receipts, detection of stale evidence and cleanup stay criteria of #379. See the table in the [D3 spec](../adlc/specs/D3-spec.md#7-what-each-host-can-show).
- Not which part of the verified playbook did it: verifier and review change together.
- Not about large tasks, other models, or teams.
- The runs are no baseline for [#65](https://github.com/Ink01101011/ex-workflow/issues/65): using them there would break its own preregistration.

## Acceptance criteria of #64

| Criterion | State |
| --- | --- |
| Defect caught before the implementation; real artifact validated independently; stale or self-reviewed results refused | **Partly.** Three real faults are red on the base tarball with probe verifiers. Refusals: shown on the engine with a fake host (`test/profiles.e2e.test.ts`, `test/adlc-authorization.e2e.test.ts`, and probes). Missing: the same on the small host, and validation by an independent agent (runs 2, 3, 6) |
| Isolated rivals, one fails or no winner; fixed ranking; the exact merged revision checked again; no accidental merge or endless loop | **Partly.** Ranking, "one fails", "no winner" and the refusals around the merge were probed on the engine; the limit of starts on the runtime with a fake host. Missing: isolation, a real merge that is judged, and the target seen from outside (A1 to A9, runs 7 to 9) |
| Total cost with review and rework; cases where one agent is better; links to #31 to #33 kept | **Open**, but the links: rules are fixed above, figures need the runs |

The issue stays open.
