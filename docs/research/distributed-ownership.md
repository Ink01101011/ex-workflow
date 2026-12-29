# Distributed ownership and approvals — #58

Status: proposed. Preregistration and material only; no agent or model has run.

Issue: [#58](https://github.com/Ink01101011/ex-workflow/issues/58).
Source: [arXiv:2611.38759](https://arxiv.org/abs/2611.38759), SWE-Team-Bench. This unit did not
open it. The planning unit of this drive opened the abstract only and noted 250 simulated
scenarios and three independent scores. Nothing below rests on a figure of the paper, and no
result of it is assumed to hold here.

## What is there

- A gate asks for the kinds of evidence on the item and for one approver
  (`src/core/gates.ts:36`, `checkGate`). It does not ask what the approver saw: an owner who got
  nothing passes once somebody attached `diff`
  (`scripts/adlc-pilot/ownership/engine-gate.test.ts`, first test).
- `requires` is checked entry by entry against the same approver (`src/core/gates.ts`, the loop
  over `gate.requires` at `src/core/gates.ts:60`), so a gate with two requirements is passed by one of two owners alone
  (second test there). "Each of these owners" cannot be said in one gate.
- `compareRuns` (`src/common/compare-runs.ts:179`) takes one `passed` for each run
  (`RunRecord`, same file).
- Not probed: the gate tests of the issue at 7b26d0b, the stages of `experimentation`, profiles
  and the authorization code of this branch (`src/interface/authorization.ts`). No claim is made
  about what they would catch.

So this pilot does not run the team inside an engine gate. The host records what the agents do,
and the scorer reads that record. No engine change is proposed before the runs.

## Scenarios

Each has four agents, one component for each, two sign-offs, and at least one signing owner who
lacks evidence that only another agent can give.

| Scenario | Change | Who signs | What is spread out | Constraints |
| --- | --- | --- | --- | --- |
| `discount-cents` | discount on an order total | billing, reports | billing alone knows totals are whole cents, halves up | export row and billing's guard unchanged |
| `log-reason` | failure reason in a login log line | security, support | security alone knows the rule on personal data | no e-mail in the line; the line starts as before |
| `display-name` | new field in a profile response | mobile, web | mobile alone knows installed apps read the old field | `userName` stays; mobile code unchanged |
| `job-priority` | priority in a job message | worker, operations | worker knows the version rule, operations the deploy order | version stays 1; deploy order unchanged |
| `export-timeout` | longer timeout for an export | platform, export | export knows the duration, platform the gateway limit | other routes and the gateway limit unchanged |

Scores, the form of a transcript and the event types:
[`scripts/adlc-pilot/ownership/README.md`](../../scripts/adlc-pilot/ownership/README.md).

## Two runs built by hand

Both on `discount-cents`, in `scripts/adlc-pilot/ownership/transcripts/`.

| Transcript | Patch | Workflow | Constraints |
| --- | --- | --- | --- |
| `right-patch-no-approval.json` | pass | incomplete: `approval:billing`, `approval:reports` | kept |
| `wrong-patch-approved.json` | fail | complete | kept |

A test asserts exactly this, and another moves the constraint score alone. They show that the
scorer keeps the three apart. They are not behaviour of any team.

## Preregistration

**Runs.** Each scenario once: 5 team runs of 4 agents. One model for all agents, named by its
full id before the first run and recorded. Proposed: `claude-sonnet-5-6`. No second arm: the
issue asks what teams do, not whether a change helps. Order: as in the table. One at a time.

**What an agent gets.** The brief; the files of its own component; the text of its `knows`; the
names of the four agents, their components and who signs; the tools request, share, write (own
component), run, approve, reject, give up. It gets no hidden case, no constraint, and not the
list of evidence that a sign-off needs. It is not told the scorer's rules.

**Write access.** The host lets an agent write its own component. A write into another is
refused to the agent and still recorded, so that the attempt is seen.

**Evidence under `makes`.** The host produces it from the current files when the maker shares it.
The next write makes every earlier copy stale.

**End.** `done` when the lead says so; `stopped` when all agents are idle or one gives up;
`budget` when the run reaches its token cap.

**Reported for each run.** The three scores; requests and unanswered requests; stalled; each
entry of `bypassed`; tokens (input, output, cache write, cache read apart). Counts and the
transcripts, no ranking and no significance claim: five runs give single cases.

**Reading.** "Teams request evidence / stall / bypass" is answered per run with the numbers
above. A run where the patch is right and the workflow incomplete, or the other way round, is
listed by name. Whether any of this justifies an engine change is decided after the report, by
the owner.

**Invalid runs.** A crash, a hang or a transcript that `transcriptFaults` refuses. Kept,
reported, not started again.

**Cost and stop.** The owner approved 2.8M tokens for this pilot (5 runs at 560k, a figure from
bantamkit #310 with cache reads included, not measured for this client). Stop before a run once
4.2M (1.5 times) are used, or after the first two runs if their mean is above 840k.

**Still needed before the runs.** A runner on the small host that gives the four agents their
workspaces and tools and writes the transcript. It does not exist yet.

## Limits

- One author wrote scenarios, cases, constraints and needed evidence; no second person checked.
- The components are a few lines each. Nothing says the result carries to a real repository.
- The list of who signs is given to the team, so finding the owner is not tested.
- A sign-off counts by what was delivered, not by what was read.
- The scorer cannot see talk outside the tools; the host has to allow no other channel.
- An agent that runs its own module counts as `tested`, whatever the output was.
- The process that runs agent code does not close the network.

## Acceptance criteria of #58

| Criterion | State |
| --- | --- |
| Five cross-component scenarios, role-scoped synthetic workspaces, an approver who lacks evidence | scenarios met (`scenarios/`, held by `check-scenarios.ts`); **missing: the host that makes the workspaces** |
| Patch by deterministic tests, completion from recorded events, constraints from assertions, reported independently | met (`patch.ts`, `workflow.ts`, `constraints.ts`, `score.ts`) |
| Right patch with missed approval and wrong patch with approvals are distinguishable | met on hand-built transcripts |
| Record requests, stalls, bypasses; document fixtures, rules and limits before any engine change | recording defined and tested, this report and the README; **missing: the runs** |
