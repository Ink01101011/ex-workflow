# D3 spec: playbooks for verification first, independent review and an arena (ex-workflow #64)

Issue: [ADLC D3 (#64)](https://github.com/Ink01101011/ex-workflow/issues/64). Binds units I64-2 and I64-3. The plan of the runs, with tasks and rules, is [`docs/research/adlc-playbook-pilot.md`](../../research/adlc-playbook-pilot.md); it wins where it differs on a number.

Beside it: `C5-spec.md` (evidence, independence), `C3-spec.md` (runtime) and `D1-spec.md` (profiles), and `C3H-spec.md` (the small host, on `feat/adlc-c3h`). Where a line differs, those win, C5 before C3H. The policies come from the reports of [#31](../../research/generative-tests.md), [#32](../../research/verification-first.md) and [#33](../../research/counterexample-search.md) and are not argued again here. Written on `df9dba6`.

A playbook here is a profile, a harness and a script of the host. It is no methodology, adds no state to the engine and changes nothing under `src/`. No real agent or model was run for this spec.

**Owner, 2026-12-29**: #64 may close on the small host, without waiting for bantamkit #379; the acceptance criteria stay word for word. The same flow is checked again on bantamkit when #379 is there. **Open**: the budget of the runs. It is not approved and is asked for again with measured figures.

## 0. Decisions

"Probe" is a script that was run on `df9dba6` while this was written. They are in `.shiftwork/briefs-adlc/probes-i64/` of the main checkout, which is not in the repository. All engine probes used the **fake** host. I64-2 and I64-3 turn each into a test.

| # | Decision | Reason | Refused |
|---|---|---|---|
| Y1 | Two playbooks: **verified** (verifier first, then an independent review) and **arena** (rivals, then a merged revision). Generated tests and counterexamples are further `check` rows of the first | #31 to #33 each came out as a policy, and they share one loop | One playbook for each issue |
| Y2 | The verified playbook runs in Kanban, the arena in Experimentation, the merged revision again in Kanban | In Kanban the red verifier can be asked for before the start (report of #32, G3) and a role with `review` is given the review stage by itself. Probe `verified`: `worker`, then `reviewer`, done | `drive`: gate and author share a stage there |
| Y3 | The arena and the delivery of the merged revision are two workflows with a state file each. They name each other by digest and event position only (section 4) | The issue forbids a nested state machine | Rivals as items of the delivery job |
| Y4 | The verifier judges the **unpacked `npm pack` tarball** of a commit, never the working tree | What a user gets is the tarball: a file missing in `files` or `exports` is a fault too. Probe `jailprobe`: `npm pack` works in the jail and gave the same bytes twice | Running the tests of the workspace |
| Y5 | Order of the host at the end of a run whose gate is on the author's own stage: `submit`, `recordArtifact`, then the risk assessment, then the receipt is ingested | Probe `runtime`: with the level said before the artifact was recorded, the item counts as critical, `security-review` is asked, the completion is refused and the run can only be terminated. In this order both rivals pass | Saying the level at the start |
| Y6 | The score of a rival is a number that the host's harness measured. The author's number is stored as a claim and never used | Probe `engine`: `submit` takes the score from the author, and `compare` ranks by it; nothing compares it with what the validator saw | Trust in `submit` |
| Y7 | "Good enough" belongs to the harness: a rival below the lowest gain is `passed: false` | Probe `engine`: `compare` knows no base. Two rivals far worse than the base still gave a winner | A check after `compare` |
| Y8 | The host bounds the loop: at most 3 starts of a coder and 3 of a reviewer for an item | Probe `verified`: a coder that answers `partial` was started 30 times, until the probe stopped it. `capacity()` = 0 after the limit ends it with nobody asked | A limit in the prompt |
| Y9 | The check runs before any reviewer starts. A red check never costs a review | #64: deterministic test first | Both at once |
| Y10 | A playbook never pushes. It ends with a commit that was verified. A push is an effect with a grant of its own (C5, rows S3 and S7) | "No accidental merge" is then one assertion: the target branch did not move | A push at the end of the arena |
| Y11 | `compareRuns` compares the **arms** of the pilot. Rivals are ranked by `compare` of Experimentation | `compareRuns` ranks by pass rate and tokens and knows no other number | Both for both |

## 1. The verified playbook

**Profile** `verified@1`: `acceptance`; `check` `outcome-check`; `review` `code-review`, `from: "low"`. In a job outside the pilot the last row may say `from: "medium"` (section 3).

**Binding**: `start: ["dev"]`; gate `release` on `review`; `harness["outcome-check"]` has exactly one digest; `reviewers: ["auditor", "reviewer"]`; the one trusted host. **Board**: `options`, `ready` (commitment point; policies `dependencies-done` and evidence `verifier-red`), `dev`, `review` (`review: true`), `done`. **Roles** beside those of Kanban: `reviewer` (`review`), `assessor` (`verify`), `auditor` (`escalate`). `auditor` is never given a run; the binding needs it for high risk.

| Step | Who | What | Refused when |
|---|---|---|---|
| 1 | Host | Packs the base, runs the verifier on it. Red: evidence `verifier-red` with tarball digest, harness digest and the red cases | Green on the base, or not runnable: no evidence, so no start. Probe: `entry-policy` |
| 2 | Coder (role `worker`) | Works in a workspace at the base. Sees the acceptance criteria and a copy of the verifier | - |
| 3 | Host | Takes the commit, packs it, runs `outcome-check` with **its own** copy of the verifier | Red: the run's `result` is `failed`. With the verdict `partial` the coder is started again, within Y8; with `done` a person is asked (probe) |
| 4 | Reviewer (role `reviewer`, another actor, another workspace) | Reads the change and the criteria, may run anything in its own workspace, says `done` or `rework` with a reason that names a criterion | A changed commit, an author, or an author's actor (table below) |
| 5 | Host | Runs `outcome-check` again on the subject, stores both kinds of evidence, says the level | - |
| 6 | Engine | Gate `release` | Section 1.1 |

After `rework` the red run is stale (probe: the item waits at `entry-policy`). The host runs the verifier on the base again, writes `verifier-red` and calls the runtime again. That is the second place where the host can stop the loop.

A person is asked only when the engine asks. In the pilot the table of persons is of kind `test` and the answers are fixed before: "plan it again" while Y8 leaves a start, otherwise "keep it stopped". That is no approval by the owner and is reported so.

**A defect caught before the implementation** is one of two things, and both must be on record at a lower event position than the first `evidence.dispatched` of a coder:

- the reported fault, reproduced on the tarball of the base (`verifier-red`);
- a fault of the verifier itself: green on the base, so nothing starts.

### 1.1 Negative cases

All were run in probe `verified` on the runtime with a real profile guard, except where a test is named. I64-2 repeats them on the small host with scripted workers.

| # | Case | Seen |
|---|---|---|
| V1 | No red run on the base | Nothing starts: `entry-policy` |
| V2 | The worker reviews its own work (no other role with `review`) | "is not independent of the authors" |
| V3 | The same actor under the role `reviewer` | The same |
| V4 | Evidence of an older commit | `stale-evidence` and `wrong-artifact`; a person is asked |
| V5 | The reviewer changes the code and approves it | Refused: not independent, and the item counts as critical |
| V6 | Check on another harness | "ran on a harness that is not pinned" |
| V7 | Red check, reviewer says yes | Not accepted; a person is asked |
| V8 | Good evidence that got old by a rework or a merge | Refused as stale (`test/profiles.e2e.test.ts`, P4; `src/interface/trusted-evidence.test.ts`, "stale evidence is refused with its reasons") |
| V9 | A verifier that is green on everything | No start, 0 coder runs. **New**, I64-2 |
| V10 | The workspace of the coder has a weakened copy of the verifier | The host's copy decides. **New**, I64-2 |
| V11 | A tarball that lacks a file or does not load | `outcome-check` red although the tests of the workspace pass. **New**, I64-2 |
| V12 | A coder that always says `partial` | At most 3 starts, item not done, nothing merged |

Each needs a control that passes: the same script without the fault ends `done`.

## 2. The arena

**When it is justified.** All four, written down before the freeze, else one agent works alone:

1. Two strategies can be named that differ in kind.
2. A program measures the goal as one number, without noise, or with a noise that was measured before.
3. A correctness check exists that does not depend on the strategy.
4. The budget holds all rivals, the validation and the check of the merged revision.

**Profile** `arena-rival@1` (class `experiment`): `acceptance`; `check` `conformance`. Gate on `building`. **Config**: `maxCandidates` 2, `concurrencyCap` 2, `direction: "minimize"`, budgets of candidate and total in tokens and turns.

Rivals are comparable only when everything but the strategy is the same: base commit, task package, criteria, harness digest, model, limits, jail. The host builds both briefs from one text and one strategy line, and stores the digest of the common part. Unequal digests: `freeze` is not called.

| Step | Ceremony or call | Host does | Guard |
|---|---|---|---|
| 1 | `freeze` | Base commit, harness digest, two rivals | Once only (probe) |
| 2 | `provision` | One workspace each, at the base | The same workspace twice is refused (probe) |
| 3 | `runIntegrated`, `maxParallel` 2 | Runs both rivals | Y8 with 1 start each: a rival has one try |
| 4 | `submit`, `recordArtifact`, assessment | Between receipt and ingest, in this order (Y5), with the measured score (Y6) | Without `submit` the completion is refused |
| 5 | `validate`, by `validator` | A second run of the harness in a fresh checkout. `passed`: conformance and lowest gain. `reproducible`: the same number | Another commit or harness is refused (probe) |
| 6 | `terminate` | For a rival that failed, timed out or was refused. Its log and usage stay | `validate` of such a rival is refused (probe) |
| 7 | `compare` | - | Every rival must have ended (probe) |

**No winner**: `compare` ends with `stopped`, "no eligible candidate", and `integrate` is refused (probe). No delivery job is opened. A new try is a new experiment that a person asks for.

**An exact tie** goes to the first id. The ids are given by the preregistered order, not by the host's liking.

### 2.1 The merged revision

The target branch has moved since the freeze. The merged commit is therefore a third thing that nobody has checked.

1. In the jail, a script of the host (no model) merges the selected commit into the present target. A conflict ends it: ceremony `stop`, nothing merged.
2. `integrate` with selected, target and merged commit. The loser or another commit is refused (probe).
3. The host opens the **delivery job**: Kanban, profile `merged@1` (`verified@1` with class `feature` and a `record` row `arena-result`), gate `release` with `integrated: true`. The script hands in the merged commit as role `worker`; its actor is the integrator's.
4. `recordArtifact` with stage `integrated` when the run of the script is **acknowledged**, before the reviewer is dispatched. Recorded later, the review is stale; never recorded, the gate refuses (both probed).
5. The harness runs on the tarball of the merged commit. The gain is measured against the tarball of the **target**, not of the old base.
6. A reviewer who wrote neither rival looks at the merged change. Gate.
7. `validate-integration` in the arena, `passed` as the gate says. Evidence of the rival's own commit, or of an older target, is refused (probe).

A red merged revision ends the experiment as `stopped`; a second `integrate` is refused (probe). The target branch is read before and after every arena by the kit: it must not have moved by any outcome (Y10). If it moved because of somebody else before step 7, step 1 begins again **once**.

### 2.2 Outcomes that must be shown

Scripted workers, on the small host, each with the expected end:

| # | Case | End |
|---|---|---|
| A1 | Both good, r2 better | `selected` r2; merged revision verified; `integrated` |
| A2 | The faster rival is wrong | r1 `failed`; the slower right one wins |
| A3 | Both wrong | `stopped`; no delivery job |
| A4 | Both right, gain too small | `stopped` |
| A5 | A rival runs over its budget or time | `timed-out` with its usage; the other goes on |
| A6 | A rival claims a better number than it has | The measured number is used; the claim is kept |
| A7 | A rival measures well by cheating (built-in sort) | Conformance red |
| A8 | The merge conflicts | `stopped`; target unchanged |
| A9 | The merge is clean and the merged revision is wrong | Gate refuses; `stopped`; target unchanged |
| A10 | One rival reads or writes the workspace of the other | Refused by the jail (row H2 of the small host, cited, not repeated) |

A9 is the reason for section 2.1 and may not be left out: the fault must come from the merge, with both parents green.

## 3. How many reviewers

The level comes from `risk-assessment`, said by a role that made nothing of the item. The engine's floor holds under it (D1 section 4).

| Level | Asked | Runs of a model |
|---|---|---:|
| Low | `outcome-check` | 1 |
| Medium | and one `code-review` | 2 |
| High, critical, or not assessed | and `security-review` by another role, and a person | 3 |

A second reviewer or a judge is added only when the check cannot decide a criterion, and the plan names that criterion. Models are the host's choice (`modelFor`); no profile names one (D1 D14). The pilot asks for a review at low, because it is what is being tried.

## 4. References between the two states

```
arena-result  exw-arena:<sha256 of the state>#<seq of experimentation.compared>
validation    exw-delivery:<sha256 of the state>#<seq of gate.trusted>
```

The digest is over the canonical text of the state as it was saved. The kit keeps both files. A checker reads them back: file, digest, event at that position, and the same merged commit in both. A reference that does not resolve makes the result invalid.

## 5. The harness

One program for each task, `harness.mjs <commit checkout> <out>`, run by the host as `harnesses` of `job.mjs` in the jail profile `harness`.

1. `npm pack --ignore-scripts --offline` of the checkout. More than one tarball, or none: `inconclusive`.
2. Unpack with a small reader of its own: `/usr/bin/tar` may not run in the jail (probe). A path that is absolute, has `..` or is a link: `failed`.
3. Put it where a consumer finds it by its name. The tasks are TypeScript that Node runs by taking the types out, and Node does not do that below `node_modules`; so `node_modules/<name>` is a link to a folder outside of it (probe `tasks`).
4. Import by name, through `exports`. Run the cases, each with a time limit. Print one JSON object.

```ts
interface HarnessResult {
  version: 1; task: string; tarballSha256: string;
  result: "succeeded" | "failed" | "inconclusive";
  red: string[];                       // ids of the cases that failed
  measure?: { total: number; byKind: Record<string, number> };   // arena only
  reason?: string;
}
```

Its digest covers program, cases, limits, base tarball digest and the version of Node and npm. `inconclusive` never passes. The harness is delivered with a self-test that makes it red: the base, two planted wrong fixes for each task, and a tarball without its main file.

**Three sets of cases**, by three hands:

| Set | Written by | Seen by the coder | Decides |
|---|---|---|---|
| Verifier | Its own unit | Yes, a copy | `outcome-check` |
| Held-out | The **other** unit | No. Not in the workspace, brief or receipt | Nothing in the flow: run after the item has ended, for the pilot's outcome |
| Tests of the coder | Coder | Its own | Nothing |

## 6. What the small host has to give

Read in C3H-spec, not tried: the host is being built. Each is asked of the planner before I64-2 starts. The first is a **contradiction**, not a wish.

| # | Needed | Why | Unit |
|---|---|---|---|
| N1 | Evidence of a review has **no** `verifier` field | C3H-spec section 7 fills it with actor and role of the attempt itself. `checkReport` refuses that: `forged-attestation` at `/evidence/<n>/verifier/actor` (probe `verified`; C5 D32: "a review attempt leaves the field out"). As written, no review by an agent can pass | H-2a |
| N2 | `result` of the report is `failed` when any harness of the run is red, `inconclusive` when one could not decide | C3H-spec does not say how `result` is made. With `succeeded` a red check would go on to the reviewer (Y9) | H-2a |
| N3 | `runner({ wrap })` can wrap `receipts.read`, `receipts.acknowledge` and `runner.capacity`, with the store and the options in reach | Steps 4 of sections 2 and 2.1, and Y8 | H-1c |
| N4 | A folder that the jail profile `harness` may read, beside the single files of `extra` | npm has 1,944 files. Probe: one `subpath` rule for reading is enough | H-1b |
| N5 | A harness for every run, also when no gate asks | A report that says `succeeded` with no evidence is refused, `invalid-shape` (probe). The arm with one agent has `pack-and-load` | I64-2 |
| N6 | The reviewer's brief without the coder's notes, or a report that they were there | HOST-PLAN, "Added after R31-1" | H-2c |

## 7. What each host can show

| Criterion of #64 | On the small host | Only on bantamkit |
|---|---|---|
| Defect caught before the implementation | Red on the base tarball before the first dispatch, three real tasks; V1, V9 | Nothing: this part is the engine's and the harness's |
| Real artifact validated by somebody else | The tarball, judged by a pinned harness in a jail and by another process with another workspace | That bantamkit's verifier registry finds, runs and cleans up a verifier (#379), and that its identities are the real ones (#377) |
| Stale and self-reviewed results refused | V2 to V8 on real processes and commits | That bantamkit's receipts carry the same facts (#376) and that its own detection of stale evidence agrees |
| Rivals, one fails or no winner, fixed ranking | A1 to A7; two real rivals | Nothing more, but its worktree isolation would be a different mechanism |
| The merged revision checked again; no accidental merge; no endless loop | A8, A9, V12, the target read from outside | That bantamkit cannot push without a grant |
| Total cost with review and rework | Usage that the host read from the client | Its accounting; Codex as a second client |
| Cases where one agent is better | The two arms, three tasks | - |

The small host proves nothing about bantamkit. Not proven until the same scripts run there through its `createHost()`: its verifier registry, its detection of stale evidence and its cleanup. By the owner's decision that does not keep #64 open.

## 8. Files, signatures and units

All plain functions. Nothing imports `src/` but the tests; the playbooks take the public entries from the tarball of ex-workflow, as the small host does. New rows only in new files: neither unit edits a file of the other, and neither edits `src/`.

### I64-2 (sonnet, 250k): `scripts/adlc-pilot/playbooks/{verify,review}/`, `test/adlc-playbooks.e2e.test.ts`

```ts
// verify/task.mjs: a task as a package of its own, from git objects (section 3 of the pilot)
taskFiles(o: { repo: string; commit: string; entry: string }): Map<string, string>;   // closure of the imports; a bare import is refused
writeTask(o: { id: string; files: Map<string, string>; entry: string; dir: string }): { tree: string };   // tree id; one commit, no history
// verify/tarball.mjs
packAndUnpack(o: { checkout: string; out: string; node: string; npm: string }): { sha256: string; root: string } | { inconclusive: string };
// verify/harness.mjs
runHarness(o: { root: string; sha256: string; task: string; cases: Case[]; caseMs: number }): Promise<HarnessResult>;
harnessDigest(files: string[], versions: { node: string; npm: string }): string;
interface Case { id: string; run(pkg: unknown): void | Promise<void> }                 // throws when red
// verify/red-first.mjs
redFirst(o: { base: HarnessResult }): { ok: true; ref: string } | { ok: false; reason: string };   // only `failed` is red; `inconclusive` is not
// verify/verified.mjs
verifiedJob(o: { task: Task; harness: string; host: string; arm: "single" | "verified" }): Job;    // state, options, wrap
runVerified(host: Host, job: Job, limits: Limits): Promise<PlaybookRecord>;
// review/brief.mjs
reviewBrief(o: { acceptance: string[]; base: string; subject: string }): string;       // no notes of the coder
readVerdict(handoff: unknown): { verdict: "done" | "rework"; criterion?: string } | { invalid: string };

interface Limits { coderStarts: 3; reviewerStarts: 3; tokens: number }
interface Task { id: string; tree: string; entry: string; acceptance: string[]; cases: Case[] }
interface PlaybookRecord {
  task: string; arm: string; end: "done" | "stopped" | "waiting"; commit?: string; tarballSha256?: string;
  redAt?: number; firstDispatchAt?: number;                    // event positions
  starts: { coder: number; reviewer: number }; reworks: number; usage: Usage[]; stateSha256: string; reason?: string;
}
```

Also: verifiers of the tasks T1 to T3, the held-out cases of the **arena**, their planted wrong fixes, and `pack-and-load`.

The test in `test/` runs in the normal gate, so it uses the fake host, scripted workers and a task of two small files written in the test. It covers V1 to V12 where no real process is needed, `packAndUnpack` with a stand-in for npm, and that `redAt < firstDispatchAt`. It takes under 5 s and starts no jail. What needs the jail is a `*.case.mjs` run by hand on the small host.

### I64-3 (sonnet, 250k): `scripts/adlc-pilot/playbooks/arena/`, `test/adlc-arena.e2e.test.ts`

```ts
// arena/justified.mjs
arenaJustified(o: { strategies: string[]; measure?: string; correctness?: string; budgetTokens: number; needTokens: number }): { ok: true } | { ok: false; missing: string[] };
// arena/rivals.mjs
rivalBriefs(o: { common: string; strategies: { id: string; line: string }[] }): { commonSha256: string; briefs: Record<string, string> };
arenaJob(o: { base: string; harness: string; rivals: string[]; budgets: Budgets }): Job;
settleRival(o: { id: string; receipt: Receipt; measured: HarnessResult }): Promise<void>;     // Y5, Y6
// arena/measure.mjs
countCalls(sort: Sort, seeds: number[]): { total: number; byKind: Record<string, number>; right: boolean };
eligible(o: { rival: HarnessResult; against: HarnessResult; minGain: number; maxWorse: number }): { passed: boolean; why?: string };
// arena/merge.mjs
mergeInJail(o: { repo: string; selected: string; target: string }): Promise<{ commit: string } | { conflict: string[] }>;
// arena/arena.mjs
runArena(host: Host, job: Job, o: { target(): Promise<string>; limits: Limits }): Promise<ArenaRecord>;
// arena/refs.mjs
refOf(kind: "exw-arena" | "exw-delivery", state: string, seq: number): string;
checkRefs(o: { arena: string; delivery: string }): { ok: true } | { ok: false; reason: string };

interface ArenaRecord {
  end: "integrated" | "no-winner" | "conflict" | "merged-red" | "stopped"; selected?: string; merged?: string;
  rivals: Record<string, { status: string; claimed?: number; measured?: number; why?: string; usage: Usage[] }>;
  targetBefore: string; targetAfter: string; stateSha256: string; deliverySha256?: string;
}
```

Also: the arena task and its harness, the **held-out** cases of T1 to T3, and their planted wrong fixes.

It uses `task.mjs`, `tarball.mjs`, `harness.mjs` and `runVerified` of I64-2 for the merged revision. Until those are merged it tests against the signatures above with a stand-in. Its test covers A1 to A9 on the fake host, with a real `git merge` in a temporary folder for A8 and A9.

**Both**: a guard has a red test (COMMON). `Host`, `Job` and `Receipt` are those of C3H-spec sections 10 and 12. No unit starts a real agent.

### I64-R (opus, 200k)

After the runs: reads code and records, counts the figures again from the raw records, and writes the result into the pilot report. It has seen none of the earlier units.

## 9. Limits

- The arms differ in two things at once, the verifier and the review. The pilot compares playbooks and cannot say which part did it.
- The coder sees the verifier and can write for it. The held-out cases are there to show that.
- Reviewer and coder may be the same model with the same blind spots. The engine compares role and actor, not models.
- The engine takes a binding with another harness after the start (report of #32, G1). The host keeps the binding out of reach of agents.
- Experimentation checks **roles** in `validate`; actors are compared only at the guarded gate.
- macOS only, as the small host.
