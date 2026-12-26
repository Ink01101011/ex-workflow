[Guide](README.md)

# Quick start: drive

Use `drive` when one job splits into many units that depend on each other and run at the same time. It hands out the units that may run now, keeps the books on every run, and closes the job only when nothing is owed.

<picture>
  <source media="(prefers-color-scheme: light)" srcset="https://raw.githubusercontent.com/Ink01101011/ex-workflow/main/docs/img/drive-split-and-join-light.png">
  <img src="https://raw.githubusercontent.com/Ink01101011/ex-workflow/main/docs/img/drive-split-and-join.png" alt="How drive runs a job: one job with one goal is split into units with dependencies and claimed paths. Ready units that share no path may run side by side; a unit with an open dependency, or one that wants a path a running unit has claimed, waits until it is freed. Finished units go to a review, planned or opened by a rule, by someone who is not the author. The job closes when nothing is owed." width="700">
</picture>

`drive` splits one job into units, runs the ready ones side by side unless they claim the same path, has finished units reviewed by someone who did not work on them when a review is planned or a rule opens one, and closes the job only when nothing is owed.

```ts
import { init, next, complete } from "ex-workflow";
import { drive } from "ex-workflow/drive";

const m = drive();
let { state } = init({ methodology: m, config: { concurrency: 2 } });
state = m.ceremonies["open"]!(state, {
  by: "planner",
  job: { id: "search", goal: "Ship product search" },
  units: [
    { item: { id: "API", title: "search API" }, unit: { touches: ["src/api"] } },
    { item: { id: "UI", title: "search box", dependsOn: ["API"] } },
  ],
}).state;

const { state: s2, briefs } = next(state, m); // one brief: API. UI waits for it
// run each brief with your agent, then:
// state = complete(s2, m, handoff, accounting).state;
// ... and when every unit is done or dropped:
// state = m.ceremonies["close"]!(state, { by: "planner" }).state;
```

[The full example](../../scripts/example-drive.ts) is synthetic and runs a job to its end: a preview, two units that claim the same path, a question that a person answers, a unit that is released and dropped, and two reviews.

```sh
pnpm exec tsx scripts/example-drive.ts
```

```
would start: API
  INDEX is skipped: it wants "src/api/index.ts", and "src/api" is claimed (held by "API")
started: API
started: INDEX, UI
started: UI, DOCS
started: review-1
started: review-2
job completed: 27200 tokens, 7 runs
```

The seven runs are six reports of 1,200 tokens and one released run, charged at the planner's guess of 20,000.

**Roles.** `planner` opens, steers and closes the job. `implementer` does units. `reviewer` reviews them. A unit without a role goes to `implementer`, a review to a role that worked on none of its units. **Stages:** `ready` → `work` → `done`. **One state holds one job**, and the job's budget is the budget of its one iteration.

**The job and its units.** `job` is `{ id, goal }` and optionally `done`, `constraints`, `repo`, `files`, `next`, `notes`, `do_not`, `models` (role to allowed models), `workspace_root`, `checks`, `close_checks` and `done_rows`. A unit is `{ item, unit? }`: `item` as for `addItem`, and `unit` with any of:

| Field | Meaning |
|---|---|
| `brief_path`, `verify` | the file with the full brief; the command that shows the unit is finished |
| `irreversible`, `prove` | written into the brief; they enforce nothing, a gate does |
| `touches`, `touches_scope` | paths the unit changes. A running unit claims them; with scope `job`, units that share one branch may share paths |
| `slot` | `heavy`, `light` or `alone` (nothing runs beside it) |
| `estimate` | `{ tokens?, durationMs? }` for all runs of the unit |
| `workspace` | `[{ path, kind }]`, kind `temp`, `build`, `worktree` or `evidence` |
| `checks` | names from `job.checks` that must pass before the unit is done |
| `reviews` | ids of the units this unit reviews |

`driveBrief(state, brief)` adds the job and the unit to a brief as data. A plain brief already carries them as `invariants`.

**Facts.** The engine measures nothing. Pass what the host measured to `drive()`, and build a new one for each call that needs fresh facts: `drive({ now, tree, freeDiskBytes, freeMemoryBytes, idleCpuPercent })`. `tree` is the hash of the tree the call is about. A limit that is configured but whose fact is missing holds the unit back.

