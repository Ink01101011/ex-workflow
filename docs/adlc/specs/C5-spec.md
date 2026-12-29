# C5 spec — evidence freshness, independent verification and authorization (ex-workflow #61)

Issue: [ADLC C5 (#61)](https://github.com/Ink01101011/ex-workflow/issues/61), body and the comment of 2026-12-27. Contract: `docs/adlc/specs/B2-spec.md` and design spec sections 31, 32. Branch `feat/adlc`, first read at `c3c9ebe`. Neighbours: C1 is [bantamkit #377](https://github.com/Ink01101011/bantamkit/issues/377) (enforcement on the host), C2 is bantamkit #376 (receipts), C3 is [#62](https://github.com/Ink01101011/ex-workflow/issues/62) (integrated runtime), D1 is #63 (profiles).

This spec bound units C5-1 to C5-9 and is kept in line with what they built (unit C5-J): where code and text differed, the code won. The design spec, section 39, is the short record. Where it changes B2 (R15: the grant), this spec wins. Everything here is experimental and internal; no existing entry point exports or imports it.

## Words

- **Record**: one authorization record in the authorization book (`state.ext["adlc-authorization"]`).
- **Report record**: one accepted execution report in the evidence book (`state.ext["adlc-evidence"]`).
- **Subject**: the exact commit and artifact digest an item stands for now.
- **Position**: the `seq` of an event. Order is always by position, never by time.
- **Current**: read from the stored state under the state lock, in the same call that writes. Never a value from the agent or from the request.
- **Refuse**: return `{ ok: false, rejections }`. The state is unchanged.

## 1. Requirements

"Test" names the unit that writes the proof; N rows are in section 8.

| ID | Requirement (observable) | Proof |
|---|---|---|
| Q1 | A grant is bound to brief digest, profile revision, action, resource, actor, attempt, expiry and use. Any mismatch, or a missing field, is `grant-denied`. | C5-1; N1–N12 |
| Q2 | An event that changes nothing relevant never denies a grant. `workflowRevision` is not compared. | C5-1, C5-2; P2, P3 |
| Q3 | A relevant change after an approval denies it, also when the caller supplies the old digest. The old record stays in the book. A new approval of the new brief works. | C5-2, C5-5; N13–N17, P4 |
| Q4 | The engine gives the canonical text; the host hashes it. A digest whose text is not the text of the current state is refused, and so is a missing one. | C5-1, C5-2; N15, N16, N18 |
| Q5 | Only `human`, or a role the policy names for the action, may issue; never a worker of the item, under any role or actor id the engine knows. | C5-2; N19–N24 |
| Q6 | Revoke and consume are each one state write. The one stored first wins. | C5-2; N25–N28; race in C3 |
| Q7 | A `once` grant is consumed once. A new attempt or a new run needs a new grant. | C5-2; N10, N11, N29, N30 |
| Q8 | Unreadable, malformed or unknown stored records refuse. | C5-2, C5-3; N31, N32, N55 |
| Q9 | An accepted report is bound to attempt, commit, artifact, harness, profile and verifier, and stays readable after it is stale. | C5-3; N33–N41, P7 |
| Q10 | Rework, gate rejection, a new subject, integration, a relevant edit, config change or relevant `repo.changed` makes the evidence concerned stale and no other. | C5-3; N42–N49, N69–N72, P5, P6, P13 |
| Q11 | `rejected`, `unknown`, `timed-out`, `failed` and `inconclusive` stay distinct; none of them passes a gate. | C5-3; N50, N51 |
| Q12 | The same report twice adds nothing; a different report for the same attempt is refused. | C5-3; N52, P8 |
| Q13 | `withTrustedEvidence` guards `complete()` and `decide()`; it only adds; it gives the same answer inside or outside `withRiskGate`. | C5-4; N56–N66, P9, P10 |
| Q14 | A methodology without the wrapper, and a state without the two books, behave as today. | C5-4; P11, compat tests unchanged |
| Q15 | The pure parts give the same result on Node and on Python compiled by crabpot 1.0.0. | C5-5, C5-J; section 9 |

### Every sentence of the issue

| Sentence | Where |
|---|---|
| Bind evidence to attempt, artifact, harness, profile and trusted verifier | Q9 |
| Fresh evidence after rework, integration or relevant repo changes | Q10 |
| Independent validation distinct from every relevant author | Q5 (approvals), Q9 and Q13 (evidence) |
| Must-pass deterministic checks; independent review for high risk; no automatic weakening | Q13, section 7 |
| Explicit authorization for irreversible actions | Section 4: an action the policy does not list needs `human`, `once` |
| Distinguish rejected, unknown, timeout, inconclusive | Q11 |
| Token per action and revision, actor capability, expiry, so that C1 enforces it | Q1; the enforcement itself belongs to C1 |
| A host without interception cannot guarantee enforcement | Section 11 |
| Negative tests: self-approved output, stale or wrong SHA or harness, forged host, repeated approval, role alias, invalid scope, expired | N19–N24, N34–N41, N10, N2–N4, N8 |
| A rework invalidates only relevant evidence; integration needs fresh validation; the approved artifact stays auditable | Q9, Q10, P5, P7 |
| Old gate contracts continue; integrated mode is stronger and fails closed | Q14, Q13 |
| Comment 1: approval identity; not stale on unrelated event sequence | Q1–Q4 |
| Comment 2: approve A, change to B while queued, old grant presented | Q3, N13–N17, P4 |
| Comment 3: cancel or revoke while queued, replay, stale attempt, race, linearization point, trusted source, started effects | Q6–Q8, section 5. The real race of two processes belongs to C3 (C3-9) |
| Comment 4: fresh B binds actual inputs, positive control, shared fixtures | P4, Q15. "Integrate actual enforcement" belongs to C1 and C3 (C3-H) |
| Handoff: ADR, pinned revisions, logs, limits | C5-J writes the design spec section |

## 2. Approval identity (contract, C5-1)

| # | Decision | Reason | Refused |
|---|---|---|---|
| D1 | `AuthorizationGrant` and `AuthorizationRequest` gain required `inputDigest: Digest` and `profileRevision: string` | They name what was approved, by content | One combined digest: the refusal could not say which part changed |
| D2 | `workflowRevision` means: the last event position when the dispatch was decided, `seq:<n>`. It stays in `ContractRevisions` and in the grant for audit, and as the lower bound for "what happened since" (section 6). It leaves `AuthorizationRequest`, and `checkGrant` checks only its form | Every event moves it, related or not | Keeping the equality check: any unrelated event denies |
| D3 | A grant without the new fields is refused by the schema (`invalid-shape`) and by `checkGrant` (`grant-denied` at `/inputDigest`, `/profileRevision`). There is no default and no upgrade | An old grant does not say what it approved | Optional fields that mean "not checked" |
| D4 | `CONTRACT_VERSION` stays 1; the schema fingerprint moves in the same commit | Section 32 allows a shape change when every reader is updated together. No entry exports the contract, nothing released reads or writes it, and an old grant is refused, never misread | Version 2: negotiation with a peer that does not exist |
| D5 | No new `RejectionCode`. A denied use is always `grant-denied`; the path says why | C1 acts the same on every denial, and closed lists stay closed | A code for each reason |
| D6 | `profileRevision` in the integrated mode is the host's digest of `profileText` (section 3). The type stays `string`, so that D1 can put a name and version in front of it | A name such as `scrum@1` does not change when the config does | Trusting a name given by the caller |

## 3. Relevance

### 3.1 The canonical text (C5-1, `src/common/adlc/canonical.ts`)

| # | Decision | Reason | Refused |
|---|---|---|---|
| D7 | The engine returns text; the host returns its SHA-256 digest over the UTF-8 bytes | The engine never hashes (section 32) | A hash in the core |
| D8 | The text is a projection with a fixed list of fields, not the `Brief` minus some fields | A new volatile field added to `Brief` later cannot change digests unnoticed | A deny list |
| D9 | `Brief.invariants` is left out | It is prose with volatile figures: scrum writes the budget left, kanban the cards active now, drive which checks have run. What is stable behind it (config, stages, agreements) is in the profile text | Parsing or filtering prose |
| D9a | D9 does not hold for experimentation: its invariants carry the frozen base SHA and the harness, which are in no config or stage. They are facts of the caller (D10): `facts` must return them | Without them an approval does not name the base or the harness it was given for | Reading the invariants |
| D10 | A methodology that keeps relevant facts elsewhere (drive: job and unit in `ext.drive`) gives them as `facts`. The caller must pass a function for it, also when it returns `{}` | The gap is a choice someone made, never an omission | An optional parameter |

`canonicalJson(value)`: object keys sorted by UTF-16 code unit at every level, no white space, strings and numbers as `JSON.stringify` writes them, a key with value `undefined` left out, array order kept. A non-finite number, a function, a symbol, a bigint, `undefined` inside an array, or nesting deeper than 64 is `invalid-shape`. No Unicode normalization.

`briefText(brief, facts)` is `canonicalJson` of exactly:

```
{ adlc: "brief", v: 1,
  item: { id, type, title, description, parent, stage, acceptance, impactAnalysis,
          dependsOn*, traces*, affects* },
  role: { id, capabilities*, canApprove*, inputs, outputs, do_not, constraints },
  do_not, acceptance, upstream, gateAhead,
  context: { revision, snapshot, assumptions, stale },
  parent,
  facts }
```

`*` = a copy sorted by UTF-16 code unit, because the order has no meaning. Left out on purpose: `item.status`, `priority`, `weight`, `deadline`, `classOfService`, `tags`, `iteration`, `phase`, `evidence`, `blockers`, `transitions`; `run`, `modelTier`, `invariants`, `budgetRemaining`, `priorHandoffs`, `relatedBugs`, `context.by`, `context.unverified`.

`profileText(input)` is `canonicalJson` of `{ adlc: "profile", v: 1, methodology, config, agreements, stages }`, where a stage is `{ id, entryPolicy, exitPolicy, gate, review }` in order. `wipLimit` and names are left out.

A missing item, role, acceptance list or stage list is `invalid-shape`, never an empty text.

### 3.2 The closed table

"By digest" = the text changes. "By event" = an event after the bound of the record. A change that is not in this table is relevant until a row is added.

| Change | Approval stale? | Evidence stale? |
|---|---|---|
| Acceptance criteria, title, description | Yes, by digest and by `item.edited` | Yes, by `item.edited` |
| `type`, `parent`, `dependsOn`, `traces`, `affects`, `impactAnalysis` | Yes, both ways | Yes, by `item.edited` |
| `role` of the item, or that role's definition | Yes, by digest, by `item.edited`, and by `role.retired` of that role (a definition can only change after it) | No: the author set is computed again at the gate |
| The stage of the item | Yes, by digest, by `item.transition` with another stage, and by an `item.edited` that names `stage` | No: a gate is asked on the stage it guards |
| Priority, weight, deadline, class of service, tags, iteration, phase | No | No |
| Budget left, spent, run history, prior handoffs | No | No |
| A dependency's result or answer (`upstream`), the result of what a bug or change request `affects`, or of the parent of a question | Yes, by digest and by `item.completed` with another result than the one before. An answer is final: it cannot return to an old value | No: a changed file arrives as `repo.changed` or a new subject |
| A bug or change request filed against the item | No: it is not a change of the spec. Who files it may revoke | No |
| Gate definition or stage policy | Yes, through the profile text and by event (`changesConfig`, D13) | No: the gate asks its present questions again |
| Config value (also a budget in the config), agreements | Yes, through the profile text. Config also by event (`changesConfig`, D13), agreements by `agreement.retired`: one that comes back, or goes again, was retired in between | Config: yes, by event (`changesConfig`, D13). Agreements: no |
| Another role added or changed | No; the issuer's own right is checked again at use | No |
| Event of another item, planner event, lesson, accounting | No | No |
| New attempt of the same dispatch | Yes: attempt id | No for reports already accepted; the new attempt brings its own |
| Rework, partial, release, cancel, drop, blocked | Yes: the item's run number or status differs | Rework: yes. The others: no |
| A person rejects the gate (`gate.failed`) | Yes: run number | Yes. `decide()` writes no `item.rework` here, so `freshEvidence` alone would still count it |
| New subject (another commit or artifact) | No by itself: `resource` must name the exact object when the action is about one | Yes, and it stays so when the first one is delivered again |
| Integration or merge (subject stage `integrated`) | As above | Yes, also when the bytes are the same |
| `repo.changed`, path cited by the context snapshot | Yes, by digest (`context.stale`) and by event, also when the path was stale already: the event does not tell what the file holds | See the next two rows |
| Another context snapshot of the item, by whoever | Yes, by digest and by `item.evidence`, when its `ref` or its data is not that of the snapshot before it | No |
| The role that recorded a snapshot of the item is retired: its snapshot no longer counts | Yes, by digest and by `role.retired` | No |
| The two rows above and cited paths, when the methodology gives briefs no context | No | See the next two rows |
| `facts`: job and unit of `drive` | Yes, by digest and by `drive.changed`: of `update` when it names a key of the job or this unit, and of `measure`, which writes a done row of the job | No |
| `facts` of any other host | Yes, by digest; by event when the setup has `factsChanged` (section 10) | No |
| `repo.changed`, path inside the report's `scope` (a folder in it covers every path under it), or the report has no `scope` | No | Yes |
| `repo.changed`, path outside the `scope`, or its revision is the report's own commit | No | No |
| Harness digest no longer pinned for the kind | No | Yes |
| A risk assessment, after a new subject (delivered or integrated), or after a change that makes evidence without a `scope` stale (relevant edit, config, rework, `gate.failed`, `repo.changed`) | No | It no longer lowers the level: without a newer one the level is `critical`. A danger or a higher level it names still counts (D41) |

| # | Decision | Reason | Refused |
|---|---|---|---|
| D11 | Approval: digest and event check, both must hold. After A → B → A the approval of A stays dead | The answer must not depend on whether somebody looked while the brief was B | Digest only |
| D11a | An event counts when it may have moved a text, also when the text is the old one again. One that shows it changed nothing (an equal snapshot, an equal result, an empty review) does not count. One that does not tell counts: a payload that cannot be read, an `update` of `drive` that sets the old value, a `repo.changed` on a path that was stale already | A wrong "no change" uses an approval of something else; a wrong "change" costs one more question | Denying on every event of the item |
| D12 | Evidence: events only, no digest | The gate check is pure and cannot hash; every relevant edit leaves an event | Storing the whole brief text with each report |
| D13 | A config change is relevant as a whole | The engine cannot know what a config key means. A needless new approval costs minutes, a wrong "fresh" costs the action. `changeConfig` already refuses while an iteration is open | A list of keys for each methodology (D1 may give one) |

`changesConfig` (`src/interface/config-events.ts`) is the one place that knows which events say that the config or a stage policy may have changed: `config.changed`; the scrum `retro` unless its payload has `dodChanged: false`; the kanban `cadence.service-delivery-review` unless `wip`, `policies` and `sle` are empty lists; the kanban `cadence.strategy-review` unless `before` and `after` are equal. A payload that cannot be read counts. `dodChanged` is also true when a retrospective sets the old list again; that is counted too. `src/interface/config-events.test.ts` runs every ceremony of every methodology and holds the rule against what each call changed.

## 4. Authorization record (C5-2)

### 4.1 Shape and lifecycle

Key `adlc-authorization`, value `{ version: 1, records: AuthorizationRecord[] }`, oldest first. Types in section 10.

| From | To | By | Event |
|---|---|---|---|
| – | `requested` | `requestAuthorization`: writes the record and raises a pending decision | `authorization.requested` |
| `requested` | `issued` | `issueAuthorization(… "approve")` | `authorization.issued` |
| `requested` | `rejected` | `issueAuthorization(… "reject")` | `authorization.rejected` |
| `issued` | `consumed` | first use of a `once` grant | `authorization.consumed` |
| `issued` | `issued` | use of an `attempt` grant; `uses` + 1 | `authorization.used` |
| `requested`, `issued` | `revoked` | `revokeAuthorization` | `authorization.revoked` |
| `requested`, `issued` | `superseded` | `supersedeStale`, or a new request for the same item, action and resource | `authorization.superseded` |
| `consumed` | `consumed` | `revokeAuthorization`: sets `revokeAfterUse` | `authorization.revoked`, `started: true` |

Expired is not a status: it is `now >= expiresAt`, computed at each check. `rejected`, `consumed`, `revoked` and `superseded` have no way out.

| # | Decision | Reason | Refused |
|---|---|---|---|
| D14 | Own `ext` key, one array for all items | One read under the lock sees every approval | A field on the item: a core type and every bundle would change |
| D15 | `action`, `resource`, `actor`, the actor of the issuer and the grant id have no control, bidirectional or default-ignorable character, no blank filler (U+115F, U+1160, U+2800, U+3164, U+FFA0), no white space other than U+0020 and no U+0020 at an end: the person sees the name that is approved. The same holds for `worker.actor`, `by.actor` and the actor of a verifier in the evidence book, when written and when read. The code has ranges, no Unicode property: the tables of the runtimes differ. Nothing is deleted. Bound: one record for each request; at most 16 open (`requested` or `issued`) records an item; `action` and `resource` at most 512 characters, notes at most 500 | The book grows as the event log does, with attempts and not with time | Pruning: the audit of A would be lost |
| D16 | The approval goes through `raisePending` and `decide()`, kind `decision`, **without** `item`. The question names item, action, resource, actor and attempt | An entry with an item on a running item moves it to `awaiting_human`, and `decide()` then ends its run as unknown usage | A second approval queue; an entry with `item`. Known limit: in `drive` a decision without an item is about the job, so an open question holds back the start of every unit until it is answered (security review F3). Changing that would grow `drive`; the runtime of #62 handles it, see section 11 |
| D17 | Only `issueAuthorization` issues. It calls `decide()` itself. A plain `decide()` (for example `exwf decide`) closes the entry and issues nothing; a new request is then needed | For an entry without a gate `decide()` does not check who decides | Reading a recorded decision back as an approval |
| D18 | A grant is requested for an attempt that exists and is pending: `issued` (queued), or `running` for a privileged action found on the way. A retry needs a new approval | A crashed attempt may have done the action already | A grant for a dispatch |
| D19 | The record stores `run` (`runOf(item)`). At use the item must be `in_progress` and in the same run | Cancel, release, rework, block and drop then deny from core state alone, without C3's records | Trusting the attempt record only |

### 4.2 Policy and issuer

`AuthorizationPolicy = { actions: Record<string, ActionRule> }`, `ActionRule = { issuer: "human" | { capability: string }; use: "once" | "attempt"; maxTtlMs: number }`. It is validated and frozen once.

| # | Decision | Reason | Refused |
|---|---|---|---|
| D20 | An action that is not listed counts as irreversible: issuer `human`, `once`, at most 15 minutes | Forgetting to list an action must not make it easier | Refusing it (nobody could approve), or a default role |
| D21 | A role issuer must be registered, hold `approve-gate` and the capability of the rule, and must not have worked on the item: not in `workersOf`, never dispatched for the item, also not before a rework (this includes every role of `authorsOf`), and not the role of a record of the item or of a `workers` entry. It must give its `actor`, and that actor must not be the grant's actor nor any known worker actor. The dispatch records of the item in the evidence book count too: `workers` must name their actors, and their roles have worked. A book that cannot be read refuses | One agent under two roles is still one agent | Comparing role ids only |
| D22 | The issuer's right is checked again at each use | The role may have lost the capability or worked on the item since | Checking once |
| D23 | For `human` the engine checks the word only; a given `actor` is compared as in D21 | The engine cannot see a person | Pretending otherwise: see section 11 |

Known worker actors = the actor of every record of the item, plus `workers`, which the caller must pass: every attempt of the item that C3 has stored. A missing or malformed list refuses, and so does one that lacks an actor of a record of the item: it is not the whole list.

## 5. Linearization point

**The point is the state write of `consumeAuthorization`, stored under the state lock with a compare-and-swap on the state revision.** An effect may start only after that write is acknowledged.

| Order of the stored writes | Result |
|---|---|
| revoke, then consume | Consume reads `revoked` and refuses. No effect |
| relevant edit, then consume | The current text differs and an edit event exists: refused. No effect |
| consume, then revoke | The effect may have started. Revoke answers `started: true`; C3 cancels what can be cancelled and reconciles. Nothing is promised as undone |
| consume, then relevant edit | As above for the effect. The result is judged as evidence (section 6): the edit made it stale |
| two consumes of one `once` grant | The second reads `consumed`: refused |
| the lock was lost, or the revision moved | The save fails: not consumed, the effect must not start. The whole step runs again from a fresh load |
| the save was sent and the answer is unknown | Load again. If this attempt's use is stored, the consumption happened, but whether the effect ran is unknown: a person decides |

| # | Decision | Reason | Refused |
|---|---|---|---|
| D24 | Two kinds of use, one function. Permission to run the attempt: consumed in the same write that moves the attempt to `running`. A privileged action inside the attempt: consumed in its own write just before that action | A grant for a push that is consumed at the start of a one-hour run would ignore a revoke during that hour | One consumption at the start for everything |
| D25 | Current brief and profile come as `{ text, digest }`. The engine computes the text from the state it was given and refuses another text | An old digest given again by a stale worker or a cached caller cannot pass, and the digest port may be asynchronous | Taking a bare digest from the caller |
| D26 | A `once` grant is consumed even when the effect then fails | Whether a failed push reached the server is often unknown | Giving the grant back |
| D27 | When current state, texts, digests, time or attempt cannot be established: refuse | The comment of 2026-12-27 asks for it | A last known value |

Order of checks in `consumeAuthorization` (a step that names several checks lists all its problems; a later step runs only if the earlier passed): arguments are plain data → book readable → record exists → record is `issued` (`grantOf`) → `purpose` is known → item in progress and same run, then attempt is the record's and is pending → current texts equal the given texts → the request's `inputDigest` and `profileRevision` equal the current ones, then those of the record do too → `useRecord`: `checkGrant` of the grant built from the record against the request and `now`, and the status → the rule of the action is readable → no relevant event (table 3.2) after the record's position → issuer still allowed and the record still keeps to the rule as it is now (`use`, lifetime) → write.

### What C1 (bantamkit #377) has to do

1. Intercept every privileged action, and keep the credential outside the agent. What it cannot intercept is advisory, and it says so.
2. Build the request from the real call: resolved resource, real action, authenticated actor, attempt id of the process. Never from the agent's text or from a grant the agent shows.
3. Immediately before the side effect ask C3's consume call, which runs under the lock. Do not decide from a grant in memory or from the dispatch envelope.
4. Start the effect only after the write is acknowledged. A refusal, an error or a timeout means: do not start.
5. Bound the time between acknowledgement and start, and give up when it has passed. The grant is then spent.
6. Report the outcome, also "unknown". Never repeat the effect by itself.
7. Give `human` only for a person it has authenticated.

## 6. Evidence acceptance (C5-3)

Key `adlc-evidence`, value `{ version: 1, items: Record<itemId, ItemEvidence> }`, `ItemEvidence = { subjects: ArtifactSubject[]; dispatches: DispatchRecord[]; reports: AcceptedReport[] }`. The last subject is the current one; earlier ones stay for audit.

| # | Decision | Reason | Refused |
|---|---|---|---|
| D28 | The binding is in `ext`. The item gets a plain `Evidence` entry through `addEvidence`, with `data: { accepted: <report id> }` | Static gates keep working on `kind`. `Evidence.data` exists since 1.3 (the unit brief says it does not), so no core type changes and no entry grows | New fields on `Evidence` |
| D29 | The book decides; an evidence entry alone is never trusted | A worker can write any `kind` with `handoff.produced`, and `addEvidence` takes any `data` | Marking trust in the entry |
| D30 | The expected commit and artifact are the current subject from the book, set by `recordSubject` from host facts. The caller of `acceptExecution` cannot pass them | A stale caller would confirm its own stale value | `expected` as an argument |
| D30a | `recordDispatch` stores who runs an attempt (`worker`) and what evidence it was started to bring (`kinds`), before the run starts. A report whose attempt has no such record, or names another worker, is refused. One attempt has one record; another one for it is refused | A worker known only from an accepted report is unknown when the run crashed or its report was refused, and could then review its own work | Learning the workers at the acceptance |
| D30b | A subject says who delivered or integrated it (`by`), a host fact | Whoever changes the artifact inside the guarded stage is no author by the transitions of the item | Authors by stage only |
| D31 | Staleness is counted from the position the **dispatch** was decided on (`workflowRevision`), not from the acceptance | A check that started before a change and reported after it saw the old tree | Counting from the acceptance |
| D32 | The verifier is `evidence.verifier`, else the reporting attempt's own actor and role | `checkReport` refuses a verifier equal to the attempt's actor, so a review attempt leaves the field out and is itself the verifier | A second verifier shape |
| D33 | Two questions, two rules. A **check** (deterministic) needs a pinned harness digest and host attestation; it may come from the worker's own attempt. A **review** needs a verifier independent of every author | The result of a pinned harness seen by the host is not the author's word; a review by the author is | Independence for a test run; a review without it |
| D34 | Independence is computed again at the gate. The reviewer's role is registered in the state, is no role in `authorsOf` for the gated stage, no role of a worker in a run of an author and no role of a deliverer; the reviewer's actor is none of these workers or deliverers, nor anybody who was dispatched for the item under such a role. Deliverers: `by` of the current subject, of every subject since the last rework, and of every subject with the present commit or the present artifact digest, however old. A deliverer is never independent, whatever they were sent for | Somebody may have become an author since. A role nobody registered has no meaning in this state | A stored flag |
| D34a | A run of an author stage lasts from the transition into `in_progress` to the next transition of the item. Everyone dispatched in that time is a worker of the run, except under another role with `kinds` that name the one kind of review that is judged and nothing else (D34b); without `kinds`, or with any other kind, they are one. When one of the runs `authorsOf` counts has no dispatch record of its role in that time, nobody is independent. When the log of an older state lacks a transition, only the runs since the last rework are placed, and only when their events and the last one before the rework are those of the last transitions; a run that still counts from before it makes nobody independent | Who is not known cannot be compared. The gate may be on the author's own stage (`drive` always): there the review comes before the run ends. A rework is the way out of an old state | Judging with the known workers; counting the reviewer as an author, which leaves no way through |
| D34b | Ruling of the planner of 2026-12-28 (D1-7): a run sent into the author's run for review kind K frees its worker for the review of K only. For every other kind of review, main or further, that worker is an author; for the risk only the main kind frees (D41a). So one review or one profile more never makes anybody independent who was not: what a gate refuses, it refuses with one review more too. The price: where the gate is on the author's own stage (`drive`, `investigation`, `experimentation`), two kinds of review need two reviewers, with other roles and other actors; `planFits` refuses a plan with fewer roles before the first start (D16 of the D1 spec). Behind the author's run, as in kanban, scrum and waterfall, one reviewer may bring all of them | With all kinds in one list, a profile with a review of kind X made a helper independent who was sent for X, also for the security review (security review of #63, F2 of D1-R) | One list of all kinds; freeing for the main kind alone, after which nobody could bring a further review inside the run |
| D35 | For each kind the report that was dispatched last decides: order by the `seq` of the dispatch record, not by `since`, the position on which the run was decided. No two attempts have one position. When that report is stale no older one decides: the gate asks for a new run. A stale report from before the deciding one is ignored | A later failure must not be hidden by an earlier pass, also when the earlier run reports last, or when a change makes the failure stale and not the pass. `drive` counts the last run too | Any pass counts; the last one that is not stale; the order of arrival; `since`, which a host can take long before it starts the run |
| D35a | A report that did not succeed is listed in `failed` too, with the `kinds` of its dispatch. For each of these kinds it has no evidence of, it counts as a failure (`failsKind`); without `kinds`, for every kind; with an empty list, for none. An attempt that was dispatched and never reported is not a failure by itself | A re-run that crashes brings no evidence, and the older pass would stay the last word | Looking at evidence only |
| D35b | A kind of the settings that the level found does not ask for is looked at all the same. Ruling of the planner of 2026-12-28 (D1-7), which replaces "another subject leads out": a failure counts on the item whatever artifact follows, also after a rework; a pass counts only when it is of the present commit and of the present artifact digest, so one that answered the failure on an older artifact does not answer it on a later one. Of these the run dispatched last decides: when its evidence is not `succeeded`, the gate and the decision are refused, and the refusal names kind, run and outcome. A pass answers a failure only when it would count itself: trusted hosts, a run that `succeeded`, a pinned harness for a check, an independent verifier for a review (D34); else it is passed over. Stale for another reason, by a new plan too, both the failure and the answer stay what they are. A run that crashed, timed out or was cancelled without evidence of the kind does not count here | The first assessment that says low would else take away a failure that somebody has seen (security review of #63, F1). A crash says nothing of the artifact, and with an unknown purpose it would ask a review of every low item | Asking the kind at every level; forgetting the failure when a plan or the config changes; letting another commit and another digest end the failure (the rule of D1-6): the engine cannot tell a repair from a rebuild, so whoever delivers could wash a failure away alone. The price is one new look after a repair, also at a low level |
| D35c | A run that was sent for a review (its `kinds` name it; without `kinds`, one that brought evidence of it) and ended `failed` or `inconclusive` is a failed look by D35b, also when its evidence says `succeeded` or when it brought none. A check is judged by its evidence alone | The outcome is what the reviewer says of the run; at a level that asks for the kind such a run is refused already (D35, D35a), so a low assessment would have taken it away (security review of #63, F8 of D1-R). A crash says nothing of the item | Believing the evidence; counting every run that did not succeed |
| D36 | Evidence of kind `risk-assessment`, `context-snapshot` or `policy:*` in a report is refused | These kinds are read by other policies as statements of a different source | Accepting every kind |
| D37 | Only evidence `succeeded` in a report `succeeded` becomes an item entry. Every other terminal outcome is stored in the book only | `checkGate` looks at `kind` only and would read a failed run as a pass | Adding all |
| D38 | The report's `scope` (repository paths it depends on) is a host fact. Missing = every later `repo.changed` counts. Empty is refused. A path covers itself and, as a folder, everything under it: `src` covers `src/a.ts`, not `src2/a.ts` | Unknown coverage is full coverage | Missing = none |
| D38a | The events `evidence.dispatched`, `evidence.subject` and `evidence.accepted` hold the item and the whole record. Every read compares: each record equals the event at its `seq`, and each such event has its record. A difference is `invalid-shape` | A book that lost a failed report, or has an edited subject, must not be read as good. This finds a book that disagrees with the log, not a forged state (section 11) | Trusting the book alone |

Outcomes: `succeeded`, `failed`, `inconclusive` (completed), `timed-out`, `cancelled`, `crashed` are stored as such. **Rejected** is a refusal of the document: nothing is stored here, C3 keeps the receipt. **Unknown** is an attempt without a terminal report: it has no report record, C3 holds it open for a person.

`acceptExecution` steps: book readable → item exists and is open → subject exists → same report already stored: equal projection returns the state unchanged with `added: false`, another projection is `unsupported-transition` at `/identity/attemptId` → `checkReport` with the subject as `expected` → the attempt has a dispatch record with this worker (D30a) → kinds allowed (D36) → `workflowRevision` is `seq:<n>` and not after the dispatch record → a report `issued` or `running` is refused (`unsupported-transition`; heartbeats are C3's) → write the record, the item entries and one event `evidence.accepted`.

Stale reasons (`StaleReason`), all listed: `reworked` (`item.rework` or `gate.failed` of the item after `since`), `other-subject` (the current subject, or any subject recorded after `since`, has another commit or artifact), `integrated` (any subject recorded after `since` has the stage `integrated`, also when a later one is `delivered`), `edited`, `config-changed`, `repo-changed`. `freshEvidence` keeps ordering the item's entries; the book adds to it and never makes a stale entry fresh. Staleness is sticky, as for approvals (D11): A → B → A does not make the evidence of A current again. The only subject after `since` being the attempt's own delivery is the normal case and stays current.

`recordDispatch` steps: book readable → attempt, worker, `kinds` and time well formed (`kinds` may be empty, never a reserved kind) → item exists and is open → the same record already stored: state unchanged, a different one is `unsupported-transition` at `/attempt/attemptId` → write the record and one event `evidence.dispatched`.

Growth: one record for each dispatched attempt, one for each terminal attempt, one subject for each distinct delivery or integration; each is in the event log a second time.

## 7. Policy `withTrustedEvidence` (C5-4)

`withTrustedEvidence(methodology, options)` returns the methodology with these members changed and all others kept:

| Member | What it does | Why there |
|---|---|---|
| `rules` | One more rule, `trusted-evidence`, severity `error`. On `item.complete` with any verdict except `rework`, `blocked`, `escalate` and `partial`, stage gate guarded: every missing check or review is a violation. An item that is a question is not judged; one that was made a question by an edit and would pass a guarded gate is refused. On `init` and on every such completion: a guarded gate id that no stage has is a violation | `complete()` sends every completion through `applyAction`, which runs all rules before anything changes. It does not depend on the stage policies stored in the state, so a state made before the wrapper, or with own `stages`, is covered |
| `afterDecide` | On `approve`: the same check. A role other than `human` must also pass what `highRisk.requires` asks when the risk is high. A problem throws `gate-unmet`, so `decide()` returns nothing and the entry stays open. It runs before the inner hook | `decide()` runs no rules, and for `human` it does not call `checkGate` at all. Time passes between question and answer, so the check must be made again |
| `escalateGate` | For high risk adds `highRisk.requires` (default `["human"]`). `reason` keys start with `trusted-`. Merged with the inner hook as `withRiskGate` does | Only `widenGate` reads it, so it can only add |
| `afterComplete`, `afterDecide` | After a guarded gate passed: event `gate.trusted { item, gate, reports, subject, settings }`, before the inner hook | Audit: which report and which artifact opened the gate, and under which settings (D44c) |

In `afterDecide` the item has already moved. The gate is guarded when `entry.gate` is guarded, **or** the gate core recorded as passed, **or** the gate of the stage the item left after this entry's `pending.decided` event, because `raisePending` accepts any gate name. Authors are computed with the item placed back in the stage it left.

| # | Decision | Reason | Refused |
|---|---|---|---|
| D39 | The check is a rule plus `afterDecide`; `escalateGate` only adds requirements | An evidence kind added by `escalateGate` can be met by the worker's own `produced` | Evidence kinds only |
| D40 | Not a custom stage policy | Policies are stored in the state at `init`; an older state would have none, and `decide()` does not check them | `customPolicy` |
| D41 | The risk level comes from `riskEscalation` over the assessments that are current: their `item.evidence` event is later than the current subject and than the last change of table 3.2, and their `subject`, when given, is the commit or the artifact digest of the current subject. None = `critical`. Above that, the highest level and any irreversible factor of any assessment of the item count, however old it is and whoever made it | One risk engine. Only somebody who saw the present artifact can say that it is harmless; naming a danger can only add. `withRiskGate` is released and does not change | An own risk table; `freshEvidence` alone, which knows neither subjects nor edits |
| D41a | An assessment lowers the level only when its role is besides no author, no worker of an author's run and no deliverer by D34 and D34a, where only the main review (`review.kind`) frees who was sent into the author's run, and no further one (D34b); and it was never sent for the item under an actor who is one of these or who was sent for the item under a role of theirs; else it is as if there were none. It names no actor, so roles are compared: a role that such an actor had once is out for everybody (security review of #63, F3 of D1-R). When not all runs of the authors are known (D34a), every role that was ever at work on the item or was sent to it, and every deliverer, is taken for a maker. An assessment that names a higher level or a danger counts whoever made it | `workersOf`, which `riskEscalation` asks, knows the moves of the item only, not who delivered or who was sent into the run (security review of #63, F2). `withRiskGate` and `riskEscalation` are released and do not change | Nobody lowers when a run is unknown: the role that moved the item is known without its record, and a review is then impossible too |
| D42 | `highRisk.levels` must contain `critical` and every level above its lowest | A gap would make a higher risk easier | Any list |
| D43 | Options are validated and frozen at wrap time. Empty or missing `gates`, `checks`, a check without a harness digest, or empty `trustedHosts` throws `invalid-input` | Missing configuration must stop, not pass | Defaults |
| D44 | `decide()` or `complete()` called with the unwrapped methodology is not guarded. `untrustedPasses(state, options, since)` finds every pass of a guarded gate without a `gate.trusted` of the same step and settings: a move past it, an item added behind it, an edit of `stage` or `status`; C3 refuses to go on while there is one | The methodology is an argument the caller chooses, and closing this in core would grow every bundle | Claiming it cannot happen |
| D44a | A move that brings an item back to a stage it had reached through a trusted pass, or to one before that, is no pass, unless after that pass came `item.rework`, `gate.failed`, a new subject, work (`in_progress`) at or before the guarded stage, or an `item.edited` of a field that makes evidence stale (the list of 3.2; a change of the type is one, and so is an event that does not say what changed). The end of the item (`done`) is never such a move | A sprint that closes puts the item into the backlog, and the next plan brings it back; nothing new was made | Listing a clean scrum flow; trusting every later move |
| D44b | A change request may jump over the gates only when a `change.decided` with `approve` for it follows the move. An item added behind a gate is listed whatever its type, except a question | `approveChange` writes the decision after the move | Believing the type alone |
| D44c | `gate.trusted` holds the `settings` that decided (`gateSettings`): checks with their harness digests, review kind, hosts, integrated or not, lowest high level, what high risk requires, factors; each list sorted, without doubles. Other settings than those asked for confirm nothing. The list of `gates` is not part of it | A wrapper with weak options must not confirm a pass for strict ones. Guarding one more gate changes nothing for this one | A digest: the engine does not hash |

What the check asks at a guarded gate, in this order: evidence book readable; a current subject; for a gate in `integratedGates`, subject stage `integrated`; for each entry of `checks`, the run that decides for the kind (D35) is not stale, brought the evidence and is `succeeded`, its harness digest is in the list, and the hosts of the report, the evidence and the verifier are all in `trustedHosts`; at high risk (D41), the same for the kind `review.kind`, and the review is independent (D34). For a check or review kind that is not asked at the level found: no failure that nobody answered (D35b).

What leads out of a refusal of D34b, D35b, D35c or D41a (each has a test, P31 to P33 and N131):

| Refused because | A job can |
|---|---|
| A failed look that this level does not ask for | Run that kind once on the present artifact, by an independent role for a review. Another artifact alone does not help |
| The level is `critical`, for the only low assessment is by a maker, or by a role that an actor of a maker had | Have a third role with `verify`, or a person, assess it; or bring the independent review and let a person approve |
| The role that says low was sent into the author's run for a further review | As for a maker |
| The reviewer was sent into the author's run for another kind of review | Let another role and another actor bring this kind; whoever was sent for the other one stays out until a rework |

Order with `withRiskGate`: both wrappers append to `requires` and `evidence`, and compare as sets; `reason` keys do not collide. Rules and `afterDecide` exist in one of them only.

A gate approval is never an authorization for an action, and a grant never passes a gate.

## 8. Negative cases

Base for approvals: item T-1 in progress, brief A, attempt a-1 `issued`, grant g-1 (`git.push`, `once`) issued by `human` unless said otherwise. "consume" = `consumeAuthorization`. GD = `grant-denied`.

| N | Case | Expected | Guard | Unit | Proof (file and test title) |
|---|---|---|---|---|---|
| N1 | Grant without `inputDigest` or `profileRevision` | GD `/inputDigest`, `/profileRevision`; as document `invalid-shape` | `checkGrant`, schema | C5-1 | `test/fixtures/adlc/cases.json` "N1: grant without brief digest and profile revision is denied" |
| N2 | Other resource (invalid scope) | GD `/resource` | `checkGrant` | C5-1 | `test/fixtures/adlc/cases.json` "N2: grant for another resource" |
| N3 | Other action | GD `/action` | `checkGrant` | C5-1 | `test/fixtures/adlc/cases.json` "N3: grant for another action" |
| N4 | Other actor | GD `/actor` | `checkGrant` | C5-1 | `test/fixtures/adlc/cases.json` "N4: grant for another actor" |
| N5 | Other brief digest | GD `/inputDigest` | `checkGrant` | C5-1 | `test/fixtures/adlc/cases.json` "N5: grant for another brief digest" |
| N6 | Other profile revision | GD `/profileRevision` | `checkGrant` | C5-1 | `test/fixtures/adlc/cases.json` "N6: grant for another profile revision" |
| N7 | `workflowRevision` is not `seq:<n>` | GD `/workflowRevision` | `checkGrant` | C5-1 | `test/fixtures/adlc/cases.json` "N7: grant whose workflowRevision is not seq:<n> is denied" |
| N8 | `now` equal to or after `expiresAt` | GD `/expiresAt` | `checkGrant` | C5-1 | `test/fixtures/adlc/cases.json` "N8: grant expired" |
| N9 | `now` before `issuedAt` (clock went back) | GD `/issuedAt` | `checkGrant` | C5-1 | `test/fixtures/adlc/cases.json` "N9: grant not yet valid is denied" |
| N10 | A consumed `once` grant again (repeated approval, replay) | GD `/grantId`; through consume GD `/status` | `checkGrant`; status | C5-1, C5-2 | `src/common/adlc/authorization.test.ts` "N10, N25: only an issued record is used, and a once grant one time"; `src/interface/authorization.test.ts` "N10, N28, N32: used, unknown and reserved grant ids" |
| N11 | Grant of a-1 used by a-2 | GD `/attempt/attemptId` | `checkGrant` | C5-1, C5-2 | `test/fixtures/adlc/cases.json` "N11: grant for another attempt"; `src/interface/authorization.test.ts` "N11, N30: another attempt, or one in the wrong state" |
| N12 | Digest is not `sha256:<64 hex>` on both sides, equal strings | GD `/inputDigest` | form check | C5-1 | `test/fixtures/adlc/cases.json` "N12: equal malformed digests are denied" |
| N13 | Approve A, edit acceptance to B, consume with the text and digest of B | GD `/inputDigest` | digest in `checkGrant` | C5-2, C5-5 | `src/interface/authorization.test.ts` "N13, N14, N15, N16: the brief changed after the approval" |
| N14 | As N13, request carries A's old matching digest and revision | GD `/inputDigest` | the request is compared with current before it is compared with the grant (the two old values would match each other) | C5-2, C5-5 | `src/interface/authorization.test.ts` "N14: the request is compared with what is current before the grant is" |
| N15 | As N13, caller passes text and digest of A as current | GD `/current/brief` | text computed from the state | C5-2, C5-5 | `src/interface/authorization-current.test.ts` "N15, N18: only the text of the state, with a digest, is current"; `src/interface/authorization.test.ts` "N13, N14, N15, N16: the brief changed after the approval" |
| N16 | Text of B with the digest of A | Not visible to a pure engine for a lying host; the edit event still gives GD `/revision` | event check | C5-2 | `src/interface/authorization.test.ts` "N13, N14, N15, N16: the brief changed after the approval" |
| N17 | A → B → A, then consume with A | GD `/revision` | event check | C5-2 | `src/interface/authorization.test.ts` "N17: A, B and A again leaves the approval of A dead" |
| N18 | Current text or digest missing or empty | GD `/current/brief` or `/current/profile` | shape | C5-2 | `src/interface/authorization-current.test.ts` "N15, N18: only the text of the state, with a digest, is current" |
| N19 | The worker's role issues (self-approval) | GD `/issuedBy` | `workersOf`, `authorsOf` | C5-2 | `src/interface/authorization-current.test.ts` "N19, N21, N22: a worker, a role without the right and an unknown id may not issue"; `test/adlc-authorization.e2e.test.ts` "N19 ${name}: the worker's role approves its own action (self-approval)" |
| N20 | The same actor issues under another role (role alias) | GD `/issuedBy/actor` | actor comparison | C5-2, C5-5 | `src/interface/authorization-current.test.ts` "N20: the actor of the issuer is none of the known workers" |
| N21 | A role without the capability, or an unregistered id | GD `/issuedBy` | policy rule | C5-2 | `src/interface/authorization-current.test.ts` "N19, N21, N22: a worker, a role without the right and an unknown id may not issue" |
| N22 | A role issues an action that is not in the policy | GD `/issuedBy` | D20 | C5-2 | `src/interface/authorization-current.test.ts` "N19, N21, N22: a worker, a role without the right and an unknown id may not issue" |
| N23 | The issuer works on the item, or loses the capability, after issuing | GD `/issuedBy` at consume | D22 | C5-2 | `src/interface/authorization.test.ts` "N23: the right of the issuer is checked again at the use" |
| N24 | Role issuer without `actor`; `workers` missing | GD `/issuedBy/actor`; `invalid-shape` `/workers` | shape | C5-2 | `src/interface/authorization-current.test.ts` "N24: a role without an actor, and a list of workers that is missing or not whole" |
| N25 | Revoke while queued, then consume | GD `/status` | status | C5-2 | `src/interface/authorization.test.ts` "N25: revoked while asked or queued" |
| N26 | Cancel, release, block or drop the item while queued, then consume | GD `/item/status` | item status | C5-2 | `src/interface/authorization.test.ts` "N26: released, blocked or dropped while queued" |
| N27 | Consume, then revoke | Revoke succeeds with `started: true`; the record stays `consumed` | lifecycle | C5-2 | `src/interface/authorization.test.ts` "N27: a revoke after the use answers started and undoes nothing" |
| N28 | Two consumes computed from one loaded state; the second save | Conflict at the save; after a reload GD `/status` | CAS; status | C5-2 for the second half, C3-9 for the first | `src/interface/authorization.test.ts` "N10, N28, N32: used, unknown and reserved grant ids"; `test/adlc-races-grants.e2e.test.ts` "X30, N28, S6: two processes on one file: two uses of one loaded grant, one permit" |
| N29 | Item went back to the queue and runs again; old grant | GD `/item/run` | run number | C5-2 | `src/interface/authorization.test.ts` "N29: the item runs again and the old grant is of the run before" |
| N30 | Attempt is terminal, or `once` start grant while it is `running` | GD `/attempt/state` | attempt state | C5-2 | `src/interface/authorization.test.ts` "N11, N30: another attempt, or one in the wrong state" |
| N31 | Book is `null`, an array, has an unknown version, status or key, or two equal ids | `invalid-shape` at `/book…`; no write | book check | C5-2 | `src/common/adlc/authorization.test.ts` "N31: a book of another shape refuses"; `src/common/adlc/authorization.test.ts` "N31: every field of a stored record is checked"; `src/interface/authorization.test.ts` "N31: a malformed book refuses everywhere and nothing is written" |
| N32 | Unknown grant id; a revoke of a `superseded` record | `unknown-key`; `unsupported-transition` | lifecycle | C5-2 | `src/common/adlc/authorization.test.ts` "N32: an ended record has no way out, and an unknown grant is unknown" |
| N33 | Issue with a lifetime above the rule's maximum, or `expiresAt` not after `now` | `invalid-shape` `/expiresAt` | policy | C5-2 | `src/common/adlc/authorization.test.ts` "N33: an approval names its issuer and ends after now"; `src/interface/authorization.test.ts` "N33: the lifetime keeps to the rule of the action" |
| N34 | Report evidence for another commit than the subject | `stale-evidence` `/evidence/i/commit` | `checkReport` + D30 | C5-3 | `src/common/adlc/acceptance.test.ts` "N34, N35: evidence for another commit or artifact than the subject is refused" |
| N35 | Report evidence for another artifact | `wrong-artifact` | as N34 | C5-3 | `src/common/adlc/acceptance.test.ts` "N34, N35: evidence for another commit or artifact than the subject is refused" |
| N36 | No subject recorded | `invalid-shape` `/subject` | D30 | C5-3 | `src/common/adlc/acceptance.test.ts` "N36: a missing or malformed subject or position is refused"; `src/interface/evidence-state.test.ts` "N36, D30: the subject comes from the book; one given by the caller is not read" |
| N37 | Reporting or evidence host not trusted (forged provenance) | `forged-attestation` | `checkReport` | C5-3 | `src/common/adlc/acceptance.test.ts` "N37: a reporting or observing host that is not trusted is refused" |
| N38 | Host removed from `trustedHosts` after the acceptance | Gate violation | gate check | C5-4 | `src/interface/trusted-evidence.test.ts` "N38: evidence of a host that is no longer trusted does not count" |
| N39 | Harness digest missing or not the pinned one | Gate violation | gate check | C5-4 | `src/interface/trusted-evidence.test.ts` "N39: a missing or another harness digest does not count" |
| N40 | The worker's attempt reports a review with no `verifier` | Stored, not independent: gate violation | D32, D34 | C5-3, C5-4 | `src/interface/evidence-state.test.ts` "N40, N41, D34: independent means another role and another actor than every author"; `src/interface/trusted-evidence.test.ts` "N40, N41: at high risk a review by an author, under any role, is refused" |
| N41 | Verifier has another role but the worker's actor id | As N40 | actor comparison | C5-3, C5-4, C5-5 | `src/interface/evidence-state.test.ts` "N40, N41, D34: independent means another role and another actor than every author"; `src/interface/trusted-evidence.test.ts` "N40, N41: at high risk a review by an author, under any role, is refused" |
| N42 | Evidence before the item's rework | `reworked` | event order | C5-3 | `src/interface/evidence-state.test.ts` "N42, P5, P7: rework makes the evidence of this item stale and no other; it stays readable" |
| N43 | Person rejected the gate; same evidence again | `reworked` | `gate.failed` | C5-3, C5-5 | `src/interface/evidence-state.test.ts` "N43: a person's rejection makes evidence stale although no item.rework is written" |
| N44 | Subject becomes `integrated`, no new validation | `integrated` | subject position | C5-3 | `src/interface/evidence-state.test.ts` "N44, N45: integration needs a new validation, also with the same bytes" |
| N45 | Integrated with the same commit and artifact | `integrated` | as N44 | C5-3 | `src/interface/evidence-state.test.ts` "N44, N45: integration needs a new validation, also with the same bytes" |
| N46 | `repo.changed` for a path in the scope | `repo-changed` | scope | C5-3 | `src/common/adlc/acceptance.test.ts` "N46, N47, P6: a repository change counts by scope, position and revision" |
| N47 | Report without a scope, any later `repo.changed` | `repo-changed` | D38 | C5-3 | `src/common/adlc/acceptance.test.ts` "N46, N47, P6: a repository change counts by scope, position and revision" |
| N48 | Change after the dispatch, before the report arrives | Accepted, and stale at once | D31 | C5-3 | `src/interface/evidence-state.test.ts` "N48: a change between dispatch and report counts; equal times do not matter" |
| N49 | Acceptance criteria edited after the review | `edited` | event order | C5-3 | `src/interface/evidence-state.test.ts` "N49: an edit counts when its field is relevant, for this item only" |
| N50 | Report `timed-out`, `crashed`, `cancelled`, `failed` or `inconclusive` | Stored with that outcome; no item entry; gate violation | D37 | C5-3, C5-4 | `src/common/adlc/acceptance.test.ts` "N50: every terminal outcome is kept as it is; a pending report is not accepted"; `src/interface/trusted-evidence.test.ts` "N50: a run that did not succeed passes nothing, whatever its evidence says" |
| N51 | Pass, later a failure of the same kind, same subject | Gate violation | D35 | C5-4 | `src/interface/trusted-evidence.test.ts` "N51: a later failure is not hidden by an earlier pass; a later pass repairs it" |
| N52 | A second, different report for one attempt | `unsupported-transition` | projection | C5-3 | `src/interface/evidence-state.test.ts` "P8, N52: one report is stored once; another one for the attempt is refused" |
| N53 | Report carries evidence `risk-assessment` or `policy:x` | `invalid-shape` `/evidence/i/kind` | D36 | C5-3 | `src/common/adlc/acceptance.test.ts` "N53: kinds that are statements of another source are refused" |
| N54 | `scope: []`, or a path that is not repository-relative | `invalid-shape` `/scope` | D38 | C5-3 | `src/common/adlc/acceptance.test.ts` "N54: an empty scope, an empty path or another shape is refused; no scope stays unknown"; `src/interface/evidence-state.test.ts` "N54: a scope path that is not repository-relative is refused" |
| N55 | Evidence book malformed or unknown version | `invalid-shape`; at the gate a violation, not a pass | book check | C5-3, C5-4 | `src/common/adlc/evidence-book.test.ts` "N55: a malformed, unknown or contradictory book is refused at the place of the fault"; `src/interface/trusted-evidence.test.ts` "N55: a book or an event that cannot be read is a violation, not a pass" |
| N56 | The worker writes `produced: [{ kind: "test-run" }]` and nothing else | Rule violation | D29, rule | C5-4, C5-5 | `src/interface/trusted-evidence.test.ts` "N56, N57: what the worker writes on the item is never trusted" |
| N57 | An item entry with invented `data.accepted` | Rule violation | D29 | C5-4 | `src/interface/trusted-evidence.test.ts` "N56, N57: what the worker writes on the item is never trusted" |
| N58 | `human` approves after the evidence became stale | `gate-unmet`; entry stays open | `afterDecide` | C5-4, C5-5 | `src/interface/trusted-evidence.test.ts` "N58: a person cannot approve on evidence that became stale; the entry stays open" |
| N59 | `raisePending` with an unguarded gate name on a guarded stage, `human` approves | `gate-unmet` | stage the item left | C5-4 | `src/interface/trusted-evidence.test.ts` "N59: another gate name, or none, does not get an item past the guarded stage" |
| N60 | State created before the wrapper, or with own `stages` | Guarded all the same | rule | C5-4 | `src/interface/trusted-evidence.test.ts` "N60: stages of its own, or a stage that was renamed in the state, are guarded all the same" |
| N61 | Guarded gate id that no stage has (also a waterfall phase gate) | Rule violation at `init` and at completion | rule | C5-4 | `src/interface/trusted-evidence.test.ts` "N61: a guarded gate that no stage has is refused at init and at each completion" |
| N62 | High risk or no assessment, no independent review | Rule violation, and `human` added | D41 | C5-4 | `src/interface/trusted-evidence.test.ts` "N62, N63: high, unknown or irreversible risk needs a review and a person" |
| N63 | Low assessment that names an irreversible factor | As N62 | D41 | C5-4 | `src/interface/trusted-evidence.test.ts` "N62, N63: high, unknown or irreversible risk needs a review and a person" |
| N64 | Options missing, empty or with a gap in the levels | `invalid-input` at wrap | D42, D43 | C5-4 | `src/interface/trusted-evidence-options.test.ts` "N64, D43: missing, empty, unknown or malformed options are refused"; `src/interface/trusted-evidence-options.test.ts` "N64, D42: the high levels have no gap and end at critical" |
| N65 | `decide()` without the methodology | Passes, and `untrustedPasses` names the item | D44 | C5-4 | `src/interface/trusted-evidence.test.ts` "N65: decide() or complete() without the wrapper passes, and untrustedPasses names the item" |
| N66 | `moveItem` past the guarded stage | As N65 | D44 | C5-4 | `src/interface/trusted-evidence.test.ts` "N66: moveItem out of the guarded stage or over it is found; back and dropped are not" |
| N67 | Two processes: revoke against consume, and change against consume | Exactly one order of section 5 | CAS | C3-9 | `test/adlc-races-grants.e2e.test.ts` "X29, N67: two processes on one file: ${name} against the effect, one order and never both" |
| N68 | Privileged action without a grant, by another tool path, on a real host | No side effect | interception | C1, C3-H | open: C1 (bantamkit #377) and C3-H (interception on a real host) |
| N69 | Subject A validated, then B delivered, then A delivered again | `other-subject` | subject history | C5-3 | `src/common/adlc/acceptance.test.ts` "N69, N70: another subject or an integration after the dispatch counts for good"; `src/interface/evidence-state.test.ts` "N69: evidence stays stale when the first commit is delivered again after another one" |
| N70 | A validated, then integrated, then B delivered, then A delivered again | `integrated` (and `other-subject`) | subject history | C5-3 | `src/common/adlc/acceptance.test.ts` "N69, N70: another subject or an integration after the dispatch counts for good"; `src/interface/evidence-state.test.ts` "N70: an integration is not undone by later deliveries" |
| N71 | Approval issued, then a kanban review changes the config and another changes it back (A → B → A) | GD `/revision` | event check | C5-6 | `src/interface/authorization.test.ts` "N71: a kanban review that changes the config and back leaves the old approval dead" |
| N72 | Evidence accepted, then a scrum retrospective changes the Definition of Done | `config-changed` | `changesConfig` | C5-6 | `src/interface/evidence-state.test.ts` "N72: a scrum Definition of Done change makes evidence stale" |
| N73 | The item goes to another stage and back in the same run | GD `/revision` | event check: `item.transition` | C5-7 | `src/interface/authorization-events.test.ts` "N73: the item goes to another stage and back in the same run" |
| N74 | An agreement comes and is retired again | GD `/revision` | event check: `agreement.retired` | C5-7 | `src/interface/authorization-events.test.ts` "N74: an agreement comes and is retired again" |
| N75 | A cited path changes, then the same snapshot is recorded again | GD `/revision` | event check: `repo.changed` | C5-7 | `src/interface/authorization-events.test.ts` "N75: a cited path changes and the same snapshot is recorded again" |
| N76 | Another snapshot, then the first one again | GD `/revision` | event check: `item.evidence` | C5-7 | `src/interface/authorization-events.test.ts` "N76: another snapshot, then the first one again" |
| N77 | The recorder of the snapshot is retired and registered again | GD `/revision` | event check: `role.retired` | C5-7 | `src/interface/authorization-events.test.ts` "N77: the recorder of the snapshot is retired and registered again" |
| N78 | A dependency, an affected item or the parent of a question completes anew, and then as before | GD `/revision` | event check: `item.completed` | C5-7 | `src/interface/authorization-events.test.ts` "N78: an item the brief takes a result from completes anew, and then as before" |
| N79 | The job or the unit of `drive` changes and changes back | GD `/revision` | event check: `drive.changed` | C5-7 | `src/interface/authorization-events.test.ts` "N79: the job or the unit of drive changes and changes back" |
| N80 | Facts of a host change and change back; the hook says so, answers nothing clear, or throws | GD `/revision` | `factsChanged` | C5-7 | `src/interface/authorization-events.test.ts` "N80: the host tells which event may have changed its facts; only false says no" |
| N81 | A role that worked on the item before a rework, or under an older record, issues | GD `/issuedBy` | D21: every dispatch, every record | C5-7 | `src/interface/authorization-current.test.ts` "N81: a role dispatched before a rework may not approve the run after it"; `src/interface/authorization-current.test.ts` "N19, N81: a role counts as a worker by dispatch, by authorship and by a stored attempt" |
| N82 | `workers` lacks an actor that a record of the item names | `invalid-shape` `/workers` | D21 | C5-7 | `src/interface/authorization-current.test.ts` "N81, N82: the book knows who worked before, also when the list of workers does not" |
| N83 | A control, bidirectional or zero-width character in action, resource, actor, grant id or the actor of the issuer | `invalid-shape` at that field | D15 | C5-7 | `src/common/adlc/authorization.test.ts` "N83: a hidden character in a name is refused, one of a script or an emoji is not"; `src/interface/authorization.test.ts` "N83: a name with a character nobody sees is not asked about" |
| N84 | Junk in any field of any argument: BigInt, a cyclic object, a symbol, a getter that throws | A refusal, never a throw | shape before use | C5-7 | `src/interface/authorization-fuzz.test.ts` "N84: a request with junk in any field is a refusal, not a throw"; `src/interface/authorization-fuzz.test.ts` "N84: an approval with junk in any field is a refusal, not a throw"; `src/interface/authorization-fuzz.test.ts` "N84: a use with junk in any field is a refusal, not a throw"; `src/interface/authorization-fuzz.test.ts` "N84: a revoke or a sweep with junk in any field is a refusal, not a throw"; `src/interface/authorization-fuzz.test.ts` "N84: the texts, the policy, the setup and the stored book take junk without a throw"; `src/interface/authorization-fuzz.test.ts` "N84: the pure book functions take junk without a throw" |
| N85 | A sweep with a current attempt that lacks one of its four ids | GD `/attempt`; nothing is superseded | attempt shape | C5-7 | `src/interface/authorization-fuzz.test.ts` "N85: a sweep for an attempt without all four ids ends nothing" |
| N86 | A request whose getter gives the current digest first and the old one after | GD `/inputDigest`; read once | arguments are copied | C5-7 | `src/interface/authorization-fuzz.test.ts` "N86: an argument is read once, so it cannot change between two checks" |
| N87 | The grant is for an old digest, the request for the current one, and the resource is wrong too | GD `/inputDigest` only | the record is compared with current itself | C5-7 | `src/interface/authorization-fuzz.test.ts` "N87: the grant itself is compared with what is current, not only the request" |
| N88 | A used `attempt` grant is superseded by a sweep or by a new request | `started: true` in the result and in the event | `started` | C5-7 | `src/interface/authorization.test.ts` "N88: a grant that was used and is superseded says so, as a revoke does" |
| N89 | A report of an attempt that has no dispatch record | `unknown-key` `/identity/attemptId` | D30a | C5-8 | `src/common/adlc/acceptance.test.ts` "N89: a report of an attempt without a recorded dispatch is refused"; `src/interface/evidence-state.test.ts` "N89, N90: a report without its dispatch record, or of another worker, is not accepted" |
| N90 | A report by another actor or role than the one the attempt was given to, or a record of another attempt | `wrong-dispatch` `/identity/actor` or `/role`; `wrong-attempt` | D30a | C5-8 | `src/common/adlc/acceptance.test.ts` "N90: a report by another worker than the recorded one, or for another attempt, is refused" |
| N91 | The author's attempt never reported, crashed, or its report was refused; the same actor reviews under another role | Not independent: gate violation | D30a, D34 | C5-8 | `src/interface/evidence-independence.test.ts` "N91: every worker of a run of an author counts, whatever became of the attempt"; `src/interface/trusted-evidence.test.ts` "N91: an author whose attempt was never accepted does not review their own work" |
| N92 | A run of an author stage has no dispatch record, or the runs cannot be placed in the log; anybody reviews | Not independent | D34a | C5-8 | `src/interface/evidence-independence.test.ts` "N92: a run of an author without a recorded worker makes nobody independent"; `src/interface/evidence-independence.test.ts` "N92: runs that cannot be placed in the log make nobody independent" |
| N93 | Who delivered or integrated the artifact, also inside the guarded stage, reviews it, by actor or by role | Not independent: gate violation | D30b, D34 | C5-8 | `src/interface/evidence-independence.test.ts` "N93: who delivered or integrated the artifact is not independent, by actor or by role"; `src/interface/trusted-evidence.test.ts` "N93: who changed the artifact inside the guarded stage does not review it" |
| N94 | A run after a pass ends `failed`, `inconclusive`, `timed-out`, `crashed` or `cancelled` without evidence | In `failed`, with its `kinds`, or without them when nobody gave them; `failsKind` is true | D35a | C5-8 | `src/common/adlc/acceptance.test.ts` "N94: a run that did not succeed fails every kind it was started for and brought nothing of"; `src/interface/evidence-state.test.ts` "N94, P18: a run that ended badly without evidence is named with what it was started for" |
| N95 | The scope is `src`, `src/a.ts` changes | `repo-changed` | D38 | C5-8 | `src/common/adlc/acceptance.test.ts` "N95, P19: a folder in the scope covers the paths under it and no other"; `src/interface/evidence-state.test.ts` "N95: a repository change under a folder of the scope counts" |
| N96 | A subject, dispatch or report of the book differs from its event, or has none | `invalid-shape` at the record | D38a | C5-8 | `src/common/adlc/evidence-book.test.ts` "N96: a record that differs from its event, or has none, is refused at the record" |
| N97 | A report, a dispatch, a subject or the whole book is gone and the event is still there | `invalid-shape` `/events/<seq>` | D38a | C5-8 | `src/common/adlc/evidence-book.test.ts` "N97: an event that writes the book and has no record there is refused at the event" |
| N98 | A review by a role that is not registered in the state | Not independent: gate violation | D34 | C5-8 | `src/interface/evidence-independence.test.ts` "N98: a role that is not registered in the state is not independent" |
| N99 | A second, different dispatch record for one attempt | `unsupported-transition` `/attempt/attemptId` | D30a | C5-8 | `src/interface/evidence-state.test.ts` "N99: another dispatch record for a recorded attempt is refused" |
| N100 | A low assessment, then another subject, an integration, a relevant edit, a config change, a `repo.changed` or a rejection; new check | Gate violation: the review is missing | D41 | C5-9 | `src/interface/trusted-evidence.test.ts` "N100: a low assessment from before a change no longer lowers the level" |
| N101 | Every known event kind after an assessment | The assessment is out of date exactly when evidence without a `scope` is stale; an unreadable book is `critical` | D41 | C5-9 | `src/interface/trusted-evidence.test.ts` "N101: after each event an assessment is out of date exactly when evidence is stale"; `src/interface/trusted-evidence.test.ts` "N101: a book that cannot be read means critical" |
| N102 | A low assessment whose `item.evidence` event is missing or belongs to another entry | Does not lower the level | D41 | C5-9 | `src/interface/trusted-evidence.test.ts` "N102: an assessment whose event is missing or of another entry does not lower the level" |
| N103 | An old assessment names a danger or a higher level, a new one says low | High | D41 | C5-9 | `src/interface/trusted-evidence.test.ts` "N103: a danger or a higher level counts, however old and whoever named it" |
| N104 | Two runs with an equal `since`, one failed | The one dispatched last decides, whatever it says | D35 | C5-9, C5-10 | `src/interface/trusted-evidence.test.ts` "N104: of two runs decided on one position the one dispatched last decides" |
| N105 | A pass dispatched before a failure is delivered after it | The failure decides | D35 | C5-9 | `src/interface/trusted-evidence.test.ts` "N105: a pass that was dispatched first and arrives last does not hide a newer failure" |
| N106 | The run dispatched last is stale, an older pass is not | Gate violation, until a new run | D35 | C5-9 | `src/interface/trusted-evidence.test.ts` "N106, P21: when the newest run is stale no older one decides" |
| N107 | A run after a pass ends badly without evidence | Gate violation for its kinds | D35a | C5-9 | `src/interface/trusted-evidence.test.ts` "N107: a newer run that ended badly without evidence speaks against its kinds" |
| N108 | An item is brought back behind its gate after rework, `gate.failed`, a new subject or new work | `untrustedPasses` names it | D44a | C5-9 | `src/interface/untrusted-passes.test.ts` "N108: rework, a failed gate, a new subject or work in front of the gate end what was reached" |
| N109 | `addItem` with a stage behind the guarded gate | `untrustedPasses` names it | D44 | C5-9 | `src/interface/untrusted-passes.test.ts` "N109: an item that is added behind a guarded gate" |
| N110 | A change request goes to the end without an approved `change.decided` | `untrustedPasses` names it | D44b | C5-9 | `src/interface/untrusted-passes.test.ts` "N110: a change request jumps over a gate only with an approved decision" |
| N111 | `editItem` that sets `stage` or `status` | `untrustedPasses` names it, gate `?` | D44 | C5-9 | `src/interface/untrusted-passes.test.ts` "N111: an edit that sets the stage or the status" |
| N112 | The gate was passed under other settings than those asked for | `untrustedPasses` names it | D44c | C5-9 | `src/interface/trusted-evidence.test.ts` "N112: a pass under other settings than those asked for is listed" |
| N113 | Sent into the author's run without `kinds`, with none, or with more than the review; or for the review alone, and then they deliver | Not independent: gate violation | D34, D34a | C5-10 | `src/interface/evidence-independence.test.ts` "N113: any other purpose, or none given, makes a worker of the run"; `test/adlc-authorization.e2e.test.ts` "P26 ${name}: the gate on the author's own stage opens after a review inside the run" |
| N114 | A low assessment after the subject names another commit or artifact | It does not lower the level; it still raises it | D41 | C5-10 | `src/interface/trusted-evidence.test.ts` "N114, P27: an assessment that names another artifact does not lower the level" |
| N115 | After a trusted pass the item goes back, its acceptance or its type is edited, and it is brought behind the gate again | `untrustedPasses` names it | D44a | C5-10 | `src/interface/untrusted-passes.test.ts` "N115: an edit of what the item asks for ends what was reached, also an edit of the type" |
| N116 | Who delivered the present commit or artifact before a rework reviews it after another one integrated it | Not independent | D34 | C5-10 | `src/interface/evidence-independence.test.ts` "N116: who delivered the present commit or artifact is known also from before a rework" |
| N117 | A failed run with an old `since` is dispatched after a pass with a newer one | The failure decides | D35 | C5-10 | `src/interface/trusted-evidence.test.ts` "N117: a run decided early and dispatched last decides" |
| N118 | A default-ignorable character, a blank filler, white space other than U+0020, or U+0020 at an end, in a name of an approval or an actor of the evidence book | `invalid-shape` at that field | D15 | C5-10 | `src/common/adlc/authorization-policy.test.ts` "N118: no default-ignorable character, blank filler or white space but U+0020 is in a name"; `src/common/adlc/authorization.test.ts` "N118: a name with a blank or a space at its end is refused in a request, an approval and a book"; `src/common/adlc/acceptance.test.ts` "N118: a named verifier with a character nobody sees is refused"; `src/interface/evidence-state.test.ts` "N118: a worker or a deliverer whose name hides a character is not recorded" |
| N119 | `workers` lacks an actor whom the evidence book knows for the item | `invalid-shape /workers`, also for `human` | D21 | C5-10 | `src/interface/authorization-current.test.ts` "N119: the list of workers must name everyone the evidence book knows for the item" |
| N120 | A role issuer whose role has a dispatch record of the item, under another role in `workers` | `grant-denied` | D21 | C5-10 | `src/interface/authorization-current.test.ts` "N120: a role of a recorded run has worked on the item, whatever the list calls it" |
| N121 | The evidence book cannot be read, or lost a run, and somebody approves an action | Refused | D21, D38a | C5-10 | `src/interface/authorization-current.test.ts` "N121: an evidence book that cannot be read, or lost a run, lets nobody issue" |
| N122 | The log of an older state lacks a transition since the rework, the last one before it, or one of a run that still counts; or an event is not that of its transition | Not independent | D34a | C5-10 | `src/interface/evidence-independence.test.ts` "N122: a run since the rework, or one that was not sent back, must be in the log"; `src/interface/evidence-independence.test.ts` "N122: an event that is not that of its transition has no place for it" |
| N123 | A review, a further review or a check with a `from` failed or was inconclusive, and the level found does not ask for it; at a completion and when a person approves | Gate violation that names kind, run and outcome; the question stays open | D35b | D1-6 | `src/interface/trusted-evidence.test.ts` "N123: a failed look counts at the gate, also when the level found does not ask for it"; `src/interface/trusted-evidence.test.ts` "N123: a failed look stops the approval of a person, whatever the level is by then" |
| N124 | As N123, then another plan, a rework, a config or repository change, or an integration of the same commit | Gate violation | D35b | D1-6 | `src/interface/trusted-evidence.test.ts` "N124: a failed look that is stale by another plan, a rework or a config still counts" |
| N125 | A failed look, then a pass by an author, on a harness that is not pinned, from a host that is not trusted, in a run that failed, or of a run that was dispatched before it | Gate violation | D35b | D1-6 | `src/interface/trusted-evidence.test.ts` "N125: only a newer run that is good answers a failed look" |
| N126 | A deliverer, or a role that was sent into the author's run for more than the review, says low | The level stays `critical` | D41a | D1-6 | `src/interface/trusted-evidence.test.ts` "N126: who delivered the artifact does not lower its risk, under any actor"; `src/interface/trusted-evidence.test.ts` "N126: who was sent into the run of the author does not lower the risk"; `src/interface/evidence-independence.test.ts` "N126: the roles of authors, helpers and deliverers do not lower the risk" |
| N127 | A run of an author has no dispatch record, and a role that was at work, was sent or delivered says low | Does not lower the level | D41a | D1-6 | `src/interface/evidence-independence.test.ts` "N127: when the runs of the authors are not known, whoever was at work or sent lowers nothing" |
| N128 | A failed look at A, then B is recorded and has a good look, or not, then A again | Gate violation, until a newer good run on A | D35b | D1-6 | `src/interface/trusted-evidence.test.ts` "N128: another subject in between does not take a failed look away" |
| N129 | A failed look, then the same artifact digest under another commit, or the same commit with another digest; or a pass of such a near subject | Gate violation, until a good run on the present one | D35b | D1-6 | `src/interface/trusted-evidence.test.ts` "N129: the same artifact under another commit, or the same commit with another artifact" |
| N130 | A kind the level asks for, passed or failed on A, then B, then A again | Stale by `other-subject`: the old pass does not come back | D35, D31 | D1-6 | `src/interface/trusted-evidence.test.ts` "N130: what a level asks for does not come back to life with an old subject" |
| N131 | Sent into the author's run for one kind of review, or for two; then the same worker brings another kind, or says low after a further one; and random settings against the same with one review more | Not independent, and the level stays `critical`; one review more opens no gate and lowers no level | D34b, D41a | D1-7 | `src/interface/trusted-evidence.test.ts` "N131: a further review in the settings makes nobody independent who was sent for it"; `src/interface/trusted-evidence.test.ts` "N131: property: one review more never opens a gate and never lowers a level" |
| N132 | The actor of an author, of a deliverer, or of somebody sent under a role of theirs was sent for the item under another role too, before or after the work; that role says low, also when somebody else has it as well | The level stays `critical` | D41a | D1-7 | `src/interface/trusted-evidence.test.ts` "N132: the author's actor does not lower the risk under a second role"; `src/interface/evidence-independence.test.ts` "N132: a role that the actor of a maker had on this item does not lower the risk" |
| N133 | A run sent for a review, or for nobody knows what and with evidence of a review, ended `failed` or `inconclusive`; its evidence says `succeeded`, or there is none; the level found does not ask for the review | Gate violation that names the run, until one new good look | D35c | D1-7 | `src/interface/trusted-evidence.test.ts` "N133: a run sent for a review that ended failed is a failed look, whatever its evidence says"; `src/interface/trusted-evidence.test.ts` "N133: a failed run that nobody sent for the review, with evidence of it or without" |
| N134 | A failed look at A, answered on A or not; then B with another commit and another digest, also after a rework or with a third one in between | Gate violation, until one good look at B | D35b | D1-7 | `src/interface/trusted-evidence.test.ts` "N134: a failed look counts on every later artifact until a new look at that one" |

Positive controls:

| P | Case | Expected | Unit | Proof (file and test title) |
|---|---|---|---|---|
| P1 | Request, issue, consume, all current | Issued, then consumed; two events | C5-2 | `src/interface/authorization.test.ts` "P1: request, approve, consume" |
| P2 | Fifty events of other items, priority and weight edits, spend, between issue and consume | Consumed | C5-2, C5-5 | `src/interface/authorization.test.ts` "P2: fifty events that change nothing relevant do not deny" |
| P3 | `repo.changed` for a path the snapshot does not cite | Consumed | C5-2 | `src/interface/authorization.test.ts` "P3: repo.changed denies only when the snapshot cites the path" |
| P4 | After N13: `supersedeStale`, new request and approval of B, consume | Consumed; the record of A is still there, `superseded` | C5-2, C5-5 | `src/interface/authorization.test.ts` "P4: after the change a new approval works and the old record stays"; `test/adlc-authorization.e2e.test.ts` "P4 ${name}: after A became B, a new approval of B works and the record of A stays" |
| P5 | Rework of T-1 | Evidence of T-2 unchanged | C5-3 | `src/interface/evidence-state.test.ts` "N42, P5, P7: rework makes the evidence of this item stale and no other; it stays readable" |
| P6 | `repo.changed` outside the scope, or with the report's own commit as revision | Evidence stays current | C5-3 | `src/common/adlc/acceptance.test.ts` "N46, N47, P6: a repository change counts by scope, position and revision" |
| P7 | After rework and integration | The first subject, report and verifier can still be read | C5-3 | `src/interface/evidence-state.test.ts` "N42, P5, P7: rework makes the evidence of this item stale and no other; it stays readable" |
| P8 | The same report twice | Second time `added: false`, state identical | C5-3 | `src/interface/evidence-state.test.ts` "P8, N52: one report is stored once; another one for the attempt is refused" |
| P9 | Checks and independent review present | `complete()` and `decide()` pass; `gate.trusted` names the reports | C5-4 | `src/interface/trusted-evidence.test.ts` "P9: with the check and a review complete() and decide() pass, and gate.trusted names both" |
| P10 | `withRiskGate(withTrustedEvidence(m))` and the reverse | Equal sets and equal outcomes on all risk levels | C5-4 | `src/interface/trusted-evidence.test.ts` "P10, Q13: it only adds, in both orders with withRiskGate and applied twice, on every risk level" |
| P11 | Unwrapped methodology, state without books | Every present test unchanged | C5-4 | `src/interface/trusted-evidence.test.ts` "P11: without the wrapper nothing changes, also with the books in the state" |
| P12 | `attempt` grant used twice in one attempt, then revoked | Two uses, then GD `/status` | C5-2 | `src/interface/authorization.test.ts` "P12: an attempt grant is used twice and then revoked" |
| P13 | A kanban review or a scrum retrospective that changed nothing | Approval and evidence both stay | C5-6 | `src/interface/authorization.test.ts` "P13: a review that changed nothing keeps the approval"; `src/interface/evidence-state.test.ts` "P13: a retrospective without a change keeps the evidence" |
| P14 | An equal snapshot again, a path nobody cites, another role retired, other evidence; or no context in the briefs at all | Consumed | C5-7 | `src/interface/authorization-events.test.ts` "P14: what leaves the context as it is does not deny" |
| P15 | A dependency completes with the same result; an item no brief takes from completes | Consumed | C5-7 | `src/interface/authorization-events.test.ts` "P15: a completion that says the same, or that no brief takes, does not deny" |
| P16 | `drive` updates another unit; `factsChanged` answers `false` | Consumed | C5-7 | `src/interface/authorization-events.test.ts` "N80: the host tells which event may have changed its facts; only false says no"; `src/interface/authorization-events.test.ts` "N79: the job or the unit of drive changes and changes back" |
| P17 | An author or a deliverer from before a rework reviews what another one made after it | Independent | C5-8 | `src/interface/evidence-independence.test.ts` "P17: an author or a deliverer from before a rework may review after it"; `src/interface/trusted-evidence.test.ts` "P17: an author from before a rework reviews what another one made after it" |
| P18 | An attempt was dispatched and never reported | Not in `failed` | C5-8 | `src/interface/evidence-state.test.ts` "N94, P18: a run that ended badly without evidence is named with what it was started for" |
| P19 | The scope is `src`, `src2/a.ts` changes | Evidence stays current | C5-8 | `src/common/adlc/acceptance.test.ts` "N95, P19: a folder in the scope covers the paths under it and no other" |
| P20 | Assessed again after the change; an edit or an event that changes nothing for evidence | The assessment counts | C5-9 | `src/interface/trusted-evidence.test.ts` "P20: what changes nothing for the evidence leaves the assessment as it is" |
| P21 | A stale failure from before the deciding pass | Passes | C5-9 | `src/interface/trusted-evidence.test.ts` "N106, P21: when the newest run is stale no older one decides" |
| P22 | A trusted pass, the sprint closes, `plan` or `commit` brings the item back | `untrustedPasses` is empty | C5-9 | `src/interface/untrusted-passes.test.ts` "P22: a move back to a stage that was reached through a trusted pass is no pass" |
| P23 | The same settings in another order, or with doubles | Equal `gateSettings` | C5-9 | `src/interface/trusted-evidence-options.test.ts` "P23: the settings of a gate have one order and only what decides for it" |
| P24 | A question added behind the gate | Not listed | C5-9 | `src/interface/untrusted-passes.test.ts` "N109: an item that is added behind a guarded gate" |
| P25 | Kanban and scrum: rework, a second subject, integration, a rejection, an approval; low and high | Done, `untrustedPasses` is empty | C5-9 | `test/adlc-authorization.e2e.test.ts` "P25 ${name}: a ${level} item goes to the end through rework, a merge and a rejection" |
| P26 | The gate is on the author's own stage (`drive`, scrum `in_progress`); the review is dispatched inside the run, for the review alone. Or it is sent early for the next stage | Independent; done, `untrustedPasses` is empty | C5-10 | `src/interface/evidence-independence.test.ts` "P26: who was sent into the author's run for the review alone is no author"; `src/interface/trusted-evidence.test.ts` "P26: a review inside the author's run opens the gate on the stage of the work"; `test/adlc-authorization.e2e.test.ts` "P26 ${name}: the gate on the author's own stage opens after a review inside the run" |
| P27 | The assessment names the commit or the artifact digest of the current subject | It counts as before | C5-10 | `src/interface/trusted-evidence.test.ts` "N114, P27: an assessment that names another artifact does not lower the level" |
| P28 | After a trusted pass: a new priority or role, a config or a repository change, then the item is brought back | Not listed | C5-10 | `src/interface/untrusted-passes.test.ts` "P28: an edit that changes nothing for evidence, or a config or repository change, ends nothing" |
| P29 | The log of an older state lacks a transition from before a rework that sent all work back; then a full run | Independent | C5-10 | `src/interface/evidence-independence.test.ts` "P29: a rework leads out of an older state whose log lacks a transition"; `src/interface/evidence-independence.test.ts` "P29: a blocker event that holds its transition has a place" |
| P30 | A space inside a name, letters of any script, an emoji without a variation selector | Accepted | C5-10 | `src/common/adlc/authorization-policy.test.ts` "N118, P30: a space at an end is refused, inside a name it is not" |
| P31 | A failed look, then a newer good run of the kind on the present artifact, the same or a repaired one; or the run crashed without evidence | Passes at low | D1-6 | `src/interface/trusted-evidence.test.ts` "P31: one newer good run of the kind leads out of a failed look"; `src/interface/trusted-evidence.test.ts` "P31: a run that crashed without evidence is no failed look" |
| P32 | A maker says low, then an independent role or a person does, or the review and a person are there; a maker says high | The level is lowered, or the gate passes; high stays high | D1-6 | `src/interface/trusted-evidence.test.ts` "P32: an independent assessor or a person lowers what a maker could not"; `src/interface/trusted-evidence.test.ts` "P32: a maker still raises the level" |
| P33 | The gate is on the author's own stage; a further review is sent into the run, and another role brings the main review | Both count | D1-7 | `src/interface/trusted-evidence.test.ts` "P33: a further review inside the author's run counts, and another role brings the main one" |

## 9. Shared fixture

`test/fixtures/adlc/cases.json`, run on Node and through the compiled runner of unit C5-P. Only pure functions of `src/common/adlc/` are in it. C5-1 changes the base (`grant`, `request`) and adds `grant` cases for N1–N12. C5-5 adds the new kinds, to the runner too:

| `check` | Input | Compared |
|---|---|---|
| `brief-text` | `brief`, `facts` | `ok`, codes, the exact text. Must include non-ASCII text, a fraction, a key outside the Basic Multilingual Plane, and pairs that differ only in a left-out field (equal text) or in a relevant one (different text) |
| `profile-text` | the profile input | as above |
| `authorization` | `ops`: a list of `request`, `issue`, `use`, `end` on an empty book | `ok`, codes, final statuses and `uses` |
| `acceptance` | report, context, `scope` | `ok`, codes, `outcome`, evidence kept |
| `standing` | a report record and the facts | the list of stale reasons |
| `fails-kind` | a report record, `kinds` of its dispatch, one kind | true or false |
| `evidence-book` | the stored book and the events | `ok`, codes, the paths of the faults, or the items read |

The state functions in `src/interface/` need `ex-flow` through core; they are tested on Node only. `scripts/adlc-parity/run.mjs` compares the two sides. Nothing is written by hand in Python.

## 10. Unit interfaces

All files: no I/O, no clock, no hash, no random. Common files import only from `src/common/adlc/` (plus what `test/adlc-boundary.test.ts` already allows), so that test needs no new allowance: take `Brief` as `DispatchEnvelope["brief"]`. `state.ext` is read with `readExt` / `writeExt`, which are in `src/interface/`; therefore each book has a pure file in common and a state file in interface. `WorkerActor` below is `Pick<AttemptIdentity, "actor" | "role">`: `evidence-book.ts` exports it, the authorization files have their own alias. Where a signature leaves out `<N extends string>`, `state: WorkflowState<N>` or `setup: AuthorizationSetup<N>`, they are meant.

### C5-1: `types.ts`, `grant.ts`, `canonical.ts`, schema, fixtures

```ts
// types.ts
/** @pattern ^seq:\d+$ */
export type WorkflowRevision = string;          // used in ContractRevisions and AuthorizationGrant
export interface AuthorizationGrant { /* as now, plus */ inputDigest: Digest; profileRevision: string }
export interface AuthorizationRequest {
  resource: string; action: string; actor: string; attempt: AttemptRef;
  inputDigest: Digest; profileRevision: string;
}
// grant.ts: the signature is unchanged
export function checkGrant(grant, request, now, consumed): Checked<AuthorizationGrant>;
// canonical.ts
export interface ProfileInput {
  methodology: string; config: unknown; agreements: readonly string[];
  stages: readonly { id: string; entryPolicy: unknown; exitPolicy: unknown; gate?: unknown; review?: boolean }[];
}
export function canonicalJson(value: unknown): Checked<string>;
export function briefText(brief: DispatchEnvelope["brief"], facts: Record<string, unknown>): Checked<string>;
export function profileText(input: ProfileInput): Checked<string>;
/** ItemPatch keys whose edit is relevant: section 3.2. Frozen. */
export const RELEVANT_ITEM_FIELDS: readonly string[];
```

`RELEVANT_ITEM_FIELDS` = `acceptance`, `affects`, `dependsOn`, `description`, `impactAnalysis`, `parent`, `role`, `title`, `traces`, `type`.

### C5-2: authorization

```ts
// src/common/adlc/authorization.ts (pure book)
export type AuthorizationStatus = "requested" | "issued" | "rejected" | "consumed" | "revoked" | "superseded";
export interface AuthorizationRecord {
  grantId: ContractId; status: AuthorizationStatus;
  resource: string; action: string; actor: string; role: ContractId; attempt: AttemptRef;
  /** runOf(item) at the request */
  run: number;
  inputDigest: Digest; profileRevision: string; workflowRevision: WorkflowRevision;
  use: "once" | "attempt"; uses: number; lastUsedAt?: Timestamp;
  requestedBy: string; requestedAt: Timestamp; pendingId: string;
  issuedBy?: string; issuerActor?: string; issuedAt?: Timestamp; expiresAt?: Timestamp;
  ended?: { by: string; at: Timestamp; reason: string };
  revokeAfterUse?: { by: string; at: Timestamp; reason: string };
}
export interface AuthorizationBook { version: 1; records: AuthorizationRecord[] }
/** undefined gives an empty book; anything malformed refuses. */
export function readBook(value: unknown): Checked<AuthorizationBook>;
export function addRequest(book: AuthorizationBook, record: AuthorizationRecord): Checked<AuthorizationBook>;
export function issueRecord(book: AuthorizationBook, grantId: string,
  by: { issuedBy: string; issuerActor?: string; expiresAt: Timestamp }, now: Timestamp): Checked<AuthorizationBook>;
/** checkGrant plus status; consumes `once`, counts `attempt`. */
export function useRecord(book: AuthorizationBook, grantId: string, request: AuthorizationRequest,
  now: Timestamp): Checked<AuthorizationBook>;
export function endRecord(book: AuthorizationBook, grantId: string, to: "rejected" | "revoked" | "superseded",
  why: { by: string; reason: string }, now: Timestamp): Checked<{ book: AuthorizationBook; started: boolean }>;

// src/common/adlc/authorization-policy.ts (also `readable` and `isHidden`, used by the book)
export interface ActionRule { issuer: "human" | { capability: string }; use: "once" | "attempt"; maxTtlMs: number }
export interface AuthorizationPolicy { actions: Record<string, ActionRule> }
export function authorizationPolicy(input: unknown): Checked<AuthorizationPolicy>;   // validated copy, frozen
export function actionRule(policy: AuthorizationPolicy, action: string): ActionRule; // D20 when not listed
/** The grant as the contract carries it (issuedBy = "pending:<id>"); refuses a record that is not issued. */
export function grantOf(record: AuthorizationRecord): Checked<AuthorizationGrant>;

// src/interface/authorization-current.ts
export const AUTHORIZATION_KEY = "adlc-authorization";
export interface DigestPair { text: string; digest: Digest }
export interface AuthorizationSetup<N extends string> {
  methodology: Methodology<unknown, N>; policy: AuthorizationPolicy;
  facts: (state: WorkflowState<N>, item: WorkItem) => Record<string, unknown>;
  /** Whether an event may have changed `facts` of the item; anything but `false` counts (D11). */
  factsChanged?: (event: Event, item: WorkItem) => boolean;
}
export interface Current { attempt: AttemptRecord; brief: DigestPair; profile: DigestPair; now: Timestamp }
/** The two texts of the state as it is; the host hashes them. */
export function currentTexts<N extends string>(state: WorkflowState<N>, setup: AuthorizationSetup<N>,
  itemId: string): Checked<{ brief: string; profile: string }>;
export function checkCurrent<N extends string>(state: WorkflowState<N>, setup: AuthorizationSetup<N>,
  itemId: string, current: Current): Checked<{ inputDigest: Digest; profileRevision: string }>;
export function issuerProblems<N extends string>(state: WorkflowState<N>, rule: ActionRule, record: AuthorizationRecord,
  issuer: { by: string; actor?: string }, workers: readonly WorkerActor[]): Rejection[];
export function authorizationsOf(state: WorkflowState<string>, itemId?: string): Checked<AuthorizationRecord[]>;

// The rest of the state side of `authorization.ts`, one topic each, not for hosts:
//   authorization-problems.ts  firstOf, denied, malformed, unsupported, isObject
//   authorization-checks.ts    itemProblems, attemptShape, attemptProblems, changeProblems, timeProblems
//   authorization-entry.ts     find, ruleOf, currentProblems, digestProblems, ruleProblems
//   authorization-input.ts     copyOf, textProblems
//   authorization-events.ts    relevantEvent(state, setup, item, since): Event | undefined
//   config-events.ts           changesConfig, changesDrive, sameData

// src/interface/authorization.ts: every function returns a new state or refuses
/** A record that a call ended. `started`: it was used before, so its effect may have started. */
export interface SupersededGrant { grantId: string; started: boolean }
export function requestAuthorization(state, setup, input: { grantId: string; action: string; resource: string;
  identity: AttemptIdentity; workflowRevision: WorkflowRevision; by: string },
  current: Current): Checked<{ state: WorkflowState<N>; superseded: SupersededGrant[] }>;
export function issueAuthorization(state, setup, input: { grantId: string; decision: "approve" | "reject"; by: string;
  actor?: string; note: string; expiresAt?: Timestamp; workers: readonly WorkerActor[] },
  current: Current): Checked<WorkflowState<N>>;
export function consumeAuthorization(state, setup, input: { grantId: string; request: AuthorizationRequest;
  purpose: "start" | "effect"; workers: readonly WorkerActor[] },
  current: Current): Checked<{ state: WorkflowState<N>; grant: AuthorizationGrant }>;
export function revokeAuthorization(state, input: { grantId: string; by: string; reason: string },
  now: Timestamp): Checked<{ state: WorkflowState<N>; started: boolean }>;
/** Marks every open record of the item that no longer matches `current` as superseded and closes its entry. */
export function supersedeStale(state, setup, itemId: string,
  current: Current): Checked<{ state: WorkflowState<N>; superseded: SupersededGrant[] }>;
```

- `purpose: "start"` needs the attempt `issued`; `"effect"` needs it `running`.
- The event check (`relevantEvent` in `src/interface/authorization-events.ts`) looks at every event after the number in the record's `workflowRevision` that table 3.2 names. The path is `/revision`.
- Every argument is copied once before it is checked, so a getter cannot answer two checks differently. An argument that is not data (a function, a symbol, a getter that throws) is `invalid-shape`. No function that returns `Checked` throws for a malformed argument.
- The current attempt needs all four ids, not empty; without them a sweep ends nothing.
- `superseded` names each record the call ended. `started: true` means the same as from a revoke: the grant was used, so its effect may have started. The event `authorization.superseded` has `started` too.
- `issueAuthorization` runs the current check first: a brief that changed while the question was open is refused, and `supersedeStale` closes it.
- `issueAuthorization` checks that the entry is open before it calls `decide()`, which throws for an unknown one. An error thrown by the methodology's own `afterDecide` goes to the caller; nothing is stored then.
- Anybody may revoke; it can only remove a permission. `by` and `reason` must not be empty.
- When a record ends while its entry is open, the entry is removed with the event `pending.dropped`, in the shape core writes it.

### C5-3: acceptance

```ts
// src/common/adlc/evidence-book.ts (pure): the book and its reader
export type ReportOutcome = AttemptResult | "timed-out" | "cancelled" | "crashed";
export interface ArtifactSubject { commit: CommitId; artifactDigest: Digest; stage: "delivered" | "integrated";
  hostId: string; by: WorkerActor; seq: number; at: Timestamp }
/** One attempt the host was about to start. `kinds` missing = unknown, empty = none. */
export interface DispatchRecord { id: string; attempt: AttemptRef; worker: WorkerActor; kinds?: string[];
  seq: number; at: Timestamp }
export interface AcceptedEvidence { kind: string; ref: string; at: Timestamp; result: AttemptResult;
  harnessDigest?: Digest; hostId: string; verifier: VerifierIdentity }
export interface AcceptedReport {
  /** accountingKey(attempt) */
  id: string; attempt: AttemptRef; worker: WorkerActor; hostId: string; outcome: ReportOutcome;
  commit: CommitId; artifactDigest: Digest; inputDigest: Digest; profileRevision: string;
  /** the number in the dispatch's workflowRevision */
  since: number; seq: number; at: Timestamp; scope?: string[]; evidence: AcceptedEvidence[];
}
export interface ItemEvidence { subjects: ArtifactSubject[]; dispatches: DispatchRecord[];
  reports: AcceptedReport[] }
export interface EvidenceBook { version: 1; items: Record<string, ItemEvidence> }
export interface LogEvent { type: string; seq: number; payload: unknown }
/** The stored book, checked in full and compared with the events that wrote it. */
export function readEvidenceBook(value: unknown, log: readonly LogEvent[]): Checked<EvidenceBook>;
// also: reservedKind, isScope, plainCopy, subjectProblems

// src/common/adlc/acceptance.ts (pure)
export interface AcceptanceContext { dispatch: DispatchEnvelope; attempt: AttemptRecord;
  trustedHosts: readonly string[]; subject: ArtifactSubject; dispatched?: DispatchRecord;
  scope?: readonly string[]; seq: number }
export type StaleReason = "reworked" | "other-subject" | "integrated" | "edited" | "config-changed" | "repo-changed";
/** Positions of the events of one item that matter, already filtered by the state file. */
export interface StandingFacts { subjects: ArtifactSubject[]; reworked: number[]; edited: number[]; config: number[];
  changes: { seq: number; revision: string; paths: string[] }[] }
export function acceptReport(report: ExecutionReport, ctx: AcceptanceContext): Checked<AcceptedReport>;
/** Compares a stored record with a report field by field, without trusting its shape. */
export function sameReport(record: AcceptedReport, report: unknown): boolean;
export function standing(record: AcceptedReport, facts: StandingFacts): StaleReason[];
/** Does a run that brought no evidence of `kind` speak against it? (D35a) */
export function failsKind(report: AcceptedReport, kinds: readonly string[] | undefined, kind: string): boolean;

// src/interface/evidence-independence.ts
/** The test for a reviewer of `item` in its stage (D34, D34a). */
export function independentIn(state, item: WorkItem, entry: ItemEvidence): (reviewer: WorkerActor) => boolean;
/** The test for the role that assesses the risk of `item` in its stage (D41a). */
export function assessorIn(state, item: WorkItem, entry: ItemEvidence): (role: string) => boolean;

// src/interface/evidence-state.ts
export const EVIDENCE_KEY = "adlc-evidence";
export interface TrustedItem { report: AcceptedReport; evidence: AcceptedEvidence; independent: boolean; stale: StaleReason[] }
/** A run that did not succeed, with the `kinds` of its dispatch. */
export interface FailedRun { report: AcceptedReport; kinds?: string[]; stale: StaleReason[] }
export interface DispatchInput { attempt: AttemptRef; worker: WorkerActor; kinds?: string[] }
export interface SubjectInput { item: string; commit: CommitId; artifactDigest: Digest;
  stage: "delivered" | "integrated"; hostId: string; by: WorkerActor }
/** Host fact, written before the run starts. The same again changes nothing. */
export function recordDispatch(state, input: DispatchInput, now: Timestamp): Checked<WorkflowState<N>>;
/** Host fact: what the item stands for now. The same subject and stage again changes nothing. */
export function recordSubject(state, input: SubjectInput, trustedHosts: readonly string[],
  now: Timestamp): Checked<WorkflowState<N>>;
export function acceptExecution(state, report: ExecutionReport, ctx: Omit<AcceptanceContext, "subject" | "dispatched" | "seq">,
  now: Timestamp): Checked<{ state: WorkflowState<N>; added: boolean }>;
/** All evidence of the item and all runs that did not succeed, oldest first, judged for a gate on `stage`. */
export function trustedEvidence(state: WorkflowState<string>, item: WorkItem,
  stage: string): Checked<{ subject?: ArtifactSubject; items: TrustedItem[]; failed: FailedRun[] }>;
```

- `independent`: D34 and D34a, for the verifier of the evidence.
- The fields whose edit counts are `RELEVANT_ITEM_FIELDS` without `role` (section 3.2).
- `recordDispatch` writes `evidence.dispatched`, `recordSubject` writes `evidence.subject`, `acceptExecution` writes `evidence.accepted`. Going from `integrated` back to `delivered` is allowed only with another commit.
- Path form: the rules of `repoPathIssue` (`src/common/context/snapshot.ts`), applied in the state file; `acceptReport` refuses an empty list or an empty string.

### C5-4: `src/interface/trusted-evidence.ts`

```ts
export interface TrustedEvidenceOptions {
  gates: string[];
  checks: { kind: string; harness: Digest[] }[];
  review: { kind: string };
  trustedHosts: string[];
  integratedGates?: string[];                       // subset of gates
  highRisk?: { levels?: RiskLevel[];                // default ["high", "critical"]
               requires?: GateRequirement[];        // default ["human"]
               irreversibleFactors?: string[] };    // default ["irreversible"]
}
export function withTrustedEvidence<C, N extends string>(methodology: Methodology<C, N>,
  options: TrustedEvidenceOptions): Methodology<C, N>;
// src/interface/untrusted-passes.ts
export function untrustedPasses(state: WorkflowState<string>, options: TrustedEvidenceOptions,
  since?: number): { item: string; gate: string; seq: number }[];
// src/interface/trusted-evidence-options.ts
export interface TrustedEvidenceSettings extends Required<TrustedEvidenceOptions> {
  highRisk: Required<NonNullable<TrustedEvidenceOptions["highRisk"]>> }
export interface GateSettings { checks: { kind: string; harness: string[] }[]; review: string;
  hosts: string[]; integrated: boolean; high: RiskLevel; requires: string[]; factors: string[] }
export function trustedOptions(options: unknown, who: string): TrustedEvidenceSettings;  // D42, D43
export function gateSettings(o: TrustedEvidenceSettings, gate: string): GateSettings;  // D44c
```

`untrusted-passes.ts` also has what both files read from the state (`payloadOf`, `itemOf`, `guardedGateOf`, `always`).

The option check is in `src/interface/trusted-evidence-options.ts`.

### C5-5

`test/adlc-authorization.e2e.test.ts`: the rows marked C5-5, on kanban and scrum with a fake clock and a real SHA-256 in the test. Fixture kinds of section 9, and the cases in `test/support/adlc-case-runner.ts`.

## 11. What C3 needs from here, and limits

For C3 (#62):

1. Under the lock: load, `currentTexts`, hash both, build `Current` from the **stored** attempt, consume, save with CAS. All in one step.
2. Start grant: consume and move the attempt to `running` in one write. Effect grant: consume in its own write, then answer the broker.
3. After any relevant change call `supersedeStale` for the items concerned; correctness does not depend on it.
4. Pass `workers` from all stored attempts of the item, also failed ones.
5. Call `recordDispatch` for every attempt, also a verify attempt, after the item went to `in_progress` and in the launch write, before the start: actor and role of the worker, and `kinds`, the evidence the run is to bring (an empty list for none; leave it out only when nobody knows, then a bad end counts against every kind). Without it no report of the attempt is accepted, and without it for an author's run no review of the item is independent. Write it in the same write as `next()`: a run whose host died between the two never gets a record, and only a rework leads out. Give a reviewer who is sent into the author's run one kind of review and nothing else, or they count as an author (D34a), and send another role and actor for each further kind (D34b). Call `recordSubject` from inspected host facts before `acceptExecution`, with `by`, who made the delivery; after a merge with stage `integrated` and who integrated it.
6. `acceptExecution`, `complete()` and the charge in one write; keep refused reports and denied uses as own events.
7. Always pass the wrapped methodology to `complete()` and `decide()`; stop when `untrustedPasses` is not empty.
8. Offer a way to verify again while an item is `awaiting_human` (N58), without `next()`; otherwise only a rejection leads out.
9. `started: true` from a revoke, or of a record in `superseded` (`supersedeStale`, `requestAuthorization`): cancel, then reconcile; an unknown outcome waits for a person. A record that was superseded only because it ran out (`ended.reason` names `/expiresAt` alone) asks for no cancel: its use was good, and nobody took it back.
10. In `drive` an open authorization question holds back the start of every unit (D16, security review F3). The runtime has to handle it: ask while other units already run, or answer before it plans, and close stale questions with `supersedeStale`. `dist/drive` must not grow for this.
11. When `facts` can return to an old value, give `factsChanged` too. The engine knows the events of `drive` only; the frozen base and harness of an experimentation, for example, are facts of the host. Without the hook such a change denies while it lasts, and no longer after it was undone.

12. Order after a new subject: check, assess the risk again by a role that neither made nor delivered it (D41a), then review. An assessment from before it does not count (N100). Call `untrustedPasses` with the options of the wrapper; after a change of the options, with `since` = the position of that change, or the passes from before are listed.

Limits of the stock methodologies:

- Stock kanban and scrum have no stage gate. `withTrustedEvidence` guards nothing there until a team defines a stage with a gate and names it in `gates`; a gate id that no stage has is refused (N61).
- With their default roles only one role (`developer`, `worker`) has the capability `review`, so the planner can send a review only to the author's role, which is never independent. A high-risk gate needs one more role.
- D9 does not hold for experimentation (D9a): the base SHA and the harness are facts of the caller.

Limits, which no fake host can remove:

- Without interception (C1) a grant is a record, not a barrier. An agent with a broad credential does not need one.
- A trusted host that lies about a digest, an actor, a harness or a subject is believed. N16 shows how far the event check helps.
- `human` is a word from the caller. Who may say it is the host's matter.
- Actors are as distinct as the host makes them: one agent with two host-given actor ids looks like two. So do names that differ in case or in a look-alike letter of another script; only characters nobody sees are refused (D15).
- An assessment of risk names a role and no actor. A role under which an actor of a maker was dispatched for the item lowers nothing (D41a), but an author who writes under a role that no dispatch record gives them lowers the risk of their own work, and only the host can stop that.
- `kinds` is what the host says a run was sent for. A helper who was sent for review K and also wrote code is independent for K all the same (D34b); only the host can see that.
- A failed look asks for one new look at every artifact that follows until that artifact has one (D35b), also when the repair made it needless: the engine does not know whether the fault is gone.
- `config.changed` and `repo.changed` do not end what an item reached through a trusted pass (D44a): the pass was right when it was given, and nobody asked the item again. The evidence itself is stale after them, so a new pass needs new runs.
- Whoever can write `.workflow/state.json` can write an approval. The state is not signed. The comparison of the evidence book with the log (D38a) finds a book that disagrees with it, not a state in which both were written to agree.
- Between acknowledgement and effect there is a window that only the host can make small.
- Waterfall phase gates and other moves by ceremonies are not guarded by this wrapper; a phase gate id is refused (N61), and moves out of a guarded stage are found by `untrustedPasses`. Exception: it reads the stages as they are now, so a move from before the gate to a stage that was removed since is only listed when the item leaves that stage.
- #61 stays open until the N rows pass on a real enforcing host (C3-H).
