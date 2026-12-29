[Guide](README.md)

# The integrated runtime (experimental)

> **`@experimental`.** `ex-workflow/integrated` is in no release yet. Its names and shapes may change at any time, and it has only run against a fake host. That shows that its decisions hold. It does not show that any host enforces them.

The core plans work and records what you tell it. This entry also drives the host: it hands each assigned unit to your host to run, reads the receipt, records the result, and stops to ask a person when it does not know what happened. It never starts a run a second time by itself.

```ts
import { kanban } from "ex-workflow/kanban";
import {
  answerPending,
  fileStore,
  nodeClock,
  nodeDigest,
  nodeIds,
  runIntegrated,
  type HostPorts,
  type IntegratedOptions,
} from "ex-workflow/integrated";

// yours
declare const host: Pick<HostPorts, "runner" | "receipts" | "facts">;

const ports: HostPorts = {
  store: fileStore(process.cwd()), // for a drive job: fileStore(root, { methodology: "drive" })
  clock: nodeClock(),
  ids: nodeIds(),
  digest: nodeDigest(),
  ...host,
};

const options: IntegratedOptions = {
  methodologyAt: () => kanban(),
  trustedHosts: ["my-host"],
  evidence: "none", // no guarded gate
  policy: { actions: {} }, // no action needs a grant
  facts: () => ({}),
  startGrant: () => undefined, // no run needs a grant before it starts
  actorFor: (_item, role) => `agent-${role.id}`,
  modelFor: () => "my-model",
};

const result = await runIntegrated(ports, options);
if (result.status === "waiting") {
  // show result.pending[0].question to a person, then pass on their word
  await answerPending(ports, options, {
    pendingId: result.pending[0]!.id,
    decision: "approve",
    by: "human",
    note: "",
  });
}
```

`runIntegrated` returns `done`, `waiting` (a person has to answer), `idle` (nothing can start: read `skipped` and `problems`) or `stopped` (your `AbortSignal` fired). Read `problems` with every status, not only with `idle`. To go on after an answer, call it again.

## The calls

| Call | What it does |
|---|---|
| `runIntegrated` | the loop: recover, plan, start, read receipts, until it cannot go on |
| `recoverIntegrated` | only the recovery step, for one holder id |
| `answerPending` | the word of a person on an open question. A gate takes it only from `human`; approving a grant needs `expiresAt`. If the answer to this call was lost, call it again: a refusal that says `was answered`, with the same decision and name, means that the word was saved |
| `cancelAttempt` | asks the host to stop one attempt |
| `requestEffect`, `authorizeEffect` | a run asks for a privileged action, and the host asks for a permit just before it does it |
| `revokeGrant` | takes a grant back; says whether something had already started |
| `verifyAgain` | on a person's word, a second run that checks an item that waits at a gate |
| `recordArtifact` | tells which commit and artifact an item stands for now, for example after a merge |
| `fileStore`, `nodeClock`, `nodeIds`, `nodeDigest` | ready-made ports for Node |

## What your host must provide

`fileStore`, `nodeClock`, `nodeIds` and `nodeDigest` cover the store, clock, ids and digest. The rest is yours.

**`runner`** (`start`, `status`, `cancel`, `capacity`)

- Store a start under its key before anything runs. The same key with the same input starts nothing (`exists`); with another input it is `key-conflict`.
- A cancel of an attempt that you do not know seals its key, durably: a later start is refused.
- Keep the table of keys, fences and seals over restarts and crashes. It has one `tableId`; a new or restored table gets a new one. Refuse an order with another `tableId`, and a fence lower than one you have seen.
- Keep "I do not know" (`unknown`), "this table never saw the key" (`absent`) and "cannot be reached" (throw) apart. An entry that you lost is `unknown`.
- Answer each call within a third of the lease, 40 s by default. `start` answers when the order is stored, not when the run has ended.
- A cancel for the same attempt may come again, also after you have answered it.
- A run stops when it is cancelled or passes its deadline. Its workspace is confined, and a reviewer cannot see the author's.

**`receipts`** (`pending`, `read`, `acknowledge`)

- One receipt for each attempt, durable before the run counts as finished, and kept until it is acknowledged.
- You, not the agent, inspect the final commit and artifact digest, also after a crash.
- `observedAt` comes from the clock that you pass as `clock`. If the clock of the runner is ahead of it, a good run is refused as `stale-evidence`, and a person is asked.
- Usage comes from your own meter. When you have none, report `unknown` with a reason, never 0.
- Evidence names the attempt, commit, artifact, harness and verifier as you saw them. The agent cannot write these fields.

**`facts`**

State what your adapter really does, computed by the adapter and not set by the caller's configuration. The runtime refuses a host without `idempotentStart`, `fencing` and `durableReceipts`. When `policy` names actions, `grants` must be `enforced`, unless you set `advisory: true`.

**Effects and people**

- Call `authorizeEffect` immediately before every privileged effect, with facts that you saw yourself. No permit, no effect. Never repeat an effect that has started, and report what became of it in the receipt.
- List every path to an effect that you cannot intercept. If there is one, `grants` is not `enforced`.
- Keep broad credentials out of the agent's context, environment, trace and logs.
- Show a person the questions of `RunResult.pending`, not those of `state.pending`: only the first ones say when a grant is `advisory`, that is, when your host does not enforce the answer.
- Pass the name `human` only for a person that you have authenticated. The runtime cannot check it.

## A guarded gate that refuses, and an edit

When a guarded gate refuses a finished run, the question is about that gate. Approve asks the gate again and starts nothing; while it refuses you get `engine-refused` with the reasons. Call `verifyAgain` for a new look, or answer with `again: true` to pay for a new run. `verifyAgain` works in Scrum with an open iteration and in Kanban, not in `drive`. A run does not start while the plan of its item does not hold: record a new plan or give the right binding.

After an edit of the item a run that works takes no new effect; let it end or cancel it.

## Limits

- A fake host proves decisions, not enforcement.
- An effect that has started is not undone. The runtime says that it does not know, and asks.
- If a person approves "plan it again" while an old run that cannot be reached is still alive, two runs can be at work. The question says so, and the old one is fenced when the host answers again.
- If the state is restored from an older copy, runs launched since then are unknown to it. Their receipts match no attempt and are not acknowledged. A person has to look at them.
- In `drive`, a run that was charged as unknown and is later known never to have started keeps its charge.
- In `drive`, a run that a person moved out by hand and started again by hand, both before the runtime looked, cannot be closed in the books of the job: it is `left` and asked about.
- A run that was alive when its host lost the table goes on unseen: nothing reaches it, and its receipt is lost.
- A run that costs more than its reservation can pass the budget. It is charged and stops the next admission.
- In `drive`, an open question without an item stops every new unit until it is answered. A question about a grant does not.
- An item with an open blocker is not started, also when a person moved it by hand: `problems` names the blocker. Its gate cannot be approved before that is cleared. Clear it with `clearBlocker` or `exwf unblock <item>`.
- A queued attempt holds its place and its reservation while a person thinks.
- A gate that was passed without trusted evidence is found afterwards. A plain `decide()` cannot be prevented.
- `exwf next` on the same state starts items that this runtime does not supervise. It leaves them alone. A "no" to the start of an item that somebody has started by hand meanwhile is refused, and has to be given again.
- The tests of this repository run a part of the crash and race orders each time. `ADLC_SWEEP=full pnpm test` runs all of them and takes minutes.
- The runtime is for Node. There is no Python version of it.
