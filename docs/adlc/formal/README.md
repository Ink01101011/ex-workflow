# A small model of the ADLC lifecycle

`Lifecycle.tla` is a TLA+ model of items, attempts, grants, one host, runners that crash and one person
(#66). It is written from [C3-spec](../specs/C3-spec.md) sections 3 to 9 and
[C5-spec](../specs/C5-spec.md) sections 3 to 5, not from the code. TLC, a model checker, goes through
every order of its steps within small bounds.

**What a good result says**: the rules of the model hold within these bounds. It says nothing about the
code itself; the link to the code is the mapping below, and a person has to judge it.

## Files

| File               | What it is                                                                  |
| ------------------ | --------------------------------------------------------------------------- |
| `Lifecycle.tla`    | the model, its safety invariants and one liveness property                  |
| `Lifecycle.cfg`    | 2 items, 2 runners, 2 actors, 2 attempts, 1 trouble                         |
| `Retry.cfg`        | 1 item, 3 attempts, no effects: a review that is done again, two retries    |
| `Ends.cfg`         | the liveness property, with 1 item and 1 actor                              |
| `mapping.json`     | each action, variable, state, refusal code and rule, and what it stands for |
| `drift.mjs`        | compares `mapping.json` with the code, the tests and the model              |
| `tool.json`        | the pinned tool: source, version, sha256                                    |
| `results/`         | the recorded result of each configuration                                   |
| `Broken.tla`       | the same model, with what leads TLC to a longer counterexample              |
| `broken.mjs`       | the broken models: the rule that is off, what breaks, what the code does    |
| `counterexamples/` | what TLC found for each broken model, with the command                      |

"Trouble" is a crash, a lost run, a host out of reach for too long, a takeover from a live runner, a
changed spec or a new subject. The bound counts all of them together.

## Run it

It is opt-in: not in `pnpm run ci`, and no part of the package. It needs Java (tried with 25) and the jar of
`tool.json`, which you download yourself. A jar with another sha256 is refused.

```sh
export EXWF_TLA_JAR=/path/to/tla2tools.jar
node scripts/check-formal.mjs                                          # Lifecycle.cfg
node scripts/check-formal.mjs --config docs/adlc/formal/Retry.cfg
node scripts/check-formal.mjs --config docs/adlc/formal/Ends.cfg
```

Options: `--jar`, `--java`, `--workers` (4), `--heap-mb` (4096), `--limit-s` (600). It prints one JSON
result:

| `status`              | Exit | Meaning                                                                   |
| --------------------- | ---- | ------------------------------------------------------------------------- |
| `holds-within-bounds` | 0    | every state within the bounds was looked at, and every property holds     |
| `violated`            | 1    | a property does not hold: `broken` names it, `steps` lead to it           |
| `inconclusive`        | 2    | the time or memory limit came first; this is no good result               |
| `tool-failure`        | 3    | no Java, no jar, wrong hash or version, a parse error, or no clear answer |
| `model-drift`         | 4    | the mapping does not fit the code or the model; TLC was not started       |

After a change of the model or a configuration, store the results again; a test compares the hashes:

```sh
node scripts/check-formal.mjs --config docs/adlc/formal/Retry.cfg > docs/adlc/formal/results/Retry.json
```

## Recorded results

TLC 2026.12.27.014309 (release v1.8.0), Eclipse Temurin 25.0.5, 4 workers, 4 GB, on a laptop.

| Configuration   | Bounds                                                         | States     | Distinct  | Depth | Time | Status              |
| --------------- | -------------------------------------------------------------- | ---------- | --------- | ----- | ---- | ------------------- |
| `Lifecycle.cfg` | 2 items, 2 runners, 2 actors, 2 attempts, 1 trouble            | 20,012,240 | 6,117,008 | 32    | 66 s | holds-within-bounds |
| `Retry.cfg`     | 1 item, 2 runners, 2 actors, 3 attempts, 1 trouble, no effects | 17,430,035 | 6,476,668 | 33    | 69 s | holds-within-bounds |
| `Ends.cfg`      | 1 item, 2 runners, 1 actor, 2 attempts, 1 trouble              | 2,618,877  | 1,097,562 | 31    | 56 s | holds-within-bounds |

The figures and hashes are in `results/`. Larger bounds were tried and did not end in
10 minutes, so nothing is said about them: `Retry.cfg` with effects (more than 40 million distinct states),
also with 1 runner (57 million), and with 2 troubles (55 million). `Retry.cfg` leaves effects out with the
constraint `NoEffects`, which its result names.

## What is checked

| Property                                     | In words                                                                                                                                                         |
| -------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `EvidenceBehindSuccess`                      | an item at its gate has evidence that a trusted host attested and that is not the author's; when it is done, the evidence is about the present text and artifact |
| `NothingAgainstARule`                        | no start and no effect without a grant that is current in the state its write replaces; no end written under an old token                                        |
| `OneStart`, `OneEffect`                      | one start and one effect for each attempt                                                                                                                        |
| `NoEffectWithoutUse`, `StartOnlyAfterLaunch` | the intent is stored before the act                                                                                                                              |
| `OneCharge`                                  | one charge for a run that began, none for one that is known not to have begun                                                                                    |
| `NoRetryWithoutAPerson`                      | after an unknown, cancelled or not accepted end nothing starts without a person's word                                                                           |
| `AcknowledgedIsCommitted`                    | a receipt is acknowledged only after it is in the state                                                                                                          |
| `EndIsFinal`                                 | a finished attempt never changes its end                                                                                                                         |
| `EveryRunEnds`                               | liveness: a run that was launched does not stay open                                                                                                             |

Only one liveness property is there: liveness needs the space without symmetry, which is up to 8 times
larger for `Lifecycle.cfg`, so it has bounds of its own. `EveryRunEnds`
assumes that the host starts and ends what it was sent, and that some runner always goes on. Nothing is assumed of a person. Without the second assumption TLC finds a run that stays open.

Each rule of the protocol has a name in `Rules`. `Off` leaves rules out, so a broken model is one
changed line of a configuration. With any one of the 13 rules off, TLC finds a violation within the
bounds of `Lifecycle.cfg`: no rule is there for nothing.

| Rule off                               | What breaks               |
| -------------------------------------- | ------------------------- |
| `start-grant`, `effect-grant`, `fence` | `NothingAgainstARule`     |
| `effect-once`                          | `OneEffect`               |
| `end-is-final`                         | `EndIsFinal`              |
| `ack-after-commit`                     | `AcknowledgedIsCommitted` |
| `ask-after-unknown`, `persons-word`    | `NoRetryWithoutAPerson`   |
| `seal`, `late-replaces`                | `OneCharge`               |
| `trusted`, `current`, `independent`    | `EvidenceBehindSuccess`   |

### Broken models and the code

Each of the 15 broken models is `Lifecycle.cfg` with one rule off. TLC has to find a violation of the
expected property in each, else the command ends with exit 1:

```sh
node scripts/check-formal.mjs --broken all            # or the name of one
node scripts/check-formal.mjs --broken all --record   # after a change of a model: writes the files again
```

It takes about half a minute. One worker is always used, so the counterexample is the same in every run.

`test/adlc-formal-traces.test.ts` (normal suite, no Java) plays each counterexample from
`test/fixtures/adlc/formal/` on the real code with the fake host. After each step the state of the code is
the one of the model. Then comes the step that only the broken model takes: there the test compares what
the code refuses, with its code, and what is stored. With the guard of the rule taken out of the code, each
of the 15 is red.

- One trace is one order of steps, the shortest that TLC finds. The test says that the code stops there; it
  says nothing about other orders.
- The bookkeeping of the model itself (`NothingAgainstARule`) is close to the rules `fence`, `start-grant` and
  `effect-grant`. For these three the played trace is what counts. The two grants are violated by
  `RevokedStaysRevoked` of `Broken.tla`, which does not read that bookkeeping.
- `lead` in `broken.mjs` leaves steps out, so that TLC shows another order than the shortest one: an edit
  before the review is read, another commit at the gate. It adds no step.
- A model step can be less than one call here. In the fake host an order arrives and starts in one act, and
  a runner that acknowledges without a commit is played as one that reads a receipt it does not hold.

With `Lifecycle.cfg` every action is taken but `AnswerOfNobody`, which exists only without
the rule `persons-word`.

## What is assumed

- **State**: a write is whole or not there, and one that meets a newer state changes nothing. So one
  action is one write, and a lost compare is no step. The store and its lock are tested elsewhere.
- **Host**: it starts a key once and never after it was sealed, its receipt is stored before a run is
  told as finished, a lost run never comes back with a receipt, and it acts once on one permit. What a
  real host owes is in bantamkit #374, #376 and #377; the fake host of the tests is no proof of it.
- **Messages**: a start may arrive late, also after a takeover, and any number of times. A receipt may be
  read by any runner, late, and again.
- **Lease**: it may be taken over at any time, so no clock is trusted. Time itself is not in the model.
- **Person**: says yes, no or nothing, at any time. Who is a person is given; the host vouches for it.
- **Evidence**: a report of a reviewer is trusted or not, by chance. Digests do not collide.

## What is left out

- The outcomes `verified` and `left`, the statuses `review` and `dropped`: no verification at an open
  gate, no move of an item by another hand, no rework after a rejected gate. A blocked item stays blocked.
- Time: deadlines, the expiry of a grant, grace times, clocks that are ahead.
- Money and places: reservations, budgets, capacity, tokens. A charge is only counted.
- Grants of many uses and more than one effect in a run. A review needs no start grant here.
- The methodologies, their boards and sprints; dependencies between items; the stored form of a state;
  older releases.
- A failure of the store or of the operator's own code in the middle of a call.

The random-schedule model of #62 (`scripts/model-adlc-recovery.ts`) has clocks, leases and many of these,
but looks at a sample of long orders. This one looks at every order, of a smaller world.

## The mapping to the code

`mapping.json` holds it as data, with a function in `src/` and a test for each action. In short:

| Action           | Functions                                                                                         | First test                                                                                                            |
| ---------------- | ------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `Dispatch`       | `planLaunch`, `askStart`, `issueRecordedAttempt`, `requestAuthorization`, `recordDispatch`        | `attempts.test.ts` "a new attempt is issued and its reservation held"                                                 |
| `Launch`         | `launch`, `launchAttempt`, `consumeAuthorization`                                                 | `launch.test.ts` "X2: a queued attempt waits for its answer, then is launched once after a fresh consume"             |
| `Deny`           | `deny`, `endUnstarted`, `closeStale`, `supersedeStale`                                            | `launch.test.ts` "X27: the spec changed while queued: denied, not charged, and B is asked as a new attempt"           |
| `Send`           | `dispatchReady`                                                                                   | `dispatch.test.ts` "X1: a launch that was not saved is no attempt and no start; the next one is"                      |
| `TakeOver`       | `takeOver`, `nextFence`, `takeOverAll`                                                            | `lease.test.ts` "X17: after a takeover the old hold is stale, and the old holder renews nothing"                      |
| `Seal`           | `askCancel`, `recoverStep`                                                                        | `observe.test.ts` "X4: an attempt the host does not know is sealed: nothing charged, nobody asked"                    |
| `EndUnstarted`   | `endUnstarted`, `endAttempt`                                                                      | `attempts.test.ts` "a sealed attempt is free, whatever ends it"                                                       |
| `EndUnknown`     | `endAsUnknown`, `endRun`, `askPerson`                                                             | `observe.test.ts` "X9, X56: lost, forgotten or not known any more: charged once, asked once"                          |
| `Commit`         | `decideIngest`, `readReport`, `endRun`, `recordSubject`, `acceptExecution`, `withTrustedEvidence` | `ingest.test.ts` "X16: the same receipt twice is one commit and one `already`, in every methodology"                  |
| `BookLate`       | `chargeLate`, `readLateUsage`                                                                     | `ingest.test.ts` "X25: usage that arrives after an unknown end corrects the line once"                                |
| `SealLate`       | `sealEnded`, `nextSeal`, `recordSeal`                                                             | `charge.test.ts` "X57: a seal after the end takes the charge back, once; the turn stays"                              |
| `Acknowledge`    | `ingestReceipt`, `recoverIntegrated`                                                              | `recover.test.ts` "X13: a commit whose acknowledgement was lost is acknowledged, and nothing is written"              |
| `AskEffect`      | `requestEffect`, `decideRequest`, `askGrant`                                                      | `effect.test.ts` "requestEffect asks once: the same again names the open or approved grant"                           |
| `PermitEffect`   | `authorizeEffect`, `decideEffect`, `consumeAuthorization`                                         | `effect.test.ts` "one permit: the grant is consumed and the key stored in one write"                                  |
| `DoEffect`       | the host                                                                                          | `adlc-recovery.e2e.test.ts` "X44: an effect was permitted and the receipt does not say what became of it"             |
| `HostStart`      | `RunnerPort.start`                                                                                | `adlc-recovery.e2e.test.ts` "X8: the answer to the start is lost while the run is alive: supervised, one start"       |
| `HostEnd`        | `ReceiptPort.read`                                                                                | `end-run.test.ts` "which end is accepted, and which one asks a person"                                                |
| `HostLoses`      | `ReceiptAnswer`                                                                                   | `adlc-recovery.e2e.test.ts` "X53: the host lost its table while an attempt runs: unknown, charged, not planned again" |
| `Decide`         | `answerPending`, `answerGrant`, `issueAuthorization`                                              | `answer.test.ts` "an approved start grant is issued under the name of the person, and the run starts"                 |
| `Revoke`         | `revokeGrant`, `decideRevoke`, `revokeAuthorization`                                              | `cancel.test.ts` "revokeGrant: a grant that was not used is closed, and its run goes on"                              |
| `Cancel`         | `cancelAttempt`, `requestCancel`                                                                  | `cancel.test.ts` "a queued attempt ends: its grant is closed, its item is in its queue, one question, no charge"      |
| `AnswerRetry`    | `answerEntry`, `settleAnswers`, `personProblems`                                                  | `questions.test.ts` "a lost run is charged once, and approve plans the item again"                                    |
| `AnswerOfNobody` | `personProblems`, `settleAnswers`                                                                 | `answer.test.ts` "no role, engine or worker answers, for each kind of question"                                       |
| `ApproveGate`    | `answerPending`, `trustedEvidence`, `independentIn`                                               | `verify.test.ts` "approve is refused, one verification, then it passes once"                                          |
| `EditSpec`       | `ItemPatch`, `EVIDENCE_ITEM_FIELDS`                                                               | `adlc-races-grants.e2e.test.ts` "against the effect: the state write decides"                                         |
| `NewSubject`     | `recordSubject`, `recordArtifact`                                                                 | `report-check.test.ts` "a check after the merge does not take integrated back; another commit is a new delivery"      |
| `Crash`          | `runIntegrated`                                                                                   | `adlc-recovery.e2e.test.ts` "R7: one item: a death before and after every port call and save"                         |

| Variable        | Field                                                                                                                              |
| --------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `item.status`   | `WorkItem.status`                                                                                                                  |
| `item.stage`    | `WorkItem.stage`                                                                                                                   |
| `item.spec`     | `Attempt.inputDigest`, `WorkItem.description`, `WorkItem.acceptance`; the digest of the fields that a grant and evidence depend on |
| `item.subject`  | `SubjectInput.commit`, `SubjectInput.artifactDigest`                                                                               |
| `item.author`   | `DispatchInput.worker`, `Attempt.actor`                                                                                            |
| `item.evidence` | `TrustedItem.report`, `TrustedItem.independent`, `TrustedItem.stale`                                                               |
| `item.asked`    | `PendingHuman.id`, `Attempt.pending`                                                                                               |
| `att.item`      | `Attempt.ref`                                                                                                                      |
| `att.role`      | `Attempt.role`                                                                                                                     |
| `att.actor`     | `Attempt.actor`                                                                                                                    |
| `att.spec`      | `Attempt.inputDigest`                                                                                                              |
| `att.subject`   | `Attempt.workflowRevision`; the place in the log at which the run was sent                                                         |
| `att.state`     | `Attempt.state`                                                                                                                    |
| `att.outcome`   | `Attempt.outcome`                                                                                                                  |
| `att.token`     | `Lease.token`, `IntegratedRecord.fence`                                                                                            |
| `att.start`     | `Attempt.startGrant`, `AuthorizationRecord.status`                                                                                 |
| `att.effect`    | `Attempt.effects`, `AuthorizationRecord.status`                                                                                    |
| `att.cancel`    | `Attempt.cancel`                                                                                                                   |
| `att.receipt`   | `Attempt.receipt`, `Attempt.late`                                                                                                  |
| `att.sealed`    | `Attempt.sealed`                                                                                                                   |
| `att.answer`    | `Attempt.answer`                                                                                                                   |
| `att.charges`   | `Attempt.line`, `IntegratedRecord.ledger`                                                                                          |
| `host.run`      | `RunStatus`, `CancelAnswer`                                                                                                        |
| `host.sent`     | `StartOrder.key`                                                                                                                   |
| `host.begun`    | counted by the model; the fake host of the tests counts it too                                                                     |
| `host.effects`  | counted by the model                                                                                                               |
| `host.receipt`  | `Receipt.report`, `Receipt.effects`                                                                                                |
| `host.acked`    | `ReceiptPort.acknowledge`                                                                                                          |
| `hold`          | `Hold`; in the memory of a runner                                                                                                  |
| `order`         | `StartOrder`; in the memory of a runner                                                                                            |
| `trouble`       | a bound of the model                                                                                                               |
| `bad`           | a note of the model for its own invariant                                                                                          |

`test/adlc-formal.test.ts` (in the normal suite, no Java) is red when a function, field, event, refusal
code or test that the mapping names is gone; when an item status, attempt state, outcome or grant status
appears that it does not name; and when the model has an action, variable or rule that it does not name.
It compares names. That a function still does what its action says is for its own tests and for a reader.
