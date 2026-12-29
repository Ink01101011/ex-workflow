# A small model of the ADLC lifecycle

`Lifecycle.tla` is a TLA+ model of items, attempts, grants, one host, runners that crash and one person
(#66). It is written from [C3-spec](../specs/C3-spec.md) sections 3 to 9 and
[C5-spec](../specs/C5-spec.md) sections 3 to 5, not from the code. TLC, a model checker, goes through
every order of its steps within small bounds.

**What a good result says**: the properties below hold for the model within these bounds. It says nothing about the
code itself; the link to the code is the mapping below, and a person has to judge it.

## Files

| File               | What it is                                                                  |
| ------------------ | --------------------------------------------------------------------------- |
| `Lifecycle.tla`    | the model, its safety invariants and one liveness property                  |
| `Lifecycle.cfg`    | 2 items, 2 runners, 2 actors, 2 attempts, 1 trouble                         |
| `Retry.cfg`        | 1 item, 3 attempts, no effects: a review that is done again, two retries    |
| `Effects.cfg`      | 1 item, 3 attempts, 1 runner, an effect in the last attempt only            |
| `Trouble.cfg`      | 1 item, 2 attempts, 1 actor, 2 troubles                                     |
| `Runners.cfg`      | the same with 3 runners                                                     |
| `Unstarted.cfg`    | 5 attempts of 1 item of which none begins: the fourth asks a person         |
| `Ends.cfg`         | the liveness property, with 1 item and 1 actor                              |
| `mapping.json`     | each action, variable, state, refusal code and rule, and what it stands for |
| `drift.mjs`        | compares `mapping.json` with the code, the tests and the model              |
| `tool.json`        | the pinned tool: source, version, sha256                                    |
| `results/`         | the recorded result of each configuration                                   |
| `Broken.tla`       | the same model, with what leads TLC to a longer counterexample              |
| `broken.mjs`       | the broken models: the rule that is off, what breaks, what the code does    |
| `traces.mjs`       | a counterexample as one line for each step, and back to whole states        |
| `counterexamples/` | what TLC found for each broken model, with the command                      |

Each configuration has its own bounds, and together they are not one run with the largest of each:
nothing is said about, for example, 3 attempts with 2 troubles.

"Trouble" is a crash, a lost run, a host out of reach for too long, a takeover from a live runner, a
changed spec or a new subject. The bound counts all of them together.

## Run it

It is opt-in: not in `pnpm run ci`, and no part of the package. It needs Java (tried with 25) and the jar of
`tool.json`, which you download yourself. A jar with another sha256 is refused. Java itself is not pinned: it is the
`java` of the path or what `--java` names, and `tool` in the result says which command and which Java it was.

```sh
export EXWF_TLA_JAR=/path/to/tla2tools.jar
node scripts/check-formal.mjs                                          # Lifecycle.cfg
node scripts/check-formal.mjs --config docs/adlc/formal/Retry.cfg
node scripts/check-formal.mjs --config docs/adlc/formal/Ends.cfg
```

Options: `--jar`, `--java`, `--workers` (4), `--heap-mb` (4096), `--limit-s` (600). It prints one JSON
result:

| `status`              | Exit | Meaning                                                                                                                                                         |
| --------------------- | ---- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `holds-within-bounds` | 0    | every state within the bounds was looked at, and every property holds                                                                                           |
| `violated`            | 1    | a property does not hold: `broken` names it, `steps` lead to it                                                                                                 |
| `inconclusive`        | 2    | the time or memory limit came first; this is no good result                                                                                                     |
| `tool-failure`        | 3    | no Java, no jar, wrong hash or version, a parse error, no clear answer, a configuration that is not plain, or another number of states than in the recorded run |
| `model-drift`         | 4    | the mapping does not fit the code or the model; TLC was not started                                                                                             |

A configuration is plain when it has only the sections that the recorded ones have, and replaces no definition with
`<-`: an `ACTION_CONSTRAINT` or a `VIEW` would make TLC look at less, and its output would not say so. The bounds of the
recorded configurations and the sha256 of the model are pinned in `mapping.json`. So a property that is changed to
`TRUE`, or a step that is never taken any more, is a drift until a person has read the change and pinned it.

After a change of the model or a configuration, pin it, then store the results again; a test compares the hashes:

```sh
node scripts/check-formal.mjs --config docs/adlc/formal/Retry.cfg > docs/adlc/formal/results/Retry.json
```

## Recorded results

TLC 2026.12.27.014309 (release v1.8.0), Eclipse Temurin 25.0.5, 2 workers, 4 GB, on a laptop.

| Configuration   | Bounds                                                                       | States     | Distinct  | Depth | Time  | Status              |
| --------------- | ---------------------------------------------------------------------------- | ---------- | --------- | ----- | ----- | ------------------- |
| `Lifecycle.cfg` | 2 items, 2 runners, 2 actors, 2 attempts, 1 trouble                          | 26,426,317 | 8,175,791 | 32    | 192 s | holds-within-bounds |
| `Retry.cfg`     | 1 item, 2 runners, 2 actors, 3 attempts, 1 trouble, no effects               | 18,554,582 | 6,990,555 | 33    | 199 s | holds-within-bounds |
| `Effects.cfg`   | 1 item, 1 runner, 1 actor, 3 attempts, 1 trouble, an effect in the last only | 3,552,503  | 1,379,310 | 37    | 29 s  | holds-within-bounds |
| `Trouble.cfg`   | 1 item, 2 runners, 1 actor, 2 attempts, 2 troubles                           | 15,081,665 | 5,683,724 | 33    | 117 s | holds-within-bounds |
| `Runners.cfg`   | 1 item, 3 runners, 1 actor, 2 attempts, 2 troubles                           | 17,648,969 | 6,669,518 | 33    | 155 s | holds-within-bounds |
| `Unstarted.cfg` | 1 item, 1 runner, 1 actor, 5 attempts, 0 trouble, no run begins              | 60,664     | 17,669    | 41    | 1 s   | holds-within-bounds |
| `Ends.cfg`      | 1 item, 2 runners, 1 actor, 2 attempts, 1 trouble                            | 3,420,200  | 1,461,036 | 31    | 115 s | holds-within-bounds |

The figures and hashes are in `results/`. A constraint is part of the bounds: what lies behind it is not
looked at, and each result names it. Three larger bounds were tried with the model as it was first and did
not end in 10 minutes, so nothing is said about them: `Retry.cfg` with effects, also with 1 runner, and with
2 troubles.

## As evidence for a gate (optional)

`verifier-profile.json` is a practice profile with one `check` of kind `formal-model`. Nothing uses it by itself: a site lists it in its binding and pins the digest that `node scripts/adlc-formal-evidence.mjs --harness` prints. `node scripts/adlc-formal-evidence.mjs docs/adlc/formal/results/*.json` turns recorded results into the outcome of one run:

| Results | Outcome |
| --- | --- |
| All seven configurations hold, on the model, tool and version of this checkout | `succeeded` |
| One is `violated` | `failed` |
| One is `inconclusive` | `inconclusive` |
| One is `tool-failure` | the run crashed, no evidence |
| `model-drift`, an unknown status, a missing configuration, another model or tool | refused, nothing to report |

Only `succeeded` opens the gate, and it says what the bounded model says, no more. A result names no commit, so the host runs the check on the artifact that it reports it for. The digest covers `mapping.json`, which follows the code: after such a change the site pins it again.

## What is checked

| Property                                     | In words                                                                                                                                                                             |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `EvidenceBehindSuccess`                      | an item at its gate has evidence that a trusted host attested and whose actor is nobody whose work on it began; when it is done, the evidence is about the present text and artifact |
| `CleanSuccess`                               | accepted is only a run that completed, with a known end of its effect; a review also is about the text and artifact of that moment                                                   |
| `EndedByItsHolder`                           | the runner that writes the end is the one that got the lease last                                                                                                                    |
| `StartHasWord`, `EffectHasWord`              | at the use, a person had said yes to the text that was sent out, had not taken it back, and the item still had that text                                                             |
| `NoUseAfterCancel`                           | an attempt that is to stop gets no permit for an effect                                                                                                                              |
| `OneStart`, `OneEffect`                      | one start and one effect for each attempt                                                                                                                                            |
| `NoEffectWithoutUse`, `StartOnlyAfterLaunch` | the intent is stored before the act                                                                                                                                                  |
| `OneCharge`, `ChargedMayHaveRun`             | one charge for a run that began, none for one that is known not to have begun                                                                                                        |
| `NoRetryWithoutAPerson`                      | after an unknown, cancelled or not accepted end, or a cancel of a run that never started, nothing starts without a person's word                                                     |
| `FourthUnstartedAsks`                        | nor after four attempts in a row that never started                                                                                                                                  |
| `RejectedStays`                              | nor after a person refused the start                                                                                                                                                 |
| `ReviewedIsDelivered`                        | an item is reviewed, waits at its gate or is done only after accepted work on it, with a recorded artifact                                                                           |
| `AcknowledgedIsCommitted`                    | a receipt is acknowledged only after it is in the state                                                                                                                              |
| `AsksOnItsText`                              | a run asks for an effect only while the item has the text the run began on                                                                                                           |
| `EndIsFinal`                                 | a finished attempt never changes its end                                                                                                                                             |
| `EveryRunEnds`                               | liveness: a run that was launched does not stay open                                                                                                                                 |

A property that is true because its own guard is true shows nothing. So the variable `watch` holds what
happened (who got the lease last, who wrote the end, which text a person said yes to), no guard reads it, and
no safety property uses a definition that the protocol uses. `drift.mjs` checks both by name, and looks at every part of
a line but the next value of `watch` and `UNCHANGED`.

What the properties do **not** show:

- `OneStart`, `NoEffectWithoutUse` and `StartOnlyAfterLaunch` have no named rule and no broken model. They
  restate what is assumed of the host and of the order of two writes; they are violated only when that is
  changed.
- `AsksOnItsText`, `NoUseAfterCancel` and `CleanSuccess` say what their guard says, about the step itself: they show that
  the guard is there, not that it is the right one. Without the rule `effect-text` no other property breaks, with 1 item:
  the use of the grant is refused by `effect-grant`, for the text is no longer the one that was sent out.
- In some configurations a property has nothing to look at: `EffectHasWord`, `AsksOnItsText`, `OneEffect`,
  `NoEffectWithoutUse` and `NoUseAfterCancel` in `Retry.cfg` and `Unstarted.cfg`; `FourthUnstartedAsks`
  everywhere but in `Unstarted.cfg`; `EndedByItsHolder` with 1 runner (`Effects.cfg`, `Unstarted.cfg`);
  `AcknowledgedIsCommitted`, `CleanSuccess` and `ReviewedIsDelivered` in `Unstarted.cfg`, where no run begins. With 1 actor (`Effects.cfg`, `Trouble.cfg`, `Runners.cfg`) no review is
  independent, so no item reaches its gate.

Only one liveness property is there: liveness needs the space without symmetry, which is up to 8 times
larger for `Lifecycle.cfg`, so it has bounds of its own. `EveryRunEnds`
assumes that the host starts and ends what it was sent, and that some runner always goes on. Nothing is assumed of a person. Without these assumptions (`SPECIFICATION Spec`) TLC finds a run that
stays open: it was sent, a runner asked to seal it, and nobody goes on.

Each rule of the protocol has a name in `Rules`. `Off` leaves rules out: one changed line of a
configuration. With any one of the 16 rules off, TLC finds a violation within the
bounds of `Lifecycle.cfg`: no rule is there for nothing.

| Rule off                            | What breaks               |
| ----------------------------------- | ------------------------- |
| `start-grant`                       | `StartHasWord`            |
| `effect-grant`                      | `EffectHasWord`           |
| `effect-text`                       | `AsksOnItsText`           |
| `fence`                             | `EndedByItsHolder`        |
| `effect-once`                       | `OneEffect`               |
| `end-is-final`                      | `EndIsFinal`              |
| `ack-after-commit`                  | `AcknowledgedIsCommitted` |
| `ask-after-unknown`, `persons-word` | `NoRetryWithoutAPerson`   |
| `seal`, `late-replaces`             | `OneCharge`               |
| `only-delivered`, `new-subject`     | `ReviewedIsDelivered`     |
| `trusted`, `independent`            | `EvidenceBehindSuccess`   |
| `current`                           | `CleanSuccess`            |

Some parts of guards have no name in `Rules`. Taken out of the model by hand, with small bounds, these break no property:

- Everybody who was sent to work on the item is refused at the commit of a review, and who gave no accepted
  report is not sent to review at all. With either one weakened alone nothing breaks; with both,
  `EvidenceBehindSuccess` does.
- An item that waits in the queue has no open attempt, so the check for one is not needed.
- A runner without a hold may seal, a runner that crashed may still send its order, and a late receipt may be
  booked again: no property depends on these three.

### Broken models and the code

Each of the 22 broken models has exactly one word in `Off`, and no other rule or step of the model is changed. 14 are
`Lifecycle.cfg` with that word and nothing else. The other 8 also change what TLC looks at, so for them "the rule is
off" is not all: 6 check one property of `Broken.tla` in place of all those of `Lifecycle.cfg`, 6 have a constraint that
leaves steps out (`lead`), and 1 has other bounds. The first lines of each file in `counterexamples/` say which. One rule
can be more than one check: `independent` is off both before the dispatch of a reviewer and at the end of the review.
TLC has to find a violation of the expected property in each, else the command ends with exit 1:

```sh
node scripts/check-formal.mjs --broken all            # or the name of one
node scripts/check-formal.mjs --broken all --record   # after a change of a model: writes the files again
```

It takes about half a minute. One worker is always used, so the counterexample is the same in every run.

`test/adlc-formal-traces.test.ts` (normal suite, no Java) plays each counterexample from
`test/fixtures/adlc/formal/` on the real code with the fake host. A fixture has one line for each step, with
what the step chose and what it changed; the test builds the whole state from them, and compares it with the code after
each step. Then comes the step that only the broken model takes: there the test compares what the code refuses, with
its code, and what is stored. `test/adlc-formal-broken.test.ts` compares the files with the models.

The guards were taken out of the code one at a time, and each half of a compound one alone. For these a trace is red:
the status of a grant, the text of a run that asks for an effect, the cancel before an effect, the token and the holder of a hold, the acknowledgement after the
write, the question after an unknown end, the place of its item, the subject of accepted work, the person's name, the seal, the effect key, the trusted host, the actor of a
reviewer at the dispatch and at the commit, the edit and the other commit in evidence, and the correction of a late charge.

For these no trace is red, so the traces are no evidence for them:

- **Defence in depth**, where another guard still refuses. Whether the text of a grant is old is seen by its digest and
  by the changes since; a trace is red only without both. That a finished attempt stays finished is checked by the
  lease, which is gone, by `recoverStep`, by the hold in `endAttempt` and by the table of states. The trace `end-is-final`
  is no evidence for the lease: without the check of it in `checkLease` the end that is stored does not change, and the
  trace is red only because the call answers something else. When the end does not take the lease away, it is red one step
  earlier, because a finished attempt with a lease is an invalid record and nothing is written. A second effect with one key is stopped by the key, and without it by the used grant: the trace is red then
  only because the refusal has another code.
- The fence of an effect (`authorizeEffect`), which the model does not have, and the role of a reviewer, which is always
  another one in the model. They have tests of their own. So has the
  profile of a run that asks for an effect (X81): the model has one text for the item and its setup.

- One trace is one order of steps, the shortest that TLC finds. The test says that the code stops there; it
  says nothing about other orders.
- `lead` in `broken.mjs` leaves steps out, so that TLC shows another order than the shortest one: a revoke of
  a grant that was given, a yes before the cancel, an edit or another commit at the gate. It adds no step.
- `property` in `broken.mjs` asks for one reason alone. The three about a grant (revoked, old text, cancelled) hold for
  the right model with 1 item and 2 attempts, the one about a worker that failed with 1 item, 1 runner, 3 attempts and
  no effects. They are in `Broken.tla`. `bounds` are other ones than those of `Lifecycle.cfg`.
- In the model a hold is only its token. The code compares the name of the holder too, so the trace of `fence` is
  played twice more, with a hold of which one half is right. That is no order that TLC found: no token is given twice.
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
- **Unknown**: a host may also have sealed a run while its answer was lost. The end is then unknown and
  charged until the host is asked again.
- **Messages**: a start may arrive late, also after a takeover, and any number of times. A receipt may be
  read by any runner, late, and again.
- **Lease**: it may be taken over at any time, so no clock is trusted. Time itself is not in the model.
- **Person**: says yes, no or nothing, at any time. Who is a person is given; the host vouches for it.
- **Text**: `spec` and `subject` count changes. A text that is put back is another one for the model, and so
  it is for the code (C5 D11): an approval or evidence from before stays dead.
- **Evidence**: a report of a reviewer is trusted or not, by chance. Digests do not collide.

## What is left out

- The outcomes `verified` and `left`, the statuses `review` and `dropped`: no verification at an open
  gate, no move of an item by another hand, no rework after a rejected gate, and no `rework` as the verdict of a
  reviewer, which returns an item to its queue without a person. A blocked item stays blocked.
- The gate that is asked again after it refused a report (C3 D18). In the model such an item waits with the question
  about its run. That a plain yes starts nothing, that `verifyAgain` can then open the gate, and that only `again` starts a
  run, is for X71 to X79 in `gate-question.test.ts`.
- Time: deadlines, the expiry of a grant, grace times, clocks that are ahead.
- Money and places: reservations, budgets, capacity, tokens. A charge is only counted. The cap of a role, which runs and
  checks share (C3 D21), is for X82 in `gate-question.test.ts`.
- Grants of many uses and more than one effect in a run. A review needs no start grant here.
- The methodologies, their boards and sprints; dependencies between items; the stored form of a state;
  older releases.
- A failure of the store or of the operator's own code in the middle of a call.

The random-schedule model of #62 (`scripts/model-adlc-recovery.ts`) has clocks, leases and many of these,
but looks at a sample of long orders. This one looks at every order, of a smaller world.

### Where the code does another thing

Found by playing steps on the code. A looser model hides no run of the code; a stricter one does.

| Where          | The model                                                                             | The code                                                                                                         |
| -------------- | ------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `Decide`       | looser: a person may say yes to an old text or after a cancel, and the use is refused | refuses the yes itself                                                                                           |
| `AskEffect`    | **stricter**: a text that is put back is another one, so the run asks for nothing     | compares digests: with the text it began on again, the run may ask (X81)                                         |
| `AnswerRetry`  | looser: a yes to the question about a run plans the item again, whatever its end was  | when a gate refused the report, only a yes with `again` does; a plain yes asks the gate again and starts nothing |
| `Seal`         | looser: a runner whose hold is old may still seal                                     | compares the lease first                                                                                         |
| `PermitEffect` | looser: does not ask who holds the attempt                                            | compares the fence                                                                                               |
| `Deny`         | looser: a start that is refused, and the end of its attempt, are two steps            | one write                                                                                                        |
| `Cancel`       | looser: only notes that the run is to stop                                            | also tells the host, which may seal at once                                                                      |
| `SealLate`     | **stricter**: one step                                                                | writes the token, asks the host, then writes again                                                               |
| `EditSpec`     | looser: stops nobody, and a `Cancel` may come at any time                             | a plan may ask for the cancel of a run whose used grant is out of date                                           |

For an effect after an edit, model and code agree (C3 D20): a run that began on another text is given no new effect
grant, and one that was approved before the edit is over. The trace `effect-text` is red when `askGrant` lets the run ask.

## The mapping to the code

`mapping.json` holds it as data, with a function in `src/` and a test for each action. In short:

| Action           | Functions                                                                                                  | First test                                                                                                            |
| ---------------- | ---------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `Dispatch`       | `planLaunch`, `askStart`, `issueRecordedAttempt`, `requestAuthorization`, `recordDispatch`, `actorProblem` | `attempts.test.ts` "a new attempt is issued and its reservation held"                                                 |
| `Launch`         | `launch`, `launchAttempt`, `consumeAuthorization`                                                          | `launch.test.ts` "X2: a queued attempt waits for its answer, then is launched once after a fresh consume"             |
| `Deny`           | `deny`, `endUnstarted`, `closeStale`, `supersedeStale`                                                     | `launch.test.ts` "X27: the spec changed while queued: denied, not charged, and B is asked as a new attempt"           |
| `Send`           | `dispatchReady`                                                                                            | `dispatch.test.ts` "X1: a launch that was not saved is no attempt and no start; the next one is"                      |
| `TakeOver`       | `takeOver`, `nextFence`, `takeOverAll`                                                                     | `lease.test.ts` "X17: after a takeover the old hold is stale, and the old holder renews nothing"                      |
| `Seal`           | `askCancel`, `recoverStep`                                                                                 | `observe.test.ts` "X4: an attempt the host does not know is sealed: nothing charged, nobody asked"                    |
| `EndUnstarted`   | `observeAttempt`, `endUnstarted`, `endAttempt`, `askPerson`                                                | `attempts.test.ts` "a sealed attempt is free, whatever ends it"                                                       |
| `EndUnknown`     | `endAsUnknown`, `endRun`, `askPerson`                                                                      | `observe.test.ts` "X9, X56: lost, forgotten or not known any more: charged once, asked once"                          |
| `Commit`         | `decideIngest`, `readReport`, `endRun`, `recordSubject`, `acceptExecution`, `withTrustedEvidence`          | `ingest.test.ts` "X16: the same receipt twice is one commit and one `already`, in every methodology"                  |
| `BookLate`       | `chargeLate`, `readLateUsage`                                                                              | `ingest.test.ts` "X25: usage that arrives after an unknown end corrects the line once"                                |
| `SealLate`       | `sealEnded`, `nextSeal`, `recordSeal`                                                                      | `charge.test.ts` "X57: a seal after the end takes the charge back, once; the turn stays"                              |
| `Acknowledge`    | `ingestReceipt`, `recoverIntegrated`                                                                       | `recover.test.ts` "X13: a commit whose acknowledgement was lost is acknowledged, and nothing is written"              |
| `AskEffect`      | `requestEffect`, `decideRequest`, `askGrant`                                                               | `effect.test.ts` "requestEffect asks once: the same again names the open or approved grant"                           |
| `PermitEffect`   | `authorizeEffect`, `decideEffect`, `consumeAuthorization`                                                  | `effect.test.ts` "one permit: the grant is consumed and the key stored in one write"                                  |
| `DoEffect`       | the host                                                                                                   | `adlc-recovery.e2e.test.ts` "X44: an effect was permitted and the receipt does not say what became of it"             |
| `HostStart`      | `RunnerPort.start`                                                                                         | `adlc-recovery.e2e.test.ts` "X8: the answer to the start is lost while the run is alive: supervised, one start"       |
| `HostEnd`        | `ReceiptPort.read`                                                                                         | `end-run.test.ts` "which end is accepted, and which one asks a person"                                                |
| `HostLoses`      | `ReceiptAnswer`                                                                                            | `adlc-recovery.e2e.test.ts` "X53: the host lost its table while an attempt runs: unknown, charged, not planned again" |
| `Decide`         | `answerPending`, `answerGrant`, `issueAuthorization`                                                       | `answer.test.ts` "an approved start grant is issued under the name of the person, and the run starts"                 |
| `Revoke`         | `revokeGrant`, `decideRevoke`, `revokeAuthorization`                                                       | `cancel.test.ts` "revokeGrant: a grant that was not used is closed, and its run goes on"                              |
| `Cancel`         | `cancelAttempt`, `requestCancel`                                                                           | `cancel.test.ts` "a queued attempt ends: its grant is closed, its item is in its queue, one question, no charge"      |
| `AnswerRetry`    | `answerEntry`, `settleAnswers`, `personProblems`, `workAgain`                                              | `questions.test.ts` "a lost run is charged once, and approve plans the item again"                                    |
| `AnswerOfNobody` | `personProblems`, `settleAnswers`                                                                          | `answer.test.ts` "no role, engine or worker answers, for each kind of question"                                       |
| `ApproveGate`    | `answerPending`, `approveAtGate`, `trustedEvidence`, `independentIn`                                       | `verify.test.ts` "approve is refused, one verification, then it passes once"                                          |
| `EditSpec`       | `ItemPatch`, `EVIDENCE_ITEM_FIELDS`                                                                        | `adlc-races-grants.e2e.test.ts` "against the effect: the state write decides"                                         |
| `NewSubject`     | `recordSubject`, `recordArtifact`                                                                          | `report-check.test.ts` "a check after the merge does not take integrated back; another commit is a new delivery"      |
| `Crash`          | `runIntegrated`                                                                                            | `adlc-recovery.e2e.test.ts` "R7: one item: a death before and after every port call and save"                         |

| Variable        | Field                                                                                                                              |
| --------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `item.status`   | `WorkItem.status`                                                                                                                  |
| `item.stage`    | `WorkItem.stage`                                                                                                                   |
| `item.spec`     | `Attempt.inputDigest`, `WorkItem.description`, `WorkItem.acceptance`; the digest of the fields that a grant and evidence depend on |
| `item.subject`  | `SubjectInput.commit`, `SubjectInput.artifactDigest`                                                                               |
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
| `watch`         | what was seen of each attempt; only the invariants read it                                                                         |

`test/adlc-formal.test.ts` (in the normal suite, no Java) is red when a function, field, event, refusal
code or test that the mapping names is gone; when an item status, attempt state, outcome or grant status
appears that it does not name; and when the model has an action, variable or rule that it does not name.
It compares names, so it does not see that a function does something else now: when D18 changed the question after a
refused review, two played traces were red and the mapping was not. That a function still does what its action says is for its own tests and for a reader.
