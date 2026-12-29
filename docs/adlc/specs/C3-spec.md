# C3 spec — the integrated runtime on host ports (ex-workflow #62)

Issue: [ADLC C3 (#62)](https://github.com/Ink01101011/ex-workflow/issues/62), body and comment of 2026-12-27. Charter: design spec section 31, with the amendment 31.5. Contract: section 32 and `docs/adlc/specs/B2-spec.md`. Beside it: `docs/adlc/specs/C5-spec.md` (#61, merged on `feat/adlc-c5` at `4cf8b63`); where the two meet, C5 wins, and its names are used here as they are. The ports will be implemented by bantamkit [#374](https://github.com/Ink01101011/bantamkit/issues/374), [#376](https://github.com/Ink01101011/bantamkit/issues/376) and [#377](https://github.com/Ink01101011/bantamkit/issues/377). Branch `feat/adlc`, written on `c3c9ebe`.

This spec is the binding authority for units C3-M and C3-1 to C3-9. Experimental and opt-in. Everything here is provable on a fake host only; that is never called enforcement evidence, and #62 stays open until C3-H passes on a real host.

## Words

- **Attempt**: one host execution. **Dispatch**: the state write with `next()`; the attempt exists as `issued`. **Queued**: `issued`, waiting for an approval to start. **Launch**: the write that moves it to `running`; without an approval it is the same write as the dispatch. **Start**: the call to the host after it.
- **Work attempt**: dispatched by `next()`. **Verify attempt**: asked for by a person while the item waits at a gate (section 7); it moves no item.
- **Grant**: an authorization record of C5. **Start grant**: allows the launch. **Effect grant**: allows one privileged action inside the run.
- **Decision**: a pure function from the loaded state to a new state and an answer. **Shell**: the code that loads, calls a decision, saves, and talks to the host.
- **Person's word**: a `pending.decided` event whose `by` is not a role id of the state, not `system` and nobody known to have worked on the item (`personProblems`), or a call of `verifyAgain` by such a name.

## 0. Decisions

| ID  | Decision                                                                                                                                                                                                                                                                                                                                                             | Reason                                                                                                                                                              | Refused                                                                                                                |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| D1  | `next()` runs first and creates the attempt as `issued`, with its reservation. A start grant is asked for this attempt, without `item`. The launch consumes it and moves the attempt to `running` in one write.                                                                                                                                                      | C5 D16, D18 and D19: a grant names an attempt that exists, of an item in progress, in its present run.                                                              | Asking before `next()`: there is no run the grant could be bound to. Asking with `item`: the engine then ends the run. |
| D2  | Every run that ended, or may have run, is booked with `complete()`: the agent's handoff when it is accepted, else a handoff made by the runtime with verdict `partial`.                                                                                                                                                                                              | One accounting line and one charge in every methodology, through one engine function.                                                                               | `releaseItem`: outside `drive` it charges one turn and no tokens, so an unknown run would be free.                     |
| D3  | Unknown usage is booked as the whole reservation, on a line marked `estimate: true`; the ledger keeps `kind: "unknown"`.                                                                                                                                                                                                                                             | It is not free, and it is visibly not measured.                                                                                                                     | A line of 0 tokens; no line.                                                                                           |
| D4  | A work attempt that ended any other way than an accepted completion leaves its item `awaiting_human` with one decision, raised in the same write. A run that a guarded gate refused gets the question of D18.                                                                                                                                                        | A crash, a timeout and a cancel can all leave half a side effect.                                                                                                   | Going back to `todo`: the next plan would run it again with nobody asked.                                              |
| D5  | Only an attempt that never started may be replaced without a person: one that is still `issued` (no start was ever sent), or one the host has _sealed_, at most 3 times in a row for an item. The replacement goes through `next()` as a new dispatch.                                                                                                               | It never ran, so nothing runs again. One planner.                                                                                                                   | `retryAttempt`: a second way to start work beside the planner. It stays in the contract, unused here.                  |
| D6  | A lease is the right to supervise, not a sign of life. Takeover never starts anything.                                                                                                                                                                                                                                                                               | Clocks and pauses can then cost time, never a second run.                                                                                                           | "Lease over, so the run is dead."                                                                                      |
| D7  | The compare-and-swap value is an opaque digest of the whole state.                                                                                                                                                                                                                                                                                                   | Every writer is seen, also `exwf` and SDK code that knows nothing of this runtime, and also a write without an event.                                               | The last event `seq`: `writeExt` does not move it.                                                                     |
| D8  | Refused reports and denied uses are events (`attempt.refused`, `authorization.denied`), as C5 section 11 asks; at most 8 of them for an attempt, after that only a count. Every other attempt change is in the record only.                                                                                                                                          | The audit of a refusal must survive; an agent that repeats a refused call must not fill the log.                                                                    | An event for each attempt change: the record already says it.                                                          |
| D9  | `iteration.spent` and `state.accounting` are the one authority on cost. The B2 ledger says which attempt holds or caused what.                                                                                                                                                                                                                                       | One number to read; `correctAccounting` keeps working.                                                                                                              | Budget admission from the ledger's own totals.                                                                         |
| D10 | One call answers every open decision: `answerPending`. For an authorization it uses `issueAuthorization`, for all others `decide()` with the guarded methodology. A plain `decide()` (`exwf decide`) still answers the questions of this runtime.                                                                                                                    | C5 D17 and D44: a plain `decide()` issues no grant and does not check trusted evidence.                                                                             | A second approval queue; reading a plain decision back as a grant.                                                     |
| D11 | The host observes the final commit and artifact digest itself and puts them in the receipt, apart from the report. They become the subject (`recordSubject`) before the report is checked.                                                                                                                                                                           | The check of evidence against an expectation taken from the same evidence would prove nothing.                                                                      | Expectation taken from the report.                                                                                     |
| D12 | No host call happens inside the state lock.                                                                                                                                                                                                                                                                                                                          | The lock may be taken over after 60 s; a host call has no such bound.                                                                                               | Holding the lock from intent to start.                                                                                 |
| D13 | Dispatch and attempt ids come from the host's id source, not from counters in the state.                                                                                                                                                                                                                                                                             | A state restored from an older copy would count the same ids again and receive old receipts as new results.                                                         | `d-<n>`, `d-<n>.a<m>`.                                                                                                 |
| D14 | On an interrupt the runtime lets go: no new launches, leases given up, runs go on. `onInterrupt: "cancel"` is opt-in.                                                                                                                                                                                                                                                | The host still has the runs, and the next runner takes them over at once.                                                                                           | Cancel by default: it throws away paid work.                                                                           |
| D15 | An effect grant is consumed in its own state write, immediately before the effect.                                                                                                                                                                                                                                                                                   | C5 D24: a revoke during a long run must count.                                                                                                                      | Consuming all grants at the launch.                                                                                    |
| D16 | Verification while an item waits at a gate is an attempt outside `next()`, only on a person's word. It gives evidence and is charged; it can move nothing.                                                                                                                                                                                                           | C5 N58: evidence can go stale while the question is open, and then only a rejection leads out.                                                                      | `next()`: it does not offer a waiting item. Verifying by itself: that would spend without being asked.                 |
| D17 | The runtime wraps the methodology with `withTrustedEvidence` itself. An operator who wants no guarded gate writes `evidence: "none"`.                                                                                                                                                                                                                                | Nobody can forget the wrapper; its absence is a choice somebody made.                                                                                               | Trusting the caller to pass a wrapped one.                                                                             |
| D18 | (Planner, 2026-12-28, #62, unit D1-9; changes D4.) When a guarded gate refuses the handoff of a run that says it is finished, the question is one of that gate, not "plan it again". Approve asks the gate again and starts nothing. `verifyAgain` works there. Only the explicit answer `again: true` plans the item again. `drive` keeps D4: it has no stage gate. | A new run meets the same gate: each approval started one more paid run with the same end. No gate was approved there; the approval was an explicit "plan it again". | Asking the gate inside `next()`: the planner would spend a run to find out.                                            |
| D19 | (Planner, 2026-12-28, #62, unit D1-9; changes section 7 and X46.) `verifyAgain` works in Kanban. That is decided by the methodology, not by an empty list in the state.                                                                                                                                                                                              | Kanban has no iterations at all, and its ordinary runs are booked the same way: one accounting line, one ledger line, one reservation.                              | Taking no iteration in the state as the sign: Scrum between two sprints would run for free.                            |
| D20 | (Planner, 2026-12-28, #61, unit D1-10.) A running attempt gets no new effect grant once its brief or its profile is another text than the one it began on. A start grant is not touched.                                                                                                                                                                             | An approval for the new text would serve work that began on the old one.                                                                                            | Asking the person with a note: the text they approve is still not that of the work.                                    |
| D21 | (Planner, 2026-12-28, #62, unit D1-10.) The cap of a role (`maxConcurrent`, by resource class) counts runs that work and checks of `verifyAgain` together, in both orders and in every methodology.                                                                                                                                                                  | A check takes the same machine or licence as a run. The planner of the engine sees only items at work, and a check moves no item.                                   | A cap of its own for checks: two runs would share one place.                                                           |

Facts about the engine that D1 to D5 rest on, observed on `c3c9ebe` with `drive`, `scrum` and `kanban` (C3-2 and C3-4 turn each into a test):

- `next()`, then `raisePending` without `item`: the item stays `in_progress` in the same run, and an answer moves and charges nothing. In `drive` no other unit is offered while such a decision is open.
- `complete(partial)` with an estimated line, then `raisePending`, then approve or reject, charges once: tokens and one turn. Both answers of a non-gate decision return the item to `todo`.
- `correctAccounting` on that line moves `spent` to the measured figures and removes the estimate mark.
- `returnToQueue` charges nothing and writes only an `item.transition`; the next dispatch counts as a new run. `raiseBlocker` after it gives `blocked`, also without a charge.
- `synthesizeBrief` gives a brief for an item that is `awaiting_human`, while `preview()` does not offer it.
- Three single `next()` calls in Scrum admit 3 × 700 tokens into a sprint of 1,200: outside `drive` and `experimentation` the planner does not count what is in flight.
- `cancel` in Scrum returns running and waiting items to `todo` and drops their open decisions, with no `item.released` event.
- The file adapter refuses a `drive` state (documented; its schema names five methodologies).

## 1. Ports (`src/integration/ports.ts`)

Types only, no value. Structural: a host passes any object of this shape.

```ts
export type Revision = string; // opaque; compared for equality only
export interface Loaded<N extends string = string> {
  state: WorkflowState<N>;
  revision: Revision;
}
export type SaveAnswer = { kind: "saved"; revision: Revision } | { kind: "conflict" };
export interface StateStorePort<N extends string = string> {
  load(): Promise<Loaded<N>>;
  save(state: WorkflowState<N>, expected: Revision): Promise<SaveAnswer>;
}
export interface ClockPort {
  now(): Timestamp;
  /** resolves when the time is over, and at once when the signal is aborted */
  wait(ms: number, signal?: AbortSignal): Promise<void>;
}
export interface IdPort {
  next(kind: "run" | "dispatch" | "attempt" | "holder"): ContractId;
}
export interface DigestPort {
  sha256(text: string): Digest;
}

export interface StartOrder {
  envelope: DispatchEnvelope;
  /** `envelope.reservation.key`: the idempotency key */
  key: string;
  fence: number;
  /** the model the run is asked to use */
  model: string;
  lane: "enforced" | "advisory";
  /** `CapabilityFacts.tableId` when the launch was decided; a host with another one refuses (`fenced`) */
  tableId: ContractId;
}
export type StartAnswer =
  | { kind: "started" }
  /** the key is known with the same input digest; nothing new was started */
  | { kind: "exists" }
  /** not started, and sealed: it never will be */
  | {
      kind: "refused";
      why: "busy" | "fenced" | "unsupported" | "denied" | "key-conflict";
      message: string;
    };
export type RunStatus =
  | { kind: "running" }
  | { kind: "finished" }
  /** this table never saw the key; a start may still be on its way. Lost, and known to be: `unknown` */
  | { kind: "absent" }
  | { kind: "fenced" }
  | { kind: "unknown"; message: string };
export type CancelAnswer =
  /** sealed: a later start with this key is refused */
  | { kind: "never-started" }
  | { kind: "stopping" }
  | { kind: "finished" }
  | { kind: "fenced" }
  | { kind: "unknown"; message: string };
export interface RunnerPort {
  capacity(): Promise<number>;
  start(order: StartOrder): Promise<StartAnswer>;
  status(ref: AttemptRef, fence: number): Promise<RunStatus>;
  cancel(ref: AttemptRef, fence: number, reason: string): Promise<CancelAnswer>;
}

export interface Receipt {
  /** an ExecutionReport as untrusted JSON */
  report: unknown;
  /** what the host itself found when the run ended (D11) */
  artifact?: { hostId: string; commit: CommitId; artifactDigest: Digest };
  /** repository paths the evidence depends on; missing means every path (C5 D38) */
  scope?: string[];
  /** what became of each permitted effect, by its key; one that is missing is unknown */
  effects?: Record<string, "done" | "failed" | "unknown">;
}
export type ReceiptAnswer =
  | { kind: "none" }
  | { kind: "receipt"; receipt: Receipt }
  | { kind: "lost"; message: string };
export interface ReceiptPort {
  /** ended attempts of the run whose receipt was not acknowledged */
  pending(runId: ContractId): Promise<AttemptRef[]>;
  read(ref: AttemptRef): Promise<ReceiptAnswer>;
  acknowledge(ref: AttemptRef, receipt: Digest): Promise<void>;
}

export type Enforcement = "enforced" | "advisory" | "unsupported";
export interface CapabilityFacts {
  hostId: string;
  /** made once together with the host's table of keys, kept with it, and never used again */
  tableId: ContractId;
  kind: "real" | "fake";
  contractVersions: number[];
  idempotentStart: boolean;
  /** refuses a call that carries a lower fence than one it has seen for the attempt */
  fencing: boolean;
  /** `cancel` of an absent attempt seals it */
  seals: boolean;
  durableReceipts: boolean;
  /** every path to a privileged effect asks `authorizeEffect` first */
  grants: Enforcement;
  /** worker and reviewer run in separate, confined workspaces */
  isolation: Enforcement;
  usage: "actual" | "estimated" | "none";
}
export interface HostPorts<N extends string = string> {
  store: StateStorePort<N>;
  clock: ClockPort;
  ids: IdPort;
  digest: DigestPort;
  runner: RunnerPort;
  receipts: ReceiptPort;
  facts(): Promise<CapabilityFacts>;
}
```

| Method                                   | Fails how                          | Unknown looks like                    | What the runtime does                                                                                                                                                                   |
| ---------------------------------------- | ---------------------------------- | ------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `store.load`                             | throws: missing, malformed, locked | -                                     | Stops; nothing is assumed.                                                                                                                                                              |
| `store.save`                             | `conflict`: nothing written        | throws: it may be written             | Conflict: load again and decide again, at most 20 times. Throw: the same, at most 3 times; the next load shows whether it was written. A state is never saved twice from one decision.  |
| `clock.now`, `ids.next`, `digest.sha256` | sync, do not fail                  | -                                     | Every port method is called on its port, so a port may be a class. `ids.next` never returns an id twice. `now` is the clock that stamps `observedAt` in reports, or is not ahead of it. |
| `runner.capacity`                        | throws                             | throws                                | Counts as 0: no launch.                                                                                                                                                                 |
| `runner.start`                           | `refused`: sealed                  | throws or times out                   | Never called again for this attempt. `status` and `cancel` find out (section 3).                                                                                                        |
| `runner.status`                          | -                                  | `unknown`; throws means _unreachable_ | `unknown`: section 3. Unreachable: wait; after `unreachableMs` it counts as `unknown`.                                                                                                  |
| `runner.cancel`                          | -                                  | `unknown`; throws means unreachable   | As `status`. It may be called again.                                                                                                                                                    |
| `receipts.read`                          | throws: unreachable                | `lost`: it ended, nobody knows how    | `lost` ends the attempt as unknown.                                                                                                                                                     |
| `receipts.acknowledge`                   | throws                             | -                                     | Ignored; `pending` lists it again.                                                                                                                                                      |
| `facts`                                  | throws                             | -                                     | No launch. Recovery and ingest go on.                                                                                                                                                   |

**Required facts.** No launch unless `idempotentStart`, `fencing` and `durableReceipts` are true and a contract version is common (`unsupported-host`). `tableId` must be there. `seals: false` is allowed: then "never started" cannot be known, and such an attempt is unknown. If the operator's options name a start grant or any policy action and `grants` is not `enforced`, the launch is refused, unless the operator set `advisory: true`; the attempt then carries `lane: "advisory"` for good. `hostId` gives no trust: `trustedHosts` is an option of the operator.

**Table of keys.** The launch stores `tableId` in the attempt and sends it in the order. A host whose table has another id refuses the order. In recovery `absent` and `never-started` prove something only when the present `tableId` is the attempt's; else the outcome is `unknown`. The facts are read _after_ the answer they vouch for: an id never comes back, so an equal id now was the id then. Read before, a table lost between the two calls would pass (variant `table-read-first`). `facts` throws: nothing is proven, wait as for an unreachable host. A host that lost single entries and knows it keeps its id, answers `unknown` for them and refuses their keys.

**Default store** (`src/integration/node-ports.ts`). `fileStore(root)` uses `loadState`, `saveState` and `withStateLock` as they are, so nothing changes for their present users.

- The revision is `sha256` of `JSON.stringify(withoutLegacyMirrors(state))` of what `loadState` returned. It is stable over a save and a load.
- `save` takes the lock, loads, compares, saves, then syncs the file and its folder. Without the sync a power loss could undo an intent whose run had started.
- `fileStore(root, { methodology: "drive" })` reads and writes the same path with `readRegular`, `parseJson`, `writeAtomic` and `driveStateSchema`, under the same lock. `loadState` and `exwf` go on refusing a `drive` state.

## 2. What is durable, and where

| Where                                                           | What                                                                                                                                               |
| --------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `.workflow/state.json`, engine fields                           | Items, decisions, evidence, `accounting`, `iteration.spent`: the authority.                                                                        |
| `state.ext.integrated`                                          | The record below. Optional: a state without it loads and runs as before.                                                                           |
| `state.ext["adlc-authorization"]`, `state.ext["adlc-evidence"]` | The two books of C5, written only by the functions of C5.                                                                                          |
| Host                                                            | Its table of keys, fences and seals; receipts until acknowledged; workspaces, transcripts, raw evidence. None of it says what an item's status is. |

There is no second checkpoint. A host that loses all its data costs a question to a person, never a wrong state.

```ts
// src/integration/record.ts
export interface Lease {
  holder: ContractId;
  token: number;
  until: Timestamp;
  /** its length when it was last written; a launch and an older release store none */
  ms?: number;
}
export type AttemptOutcome =
  | "accepted" // complete() took the handoff
  | "not-accepted" // it ended, and is known not to be a completion
  | "unknown" // nobody knows whether or how it ended
  | "cancelled" // stopped on request
  | "never-started" // sealed
  | "denied" // queued, then rejected, stale, revoked or expired
  | "verified" // a verify attempt whose report was accepted
  | "left"; // the item left this run by another hand
export interface Attempt {
  ref: AttemptRef;
  purpose: "work" | "verify";
  role: ContractId;
  actor: string;
  model: string;
  state: AttemptState;
  result?: AttemptResult;
  /** last change of `state`; a renewed lease does not move it */
  at: Timestamp;
  /** of C5's brief text and profile text, at the dispatch */
  inputDigest: Digest;
  profileRevision: string;
  /** `seq:<n>`, the last event when the dispatch was decided */
  workflowRevision: WorkflowRevision;
  run: number;
  lane: "enforced" | "advisory";
  /** the start grant that was asked for */
  startGrant?: ContractId;
  // from the launch on
  startedAt?: Timestamp;
  /** the host's table of keys the launch was made for */
  tableId?: ContractId;
  deadlineAt?: Timestamp;
  lease?: Lease;
  /** by effect key */
  effects?: Record<
    string,
    { grantId: ContractId; at: Timestamp; result?: "done" | "failed" | "unknown" }
  >;
  cancel?: { by: string; reason: string; at: Timestamp };
  // from the end on
  outcome?: AttemptOutcome;
  why?: string;
  receipt?: Digest;
  /** a receipt read after the end: booked as late usage, or only seen; either way it can be acknowledged */
  late?: Digest;
  /** its accounting line, 1-based among the lines of the item */
  line?: number;
  sealed?: true;
  /** the fence of the last try to seal it after its end, when it has no lease any more */
  sealToken?: number;
  pending?: string;
  answer?: { decision: "approve" | "reject"; by: string; at: Timestamp };
  /** refused reports, denied uses, and receipts after `late` with another digest; the first 8 are events (D8) */
  refused?: { count: number; digests: Digest[] };
}
export interface IntegratedRecord {
  v: 1;
  runId: ContractId;
  /** the highest fencing token ever given */
  fence: number;
  attempts: Record<ContractId, Attempt>;
  ledger: Ledger;
}
```

**Decision and shell.** What is written is decided by a pure function `(state, ...) => Decision`; the shell around it loads, saves and talks to the host. The decisions below are in files of their own, apart from the shells that need a timer: `bounded.ts` holds the ports with a time limit, and no file of the left column imports it, directly or through another. So these decisions also compile to Python, and `scripts/adlc-parity` runs the shared cases on both. `verify.ts` still holds its decision beside its shell, and has no shared case.

| Decision                            | Shell                                            |
| ----------------------------------- | ------------------------------------------------ |
| `limits.ts` (numbers, `freePlaces`) | `bounded.ts` (`boundPorts`, `waited`)            |
| `grants.ts`, `effect-rules.ts`      | `effect.ts` (`requestEffect`, `authorizeEffect`) |
| `cancel-rules.ts`                   | `cancel.ts` (`cancelAttempt`, `revokeGrant`)     |
| `launch.ts` (`planLaunch`)          | `dispatch.ts` (`dispatchReady`)                  |

**Growth.** One record and at most one ledger line per attempt, both kept for audit. `why` is cut at 300 characters, `refused.digests` holds 8 entries, and the lease goes when the attempt ends. An attempt is at most 2 kB with one effect. A heartbeat replaces, it does not add. So the state grows with executions, as `events` does.

**Malformed record** (wrong `v`, unknown key, a `running` attempt without a lease, an open attempt without a ledger line, a lease or seal token above `fence` or given twice, an attempt that was launched without `tableId`, a state, outcome and ledger line that contradict each other, an item that the state does not have): `invalid-record`, and the runtime writes nothing.

## 3. Order on disk

```
D  dispatch write: next() + attempt issued + reservation, and the request for a start grant if one is needed
L  launch   write: start grant consumed + attempt running + lease       (one write with D when no grant is needed)
S  start    host:  runner.start
E  effect   write: effect grant consumed + effect key; then the host does the privileged effect     (0..n)
R  receipt  host:  durable receipt
C  commit   write: subject + evidence + complete() + question + attempt ended + ledger
A  ack      host:  receipts.acknowledge
```

L is the one instant that decides revoke against run. E is the instant that decides revoke against each privileged effect (C5 section 5). Both are a compare-and-swap of the whole state.

| ID  | Crash window                                                 | On disk                                               | What the next runner can know                                                | It does                                                                                                                                                                   | It never does                  | Charged              |
| --- | ------------------------------------------------------------ | ----------------------------------------------------- | ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------ | -------------------- |
| W1  | before D                                                     | nothing                                               | nothing happened                                                             | plans as usual                                                                                                                                                            | -                              | 0                    |
| W2  | after D, before L                                            | `issued`, reservation held, request open or answered  | no start was sent                                                            | not answered: waits. Approved: `consumeAuthorization` checks everything again, then L. Refused: `denied`, back in the queue                                               | starts it without that check   | 0                    |
| W3  | during D or L (rename)                                       | the old state or the new one, whole                   | as W2 or W4                                                                  | as W2 or W4                                                                                                                                                               | -                              | -                    |
| W4  | after L, before S                                            | `running`, lease, reservation held, start grant spent | host: `absent`, and its `tableId` is the attempt's                           | takes the lease with a higher token, `cancel`: `never-started` seals it, and the `tableId` is still the same. Reservation released, item back in its queue, planned again | starts this attempt            | 0, no turn           |
| W5  | S sent, answer lost                                          | as W4                                                 | `running`, `finished`, or `absent` as W4                                     | `running`: supervises. `finished`: reads the receipt                                                                                                                      | calls `start` again            | by its outcome       |
| W6  | runs, or ended without a receipt; or the host lost its table | as W4                                                 | `running`; `lost`; `unknown`; `absent` or `never-started` from another table | `running`: waits. Else: ends it as `unknown` and asks a person                                                                                                            | runs it again; charges nothing | the reservation      |
| W7  | after E, before the effect is seen done                      | grant consumed, effect key stored, no result          | the host reconciles its effect by that key and reports it in the receipt     | refuses the same key again (`effect-replayed`). If the receipt does not say `done` or `failed`, a person is asked when the run ends                                       | permits it twice               | -                    |
| W8  | after R, before C                                            | as W4                                                 | receipt in `pending`                                                         | ingests it                                                                                                                                                                | asks the agent again           | usage of the receipt |
| W9  | during C (rename)                                            | all of C, or nothing of it                            | as W8 or W10                                                                 | as W8 or W10                                                                                                                                                              | writes a part of C             | once                 |
| W10 | after C, before A                                            | ended, receipt digest stored                          | the same digest                                                              | acknowledges, writes nothing                                                                                                                                              | completes or charges again     | 0 more               |
| W11 | after A                                                      | ended                                                 | -                                                                            | nothing                                                                                                                                                                   | -                              | -                    |

`seals: false` turns W4 into W6: it is unknown whether it ran. So does another `tableId`.

**Question to the person**, one text for every D4 end: `Attempt <id> of "<title>" (<item>) <why>. It may have changed things outside. Approve: plan it again. Reject: keep it stopped.`

After "things outside" it names the effects whose end is not known: `; nobody knows what became of "<key>", ...`, at most 5.

Words of the run stand in `<why>` only in quotes, after "the run reported" or in the refusal of its handoff: on one line, at most 200 characters.

When nobody saw it end (outcome `unknown`, or `left` without a receipt), the text also says, before "Approve": `Nobody could confirm that it stopped: it may still be running, and approving can then put two runs at work.`

- Approve: `decide()` puts the item back in its queue, and `next()` may start a new run.
- An evidence that names its author as the verifier: `<why>` says so, and that a new run meets the same refusal while the setup is the same.
- Reject: `decide()` does the same with a non-gate decision, so the runtime raises a blocker with the note as its reason. This happens before any plan in the next write.
- Gone without an answer (a sprint that is cancelled drops it), or answered by somebody who is no person: the runtime asks again before it plans, about the last work attempt only. While it is open, the item is no candidate: an open one that went on by hand is put back to `awaiting_human` for the same question before the plan. One at work by another hand is left alone (I15). An approval is stored at once. A rejection waits for the end of that run and then blocks the item before any plan; it is not stored before, or the item would start again. A question that has to be asked, again or for the first time, is asked when that run has ended.
- When an answer did not count, the new question is the same text and one more sentence at its end: whose answer it was, quoted, and why it did not count.
- Closed item (done or dropped): nothing to ask, and a question that is gone is not asked again.
- A question that is open when the item is closed, or a newer work attempt exists, stays open. Either word is stored, closes it, and changes nothing about the item.

**Question at a guarded gate** (D18), when the guard, or the gate of a job with a guard, refused the handoff: `Approve gate "<gate>" for "<title>" (<item>)? Attempt <id> <why>. It may have changed things outside. Approve: the gate is asked again, on the evidence it has then; no run starts. Approve with "again": plan it again. Reject: keep it stopped.` The first sentence is the one of the engine. It is a pending of kind `gate`; the item waits in the stage of the gate, and what the run produced is kept, for the gate asks for it. A `gate.resolved` that requires `human` is written before it, so a role cannot decide it with a plain `decide()` either.

- Approve: refused with `engine-refused` and the reasons while the gate refuses; the state stays the same byte for byte, and the question stays open. First the completion is tried in a state that nobody keeps and that has no new transition or event (the trial is no run: a move by nobody would leave the item without an independent reviewer), so all that the engine asks before its own question (exit policies, evidence of the gate, roles) is asked here too. Then `decide()` with the guarded methodology.
- The word is about what the question showed. After an edit of the item (the fields that evidence is about), a new plan or a new subject it is refused (`unsupported-transition`), and the next plan closes the question and asks a new one that names the change. A verification changes none of these.
- `again: true`: the question is closed as one about the run (no `gate.passed`), and the item goes back to its queue. Budget, limits, plan and grant are those of every start. It is refused with reject, while a verification of the item has not ended, and on every other question: a grant, a D4 question, a question of the engine, one that is answered or closed.
- Reject: one blocker, also when the gate says `return-to`; the item goes back to its queue when that is cleared.
- Gone without an answer: asked again at the gate, as long as the item has not moved to another stage; else as a D4 question.
- A handoff with `needs-review`: `attempt.review` keeps the wish, and the item gets the status `review` after the gate.
- A `decision` of an older release about such a run is answered as its text says.

**Start grant refused** (rejected, revoked, expired, or the brief changed; W2): the attempt goes `issued -> cancelled` with outcome `denied`, its reservation is released, its grant record is closed, and `returnToQueue` puts the item back. Nothing is charged. The next plan makes a new dispatch and asks for the brief as it is then. A _rejection_ also raises a blocker with the note, or the same question would come back at once. If a plain `decide()` closed the request, an approval leads to a new request for the same attempt (C5 D17), a rejection counts as one.

## 4. Leases, fencing and the state lock

| Topic                   | Rule                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Token                   | `fence + 1` at each launch, takeover and seal of an attempt; written with the lease in one save. Compare-and-swap makes two equal tokens impossible.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| Compare                 | Each decision that ends an attempt, renews it or records its seal takes `{ holder, token }` and refuses with `stale-lease` unless the stored lease is equal.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| Exceptions              | An `issued` attempt: nobody supervises it, and compare-and-swap decides who launches it. An attempt that ends as `left`. Asking for a cancel. Booking or marking the late receipt of an ended attempt. The seal of an ended attempt: it has no lease, so the new token is stored as `sealToken` before the call, and the seal is recorded only while `sealToken` is that token.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| Times                   | `leaseMs` 120,000. All leases of a holder are renewed in one write when a third of it has passed.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Takeover                | When `now >= until + skewMs` (30,000), or when the holder gave it up. A lease with `until` later than now + its length + `skewMs` was written by a clock ahead: it is taken only after this process has seen it unchanged (holder, token, `until`) for its length + `skewMs` by its own clock, for a live holder renews earlier. Without a stored length: `until - startedAt`. `recoverIntegrated` keeps no memory between calls: it never takes such a lease, and tells it as a problem each time. The run loop tells it once, as soon as it sees it. A takeover changes the lease only (D6), but after a clock ahead it also lowers `deadlineAt` to at most now + `attemptMs` and `cancel.at` to at most now, or a run that hangs is never stopped. The holder of a run does the same with its own attempt in each round (the clock of a person, or its own, was ahead): one write, only when something is later, and only with its token in the state that is replaced. |
| Clock skew              | A clock that runs ahead takes over early: the old holder gets `stale-lease`, the run goes on under the new one. A clock behind delays a takeover. Neither starts or ends a run, and two live runners do not take a lease from each other for ever: the one behind waits as long as the other one renews.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| Stalled holder wakes up | Its save is a `conflict`. It loads, sees another token, lets the attempt go. Its host calls carry the lower fence and are `fenced`. `fenced` while the lease in the state is still its own is another case: see "State restored".                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| State restored          | A lease is saved before the host hears of its fence. So when the host says `fenced` and the state, loaded again, still has our token, the state is an older copy. A receipt that is there is taken. Else the attempt ends as `unknown`, and the question says why.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| Run alive at takeover   | `status` says `running`: the new holder supervises it. The worker notices nothing.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| Holder id               | New for each process. A restarted process does not own its old leases.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |

**What the state lock covers**: one `load, compare, save` of `store.save`. It does not cover the time between a decision's load and its save (the revision does), nor any host call (D12).

**Lock taken over after 60 s while its holder still writes.** `writeAtomic` renames only while it holds a claim on its own lock. Either the rename came first, and the new holder loads the new state; or the lock is gone, and the save throws with nothing written. The slow process then loads and decides again. No new lock is added.

**Other writers.** `exwf` and SDK code under `withStateLock` do not know leases. Compare-and-swap keeps both changes. If one of them ends the item's run, the attempt ends as `left` (section 5), and if it was launched a person is asked: ending a run by hand is no word about running it again.

## 5. Accounting

| Topic                 | Rule                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Reservation           | The number the planner admits the item with: `tokensOf(item)`, else `estimateTokens` with the methodology's mode and fallback, rounded up to a whole token. Wall clock: `attemptMs`, default 3,600,000; it sets `deadlineAt`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Admission             | `next()` and `preview()` get the methodology through `withHeldTokens`: `reservedTokens` becomes the larger of the methodology's own value and the tokens the ledger holds, for queued, running and verify attempts. The larger, not the sum: both count the same runs.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| Known usage           | `usageToAccounting`. No start or end time in the report: `startedAt` and `observedAt` are used.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Unknown usage         | D3. Figures, also estimated ones, that the reporting trusted host does not attest are unknown usage. So are figures whose sum is no safe integer. Model: the one of the usage, else the one the attempt was asked to use, so `drive`'s model list can judge it.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Measured 0 tokens     | A line of 0 marked `estimate`, which the engine requires. In `drive`, whose book has no such run, it is unknown usage.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| Never started, denied | `release`: 0 tokens, no turn, no line.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| Verify attempt        | `complete()` cannot book it: the item is not in progress. A line is added to the item and charged, with one turn, to the iteration that carries it; unknown usage as D3. It is refused when its reservation does not fit in what is left after spent and held tokens.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| Late usage            | One rule, one function (`chargeLate`): **the first receipt that arrives after an attempt ended as `unknown` or `left` may replace the reservation it was charged, once; nothing is ever added.** It needs `actual` usage that the reporting trusted host attests. The accounting line is corrected with `correctAccounting` (in `drive` through its ceremony `usage`; measured 0 tokens as in the row below), the ledger line keeps its key and state and gets the reported usage, and the digest is stored as `late`. The item does not move. Usage that is `unknown` or `estimated` keeps the reservation, and that receipt was the first one: a second, different one changes nothing. A line that a person has corrected stays as that person left it; only the ledger gets the usage. A model that the job of `drive` does not allow is booked as the model that was asked for. In `drive`, 0 tokens or a closed job keep the reservation. Any other receipt of an ended attempt books nothing. |
| Sealed after its end  | A launched attempt that ended as `unknown` or `left` and was charged its reservation, and that the host then seals (same `tableId`): it never ran. Its line goes to 0 tokens and 0 duration and stays marked `estimate`, the ledger line becomes `released`, the same tokens go off the iteration that carries it, and an `accounting.corrected` event says so. The turn stays counted. `correctAccounting` refuses a line of 0, so the runtime does this itself, as it adds the line of a verify attempt. In `drive`, whose ceremony refuses 0 too, the charge stays (section 17).                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Item left             | An attempt that was still `issued` only releases its reservation. One that was launched raises the question of D4 in the same write, whatever ended the run (a release, a sprint cancel), unless the item is closed. When another hand is already at work on the item, the attempt ends as `left` and is charged now, and the question comes when that run has ended: a `left` attempt with a `startedAt` and without `pending` is owed one. Outside `drive`: a line of the reservation, marked `estimate`, is added and its tokens are charged to the iteration that carried the item; a turn too when no `item.released` event counted one. In `drive` its own book has charged the run; late usage goes through its ceremony `usage`. A run that another hand completed has the line of that completion and gets no second one. A run that the engine has not recorded yet (a blocker, a question) is recorded with the engine's own `item.released`, so its turn is counted once, now or later.  |
| Disagreement          | A person may correct a line later. `state.accounting` then wins; the ledger keeps what the runtime booked.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| Overrun               | A run may use more than it reserved. All of it is charged; the next admission sees it.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |

## 6. Decisions and shells

A decision reads no clock and calls no port; it gets `now`, ids and digests as arguments. It throws only what the engine throws for a broken configuration. `digest` is passed in as a function because it is pure.

```ts
// src/integration/record.ts
export type RefusalCode =
  | RejectionCode
  | "invalid-record"
  | "unknown-attempt"
  | "stale-lease"
  | "unsupported-host"
  | "engine-refused"
  | "effect-replayed"
  | "untrusted-pass"
  | "actor-conflict"
  | "over-budget"
  | "conflict";
export interface Refusal {
  code: RefusalCode;
  path: string;
  message: string;
}
export type Answer<T> = { ok: true; value: T } | { ok: false; refusals: Refusal[] };
/** `state` is absent when there is nothing to write. */
export interface Decision<T, N extends string = string> {
  state?: WorkflowState<N>;
  answer: Answer<T>;
}
export interface Hold {
  attemptId: ContractId;
  holder: ContractId;
  token: number;
}
/** As `Methodology<unknown, N>`, but its ceremonies are declared as a method: `kanban()` needs no cast. */
export type GivenMethodology<N extends string = string>;
/** Built for each decision, so that `drive` gets fresh facts. */
export type MethodologyAt<N extends string = string> = (now: Timestamp) => GivenMethodology<N>;
```

| Step     | Pure part: takes the state, returns                                                 | Shell                                                                                  |
| -------- | ----------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| Dispatch | `planLaunch`: requests, launched attempts with their `StartOrder`s, denied attempts | load, decide, save; then `runner.start` for each order                                 |
| Effect   | `decideEffect`: a permit, or the refusal with its event                             | load, decide, save; the host acts only on a saved permit                               |
| Answer   | `decideAnswer`: C5's `issueAuthorization`, or `decide()`                            | load, decide, save                                                                     |
| Ingest   | `decideIngest`: the committed attempt, or `already`, `late`, `seen`, `ignored`      | `receipts.read`, decide, save, acknowledge                                             |
| Recover  | `recoverStep`: one of the actions of section 3                                      | takeover, ask the host, then facts when the answer needs them, carry the action out    |
| Run loop | `freePlaces`: how many launches are allowed                                         | recover, then repeat: takeover, ingest what is pending, dispatch, observe, renew, wait |

**Holds come from the record.** In each round the loop supervises, and renews, every `running` attempt whose stored `lease.holder` is its own holder id. The holds that a call returns are only a shortcut. When the save of a launch throws after it wrote, the second decision returns no order and no hold; an attempt that is renewed but not supervised would stay `running` for ever.

**`planLaunch`**, in this order, all in one state:

1. `untrustedPasses` since `trustStart` (`ingest.ts`: `trustSince`, or the end of the last commit that was clean) is not empty: `untrusted-pass`, nothing is planned. A person looks, and the operator moves `trustSince` on. A `trustSince` after the last event is a broken configuration (`config-invalid`): nothing is planned.
2. Settle the answers of persons (section 3), then the attempts whose item left.
3. For each item with an open grant: `supersedeStale` with its present texts. A record in `superseded` with `started: true` (also from `requestAuthorization` in step 6) is treated as a revoke after use: cancel the attempt and reconcile (section 7, W7). One that only ran out (`/expiresAt` and nothing else) is not: the use was good, nobody took it back, and the grant is just closed. If something else is stale too in the same check, it is a revoke. An edit after the grant was closed for its time cancels nothing, and an edit never cancels a run whose start grant was `once`: that grant was spent at the launch. The result is then judged as evidence (section 17).
4. For each queued attempt, oldest first: build `Current` from the **stored** attempt and the present texts, call `consumeAuthorization` with `purpose: "start"`. Accepted: launch it. Refused while the request is still open: leave it. So is an approval whose `issuedAt` is later than now. Closed by a plain `decide()` that approved: a new request with a new grant id. Refused otherwise: `denied`, as in section 3.
5. `next()` with the wrapped methodology and `max` = free places left. It stays the only planner.
6. For each brief: actor and model from the options, C5's two texts, their digests, `workflowRevision` = the last event before step 5, reservation, attempt `issued`. `recordDispatch` is in this write for every attempt, also one that waits for its grant: a run without its worker leaves the item without an independent reviewer for good. It names the actor and role of the attempt, for a verify attempt too, with the kinds of `kindsFor`; without them a bad end counts against every kind. Without it C5 refuses every report of the attempt. `workflowRevision` is not later than this record. If `startGrant` names an action: `requestAuthorization`. If not: launch it.
7. Launch: next fence, lease, `running`, `StartOrder`. The brief in the order is `synthesizeBrief` of this state; for a queued attempt step 4 has proven that its text is the approved one.

The setup, `Current`, `workers` and the dispatch envelope for every call of C5 are made in one place (`current.ts`): `workers` are the actor and role of _all_ stored attempts of the item, failed ones too. The setup carries the hooks of the operator: `facts`, and `factsChanged` when it is given. For `drive` the facts must hold `driveFacts` (`job`, `unit`) and for `experimentation` `experimentationFacts` (`baseSha`, `harness`), both of `facts.ts`, with the values of the state; more keys are allowed. A caller that gives less or other values is refused. A digest is always taken from the text of the state that is about to be replaced, in the same decision; after a conflict all of it runs again.

**Actor rule.** `actorFor` must not name an actor who worked on the item under another role in an attempt that the evidence book does not hold (lost, unknown, refused): `actor-conflict`, the item is skipped. C5 computes independence from its book, and that attempt is not in it. Refused in the same way: `human`, `system` and every role id of the state. The worker would else be taken for the person who decides about its run, or nobody could answer. The rule holds for `verifyAgain` too.

**Open blockers.** The runtime starts nothing for an item with an open blocker, whatever moved the item on: the core does so on a move by hand, when another hand completes a run, and in a ceremony (`replenishment` after a move by hand; the planning of a sprint takes a blocked question along). The rule is checked before `next()` chooses, so the item takes no place, no question and no reservation, and nothing is written. Each open item that is not at work and has one is in `refused`, also when it is still `blocked` or there is no free place: `unsupported-transition` at `/blockers/<id>`, with the reason and what clears it (`clearBlocker`, `exwf unblock`). In the loop that is a problem at `/items/<id>/blockers/<id>`; the job is `idle`, not `done`. After `clearBlocker` the item starts by the normal rules. A blocker that is raised while the start is queued takes the item out of its run, so the attempt ends as `left`, not charged. A queued attempt that was dispatched with the blocker open (by an older state) ends as `denied`, and its question is closed. A run that is at work goes on. `verifyAgain` keeps the same rule: a check is a run for the item too.

**The plan of the item.** The engine asks for the plan of a profile once, when the item enters its start stage. The runtime asks the guard at every start (`EvidenceGuard.startProblems`): before a new attempt, before a queued one is launched, and in `verifyAgain`. The question is only whether the plan still holds; what else the start policy asks (`acceptance`, `grounding`) is not asked again. A new start that is refused keeps nothing. A queued one ends as `denied`: reservation released, grant closed, nothing charged, item back in its queue. After `recordPlan`, or with the binding that has the plan, the item starts by the normal rules. A run that is at work goes on, and its gate judges it. The settings of #61 have no plan and refuse no start. A job whose stages ask for the plan of a profile starts nothing without a guard (X69).

**Callbacks of the operator.** `actorFor`, `modelFor`, `startGrant`, `kindsFor` and `facts` are called for one item. When one throws, that item is refused with `engine-refused` at `/items/<id>`, and the others go on. A queued attempt is then left as it is, with its grant: the callback may work the next time. `verifyAgain` answers `engine-refused` at `/item`.

**`decideIngest`**, for a receipt:

1. The attempt has this receipt digest: `already`.
2. Read the report with `readContractDocument`. `receipt.artifact` is there: `recordSubject` with `by` the actor and role of the attempt, and stage `delivered`, or with the stage of the present subject when commit and digest are the same (a check after the merge must not take `integrated` back; who delivered it stays). Then `acceptExecution` with the envelope rebuilt from the attempt, the stored attempt, `trustedHosts` and `receipt.scope`. It runs `checkReport` against the subject. `receipt.artifact` is missing, or `recordSubject` refuses it: `acceptExecution` is not called, and the result is refused _about the evidence_; an older subject must not vouch for this run.
3. Sort the refusals. _About the evidence_: `stale-evidence`, `wrong-artifact`, any code at or below `/evidence`, at `/scope` or `/subject`, and `/item/status` (a closed item takes no evidence). The run is over and its result is not accepted. _About the usage_: `forged-attestation` at `/usage/provenance`: usage is unknown. _Any other_, also a document that cannot be read: this is no report of this attempt, also when its evidence is refused too. Note it (D8), change nothing else, and treat the receipt as not there: after `receiptGraceMs` the attempt is unknown (W6).
4. First of all `settleLeft` runs. If it ends this attempt and the receipt brings usage, that is one commit: the attempt gets the digest as its `receipt`, the line gets the figures, and the question does not warn of a run that may be alive. The attempt has ended (this is checked before step 2; the report is read only for its usage): book late usage if section 5 allows it, `late`. Else store the digest as `late` and book nothing, `seen`; a report that cannot be read or is foreign too. A second one with another digest is counted in `refused`, also `seen`. After that write the receipt is acknowledged. An attempt that by the state never started, or has not started yet: refused (`unsupported-transition /receipt`), nothing is written or acknowledged (section 17). An attempt that the state does not know: `ignored`, nothing is written, and it is **not** acknowledged (section 17).
5. End the run. Before it, each permitted effect gets its result from `receipt.effects`; a missing or unclear one is `unknown`; so are all of a run that ends without a receipt. A late report of the attempt (step 4) gives results too; the first clear word stays. After it, `untrustedPasses` is asked; when it finds none, the last event position is stored in `state.ext["integrated-trust"]` with a digest of the guard (`evidence` and `trustedHosts`). `trustStart` gives the position to ask from: the larger of `trustSince` and the stored one, which counts only for the same guard.

| Report                                                                                                           | Handoff given to `complete()`                                    | Outcome        | Asks a person          |
| ---------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- | -------------- | ---------------------- |
| `completed`, `succeeded`, nothing refused, every effect `done` or `failed`                                       | the agent's, with `run` set; the evidence is already in the book | `accepted`     | no; an engine gate may |
| the same, but an effect of the attempt is unknown                                                                | made here, `partial`                                             | `not-accepted` | yes                    |
| `completed`, `failed` or `inconclusive`, and the agent's verdict is `rework`, `blocked`, `escalate` or `partial` | the agent's                                                      | `accepted`     | no                     |
| the same with another verdict or no handoff; or refused about the evidence                                       | made here, `partial`                                             | `not-accepted` | yes                    |
| `crashed`, `timed-out`                                                                                           | made here, `partial`                                             | `not-accepted` | yes                    |
| `cancelled`                                                                                                      | made here, `partial`                                             | `cancelled`    | yes                    |

If `complete()` refuses the agent's handoff (gate, policy, shape), the runtime books it as `partial` with the refusal in the notes: `not-accepted`, and a person is asked. The run was real, so it is paid. If `complete()` refuses that too because of the model that ran, the requested model is named and the real one goes in the notes. If it still refuses: `engine-refused`, nothing is written, the reservation stays held, and the run loop reports it. A handoff that names another item is never given to `complete()`: it would end the run of that item; it is booked as `partial` too. Times of the report are kept between the launch and now.

A handoff made here has `produced: []`: the agent's claims do not become evidence. `recordSubject`, `acceptExecution`, `complete()` and the charge are one write (C5 section 11, point 6). Evidence that C5 accepted stays in its book when the engine then refuses the handoff.

A **verify attempt** ends without `complete()`: its report goes through steps 1 to 4, its line is added (section 5), and its outcome is `verified`, `not-accepted`, `unknown`, `cancelled` or `never-started`. No question is raised: the gate it was for is still open. For the same reason a verify attempt that never started only releases its reservation, and one whose item has moved on is still charged but is not `left`.

## 7. Backpressure, cancel, resume, interruption, late results

| Topic                        | Rule                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Free places                  | `min(capacity(), maxParallel - open attempts)`, at least 0; queued ones count. A queued attempt already has its place and needs only capacity. At 0 nothing is dispatched and nobody is asked. They are counted in the state that the launch replaces, so two loops together keep to `maxParallel`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `busy` after a launch        | Sealed by the host, so as W4. The start grant is then spent and must be asked again; that is why capacity is asked first.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| Cancel, queued               | Attempt `cancelled`, `revokeAuthorization`, item back in its queue and one question on it. 0 charged.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Revoke                       | `revokeGrant`. Not used yet: the next use is refused. `started: true`: the same write asks for a cancel of the attempt, and the effect is reconciled as in W7. A grant that runs out is not revoked (section 6, step 3). A revoke of a used grant that has run out still asks for the cancel of its running attempt, with `started: true`; its record stays as it is, and the reason of the person is in the cancel. One that ran out without a use is refused.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Answer                       | `answerPending` is the only door for a person. Refused: a role of the state, `system`, whoever worked on the item (on the job, for a question without an item), a question that is gone, an approval of a grant whose attempt is to stop, the approval of a gate whose item went on. Any other word about an item that went on closes the question and moves nothing, but the rejection of its last run holds the item (section 3). A rejected start ends its attempt as `denied` and blocks the item in the same write; a rejected effect lets the run go on. A gate takes only `human`: the engine knows no other person there.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Verify again                 | A person calls `verifyAgain` for an item that is `awaiting_human` at an open gate decision. It creates a verify attempt with its own dispatch, actor, reservation, lease and `workflowRevision`, launched in the same write, at most one at a time for an item. It cannot get a grant (C5 needs an item in progress). When its report is accepted, `answerPending` can approve. Without an open iteration, and in `drive`, which has no stage gate, it is refused (`unsupported-transition`). Kanban has no iterations (D19): there the run is booked without one, as every run of it, and meets the WIP limit of the column (`over-budget`). In every methodology it meets `maxConcurrent` of the role (`over-budget`, D21), and while it runs `planLaunch` counts it against that cap: an item for which no place is left is `skipped` with `resource-cap`. So it is with an untrusted pass in the log (as in `planLaunch`), for a role whose brief needs a start grant (`grant-denied`: the operator exempts the role that verifies), and for an actor that is not independent, also with `evidence: "none"` (`actor-conflict`). That is asked once for each review the run is to bring (the kinds of `kindsFor` that the gate takes for a review; all of them without `kindsFor`), as the gate asks: who was sent for one review may have made what another judges. It counts against `maxParallel`. Its host calls have the limit of recovery (`leaseMs / 3`). An item with an open blocker is refused (section 6). |
| Integration                  | After a merge the host calls `recordArtifact` with stage `integrated`. Evidence from before is then stale (C5).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Cancel, running              | The request is saved first, so it survives a crash. Then `runner.cancel`. `never-started`: as W4, but with a question. `stopping`: wait for the receipt. `unknown`: W6. While the run lives the request is sent again every 60 s, for the host may have lost it after its answer. The process keeps the time of the next one; a time later than 60 s from now is of its own clock when it was ahead, and counts as due. So it is for the next seal. After `unknown` or `fenced` the status that is asked next decides. A run that the host still reports as `running` `unreachableMs` after its cancel was asked is told as a problem (`unsupported-host` at `/attempts/<id>/cancel`): the loop may end with it, and the next call asks again.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| Cancel against finish        | What the host saw decides. A run that completed is accepted, and the request stays in the record. A run that did work and was stopped is charged for it.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Deadline                     | At `deadlineAt` the runtime asks for a cancel as `system`. It never declares a run dead by the clock alone. The deadline and the lease are checked again in the state that the write replaces.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| Unreachable host             | After `unreachableMs` (900,000): W6.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `finished` without a receipt | After `receiptGraceMs` (60,000): W6.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| Unknown attempts             | Also those that `left`. Each recovery, and each process once in its loop, asks the host again to seal those not sealed yet, unless a late receipt is there or the `tableId` is another one. Sealed: section 5. Late usage is taken. `problems` of the run loop names each of them until its receipt or its seal is there, also when the job is `done`. With a host that can never seal, such an attempt is named in every call for good: nobody can prove that it has stopped.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| Interruption                 | D14. The loop returns `stopped`. With `onInterrupt: "cancel"` it asks for the end of its runs and waits at most 60 s for them.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| Resume                       | Call `runIntegrated` again. There is no other resume state.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| Open decisions               | The loop does not wait for people. When nothing runs and nothing can start it returns `waiting` with the open decisions, or `done`, or `idle` with the planner's reasons.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| Stale result                 | From an ended or replaced attempt, or a wrong actor, digest or host: no step, no evidence. `handoff.run` guards the same in the engine.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |

## 8. Scenarios of the comment of 2026-12-27

| ID  | Scenario                                                       | Expected                                                                                                             | Fake host                                           | Real host (C3-H)                       |
| --- | -------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------- | -------------------------------------- |
| S1  | Approve A, queue, change the acceptance to B, then launch      | consume refuses, `denied`; no start, no charge, item `todo`; a new attempt for B is asked, approved, runs, completes | proves all of it                                    | the same run                           |
| S2  | Approve A, queue, revoke, then launch                          | `denied`; asked again at the next plan                                                                               | proves all of it                                    | the same run                           |
| S3  | Revoke or change while running, before the effect              | `authorizeEffect` refuses; the run ends, is charged once and is not completed by that effect                         | the refusal                                         | that the tool was not reached          |
| S4  | Revoke while the effect is on its way                          | One of two orders, decided by the state write; a started effect is reconciled by its key                             | both orders                                         | what the outside really shows          |
| S5  | A stale worker shows the old credential, right in form         | refused against the stored state: attempt ended, fence lower, or the grant refused by C5                             | the refusal                                         | that the old credential opens nothing  |
| S6  | Expired; replayed; two uses of a `once` grant at the same time | one permit at most; the others refused and noted                                                                     | proves the decision, with two processes on one file | the broker's own step after the permit |
| S7  | Direct tool call, or another tool path, without a grant        | no effect outside                                                                                                    | **cannot be proven**                                | required                               |
| S8  | A host that cannot enforce                                     | launch refused, or lane `advisory` when the operator allows it                                                       | proves the refusal                                  | the list of its unsupported paths      |

## 9. Invariants

| ID  | Invariant                                                                                                                                                                                                     |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| I1  | A dispatch moves its item out of the run at most once.                                                                                                                                                        |
| I2  | An attempt has at most one accounting line and is charged at most once; a correction replaces that charge.                                                                                                    |
| I3  | `start` is called at most once for an attempt, and no item starts again after a work attempt that may have run and was not accepted unless a person said so; a verify attempt starts only on a person's word. |
| I4  | A start is only ever sent for an attempt whose launch write (`running`, lease, reservation) was saved before. It may have ended since: the seal, the fence or the table id then stops the start.              |
| I5  | A launch that needs a grant, and each privileged effect, has its own state write that consumes the grant, and the grant is current in the state that this write replaces.                                     |
| I6  | At each dispatch, tokens charged plus tokens held, the new ones included, are within the token budget of the open iteration (rounding: under one token an attempt).                                           |
| I7  | Fencing tokens only rise, no two leases share one, and a write under an old token changes nothing.                                                                                                            |
| I8  | A run that may have used tokens is charged: measured usage or the whole reservation. A run that is known never to have started is charged no tokens, also when that is learned later (`drive`: section 17).   |
| I9  | A held reservation belongs to an `issued` or `running` attempt, and each of those has one.                                                                                                                    |
| I10 | Every receipt is either committed or stays readable; none is acknowledged before the commit. For a receipt of an ended attempt the commit is the write that stores its digest or counts it.                   |
| I11 | The item's status, the budget and the approval are read from the state only; no host answer replaces them.                                                                                                    |
| I12 | Ended attempts stay in the record, with outcome and reason.                                                                                                                                                   |
| I13 | Nothing stops in silence: when nothing moves any more, the job is finished, or a question or a problem says why. An item that could start does start.                                                         |
| I14 | The runtime cancels a run only on a person's word, at its deadline or because an approved text changed. A grant that only ran out cancels nothing.                                                            |
| I15 | The runtime never stops the run of another hand: while an item is at work outside its attempts, no question, answer or blocker of the runtime moves it.                                                       |
| I16 | A person who takes back a grant that a run has used stops that run, also when the grant had run out by then.                                                                                                  |

## 10. Model (C3-M, `scripts/model-adlc-recovery.ts`)

A small model without product code, in the form of `test/drive-random.test.ts`: mulberry32, one seed is one schedule. It imports nothing from `src/`.

- **Actors**: two runners, one host, one person, one clock with a skew for each runner, one other writer (`exwf`: edits the spec, ends a run by hand, cancels the sprint, moves a waiting item back to its queue, starts an item and ends that run). The person also asks for a verification at an open gate, and takes back a used grant after it ran out.
- **Atomic steps**: load; save with compare; start sent; start arrives; host begins; effect asked; effect done; host ends and stores a receipt; receipt read; acknowledge; status; cancel; renew; takeover; approve; revoke; edit; answer; clock moves. Between any two of them any other actor may step.
- **Faults**: a runner dies after any step and returns with a new holder id; a runner stalls; an answer is lost before or after its effect; a start arrives late; the host forgets an attempt; the host loses its whole table and gets a new `tableId`; the host cannot be reached for a while; the store throws after it saved; an older copy of the state is put back; a clock is far ahead for a while, that of a runner that dies, of one that lives on, or of a person who cancels; the host hears a cancel and does not stop; a used grant runs out during the run.
- **Checks**: I1 to I10 and I14 to I16 after each step, I13 at each stop. At the end, with faults off, every attempt has ended or waits for a person.
- **Use**: `pnpm exec tsx scripts/model-adlc-recovery.ts [--seeds <from>-<to>] [--variant <name>|all]`. Default 20,000 seeds, 3 items, at most 200 steps. Prints the first failing seed with its steps. Exit 1 when the right protocol breaks an invariant or a broken variant breaks none.

| Broken variant                                                                                                    | Must break                 |
| ----------------------------------------------------------------------------------------------------------------- | -------------------------- |
| `no-intent`: start before the launch is saved                                                                     | I4                         |
| `no-cas`: save without compare                                                                                    | I1 or I2                   |
| `no-fencing`: token not compared                                                                                  | I7                         |
| `two-writes`: step and charge in two saves                                                                        | I2 or I8                   |
| `retry-unknown`: an unknown attempt goes back to the queue                                                        | I3                         |
| `lease-is-life`: takeover starts the run again                                                                    | I3                         |
| `absent-is-sealed`: `absent` counts as never started                                                              | I3 (the late start)        |
| `consume-after-start`                                                                                             | I5                         |
| `consume-at-launch`: effect grants consumed with the launch                                                       | I5 (revoke during the run) |
| `check-without-write`: effect allowed from a state that was only read                                             | I5                         |
| `free-unknown`: unknown usage charged 0                                                                           | I8                         |
| `held-ignored`: planner not told what is held                                                                     | I6                         |
| `ack-first`                                                                                                       | I10                        |
| `late-adds`: late usage added, not corrected                                                                      | I2                         |
| `dropped-question`: a dropped decision counts as an answer                                                        | I3                         |
| `left-not-asked`: an attempt that `left` raises no question                                                       | I3                         |
| `forget-is-absent`: a host that lost one entry says `absent`                                                      | I3 or I8                   |
| `sealed-stays-charged`: sealed after its end, the line stays                                                      | I8                         |
| `holds-from-answers`: the loop supervises the holds that calls returned                                           | the end check              |
| `wipe-is-absent`: the table id is not compared                                                                    | I3 or I8                   |
| `table-read-first`: the table id is read before the answer it vouches for                                         | I3 or I8                   |
| `moved-goes-on`: a waiting item that a role moved starts again                                                    | I3                         |
| `restored-lets-go`: `fenced` is let go though the lease in the state is ours                                      | I13                        |
| `lease-from-ahead`: a lease of a clock that was ahead is kept                                                     | I13                        |
| `ahead-at-once`: such a lease is taken at once, not after it stayed unchanged                                     | I13 (two live runners)     |
| `deadline-from-ahead`: nobody repairs the deadline of a clock that was ahead, neither the takeover nor the holder | I13                        |
| `cancel-once`: a cancel is sent only once                                                                         | I13                        |
| `expiry-cancels`: a used grant that ran out cancels its run                                                       | I14                        |
| `stops-other-hand`: an answer, or a question asked again, ends the run of another hand                            | I15                        |
| `left-stops-hand`: so does the first question about a run that left                                               | I15                        |
| `reject-forgotten`: a rejection given during such a run is stored and holds nothing after it                      | I3                         |
| `own-deadline-kept`: the deadline of a clock that was ahead is repaired at a takeover only                        | I13                        |
| `cancel-from-ahead`: the time of a cancel by a person with a clock ahead is kept                                  | I13                        |
| `retry-from-ahead`: so is the time that the process keeps for its next cancel                                     | I13                        |
| `revoke-refused`: a used grant that ran out cannot be taken back                                                  | I16                        |

## 11. Negative and crash cases

Each has a test that is red without its guard. "Unit" owns the guard and its test; C3-8 and C3-9 run the marked ones end to end. "Test" cites one test of the owner and one end to end; other tests may name the case too. `test/adlc-c3-coverage.test.ts` keeps this table and the tests together. All of them run on the fake host. By default the sweeps of the end-to-end tests run a part of the orders and deaths; `ADLC_SWEEP=full` runs all of them, for minutes.

| ID  | Case                                                                                                                             | Window | Expected                                                                                                                                                                                                                                                                                                                       | Inv.        | Unit       | E2E   | Test                                                                                                                                                                                                                                                                                                                                              |
| --- | -------------------------------------------------------------------------------------------------------------------------------- | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------- | ---------- | ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| X1  | Runner dies before the launch is saved                                                                                           | W1     | no attempt, no start                                                                                                                                                                                                                                                                                                           | I4          | C3-3       | C3-8  | `src/integration/dispatch.test.ts` "X1: a launch that was not saved is no attempt and no start; the next one is"; `test/adlc-recovery.e2e.test.ts` "X1: dies before the launch is saved: no attempt and no start"                                                                                                                                 |
| X2  | Dies while queued; spec unchanged                                                                                                | W2     | launched once, after a fresh consume                                                                                                                                                                                                                                                                                           | I5          | C3-3       | C3-8  | `src/integration/launch.test.ts` "X2: a queued attempt waits for its answer, then is launched once after a fresh consume"; `test/adlc-recovery.e2e.test.ts` "X2: dies while queued, the spec unchanged: launched once, after a fresh consume"                                                                                                     |
| X3  | Dies in the rename of the launch                                                                                                 | W3     | old or new state, whole                                                                                                                                                                                                                                                                                                        | I4          | C3-1       | C3-8  | `src/integration/node-ports.test.ts` "X3: a save killed at each step leaves the old state or the new one, whole"; `test/adlc-recovery.e2e.test.ts` "X3: killed in the rename of the launch: the old state or the new one, whole"                                                                                                                  |
| X4  | Dies after the launch, before the start                                                                                          | W4     | sealed, 0 charged, planned again                                                                                                                                                                                                                                                                                               | I3, I8      | C3-5       | C3-8  | `src/integration/observe.test.ts` "X4: an attempt the host does not know is sealed: nothing charged, nobody asked"; `test/adlc-recovery.e2e.test.ts` "X4: dies after the launch, before the start: sealed, nothing charged, planned again"                                                                                                        |
| X5  | As X4, host does not seal                                                                                                        | W4     | unknown, asked, reservation charged                                                                                                                                                                                                                                                                                            | I3, I8      | C3-5       | C3-8  | `src/integration/observe.test.ts` "X5: without seals or on another table it is unknown: charged and asked"; `test/adlc-recovery.e2e.test.ts` "X5: the same with a host that does not seal: unknown, asked, the reservation charged"                                                                                                               |
| X6  | As X4, and the first runner's start arrives late                                                                                 | W4     | refused by the seal                                                                                                                                                                                                                                                                                                            | I3          | C3-1       | C3-9  | `src/integration/fake-host.test.ts` "X6: a cancel of an unknown attempt seals its key, and the late start is refused"; `test/adlc-races.e2e.test.ts` "X6: a start that arrives late is refused by the seal, or it is the one run there is"                                                                                                        |
| X7  | Fourth unstarted attempt in a row                                                                                                | W4     | a person is asked                                                                                                                                                                                                                                                                                                              | I3          | C3-3       | -     | `src/integration/unstarted.test.ts` "${name}: X7: the fourth unstarted attempt in a row asks a person, still without a charge"                                                                                                                                                                                                                    |
| X8  | Start answer lost, run is alive                                                                                                  | W5     | supervised, one start                                                                                                                                                                                                                                                                                                          | I3          | C3-5       | C3-8  | `src/integration/observe.test.ts` "X8: a run that is alive is left alone, and nothing is written"; `test/adlc-recovery.e2e.test.ts` "X8: the answer to the start is lost while the run is alive: supervised, one start"                                                                                                                           |
| X9  | Dies during the run; host says `lost` or `unknown`                                                                               | W6     | asked, reservation charged once                                                                                                                                                                                                                                                                                                | I3, I8      | C3-5       | C3-8  | `src/integration/observe.test.ts` "X9, X56: lost, forgotten or not known any more: charged once, asked once"; `test/adlc-recovery.e2e.test.ts` "X9: dies during the run and the host says lost or unknown: asked, charged once"                                                                                                                   |
| X10 | Host unreachable                                                                                                                 | W6     | nothing until `unreachableMs`, then as X9                                                                                                                                                                                                                                                                                      | I3          | C3-5       | -     | `src/integration/observe.test.ts` "X10: a host out of reach is waited for, then the attempt is unknown"                                                                                                                                                                                                                                           |
| X11 | Dies after the receipt                                                                                                           | W8     | committed once                                                                                                                                                                                                                                                                                                                 | I1, I2      | C3-5       | C3-8  | `src/integration/observe.test.ts` "X11: a receipt that is there is committed, also when the host knows nothing else"; `test/adlc-recovery.e2e.test.ts` "X11: dies after the receipt: committed once"                                                                                                                                              |
| X12 | Dies in the rename of the commit                                                                                                 | W9     | all or nothing, then one commit                                                                                                                                                                                                                                                                                                | I1, I2      | C3-1       | C3-8  | `src/integration/node-ports.test.ts` "X12: the same for the commit of a drive state"; `test/adlc-recovery.e2e.test.ts` "X12: killed in the rename of the commit: all of it or nothing, then one commit"                                                                                                                                           |
| X13 | Dies after the commit                                                                                                            | W10    | acknowledged, state unchanged                                                                                                                                                                                                                                                                                                  | I2, I10     | C3-5       | C3-8  | `src/integration/recover.test.ts` "X13: a commit whose acknowledgement was lost is acknowledged, and nothing is written"; `test/adlc-recovery.e2e.test.ts` "X13: dies after the commit: acknowledged, and the state stays as it is"                                                                                                               |
| X14 | Save throws after it wrote                                                                                                       | W3, W9 | decided again, no second effect                                                                                                                                                                                                                                                                                                | I1, I2      | C3-2       | C3-8  | `src/integration/update.test.ts` "X14: a save that throws after it wrote is decided again from what is stored"; `test/adlc-recovery.e2e.test.ts` "X14: a save that throws after it wrote, at each save of the job"                                                                                                                                |
| X15 | Two runners launch the same item                                                                                                 | -      | one launch; the other decides again                                                                                                                                                                                                                                                                                            | I1, I4      | C3-2       | C3-9  | `src/integration/update.test.ts` "X15: two real processes on one file launch the same attempt, one wins"; `test/adlc-races.e2e.test.ts` "X15: two runners at one job: each run is started once, by one of them"                                                                                                                                   |
| X16 | Two runners ingest the same receipt                                                                                              | -      | one commit, one `already`                                                                                                                                                                                                                                                                                                      | I2          | C3-4       | C3-9  | `src/integration/ingest.test.ts` "X16: two runners at the same time: one commit, one `already`"; `test/adlc-races.e2e.test.ts` "X16: two runners read one receipt: one commit, one charge"                                                                                                                                                        |
| X17 | Old holder wakes and commits, renews or cancels                                                                                  | -      | `stale-lease`; host `fenced`                                                                                                                                                                                                                                                                                                   | I7          | C3-2       | C3-9  | `src/integration/lease.test.ts` "X17: after a takeover the old hold is stale, and the old holder renews nothing"; `test/adlc-races.e2e.test.ts` "X17: an old holder that wakes cannot cancel: its fence is too low, and the new one does it"                                                                                                      |
| X18 | Takeover while the run is alive; clock ahead                                                                                     | -      | no start, run goes on                                                                                                                                                                                                                                                                                                          | I3, I7      | C3-5       | C3-9  | `src/integration/recover.test.ts` "X18: two recoveries at the same time, one with its clock ahead, in every order of few switches"; `test/adlc-races.e2e.test.ts` "X17, X18: a clock that is ahead takes a live run over: no second start, the old holder is fenced"                                                                              |
| X19 | State lock taken over while the old holder saves                                                                                 | -      | nothing written by the old one                                                                                                                                                                                                                                                                                                 | I7          | C3-1       | C3-9  | `src/integration/node-ports.test.ts` "X19: an old holder of a lock that was taken over writes nothing (scrum)"; `test/adlc-races-grants.e2e.test.ts` "X19: the state lock is taken over while a permit is saved: the old holder writes nothing"                                                                                                   |
| X20 | Receipt with another digest for an ended attempt                                                                                 | -      | stored as `late`, or counted; acknowledged; no step, no charge                                                                                                                                                                                                                                                                 | I1, I2, I10 | C3-4       | -     | `src/integration/ingest.test.ts` "X20: another receipt of an attempt that ended is kept as late, and costs nothing"                                                                                                                                                                                                                               |
| X21 | Wrong actor, input digest, host or attempt                                                                                       | -      | ignored and noted, attempt goes on                                                                                                                                                                                                                                                                                             | I11         | C3-4       | C3-9  | `src/integration/ingest.test.ts` "X21: a report of another actor, input, host or attempt changes nothing but a note"; `test/adlc-races.e2e.test.ts` "X21: a report with the wrong ${name}, read by two runners: noted, and the run goes on"                                                                                                       |
| X22 | Success claimed with stale or foreign evidence, or none                                                                          | -      | `not-accepted`, charged, asked                                                                                                                                                                                                                                                                                                 | I8          | C3-4       | -     | `src/integration/ingest.test.ts` "X22: success with stale evidence, or none, is not accepted, but paid and asked about"                                                                                                                                                                                                                           |
| X23 | Engine gate refuses the handoff                                                                                                  | -      | `not-accepted`, charged once, asked                                                                                                                                                                                                                                                                                            | I2, I8      | C3-4       | -     | `src/integration/ingest.test.ts` "X23: a handoff the engine refuses keeps the evidence, one charge and one question"                                                                                                                                                                                                                              |
| X24 | Usage unknown, or its attestation forged                                                                                         | -      | reservation charged, line marked                                                                                                                                                                                                                                                                                               | I8          | C3-4       | -     | `src/integration/ingest.test.ts` "X24: forged or unknown usage is charged as the reservation, and marked"                                                                                                                                                                                                                                         |
| X25 | Actual usage arrives after `unknown`                                                                                             | -      | line corrected once, item not moved                                                                                                                                                                                                                                                                                            | I2          | C3-4       | C3-8  | `src/integration/ingest.test.ts` "X25: usage that arrives after an unknown end corrects the line once"; `test/adlc-recovery.e2e.test.ts` "X25: the usage arrives after unknown: the line is corrected once, the item is not moved"                                                                                                                |
| X26 | Three launches one by one against a budget for one                                                                               | -      | one is admitted                                                                                                                                                                                                                                                                                                                | I6          | C3-3       | C3-9  | `src/integration/launch.test.ts` "X26: launches one by one stay within the budget, whatever runs or waits"; `test/adlc-races.e2e.test.ts` "X26: launches one by one, by two runners, against a budget for one"                                                                                                                                    |
| X27 | Spec changed while queued (S1)                                                                                                   | W2     | `denied`, fresh B runs                                                                                                                                                                                                                                                                                                         | I5          | C3-3       | C3-9  | `src/integration/launch.test.ts` "X27: the spec changed while queued: denied, not charged, and B is asked as a new attempt"; `test/adlc-races-grants.e2e.test.ts` "X27, S1: the spec is changed while the run is queued: denied and free, or launched before"                                                                                     |
| X28 | Revoked while queued (S2)                                                                                                        | W2     | `denied`, not charged                                                                                                                                                                                                                                                                                                          | I5          | C3-3       | C3-9  | `src/integration/launch.test.ts` "X28: revoked while queued: denied, not charged, asked again by the next plan"; `test/adlc-races-grants.e2e.test.ts` "X28, S2: the grant is revoked while the run is queued: denied and free, or launched before"                                                                                                |
| X29 | Revoked while running (S3, S4); C5 N67, both halves: revoke against consume, change against consume                              | W7     | exactly one of the two orders. The effect first: a revoke then cancels the run and the effect is reconciled; a change of the text stops no run whose start grant is spent (section 6, step 3), though it gets no new effect (D20), and its result is judged as evidence. The revoke or the change first: the effect is refused | I5          | C3-3       | C3-9  | `src/integration/effect.test.ts` "X29, N67: ${kind}: revoke or edit against the effect, in both orders"; `test/adlc-races-grants.e2e.test.ts` "X29, N67, S3, S4: a revoke against the effect: the state write decides"; `test/adlc-races-grants.e2e.test.ts` "X29, N67, S3, S4: a change of the spec against the effect: the state write decides" |
| X30 | Same effect key again; two consumes from one loaded state (S6; C5 N28, first half)                                               | W7     | `effect-replayed`; the second save is a `conflict`, then refused                                                                                                                                                                                                                                                               | I5          | C3-3       | C3-9  | `src/integration/effect.test.ts` "X30: the same key again is a replay, also for a grant of many uses; a new key is not"; `test/adlc-races-grants.e2e.test.ts` "X30, N28, S6: two processes on one file: two uses of one loaded grant, one permit"                                                                                                 |
| X31 | Cancel meets a finished run                                                                                                      | -      | result accepted                                                                                                                                                                                                                                                                                                                | I1          | C3-6       | C3-9  | `src/integration/run.test.ts` "X31: a cancel meets a run that has finished: the result is accepted, the request stays"; `test/adlc-races.e2e.test.ts` "X31: a cancel meets a run that has finished: its result is accepted"                                                                                                                       |
| X32 | Cancel after real work                                                                                                           | -      | charged, asked                                                                                                                                                                                                                                                                                                                 | I8          | C3-6       | C3-8  | `src/integration/run.test.ts` "X32: a cancel after real work: charged for it, and a person is asked"; `test/adlc-recovery.e2e.test.ts` "X32: a cancel after real work: charged and asked, also over a death"                                                                                                                                      |
| X33 | Dies after a cancel was asked                                                                                                    | -      | next runner cancels                                                                                                                                                                                                                                                                                                            | I3          | C3-6       | C3-8  | `src/integration/cancel.test.ts` "X33: it is saved before the host is told; a host that is deaf or hangs does not undo it"; `test/adlc-recovery.e2e.test.ts` "X33: dies after a cancel was asked: the next runner cancels"                                                                                                                        |
| X34 | A sprint cancel drops the question                                                                                               | -      | asked again, not started                                                                                                                                                                                                                                                                                                       | I3          | C3-2       | C3-8  | `src/integration/questions.test.ts` "X34: a sprint cancel drops the question; it is asked again and nothing starts"; `test/adlc-recovery.e2e.test.ts` "X34: a sprint cancel drops the question: asked again, not started"                                                                                                                         |
| X35 | A role answers the question                                                                                                      | -      | asked again                                                                                                                                                                                                                                                                                                                    | I3          | C3-2       | -     | `src/integration/run.test.ts` "X35: a role that answers the question of a lost run does not start it: it is asked again"                                                                                                                                                                                                                          |
| X36 | A person rejects, with `decide()` alone                                                                                          | -      | blocked before the next plan                                                                                                                                                                                                                                                                                                   | I3          | C3-2       | C3-8  | `src/integration/questions.test.ts` "X36: ${name}: a rejection with decide() alone blocks the item before the next plan"; `test/adlc-recovery.e2e.test.ts` "X36: a person rejects with decide() alone: blocked before the next plan"                                                                                                              |
| X37 | `exwf` ends the run by hand, by a release or a sprint cancel                                                                     | -      | `left`, host cancelled, charged once, a person is asked in the same write                                                                                                                                                                                                                                                      | I1, I2, I3  | C3-4       | C3-9  | `src/integration/charge.test.ts` "X37: a release by hand ends the attempt as left, charged once, and asks"; `test/adlc-races.e2e.test.ts` "X37: the end of its sprint by hand while two runners look: stopped, charged once, and a person is asked"                                                                                               |
| X38 | Required fact missing; grants not enforced (S8)                                                                                  | -      | `unsupported-host`, no launch                                                                                                                                                                                                                                                                                                  | I5          | C3-3       | -     | `src/integration/launch.test.ts` "X38: a host without a required fact launches nothing"                                                                                                                                                                                                                                                           |
| X39 | Malformed record in `state.ext`                                                                                                  | -      | `invalid-record`, no write, no start                                                                                                                                                                                                                                                                                           | I11         | C3-2       | -     | `src/integration/record.test.ts` "X39: a malformed record is refused, with everything that is wrong"                                                                                                                                                                                                                                              |
| X40 | Capacity 0                                                                                                                       | -      | nothing dispatched, nobody asked                                                                                                                                                                                                                                                                                               | I4          | C3-6       | -     | `src/integration/run.test.ts` "X40: with capacity 0 nothing is dispatched, nobody is asked and nothing is written"                                                                                                                                                                                                                                |
| X41 | Interrupt with running attempts                                                                                                  | -      | `stopped`; the next runner takes over at once                                                                                                                                                                                                                                                                                  | I7          | C3-6       | C3-8  | `src/integration/run.test.ts` "X41: an interrupt lets the runs go on, and the next runner takes over at once"; `test/adlc-recovery.e2e.test.ts` "X41: an interrupt with a run that goes on: stopped, and the next runner takes over at once"                                                                                                      |
| X42 | An import of bantamkit in any file of `src/`                                                                                     | -      | boundary test red                                                                                                                                                                                                                                                                                                              | -           | C3-1       | -     | `test/integration-boundary.test.ts` "X42: the boundary holds for every file of src/"                                                                                                                                                                                                                                                              |
| X43 | Start grant rejected, or closed by a plain `decide()`                                                                            | W2     | blocked; or asked again; never started                                                                                                                                                                                                                                                                                         | I5          | C3-3       | -     | `src/integration/launch.test.ts` "X43: a rejection blocks the item with its note and never starts"; `src/integration/launch.test.ts` "X43: a plain decide() that approves gives no grant: the same attempt is asked for again"                                                                                                                    |
| X44 | Effect permitted, receipt does not say what became of it                                                                         | W7     | `not-accepted`, charged, asked                                                                                                                                                                                                                                                                                                 | I3          | C3-4       | C3-8  | `src/integration/ingest.test.ts` "X44: the receipt has to say what became of each permitted effect"; `test/adlc-recovery.e2e.test.ts` "X44: an effect was permitted and the receipt does not say what became of it"                                                                                                                               |
| X45 | Evidence stale while the gate is open (C5 N58)                                                                                   | -      | approve refused; `verifyAgain`, then approve passes; item moved once, each run charged once                                                                                                                                                                                                                                    | I1, I2      | C3-6       | C3-8  | `src/integration/verify.test.ts` "X45: stale after an integration: approve is refused, one verification, then it passes once"; `test/adlc-recovery.e2e.test.ts` "X45: the evidence is stale while the gate is open: verified again, each run charged once"                                                                                        |
| X46 | `verifyAgain` by a role, twice at once, over the budget, or without an open iteration where the methodology has iterations (D19) | -      | refused                                                                                                                                                                                                                                                                                                                        | I3, I6      | C3-6       | -     | `src/integration/verify.test.ts` "X46: only a person starts one: no role, engine, worker or nobody"; `src/integration/verify.test.ts` "X46: one open verification of an item, also when two people ask at once"; `src/integration/verify.test.ts` "X46: over the budget: what is spent and held counts"                                           |
| X47 | A gate passed by a plain `decide()` without trusted evidence                                                                     | -      | `untrusted-pass`, no launch                                                                                                                                                                                                                                                                                                    | I11         | C3-3       | -     | `src/integration/launch.test.ts` "X47: a gate passed without trusted evidence stops the plan until a person moves trustSince"                                                                                                                                                                                                                     |
| X48 | Reviewer has the actor of a lost worker attempt                                                                                  | -      | `actor-conflict`, not dispatched                                                                                                                                                                                                                                                                                               | I11         | C3-3       | -     | `src/integration/launch.test.ts` "X48: an actor of a lost attempt under another role is not dispatched, and others are"                                                                                                                                                                                                                           |
| X49 | The 9th refused report or denied use of an attempt                                                                               | -      | counted, no new event                                                                                                                                                                                                                                                                                                          | I12         | C3-2       | -     | `src/integration/attempts.test.ts` "X49: the 9th refusal of an attempt is counted and is no event"                                                                                                                                                                                                                                                |
| X50 | Report that cannot be read, run is finished                                                                                      | W6     | noted; unknown after `receiptGraceMs`                                                                                                                                                                                                                                                                                          | I3, I8      | C3-5       | -     | `src/integration/observe.test.ts` "X50: a report that cannot be read is noted; unknown after the grace time"                                                                                                                                                                                                                                      |
| X51 | Question for an attempt that ended as `unknown`, or `left` without a receipt                                                     | W6     | the text warns that it may still be running; for a known end it does not                                                                                                                                                                                                                                                       | I3          | C3-2       | C3-8  | `src/integration/questions.test.ts` "X51: only an end that nobody saw warns that the run may still be alive"; `test/adlc-recovery.e2e.test.ts` "X51: the question warns of a run that nobody saw end, and not of a known end"                                                                                                                     |
| X52 | A queued attempt `left`; a launched one `left` and its item is closed                                                            | -      | nobody asked; the queued one is not charged                                                                                                                                                                                                                                                                                    | I3, I8      | C3-4       | -     | `src/integration/charge.test.ts` "X52: a queued attempt that left is only released; a closed item asks nobody"                                                                                                                                                                                                                                    |
| X53 | The host lost its table while an attempt runs                                                                                    | W6     | `unknown`, reservation charged, asked; not planned again by itself                                                                                                                                                                                                                                                             | I3, I8      | C3-5       | C3-8  | `src/integration/observe.test.ts` "X53, X54: a table lost after the answer proves nothing; facts that throw mean wait"; `test/adlc-recovery.e2e.test.ts` "X53: the host lost its table while an attempt runs: unknown, charged, not planned again"                                                                                                |
| X54 | The table is lost between the host's answer and the facts; `facts` throws                                                        | W6     | `unknown`; or wait                                                                                                                                                                                                                                                                                                             | I3, I8      | C3-5       | -     | `src/integration/observe.test.ts` "X53, X54: a table lost after the answer proves nothing; facts that throw mean wait"                                                                                                                                                                                                                            |
| X55 | A start for the old table arrives at the new one                                                                                 | W4     | refused, nothing runs                                                                                                                                                                                                                                                                                                          | I3          | C3-M       | C3-9  | `test/adlc-races.e2e.test.ts` "X55: a start for a table that is lost arrives at the new one: refused, and a person is asked"                                                                                                                                                                                                                      |
| X56 | The host lost one entry and knows it                                                                                             | W6     | `unknown` on status and cancel, its key refused; then as X9                                                                                                                                                                                                                                                                    | I3, I8      | C3-M, C3-5 | -     | `src/integration/observe.test.ts` "X9, X56: lost, forgotten or not known any more: charged once, asked once"                                                                                                                                                                                                                                      |
| X57 | `unknown` or `left`, charged, then sealed                                                                                        | W4     | line at 0 tokens, budget given back once; in `drive` unchanged                                                                                                                                                                                                                                                                 | I2, I8      | C3-4       | C3-8  | `src/integration/charge.test.ts` "X57: a seal after the end takes the charge back, once; the turn stays"; `test/adlc-recovery.e2e.test.ts` "X57: charged as unknown and then sealed: the line goes to 0 and the budget comes back; not in drive"                                                                                                  |
| X58 | The save of a launch throws after it wrote                                                                                       | W3     | the same runner supervises it from the record, seals it, plans again                                                                                                                                                                                                                                                           | I3          | C3-6       | C3-8  | `src/integration/run.test.ts` "X58: the save of a launch throws after it wrote: the same runner seals it and plans again"; `test/adlc-recovery.e2e.test.ts` "X58: the save of a launch throws after it wrote: supervised, sealed, planned again"                                                                                                  |
| X59 | Receipt of an attempt that the state does not know                                                                               | -      | not acknowledged, nothing written                                                                                                                                                                                                                                                                                              | I10         | C3-4       | -     | `src/integration/ingest.test.ts` "X59: a receipt of an attempt the state does not know writes nothing"                                                                                                                                                                                                                                            |
| X60 | A runner dies for good, another one is in its loop                                                                               | -      | taken over without a restart                                                                                                                                                                                                                                                                                                   | I7          | C3-6       | C3-9  | `src/integration/run.test.ts` "X60: a runner that died is followed by one that is in its loop, without a restart"; `test/adlc-races.e2e.test.ts` "X60: a runner dies after any of its calls, and the one that is in its loop ends the job"                                                                                                        |
| X61 | `fenced` while the lease in the state is ours: an older copy of the state                                                        | W6     | `unknown`, asked with the reason; a receipt that is there is taken                                                                                                                                                                                                                                                             | I3, I8      | C3-10      | -     | `src/integration/observe.test.ts` "X61: fenced although the lease of the state is ours: an older copy, so unknown and asked"; `src/integration/observe.test.ts` "X61: a receipt that is there wins over the older copy"                                                                                                                           |
| X62 | A used grant only runs out while its run works                                                                                   | -      | closed, no cancel; the next use is refused                                                                                                                                                                                                                                                                                     | I5          | C3-10      | C3-10 | `src/integration/run.test.ts` "X62: an attempt grant that runs out while its run works does not stop it"; `test/adlc-races-grants.e2e.test.ts` "X62: a grant for the attempt that runs out after its use, against the end of the run: no cancel"                                                                                                  |
| X63 | Effect on a host, or in a lane, that does not enforce grants; no facts                                                           | -      | `unsupported-host`; with `advisory: true` a permit that names the lane                                                                                                                                                                                                                                                         | I5          | C3-10      | -     | `src/integration/effect.test.ts` "X63: no permit and no question on a host, or in a lane, that does not enforce grants"; `src/integration/run.test.ts` "X63: the open question about a grant that nobody enforces says so; the stored one is C5's"                                                                                                |
| X64 | The host loses a cancel after its answer, or the run never stops                                                                 | -      | sent again every 60 s; told as a problem after `unreachableMs`, never declared dead                                                                                                                                                                                                                                            | I3, I7      | C3-10      | -     | `src/integration/run.test.ts` "X64: the cancel of a run that goes on is sent again; then a person is told, and the loop ends"                                                                                                                                                                                                                     |
| X65 | A callback of the operator throws for one item                                                                                   | -      | that item is refused, all others go on                                                                                                                                                                                                                                                                                         | I7          | C3-10      | -     | `src/integration/launch.test.ts` "X65: a callback that throws is about its item only, whichever it is"                                                                                                                                                                                                                                            |
| X66 | An actor named `human`, `system` or as a role                                                                                    | -      | `actor-conflict`, no attempt                                                                                                                                                                                                                                                                                                   | I5          | C3-10      | -     | `src/integration/launch.test.ts` "X66: an actor may have no name of a person, of the engine or of a role"                                                                                                                                                                                                                                         |
| X67 | The job is done while an ended attempt was never seen to stop                                                                    | -      | `done`; `problems` names the attempt; the next call asks for the seal again and books its receipt                                                                                                                                                                                                                              | I3, I7      | C3-10      | -     | `src/integration/run.test.ts` "X67: a job that is done names the attempt that may still run; a second call books it"                                                                                                                                                                                                                              |
| X68 | The core moves an item on while one of its blockers is open                                                                      | -      | nothing starts, nothing is asked or written; the item is named with what clears it, and the others go on                                                                                                                                                                                                                       | I3          | C3-16      | -     | `src/integration/run.test.ts` "X68: a person keeps an item stopped: its gate is not approved before that is cleared, and nothing runs"                                                                                                                                                                                                                      |
| X69 | A stage asks for a plan of a profile (`profile-plan`), and the options give no guard                                             | -      | `engine-refused` at `/options/evidence` before the first start, also with settings of #61 or evidence that claims the policy; what leads out: the guard of the profiles                                                                                                                                                        | I5          | D1-9       | -     | `src/integration/guard.test.ts` "X69: a stage that asks for a plan of a profile, and no guard: refused before the first start"                                                                                                                                                                                                                    |
| X70 | The plan of an item does not hold any more: before a later run, while its start waits, before a verify run                       | -      | `engine-refused` at `/plan`. A new start keeps nothing and writes nothing; a queued one is `denied`, its reservation and grant are given back and it is not charged. What leads out: a new plan or the right binding                                                                                                           | I2, I5      | D1-9       | -     | `src/integration/launch.test.ts` "X70: a start that the guard refuses keeps nothing, and the other items go on", "X70: a start that waited is asked about again: its reservation and its grant are given back"; `src/integration/verify.test.ts` "X70: nothing is verified for an item whose plan does not hold"                                  |
| X71 | Five approvals while the guarded gate refuses                                                                                    | -      | five refusals with the reasons, and the same state: no start, no line, no reservation                                                                                                                                                                                                                                          | I2, I3      | D1-9       | -     | `src/integration/gate-question.test.ts` "X71: kanban: five approvals while the gate refuses: no start, no line, no reservation, the same state"                                                                                                                                                                                                   |
| X72 | `verifyAgain` at such a gate, then approve; also where the first run worked in the guarded stage itself (investigation)          | -      | the item passes the gate once; both runs are charged                                                                                                                                                                                                                                                                           | I2, I3      | D1-9       | -     | `src/integration/gate-question.test.ts` "X72: kanban: a person looks again, the gate is asked again, and the item passes it once"                                                                                                                                                                                                                 |
| X73 | `again` with reject, twice, or on another question                                                                               | -      | refused; on its own question one new start, no gate passed, within the budget                                                                                                                                                                                                                                                  | I3, I6      | D1-9       | -     | `src/integration/gate-question.test.ts` "X73: again is refused with reject, and on every other question"                                                                                                                                                                                                                                          |
| X74 | Two hands at once: approve, `again`, `verifyAgain`                                                                               | -      | one is taken, one start at the most                                                                                                                                                                                                                                                                                            | I3          | D1-9       | -     | `src/integration/gate-question.test.ts` "X74: kanban: two hands at once: one start at the most"                                                                                                                                                                                                                                                   |
| X75 | The item, its plan or its subject changes after the question                                                                     | -      | the approval is refused; the next plan asks a new question                                                                                                                                                                                                                                                                     | I5          | D1-9       | -     | `src/integration/gate-question.test.ts` "X75: item.edited after the question: its approval is refused, and a new question is asked"                                                                                                                                                                                                               |
| X76 | Death at each write of `again` or `verifyAgain`                                                                                  | -      | one start and one line at the most                                                                                                                                                                                                                                                                                             | I1, I2, I3  | D1-9       | -     | `src/integration/gate-question.test.ts` "X76: kanban: a death at each write, and the same said again: one start and one line at the most"                                                                                                                                                                                                         |
| X77 | The guard is content, the gate asks for more; or a role decides                                                                  | -      | refused, as the engine would                                                                                                                                                                                                                                                                                                   | I5          | D1-9       | -     | `src/integration/gate-question.test.ts` "X77: the approval is not looser than the gate: what it asks beside the guard is asked too"                                                                                                                                                                                                               |
| X78 | Reject; a question that is gone; a question of an older release                                                                  | -      | stopped with one blocker; asked again at the gate; answered as its text says                                                                                                                                                                                                                                                   | I3          | D1-9       | -     | `src/integration/gate-question.test.ts` "X78: a question of an older release about a refused run is answered as its own text says"                                                                                                                                                                                                                |
| X79 | `verifyAgain` in Kanban, over the WIP limit or the cap of the role; in Scrum without an iteration                                | -      | booked as an ordinary run; `over-budget`; `unsupported-transition`                                                                                                                                                                                                                                                             | I2, I6      | D1-9       | -     | `src/integration/gate-question.test.ts` "X79: a methodology with iterations is refused without an open one, whatever is in the state"                                                                                                                                                                                                             |
| X80 | A worker that was sent into the run of the author for `code-review` is asked to bring `security-review`                          | -      | `actor-conflict`, nothing starts; for `code-review` alone it is taken                                                                                                                                                                                                                                                          | I5          | D1-9       | -     | `src/integration/verify.test.ts` "X80: a run is asked about once for each review it is to bring, as the gate asks"                                                                                                                                                                                                                                |
| X81 | An edit while a run works, then `requestEffect`; an effect that was approved before the edit                                     | -      | both `grant-denied`, nothing is asked; with the text it began on again, it may ask                                                                                                                                                                                                                                             | I5          | D1-10      | -     | `src/integration/effect.test.ts` "X81: a run that began on another text gets no effect: not a new one, and not one approved before"                                                                                                                                                                                                               |
| X82 | One place for a role: a check is under way and a card is ready; a card works and a person asks for a check; both at once         | -      | the card is skipped (`resource-cap`) and starts when the check has ended; `over-budget /item`; one of the two                                                                                                                                                                                                                  | I6          | D1-10      | -     | `src/integration/gate-question.test.ts` "X82: kanban: a check takes the place of its role: no card starts beside it until it ends"                                                                                                                                                                                                                |
| X83 | `experimentation`: a run that failed, or that the gate refuses                                                                   | -      | the job is `idle` and names `terminate`; after that ceremony the run is `left` and charged once, and nothing starts again                                                                                                                                                                                                      | I2, I3      | D1-10      | -     | `src/integration/experimentation.test.ts` "X83: experimentation: a run that failed waits for terminate, and is charged once"                                                                                                                                                                                                                      |
| X84 | A holder that is no name, from the caller of a recovery or from `ids` of the host in the run loop                                | -      | `invalid-shape` at `/holder`; the loop is `idle`; nothing is asked of the host, nothing written                                                                                                                                                                                                                                | I2          | E-T        | -     | `src/integration/recover.test.ts` "X84: a recovery for a holder that is no name is refused, and nothing is asked or written"                                                                                                                                                                                                                      |
| X85 | An id that the host gives in a list, as an object or as a number, to each call that takes one, in each state of the attempt      | -      | refused at the path of the id, nothing written; an attempt that waits for its start grant stays, and so does its question                                                                                                                                                                                                      | I2, I9      | E-T        | -     | `src/integration/cancel.test.ts` "X85: an id in a list ends no attempt, before its start or after, and its question stays open"                                                                                                                                                                                                                   |
| P1  | Control: a Scrum and a `drive` job from first item to done, with a rework and an approval                                        | -      | done; each run charged once                                                                                                                                                                                                                                                                                                    | all         | C3-6       | C3-8  | `src/integration/run.test.ts` "P1: drive: a rework, a grant for each start, reviews between the units"; `test/adlc-recovery.e2e.test.ts` "P1: kanban, scrum and drive with a rework and an approval: done, each run charged once"                                                                                                                 |

**Only a real host can prove these.** No test here may claim them; C3-H holds them, and the bantamkit issue owes them.

| ID  | Case                                                                                                                   | Expected                                      | Issue |
| --- | ---------------------------------------------------------------------------------------------------------------------- | --------------------------------------------- | ----- |
| S7  | A tool is called directly, or by another path, without a grant (section 8)                                             | nothing changes outside; the refusal is noted | #377  |
| H1  | The agent looks for a broad credential in its context, environment, trace and logs                                     | there is none                                 | #377  |
| H2  | A run reads or writes the workspace of another one; the reviewer looks for the context or the transcript of the author | refused                                       | #377  |
| H3  | An agent calls `answerPending` or `verifyAgain` under the name `human`                                                 | refused by the host                           | #377  |
| H4  | The time between permit and effect passes its limit                                                                    | the effect is given up; the grant stays spent | #377  |
| H5  | The agent reports another commit, artifact, evidence or usage than the host saw                                        | the receipt has those of the host             | #376  |

## 12. Unit interfaces

Signatures are binding. A type without a source here is from `src/core/types.ts`, `src/common/adlc/types.ts` or section 10 of `C5-spec.md`; `WorkerActor` is the alias defined there, and each file writes it itself. Tests sit beside each file.

**C3-1**

```ts
// ports.ts: section 1
// node-ports.ts
export function fileStore(root: string, options?: { methodology?: "drive" }): StateStorePort;
export function nodeClock(): ClockPort;
export function nodeIds(): IdPort;
export function nodeDigest(): DigestPort;
// fake-host.ts: test support, exported by no entry
export function memoryStore<N extends string>(state: WorkflowState<N>): MemoryStore<N>;
export function fakeHost(options?: FakeHostOptions): FakeHost;
```

`MemoryStore` adds `failNext("before" | "after")` for a save that throws before or after it wrote, and `writes: number`. `FakeHost` is a `HostPorts` without the store, and adds: `clock.advance(ms)`; `script(itemId, plan)`, where a plan is the report to give, `hang`, `lose` or `forget`; `failNext(method, "before" | "after")`; `holdStart()` and `releaseStart()` for a late start; `restart()`, which keeps only what a real host would keep; `wipe()`, which loses the whole table and makes a new `tableId`; and `starts`, `effects` and `calls`, which the tests count. Its facts say `kind: "fake"`. The boundary test is `test/integration-boundary.test.ts`: it scans all of `src/` for a bantamkit import, and `src/integration/` for a Python or compiler one.

**C3-2**

```ts
// record.ts: the types of sections 2 and 6, and
export function readRecord(state: WorkflowState<string>): Answer<IntegratedRecord | undefined>;
export function writeRecord<N extends string>(
  state: WorkflowState<N>,
  record: IntegratedRecord,
): WorkflowState<N>;
// attempts.ts
export function issueRecordedAttempt(
  record: IntegratedRecord,
  attempt: Attempt,
  reservation: BudgetReservation,
): Answer<IntegratedRecord>; // reserve
export function launchAttempt(
  record: IntegratedRecord,
  launch: LaunchInput,
): Answer<IntegratedRecord>; // running + lease
export function endAttempt(
  record: IntegratedRecord,
  attemptId: ContractId,
  end: EndInput,
): Answer<IntegratedRecord>;
export function noteRefused<N extends string>(
  state: WorkflowState<N>,
  attemptId: ContractId,
  note: { type: "attempt.refused" | "authorization.denied"; digest?: Digest; codes: string[] },
  now: Timestamp,
): WorkflowState<N>;
export function attemptsOf(record: IntegratedRecord, itemId: string): Attempt[]; // oldest first
// fence.ts
export function nextFence(record: IntegratedRecord): { record: IntegratedRecord; fence: number };
export function checkLease(record: IntegratedRecord, hold: Hold): Answer<Attempt>;
/** a new fence for an ended attempt, stored as its `sealToken` */
export function nextSeal(
  record: IntegratedRecord,
  attemptId: ContractId,
): Answer<{ record: IntegratedRecord; fence: number }>;
// lease.ts
export function takeOver(
  record: IntegratedRecord,
  holder: ContractId,
  now: Timestamp,
  times: LeaseTimes,
  /** `seen`: the answer of the last call; without it no lease of a clock ahead is taken */
  own: { attemptMs: number; seen?: SeenLeases },
  /** `problems`: the leases that a clock ahead has written */
): { record: IntegratedRecord; holds: Hold[]; problems: Refusal[]; seen: SeenLeases };
export function renewLeases(
  record: IntegratedRecord,
  holder: ContractId,
  now: Timestamp,
  times: LeaseTimes,
): IntegratedRecord;
/** ends them in 1970: over on every clock, whatever `skewMs` is; a lease that was given up is not renewed */
export function giveUpLeases(record: IntegratedRecord, holder: ContractId): IntegratedRecord;
/** the attempt with no deadline later than `now + attemptMs` and no cancel later than `now`; for its holder */
export function onThisClock(attempt: Attempt, now: Timestamp, attemptMs: number): Attempt;
// questions.ts
export function askPerson<N extends string>(
  state: WorkflowState<N>,
  attemptId: ContractId,
  now: Timestamp,
): WorkflowState<N>;
export function settleAnswers<N extends string>(
  state: WorkflowState<N>,
  now: Timestamp,
): WorkflowState<N>;
// facts.ts: what a brief leaves out, read from the state; throws when the state cannot give it
export function driveFacts<N extends string>(
  state: WorkflowState<N>,
  item: WorkItem,
): Record<string, unknown>; // { job, unit }
export function experimentationFacts<N extends string>(
  state: WorkflowState<N>,
): Record<string, unknown>; // { baseSha, harness }
// fixtures.ts: test support: a valid attempt, reservation, launch, record and options
// current.ts: the one place that prepares calls of C5
export function setupOf<N extends string>(
  options: IntegratedOptions<N>,
  now: Timestamp,
): AuthorizationSetup<N>; // wrapped methodology (D17)
export function currentOf<N extends string>(
  state: WorkflowState<N>,
  setup: AuthorizationSetup<N>,
  attempt: Attempt,
  now: Timestamp,
  sha256: DigestPort["sha256"],
): Checked<Current>;
export function workersOfItem(record: IntegratedRecord, itemId: string): WorkerActor[];
export function envelopeOf<N extends string>(
  state: WorkflowState<N>,
  setup: AuthorizationSetup<N>,
  attempt: Attempt,
): DispatchEnvelope; // brief of this state; of a launched attempt only, else it throws
// update.ts
export function updateState<T, N extends string>(
  store: StateStorePort<N>,
  decide: (state: WorkflowState<N>) => Decision<T, N>,
): Promise<Answer<T>>;

// options.ts: types only
export interface IntegratedOptions<N extends string = string> {
  /** not wrapped; the runtime does that (D17) */
  methodologyAt: MethodologyAt<N>;
  trustedHosts: string[];
  /** `EvidenceGuard`: D1-spec section 8 and `options.ts` */
  evidence: Omit<TrustedEvidenceOptions, "trustedHosts"> | { guard: EvidenceGuard } | "none";
  /** event position up to which a person has looked at untrusted passes; default 0 */
  trustSince?: number;
  policy: AuthorizationPolicy;
  /** facts of the methodology outside the brief (C5 D10) */
  facts: AuthorizationSetup<N>["facts"];
  /** the action a run needs a grant for before it starts; undefined when it needs none */
  /** whether an event may have changed `facts`; give it when they can return to an old value (C5 D11) */
  factsChanged?: AuthorizationSetup<N>["factsChanged"];
  startGrant(brief: Brief): { action: string; resource: string } | undefined;
  actorFor(item: WorkItem, role: Role): string;
  modelFor(item: WorkItem, role: Role): string;
  /** the evidence kinds a run is started to bring; missing or undefined means every kind (C5 D35a) */
  kindsFor?(item: WorkItem, role: Role): string[] | undefined;
  maxParallel?: number; // default 1
  advisory?: boolean;
  attemptMs?: number;
  leaseMs?: number;
  skewMs?: number;
  pollMs?: number; // default 1,000
  unreachableMs?: number;
  receiptGraceMs?: number;
  onInterrupt?: "detach" | "cancel";
}
export interface UseInput<N extends string> {
  options: IntegratedOptions<N>;
  now: Timestamp;
  sha256: DigestPort["sha256"];
}

export interface LeaseTimes {
  leaseMs: number;
  skewMs: number;
}
export interface LaunchInput {
  attemptId: ContractId; // `issued` in the record
  holder: ContractId;
  tableId: ContractId;
  now: Timestamp;
  times: LeaseTimes;
  attemptMs: number; // sets `deadlineAt`: the ledger line does not keep the wall clock of the reservation
}
export interface EndInput {
  hold?: Hold; // absent only for a queued attempt and for `left`
  state: TerminalAttemptState;
  result?: AttemptResult;
  outcome: AttemptOutcome;
  why?: string;
  usage: Usage | "none"; // "none" releases the reservation
  receipt?: Digest;
  line?: number;
  now: Timestamp;
}
```

These functions move states with `issueAttempt` and `transitionAttempt`, and the ledger with `reserve`, `reconcile` and `release`. A sealed attempt ends as `crashed` with outcome `never-started`; a denied one as `cancelled`; an unknown one as `crashed` with outcome `unknown`.

- `endAttempt` takes `usage: "none"` for a launched attempt only with a hold and only for `never-started`, `cancelled` and `left`, and then sets `sealed`: whoever saw the host's answer had the lease. A queued attempt takes nothing but `"none"`.
- What `issueRecordedAttempt`, `launchAttempt` and `endAttempt` make is checked as the reader checks it (`invalid-shape`), so no write makes a record that the next load refuses. An item has at most one open attempt of each purpose.
- `nextSeal` refuses an attempt that has a `receipt`, a `late` one, or is `sealed`: somebody saw it end.
- `noteRefused` does not count the same report digest of an `attempt.refused` again: the loop reads such a receipt in each round. A denied use counts each time.
- `askPerson` returns the given state for a closed item and for an attempt that has its question; `settleAnswers` is what asks again. For an attempt that has not ended, or that no valid record holds, it throws: a question lost without a sound would let the item run again.
- `updateState` answers `conflict` after 20 repeats. After 3 repeats because of a throw, the error of the store goes to the caller: whether that save wrote is open, and the next load shows it.

**C3-3**

```ts
// blocked.ts
export function openBlockers(item: WorkItem): Blocker[];
export function blockerProblems(item: WorkItem): Refusal[]; // one for each open blocker
export function isAboutBlocker(refusal: Refusal): boolean;
// admission.ts
export function heldTokens(record: IntegratedRecord | undefined): number;
export function withHeldTokens<N extends string>(
  methodology: Methodology<unknown, N>,
  held: number,
): Methodology<unknown, N>;
export function reservationFor<N extends string>(
  state: WorkflowState<N>,
  methodology: Methodology<unknown, N>,
  itemId: string,
  ref: AttemptRef,
  attemptMs: number,
): BudgetReservation;
// launch.ts
export function planLaunch<N extends string>(
  state: WorkflowState<N>,
  input: PlanInput<N>,
): Decision<LaunchPlan, N>;
// dispatch.ts
export function dispatchReady<N extends string>(
  ports: HostPorts<N>,
  options: IntegratedOptions<N>,
  holder: ContractId,
): Promise<Answer<Dispatched>>; // the one launch step; it counts the free places itself, the caller bounds the ports
// unstarted.ts
/** sealed (with `hold`), or still `issued` (without) */
export function endUnstarted<N extends string>(
  state: WorkflowState<N>,
  attemptId: ContractId,
  hold: Hold | undefined,
  end: { outcome: "never-started" | "denied" | "cancelled"; why: string; ask: boolean },
  now: Timestamp,
): Decision<Attempt, N>;
// effect-rules.ts
export function decideEffect<N extends string>(
  state: WorkflowState<N>,
  request: EffectRequest,
  input: EffectInput<N>,
): Decision<EffectPermit, N>;
export function decideRequest<N extends string>(
  state: WorkflowState<N>,
  given: unknown,
  input: EffectInput<N>,
): Decision<AskedEffect, N>;
// effect.ts
export function requestEffect<N extends string>(
  ports: HostPorts<N>,
  options: IntegratedOptions<N>,
  ask: { attemptId: ContractId; action: string; resource: string; by: string },
): Promise<Answer<AskedEffect>>;
export function authorizeEffect<N extends string>(
  ports: HostPorts<N>,
  options: IntegratedOptions<N>,
  request: EffectRequest,
): Promise<Answer<EffectPermit>>;

export interface PlanInput<N extends string> {
  options: IntegratedOptions<N>;
  facts: CapabilityFacts;
  holder: ContractId;
  places: number;
  capacity: number; // a queued attempt needs only this
  now: Timestamp;
  newId: IdPort["next"];
  sha256: DigestPort["sha256"];
}
export interface LaunchPlan {
  orders: StartOrder[];
  holds: Hold[];
  asked: Array<{ item: string; attemptId: ContractId; grantId: ContractId; pending: string }>;
  denied: Array<{ item: string; attemptId: ContractId; refusals: Refusal[] }>;
  refused: Array<{ item: string; refusals: Refusal[] }>; // no attempt was made, or a queued one is left as it is
  skipped: Skipped[];
  reason?: PlanReason;
}
/** `capacity`: what the host said it takes; 0 when it could not tell */
export type Dispatched = LaunchPlan & { capacity: number };
/** Built by the host from the real call, never from the agent's text (C5 section 5). */
export interface EffectRequest {
  grantId: ContractId;
  request: AuthorizationRequest;
  effectKey: string;
  fence: number;
}
export interface EffectPermit {
  grantId: ContractId;
  effectKey: string;
  expiresAt: Timestamp;
  lane: "enforced" | "advisory";
}
export interface AskedEffect {
  grantId: ContractId;
  pending: string;
  lane: "enforced" | "advisory";
}
export type EffectInput<N extends string> = UseInput<N> & { facts: CapabilityFacts };
```

A host passes the highest fence it has seen. Just after a takeover that can be one too low: the refusal is then `stale-lease`, it consumes nothing, writes no event, and the call may be made again.

`decideEffect` checks, in this order: attempt `running`, fence equal to its lease token, no cancel asked, effect key new, grants enforced; then `consumeAuthorization` with `purpose: "effect"`. Its save is the point of C5 section 5: a permit is returned only after `saved`. If the save threw, the next load shows the key, the answer is `effect-replayed`, and the effect must not start.

**Text.** `requestEffect` refuses a run whose `inputDigest` or `profileRevision` is not that of the present state (`grant-denied` at `/attempt/inputDigest` or `/attempt/profileRevision`, D20). The price: after such an edit the run can take no new effect. It has to end first, by itself or by `cancelAttempt`; the next run begins on the present text and may ask. A grant that was approved before the edit is over (C5 D11).

**Lane.** `requestEffect` and `authorizeEffect` read the facts of the host for each call. They refuse with `unsupported-host` when `grants` is not `enforced` (`/facts/grants`) or the attempt was launched in the lane `advisory` (`/attempt/lane`), unless the operator set `advisory: true`; without facts always (`/facts`). The permit and the answer to the request name the lane. C5 fixes the stored text of a question about a grant and finds its entry by it, so the lane is added where the person gets it: in `RunResult.pending`. Whoever shows `state.pending` itself has to add it.

`newId` is called inside the decision and may be called again after a conflict; unused ids are lost, which is harmless.

**C3-4**

```ts
// report-check.ts
export type ReportReading =
  | { kind: "accepted"; report: ExecutionReport }
  | { kind: "not-accepted"; report: ExecutionReport; usage: Usage; refusals: Refusal[] }
  | { kind: "foreign"; refusals: Refusal[] };
/** recordSubject, acceptExecution and the sorting of section 6, step 3; the state has the books of C5 updated */
export function readReport<N extends string>(
  state: WorkflowState<N>,
  receipt: Receipt,
  attempt: Attempt,
  input: UseInput<N>,
): { state: WorkflowState<N>; reading: ReportReading };
/** the usage of a receipt that came after the end; undefined when it is no report of the attempt */
export function readLateUsage<N extends string>(
  state: WorkflowState<N>,
  receipt: Receipt,
  attempt: Attempt,
  input: UseInput<N>,
): Usage | undefined;
// charge.ts
export function lineFor(
  attempt: Attempt,
  usage: Usage,
  reserved: number,
  times: { startedAt: Timestamp; endedAt: Timestamp },
  drive: boolean,
): Accounting;
export function chargeBeside<N extends string>(
  state: WorkflowState<N>,
  attemptId: ContractId,
  line: Accounting,
  turn: boolean,
): WorkflowState<N>; // `left` and verify attempts
/** the rule "Late usage" of section 5; the given state when there is nothing to replace */
export function chargeLate<N extends string>(
  state: WorkflowState<N>,
  methodology: Methodology<unknown, N>,
  attemptId: ContractId,
  usage: Usage,
  now: Timestamp,
): WorkflowState<N>;
/** charges, ends as `left`, and asks (X37, X52); `seen`: the receipt that told how one of them ended */
export function settleLeft<N extends string>(
  state: WorkflowState<N>,
  now: Timestamp,
  seen?: { attemptId: ContractId; receipt: Digest },
): WorkflowState<N>;
/** `sealed` for an ended attempt, and its line to 0 (section 5); refused unless `fence` is its `sealToken` */
export function recordSeal<N extends string>(
  state: WorkflowState<N>,
  attemptId: ContractId,
  fence: number,
  now: Timestamp,
): Decision<Attempt, N>;
// end-run.ts
export function endRun<N extends string>(
  state: WorkflowState<N>,
  methodology: Methodology<unknown, N>,
  hold: Hold,
  end: RunEnd,
  now: Timestamp,
): Decision<Attempt, N>;
export function endVerify<N extends string>(
  state: WorkflowState<N>,
  hold: Hold,
  end: RunEnd,
  now: Timestamp,
): Decision<Attempt, N>;
// ingest.ts
export type Ingested = {
  kind: "committed" | "already" | "late" | "seen" | "ignored";
  attemptId: ContractId;
};
export function decideIngest<N extends string>(
  state: WorkflowState<N>,
  input: IngestInput<N>,
): Decision<Ingested, N>;
/** where `untrustedPasses` has to start (section 6, step 5) */
export function trustStart<N extends string>(
  state: WorkflowState<N>,
  options: IntegratedOptions<N>,
  sha256: DigestPort["sha256"],
): number;
export function ingestReceipt<N extends string>(
  ports: HostPorts<N>,
  options: IntegratedOptions<N>,
  hold: Hold | undefined,
  ref: AttemptRef,
): Promise<Answer<Ingested | { kind: "none" | "lost" }>>;

export type RunEnd =
  | { kind: "report"; reading: Exclude<ReportReading, { kind: "foreign" }>; receipt: Digest }
  | { kind: "unknown"; why: string };
export interface IngestInput<N extends string> {
  options: IntegratedOptions<N>;
  hold?: Hold; // absent for an ended attempt
  ref: AttemptRef;
  receipt: Receipt;
  digest: Digest; // of C5's canonicalJson of the receipt
  sha256: DigestPort["sha256"];
  now: Timestamp;
}
```

`planLaunch` calls `settleLeft`. C3-3 and C3-4 run side by side, so C3-3 works against this signature and the driver joins them; its own tests use no left item. `endRun` is the only caller of `complete()`.

**C3-5**

```ts
// recover-rules.ts
export type Seen =
  | { from: "status"; answer: RunStatus | { kind: "unreachable" } }
  | { from: "cancel"; answer: CancelAnswer | { kind: "unreachable" } }
  | { from: "receipt"; answer: { kind: "none" | "lost" | "unreachable" } };
export type RecoverAction =
  | "supervise"
  | "seal"
  | "read-receipt"
  | "end-unstarted"
  | "end-unknown"
  | "wait"
  | "let-go";
export function recoverStep(
  attempt: Attempt,
  seen: Seen,
  clock: { now: Timestamp; since: Timestamp },
  limits: { unreachableMs: number; receiptGraceMs: number },
  host: { seals: boolean; sameTable: boolean },
): RecoverAction;
// observe.ts
export function observeAttempt<N extends string>(
  ports: HostPorts<N>,
  options: IntegratedOptions<N>,
  hold: Hold,
): Promise<Answer<"running" | "waiting" | "ended" | "let-go">>;
// recover.ts
export function recoverIntegrated<N extends string>(
  ports: HostPorts<N>,
  options: IntegratedOptions<N>,
  holder: ContractId,
): Promise<Answer<Hold[]>>;
```

`sameTable` is `facts.tableId === attempt.tableId`, from facts read after the answer in `seen`; it matters for `absent` and `never-started` only, and without it both give `end-unknown`. When those facts throw, `seen` is `unreachable`.

`since` is when this process first saw the same bad answer. It is not stored: after a restart the wait begins again, which only delays a question. `recoverIntegrated` takes over, ingests all of `receipts.pending`, observes each attempt it holds, and seals ended ones that are `unknown` or `left` (`nextSeal`, `cancel`, facts, `recordSeal`). The run loop of C3-6 takes over and ingests in each round too.

- `recoverIntegrated` finishes everything it can, then answers `ok: false` with all refusals, their paths under `/attempts/<id>`; the holds are then read from the record. An error for one attempt is `engine-refused`; a host that fails is `unsupported-host`; an error of the store outside the work on one attempt goes to the caller.
- `since` is kept for each runner port object, holder and attempt: the caller uses the same port object in each round. A clock that went back starts the wait again.
- An answer without a meaning is `unknown` (from the receipts: `lost`), no answer is `unreachable`. When the host says `unknown` and its receipts cannot be read, the attempt waits: a receipt may be there.
- `observeAttempt` answers `running` when the host says so, and `waiting` when the end is not known yet. It does not send a requested cancel again, and does not settle an item that left while its run is alive: the loop does.
- `recoverIntegrated` gives each host call a third of the lease. One that hangs is `unreachable`, and its wait goes on in the next call.
- An attempt that the host has sealed and whose item has left ends as `never-started`: 0 charged, no question.
- A seal is not asked for from another table; no fence is spent on it. With `seals: false` the cancel is still sent, for it can stop a run that is alive.

**C3-6**

```ts
// limits.ts
export function freePlaces(
  record: IntegratedRecord | undefined,
  capacity: number,
  maxParallel: number,
): number;
// cancel-rules.ts
export function requestCancel<N extends string>(
  state: WorkflowState<N>,
  attemptId: ContractId,
  ask: { by: string; reason: string },
  now: Timestamp,
): Decision<Attempt, N>;
export function decideRevoke<N extends string>(
  state: WorkflowState<N>,
  grantId: ContractId,
  ask: { by: string; reason: string },
  now: Timestamp,
): Decision<{ started: boolean; attempt?: Attempt }, N>;
// cancel.ts
export function cancelAttempt<N extends string>(
  ports: HostPorts<N>,
  options: IntegratedOptions<N>,
  attemptId: ContractId,
  ask: { by: string; reason: string },
): Promise<Answer<Attempt>>;
export function revokeGrant<N extends string>(
  ports: HostPorts<N>,
  options: IntegratedOptions<N>,
  grantId: ContractId,
  ask: { by: string; reason: string },
): Promise<Answer<{ started: boolean }>>;
// answer.ts
export interface PersonAnswer {
  pendingId: string;
  decision: "approve" | "reject";
  by: string;
  actor?: string;
  note: string;
  /** work again: only with approve, on the question of D18 */
  again?: true;
  expiresAt?: Timestamp;
}
export function decideAnswer<N extends string>(
  state: WorkflowState<N>,
  answer: PersonAnswer,
  input: UseInput<N>,
): Decision<{ grantId?: ContractId }, N>;
export function answerPending<N extends string>(
  ports: HostPorts<N>,
  options: IntegratedOptions<N>,
  answer: PersonAnswer,
): Promise<Answer<{ grantId?: ContractId }>>;
// verify.ts
export function planVerify<N extends string>(
  state: WorkflowState<N>,
  ask: { item: string; role: string; by: string },
  input: PlanInput<N>,
): Decision<StartOrder, N>;
export function verifyAgain<N extends string>(
  ports: HostPorts<N>,
  options: IntegratedOptions<N>,
  ask: { item: string; role: string; by: string },
): Promise<Answer<Attempt>>;
// artifact.ts
export function recordArtifact<N extends string>(
  ports: HostPorts<N>,
  options: IntegratedOptions<N>,
  input: {
    item: string;
    commit: CommitId;
    artifactDigest: Digest;
    stage: "delivered" | "integrated";
    hostId: string;
    by: WorkerActor;
  },
): Promise<Answer<undefined>>; // `by`: who delivered or integrated it
// run.ts
export interface RunResult {
  status: "done" | "waiting" | "idle" | "stopped";
  pending: PendingHuman[];
  skipped: Skipped[];
  problems: Refusal[];
}
export function runIntegrated<N extends string>(
  ports: HostPorts<N>,
  options: IntegratedOptions<N>,
  signal?: AbortSignal,
): Promise<RunResult>;
```

`cancelAttempt` only saves the request and tells the host; the holder of the lease, or the next one, ends the attempt. `verifyAgain` launches with a lease of a new holder that gives it up at once after the start, so the run loop takes the attempt over; if nothing supervises, the next `recoverIntegrated` does.

- The loop launches with `dispatchReady` too: one step launches, on ports that have the time limit of the loop, and the free places are counted in the state that the launch replaces.
- No host call takes longer than a third of the lease, and leases are renewed beside the loop. Calls of the store have no limit.
- `problems` are those of the last complete round and the reports that no attempt could use, each once, at most 100. Why an idle job starts nothing is told with `over-budget` at `/capacity`, `/maxParallel` or `/plan`. When the host gives no facts while nothing runs, the loop ends as `idle` with that problem; calling it again resumes.
- An error of the store ends the loop and goes to the caller. 20 conflicts in a row only delay the step.
- A seal that the host could not hear is asked for again after 60 s. So is the cancel of a run that goes on.
- `problems` also names each attempt that ended as `unknown` or `left` and has no receipt and no seal (`unsupported-host` at `/attempts/<id>`: "it may still run; call again to book its result"). The status stays as it is, also `done`, and the loop does not wait for it. Each call asks the host for the seal again. An attempt is `cancelled` only by a receipt or before its start, so it is never one of them.
- A `wait` of the clock that rejects after its signal was aborted has just ended. One that rejects by itself is an error for the caller.
- An id is a text: `["a-1"]` is the key `a-1` of an object, so each call asks for the type before it looks an id up. An id of another type is one that nobody knows (`unknown-attempt`, `grant-denied`) (X85).
- `recoverIntegrated` refuses a `holder` that no lease can keep: `invalid-shape` at `/holder`. `runIntegrated` takes its holder from `ids` and, for such a one, gives `idle` with that problem and the open questions; it starts, renews and writes nothing (X84).
- `cancelAttempt` and `revokeGrant` take the word of a person; `system` is the runtime only. A repeated request keeps the first word.

**C3-7**: `src/integration/index.ts` (section 14).

**Changes to the plan these interfaces need** (for the driver): C3-1 also touches `src/integration/node-ports.ts` and `test/integration-boundary.test.ts`. C3-2 waits for C3-1 (`ports.ts`) and touches all its files above, `options.ts` and `current.ts` included, because C3-3 and C3-4 both use them. C3-3 to C3-6 touch all theirs. C3-6 waits for C3-5 (`observe.ts`) and is now the largest unit: `cancel.ts`, `answer.ts`, `verify.ts`, `artifact.ts`, `limits.ts`, `run.ts`. If it must be split, `answer.ts`, `verify.ts` and `artifact.ts` form the second half. C3-7 also touches `scripts/size.mjs` and `test/api-surface.test.ts`, which name every entry.

## 13. What bantamkit must provide

For the owner of [#374](https://github.com/Ink01101011/bantamkit/issues/374), [#376](https://github.com/Ink01101011/bantamkit/issues/376) and [#377](https://github.com/Ink01101011/bantamkit/issues/377). "Proof" names the case of section 3, 8 or 11 that a test of C3-H shows on a real host.

| #   | Issue | Requirement                                                                                                                                                                                                                                                                                                                                                               | Port                              | Proof                                                            |
| --- | ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------- | ---------------------------------------------------------------- |
| 1   | #374  | A start is stored under its key before anything runs. The same key and input digest again starts nothing (`exists`); another digest is `key-conflict`.                                                                                                                                                                                                                    | `runner.start`                    | X8 with the process killed between the store and the run         |
| 2   | #374  | A cancel of an attempt the host does not know seals its key, durably; a later start is refused. Another `cancel` for the same attempt may come at any time, also after an answer.                                                                                                                                                                                         | `runner.cancel`                   | X4, X6 with a delayed start; X64                                 |
| 3   | #374  | The table of keys, fences and seals is durable: it survives a restart and a crash, and losing it is a fault of the host. It has one `tableId`, made with it and stored in it; a new or restored table gets a new id, never an old one. An order with another `tableId` is refused. The highest fence for each attempt is kept over a restart, and lower ones are refused. | `status`, `cancel`, `start`       | X17 with two processes; X53, X55 with the table removed          |
| 4   | #374  | "I do not know" (`unknown`), "not here" (`absent`) and "cannot be reached" (throws) are three answers. `absent` says that this table never saw the key; an entry that was lost is `unknown`.                                                                                                                                                                              | `runner.status`                   | X9, X10 with the host's data removed or its service stopped      |
| 5   | #374  | Capacity: how many starts it takes now.                                                                                                                                                                                                                                                                                                                                   | `runner.capacity`                 | X40                                                              |
| 6   | #374  | Honest facts, computed by the host adapter and not by a caller's configuration.                                                                                                                                                                                                                                                                                           | `facts`                           | X38 for each supported host                                      |
| 7   | #374  | A store for `drive` states if it does not use `fileStore`: compare-and-swap, durable before it returns. An `ids` of its own never gives an id twice, also after a restore.                                                                                                                                                                                                | `store`, `ids`                    | X3, X12, X14, X15 on that store; X59 with an older copy put back |
| 8   | #376  | One receipt for each attempt, durable before the run counts as finished, kept until acknowledged, listed by run. One that is not acknowledged stays, also when the state does not know its attempt.                                                                                                                                                                       | `receipts`                        | X11, X13 with a kill after the run; X59                          |
| 9   | #376  | The final commit and artifact digest are inspected by the host after the run ended, for every end, also a crash.                                                                                                                                                                                                                                                          | `Receipt.artifact`                | X22 and H5 with an agent that reports another commit             |
| 10  | #376  | Usage from the host's own meter, for crashed and cancelled runs too; `unknown` with a reason when it has none, never 0.                                                                                                                                                                                                                                                   | report `usage`                    | X24, X25, X32; H5                                                |
| 11  | #376  | Evidence names attempt, commit, artifact, harness and verifier as the host saw them. The agent cannot write these fields.                                                                                                                                                                                                                                                 | report `evidence`                 | X21, X22, H5 with a forged self-report                           |
| 12  | #376  | `observedAt` comes from the clock given as `clock`. When the clock of the runner is ahead of the one in the receipts, `observedAt` lies before the launch: `stale-evidence`, the run does not count, and a person is asked.                                                                                                                                               | report, `clock`                   | P1 with a skewed agent clock; X22 with a runner that is ahead    |
| 13  | #377  | Every path to a privileged effect asks `authorizeEffect` immediately before it, with facts the host saw itself: resource, action, actor, attempt, fence. A grant it does not have yet is asked for with `requestEffect`.                                                                                                                                                  | `authorizeEffect`                 | S3, S5, S7: direct and by another path, nothing changes outside  |
| 14  | #377  | No permit, no effect, also when the state cannot be read. The permit is for one effect key and is never given to the agent. The time from permit to effect is bounded; after it the effect is given up and the grant stays spent.                                                                                                                                         | `authorizeEffect`                 | X29 with the state file locked; H4                               |
| 15  | #377  | No broad credential in the agent's context, environment, trace or logs.                                                                                                                                                                                                                                                                                                   | -                                 | S7 and H1 with a search of all four                              |
| 16  | #377  | An effect that has started can be looked up by its key, is never repeated by the host, and its real state is in the receipt, `unknown` when it cannot be found out.                                                                                                                                                                                                       | `Receipt.effects`                 | S4, W7 with a kill during the effect                             |
| 17  | #377  | A run stops when it is cancelled or passes its deadline, its workspace is confined, and the reviewer cannot see the author's.                                                                                                                                                                                                                                             | `runner.cancel`, `isolation`      | X32, X33; H2                                                     |
| 18  | #377  | The list of paths it cannot intercept. If there is one, `grants` is not `enforced`.                                                                                                                                                                                                                                                                                       | `facts`                           | S8                                                               |
| 19  | #376  | The paths the evidence depends on, when the host knows them; after a merge, the integrated commit and artifact.                                                                                                                                                                                                                                                           | `Receipt.scope`, `recordArtifact` | X45; a change outside and inside the scope                       |
| 20  | #377  | The name `human` is passed on only for a person the host has authenticated.                                                                                                                                                                                                                                                                                               | `answerPending`, `verifyAgain`    | H3                                                               |
| 21  | #374  | Each call answers within a third of the lease (40 s by default); a later answer is dropped, and every call but `start` is made again. `start` answers when the order is stored, not when the run has ended.                                                                                                                                                               | `runner`, `receipts`, `facts`     | X8, X10 with a call that hangs                                   |
| 22  | #377  | A person is shown the questions of `RunResult.pending`. The lane of an effect stands there only: whoever shows `state.pending` adds it.                                                                                                                                                                                                                                   | `runIntegrated`                   | X63 on a host with a path it cannot intercept                    |
| 23  | #377  | The word of a person is sent again when its answer was lost. A refusal at `/pendingId` that says `was answered`, with the same decision and the same name, means that the word is stored: it is done, not to be repeated.                                                                                                                                                 | `answerPending`                   | X14 with a kill after the save of the word                       |

## 14. Entry point `ex-workflow/integrated`

Marked `@experimental` in its header, in the guide and in the changelog. On `feat/adlc` only.

- **Values**: `runIntegrated`, `recoverIntegrated`, `cancelAttempt`, `requestEffect`, `authorizeEffect`, `revokeGrant`, `answerPending`, `verifyAgain`, `recordArtifact`, `fileStore`, `nodeClock`, `nodeIds`, `nodeDigest`, `CONTRACT_VERSION`.
- **Types**: all of `ports.ts`; `IntegratedOptions`, `MethodologyAt`, `RunResult`, `EffectRequest`, `EffectPermit`, `PersonAnswer`, `Refusal`, `RefusalCode`, `Answer`, `Hold`, `Attempt`, `AttemptOutcome`, `IntegratedRecord`; and the contract types a host must build or read: `DispatchEnvelope`, `ExecutionReport`, `ExecutionEvidence`, `Usage`, `Provenance`, `AttemptRef`, `AttemptIdentity`, `AuthorizationRequest`, `AuthorizationPolicy`, `ActionRule`, `TrustedEvidenceOptions`, `BudgetReservation`, `Digest`, `CommitId`, `Timestamp`, `ContractId`.
- Not exported: the fake host, and every decision function (`launch.ts`, `effect-rules.ts`, `cancel-rules.ts` and the others of section 2).
- The methodology can come from another copy of the package (ESM beside CJS). `error-code.ts` knows an error of the engine by `name` and `code`; `src/integration/` never asks for its class.
- The functions of C5 are not exported: a host reaches them through the calls above, which add the lock, the present texts and the workers.
- `methodologyAt` takes a built-in methodology as it is: `() => kanban()`. That it is the methodology of the state is up to the operator.
- No existing entry imports `src/integration/`; the boundary test checks it. Their budgets and names do not move. The new entry has its own row in `size-budget.json` at measured size.

## 15. What C5 asks of C3, and where it is

`C5-spec.md`, section 11. Nothing more is needed from C5.

| #   | Asked                                                                                                                                            | Here                                                                                                                      |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------- |
| 1   | Load, texts, digests, `Current` from the stored attempt, consume, save: one step                                                                 | `currentOf`; `planLaunch` step 4; `decideEffect`; I5                                                                      |
| 2   | Start grant with `running`; effect grant in its own write                                                                                        | D1, D15; section 3, L and E                                                                                               |
| 3   | `supersedeStale` after a relevant change                                                                                                         | `planLaunch` step 3                                                                                                       |
| 4   | `workers` from all stored attempts                                                                                                               | `workersOfItem`; the actor rule in section 6                                                                              |
| 5   | `recordDispatch` for every attempt in the write that issues it; `recordSubject`, with `by`, before `acceptExecution`; `integrated` after a merge | `planLaunch` step 6, `planVerify`; `decideIngest` step 2; `recordArtifact`                                                |
| 6   | Acceptance, `complete()` and charge in one write; refusals as events                                                                             | section 6; D8                                                                                                             |
| 7   | Wrapped methodology always; stop on `untrustedPasses`                                                                                            | D17, D10; `planLaunch` step 1; X47                                                                                        |
| 8   | Verify again while `awaiting_human`                                                                                                              | D16; section 7; X45                                                                                                       |
| 9   | `started: true`, of a revoke or of a record in `superseded`: cancel, reconcile, ask when unknown                                                 | `revokeGrant`; `planLaunch` step 3; W7; X29, X44                                                                          |
| 10  | An open authorization question of `drive` holds back every start                                                                                 | `supersedeStale` closes stale ones; section 17                                                                            |
| 11  | `factsChanged` when `facts` can return to an old value                                                                                           | `setupOf` passes it on. The events of `drive` are known to C5; the base and harness of an experimentation are frozen once |

Rows of C5 proven here: N28 (first half) by X30, N67 by X29, both in C3-9.

## 16. Requirements and their proof

| ID  | Requirement of #62                                                                                                                                                                      | Proof                                                         |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| R1  | Items move only through `next()`, `complete()`, `decide()` and, after a run that never started, `returnToQueue`; the host runs only assigned work. A verify attempt moves no item (D16) | section 6; P1; I1, I4; X45                                    |
| R2  | Intent before side effects, durable ids, leases, fencing, compare-and-swap                                                                                                              | sections 2 to 4; C3-M; X1 to X6, X15, X17                     |
| R3  | Recovery before and after execution, commit and receipt; unknown outcomes are reconciled                                                                                                | section 3; X4 to X14, X53 to X58                              |
| R4  | Backpressure, cancel, resume, interruption, open decisions, stale results, idempotent ingest                                                                                            | section 7; X16, X20, X21, X31 to X37, X40, X41, X52, X59, X60 |
| R5  | Rejected and failed attempts are kept; one charge for each execution                                                                                                                    | I2, I12; X22 to X25, X32                                      |
| R6  | A fake host drives a delivery workflow; no bantamkit import                                                                                                                             | P1; X42                                                       |
| R7  | No double transition, charge or reservation, no uncontrolled replay                                                                                                                     | C3-8, C3-9; I1 to I3, I6, I9                                  |
| R8  | Existing tests pass; all authority in `.workflow`; no second checkpoint                                                                                                                 | section 2; the full gate at C3-J                              |
| R9  | The scenarios of 2026-12-27                                                                                                                                                             | section 8; X27 to X30, X38, X43 to X45                        |

## 17. Limits

- A fake host proves decisions, not enforcement: S7 and the real halves of S3 to S6 wait for C3-H.
- An effect that has started is not undone. The runtime says that it does not know, and asks.
- A person who approves "plan it again" while an unreachable old run is still alive can have two runs at work. The question says so (section 3), and the old one is fenced when the host answers again.
- After the state is restored from an older copy, runs launched since then are unknown to it. Their receipts match no attempt and are not acknowledged. When the copy still has the attempt, but never started it (it is still `issued`, or was denied, cancelled or left while it was), the receipt is a problem that names the attempt: it is not acknowledged, not marked as seen and not charged, and the item may have been planned again beside that run. A person has to look at them. A run that the older copy knows is noticed when its lease was taken over since: it ends as `unknown` and is asked about (section 4). When its lease was not taken over, nothing shows that the state is old.
- In `drive` a run that was charged as unknown and is later known never to have started keeps its charge: neither `correctAccounting` nor the ceremony `usage` takes 0 tokens. A person has been asked about it and can see it.
- In `drive` a run that a person moved out by hand and started again by hand, both before the runtime looked, has no exit in the book of the job: it is `left`, asked about when the run by hand has ended, and only the ledger has its charge.
- A run that was alive when its host lost the table goes on unseen: nothing reaches it, and its receipt is lost. The question warns of it.
- Of two live runners whose clocks differ by more than the lease and the skew, the one ahead takes the leases of the other, once for each run, and keeps them; `problems` names the clocks. Nothing starts twice. A runner that is ahead by more than `attemptMs` stops the runs of the other at their deadline, and a person is asked.
- A verify run that ends after its sprint was closed is in the book, and is charged to no iteration: `correctAccounting` finds the iteration by the end of the line, and would not correct an earlier one.
- A run that costs more than its reservation can pass the budget; it is charged and stops the next admission.
- In `drive` any other open question without an item stops every new unit until it is answered: it is about the whole job there. A question about a grant does not.
- Up to 1.5.1 the core moved an item with an open blocker on when its gate was approved. It now refuses that approval (design spec, section 39), and `answerPending` says so at `/blockers/<id>` with what clears it. `exwf next` still starts such an item when a person sent it on by hand.
- A queued attempt holds its WIP place and its reservation while a person thinks.
- Stopping on an untrusted pass finds it afterwards; a plain `decide()` cannot be prevented.
- `exwf next` on the same state starts items this runtime does not supervise. It leaves them alone: no question, answer or rejection stops such a run (I15). What the runtime has to ask or to block waits for the end of that run (section 3). When the person who said no has worked on the item by then, the word does not count any more, and the question is asked again.
- A "no" to a question that is not about a lost run, on an item that went on by hand, only closes the question: the item is not held.
- A "no" to the start grant of an item that another hand has started in the meantime is refused aloud, and has to be given again when that run has ended.
- A person whose word was saved, but whose answer was lost, is told `was answered` when they send it again. It was taken; nothing happens twice.
- A runner whose clock is ahead of the receipts of its host gets `stale-evidence` for a good run, and a person is asked.
- An edit of the approved text does not stop a run whose start grant was `once`, or had run out: the grant is not open any more. The result is judged as evidence, and a person can cancel the run or revoke the grant.
- `drive` has no stage gate, so a run that its guard refused is asked about as in D4: each approval of "plan it again" may start one more run (planner, D18).
- `experimentation` takes no `partial` completion, so a run that failed, or that its gate refused, does not end by itself, and nobody is asked. The item stays `in_progress`, the reservation is held, and the job is `idle` with `engine-refused` at `/attempts/<id>/handoff`. The way out is the ceremony `terminate`; then the run is charged once (X83).
- A methodology that this package does not know is taken as one with iterations: `verifyAgain` is refused there without an open one.
- A question of a guarded gate that a plain `decide()` approves passes the gate unseen, as one of the engine does; the next plan stops on it (`untrusted-pass`).
- Python: the decision files compile with crabpot if they stay plain functions and data. The shells and `node-ports.ts` are Node only, and no unit of #62 ships them for Python.