**Before you start.** `preview(state, m)` shows what `next()` would start. A unit that may not start is in `skipped`: `entry-policy` (held by a claim, a slot, the machine, the disk or a review rule; the detail names who), `wip` (the job's `concurrency`), `budget`, or `dependency` (a unit that `dependents: "keep"` left waiting). `report().claims.held` lists held units as data.

**When a run does not finish.** `partial` and `blocked` work as in every methodology. `escalate` creates a question, and only its unit waits. An agent can answer it as a unit, or a person with the ceremony `resolve`. A follow-up may not be a question: a worker asks with `escalate`. `release {item, reason}` takes back a unit whose worker is gone. Its late handoff is refused when it gives the `run` of its brief, or when the new run names another agent (ceremony `assign`). `drop {item, reason, dependents?}` drops one: when open units wait for it you must say `release`, `drop` or `keep`, for all or per id. A running unit is released first. A review goes with its last unit. No unit or follow-up can be added behind a dropped one.

**Usage.** The accounting line of `complete()` names the item and the role of the handoff, and may carry `run: { agent_id?, basis?, scope?, split?, toolUses?, waitedMs?, note? }`. With `scope: "cumulative"` the figures are the agent's total so far, and only the new part is counted. Usage that is unknown is shown as `"unknown"` and charged at the unit's estimate, or the planner's guess.

**Disk.** The engine deletes nothing. `report().workspace.remove` is the list of paths that may go. Before you delete one, check on the machine: it lies really below the root, it is not a link, nothing uses it, it holds nothing unsaved, and a worktree is clean and merged. Then report it with `cleanup`, as `removed` or as `kept` with a reason. A dropped unit that never ran is in the list with its `temp` and `build` paths. A kept path leaves the list; to try it again, take the list from `drive({ listKept: true })` and report `removed`. A `ref` that a unit hands off has at most 4,096 characters. A path that holds a kept one is listed after that one is reported removed. Do all of this under the lock that guards your `next()`.

**Reviews.** With `config.review`, a review unit `review-<n>` opens by itself for finished units without one. You can also plan one with `reviews`. The reviewer must not have worked on those units. Each finding is a follow-up whose `affects` names one of them; a review has no `rework`.

**Close.** `close` refuses, and names everything, while a unit is open, a decision is pending, a workspace path is neither removed nor kept, a close check has not passed on `tree`, a row of the definition of done is not met, a lesson or `brought_nothing` entry is not answered (with `checks.feedback`, or not given), or a configured review rule has a finished unit without review. `close {cancel: true, reason}` closes anyway, except while a unit runs: release the running units first.

**Keeping the state.** The file adapter and `exwf` refuse a `drive` state. Store it as JSON and check it with `driveStateSchema` from `ex-workflow/schema`. To use the registry, call `registerMethodology("drive", drive)` first.

**A job that began elsewhere.** `importDrive` from `ex-workflow/drive-import` builds the state as if `drive` had run the job so far:

```ts
import { importDrive } from "ex-workflow/drive-import";

const { state, notes } = importDrive({
  job: { id: "search", goal: "Ship product search" },
  units: [
    { item: { id: "API", title: "search API" }, status: "done" },
    { item: { id: "UI", title: "search box", dependsOn: ["API"] }, status: "todo" },
  ],
  runs: [{ item: "API", endedAt: "2026-01-05T09:00:00Z", tokensIn: 1000, tokensOut: 200, durationMs: 60_000, model: "my-model" }],
  now: "2026-01-06T09:00:00Z",
});
```

It also takes `config`, `budget`, `agreements`, `handoffs`, `lessons`, `questions` and `by`. A unit's status is `todo`, `blocked`, `done` or `dropped`; a unit that was running is `todo`. A run without tokens has unknown usage and is charged nothing. `notes` says what was assumed or changed. It gives a state or refuses; it never gives half of one.

Keys and defaults: [Configuration](configuration.md#drive-driveconfig). Inputs of each ceremony: [Ceremonies](ceremonies.md).
