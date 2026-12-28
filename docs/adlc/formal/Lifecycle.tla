----------------------------- MODULE Lifecycle -----------------------------
(***************************************************************************)
(* A small model of the ADLC lifecycle of ex-workflow (#66): items,        *)
(* attempts, grants, one host, runners that crash, and one person.         *)
(* Written from docs/adlc/specs/C3-spec.md (sections 3 to 9) and           *)
(* C5-spec.md (sections 3 to 5), not from the code. README.md beside this  *)
(* file has the bounds, the assumptions and the mapping to the code.       *)
(*                                                                         *)
(* One action is one stored state write (load, compare, save) or one act   *)
(* of the host.  A save that loses the compare is no step here.            *)
(***************************************************************************)
EXTENDS Naturals, FiniteSets

CONSTANTS
  Items,        \* work items, each with a worker stage and a review stage
  Runners,      \* processes that run the loop
  Actors,       \* who does the work, whatever role they have
  MaxAttempts,  \* attempts of all items together
  MaxTrouble,   \* crashes, lost runs, unreachable hosts, early takeovers, edits, new subjects
  Off,          \* rules that are left out; {} is the protocol (E4-2 uses the others)
  None

Rules == {"start-grant", "effect-grant", "effect-text", "effect-once", "fence", "ack-after-commit",
          "ask-after-unknown", "persons-word", "trusted", "current", "independent", "seal",
          "late-replaces", "end-is-final", "only-delivered", "new-subject"}
ASSUME Off \subseteq Rules /\ None \notin Items \cup Runners \cup Actors

\* A guard of the protocol. A rule that is off lets everything pass.
Rule(name, holds) == name \in Off \/ holds

VARIABLES
  item,     \* the engine's state of each item
  att,      \* the attempt records, by number: 1 is the first
  host,     \* what the host has for each attempt; it outlives every runner
  hold,     \* memory of each runner: the token it believes it holds, 0 for none
  order,    \* memory: the runner that has a start order it has not sent yet
  trouble,  \* how many bad things have happened
  watch     \* what was seen of each attempt; only the invariants read it, no guard does
vars == <<item, att, host, hold, order, trouble, watch>>

Attempts == 1..MaxAttempts
NoReceipt == [end |-> "none", trusted |-> FALSE, known |-> FALSE]
NoAttempt == [item |-> None, role |-> None, actor |-> None, spec |-> 0, subject |-> 0,
              state |-> "none", outcome |-> "none", token |-> 0, start |-> "none",
              effect |-> "none", cancel |-> FALSE, receipt |-> FALSE, sealed |-> FALSE,
              answer |-> "none", charges |-> 0]
NoHost == [run |-> "absent", sent |-> FALSE, begun |-> 0, effects |-> 0, receipt |-> NoReceipt,
           acked |-> FALSE]
\* `last`: the runner that got the lease last. `ender`: the one that wrote the end. `said`: the text that
\* the item had when a person said yes, 0 when nobody did or it was taken back. `used`: at the use of a
\* grant, what was said and the text of the item.
NotSeen == [last |-> None, ender |-> None, said |-> [start |-> 0, effect |-> 0],
            used |-> [start |-> <<0, 0>>, effect |-> <<0, 0>>]]
NoEvidence == [actor |-> None, spec |-> 0, subject |-> 0, trusted |-> FALSE]

Init ==
  /\ item = [i \in Items |-> [status |-> "todo", stage |-> "work", spec |-> 1, subject |-> 0,
                              evidence |-> NoEvidence, asked |-> 0]]
  /\ att = [a \in Attempts |-> NoAttempt]
  /\ host = [a \in Attempts |-> NoHost]
  /\ hold = [r \in Runners |-> [a \in Attempts |-> 0]]
  /\ order = [a \in Attempts |-> None]
  /\ trouble = 0
  /\ watch = [a \in Attempts |-> NotSeen]

----------------------------------------------------------------------------
Outcomes == {"accepted", "not-accepted", "unknown", "cancelled", "never-started", "denied"}
Statuses == {"todo", "in_progress", "awaiting_human", "blocked", "done"}
Grants == {"none", "requested", "issued", "consumed", "revoked", "rejected", "superseded"}

TypeOK ==
  /\ \A i \in Items : item[i].status \in Statuses /\ item[i].stage \in {"work", "review", "gate"}
  /\ \A a \in Attempts :
       /\ att[a].state \in {"none", "issued", "running", "ended"}
       /\ att[a].outcome \in Outcomes \cup {"none"}
       /\ (att[a].state = "ended") = (att[a].outcome # "none")
       /\ att[a].start \in Grants /\ att[a].effect \in Grants
       /\ host[a].run \in {"absent", "sealed", "running", "ended", "lost"}
       /\ \A r \in Runners : hold[r][a] \in 0..att[a].token
  /\ trouble \in 0..MaxTrouble

\* The text that was sent out is the text of the item now. `spec` counts the changes, so a text that is put
\* back is another one, as in C5 D11.
SameText(a) == item[att[a].item].spec = att[a].spec
Trouble == trouble < MaxTrouble /\ trouble' = trouble + 1
Text(a) == item[att[a].item].spec
Use(a, grant) == [watch[a] EXCEPT !.used[grant] = <<watch[a].said[grant], Text(a)>>]
Free(a) == att[a].state = "none" /\ \A b \in 1..(a - 1) : att[b].state # "none"
OpenAt(i) == {a \in Attempts : att[a].item = i /\ att[a].state \in {"issued", "running"}}

\* Everybody who was sent to work on the item, also when that run never began.
WorkersOf(i) == {att[a].actor : a \in {b \in Attempts : att[b].item = i /\ att[b].role = "worker"}}
\* Who worked on it and gave no accepted report is not even sent to review: the evidence does not show it.
UnseenWorkersOf(i) ==
  {att[a].actor : a \in {b \in Attempts :
     /\ att[b].item = i /\ att[b].role = "worker" /\ att[b].token > 0
     /\ att[b].outcome \notin {"accepted", "never-started"} /\ ~att[b].sealed}}

\* What the host has given back is trusted, about the present text and artifact, and of no worker.
Fresh(i, e) == Rule("current", e.spec = item[i].spec /\ e.subject = item[i].subject)
GoodEvidence(i, e) ==
  /\ Rule("trusted", e.trusted)
  /\ Fresh(i, e)
  /\ Rule("independent", e.actor \notin WorkersOf(i))
EvidenceOf(a) == [actor |-> att[a].actor, spec |-> att[a].spec, subject |-> att[a].subject,
                  trusted |-> host[a].receipt.trusted]

\* A grant that nobody used is closed with its attempt.
Closed(g) == IF g \in {"requested", "issued"} THEN "superseded" ELSE g
Ended(a, outcome, charged) ==
  [att[a] EXCEPT !.state = "ended", !.outcome = outcome, !.start = Closed(@), !.effect = Closed(@),
                 !.charges = @ + (IF charged THEN 1 ELSE 0)]

\* The item leaves the run, and a person is asked about it.
Asked(i, a) == [item[i] EXCEPT !.status = "awaiting_human", !.asked = a]
Queued(i) == [item[i] EXCEPT !.status = "todo"]

\* C3 D5, X7: the fourth attempt in a row that never started asks a person.
Unstarted(a) == /\ att[a].outcome \in {"never-started", "denied"} /\ att[a].start # "rejected"
                /\ ~att[a].cancel /\ att[a].answer = "none"
TooMany(a) ==
  LET before == {b \in 1..(a - 1) : att[b].item = att[a].item} IN
  Cardinality({b \in before : \A c \in before : c >= b => Unstarted(c)}) >= 3

----------------------------------------------------------------------------
(* The runtime: each action is one state write, but for Send, Seal, Ack.   *)

\* A worker needs a start grant, a reviewer none: it is launched in the same write.
Dispatch(r, i, a, who) ==
  LET worker == item[i].stage = "work" IN
  /\ item[i].status = "todo" /\ OpenAt(i) = {} /\ Free(a)
  /\ worker \/ Rule("independent", who \notin UnseenWorkersOf(i))
  /\ item' = [item EXCEPT ![i].status = "in_progress"]
  /\ att' = [att EXCEPT ![a] =
       [NoAttempt EXCEPT !.item = i, !.role = IF worker THEN "worker" ELSE "reviewer",
                         !.actor = who, !.spec = item[i].spec, !.subject = item[i].subject,
                         !.state = IF worker THEN "issued" ELSE "running",
                         !.token = IF worker THEN 0 ELSE 1,
                         !.start = IF worker THEN "requested" ELSE "none"]]
  /\ hold' = IF worker THEN hold ELSE [hold EXCEPT ![r][a] = 1]
  /\ order' = IF worker THEN order ELSE [order EXCEPT ![a] = r]
  /\ watch' = IF worker THEN watch ELSE [watch EXCEPT ![a].last = r]
  /\ UNCHANGED <<host, trouble>>

GrantIsCurrent(a, grant) == grant = "issued" /\ SameText(a)

Launch(r, a) ==
  /\ att[a].state = "issued"
  /\ Rule("start-grant", GrantIsCurrent(a, att[a].start))
  /\ att' = [att EXCEPT ![a].state = "running", ![a].token = 1, ![a].start = "consumed"]
  /\ hold' = [hold EXCEPT ![r][a] = 1]
  /\ order' = [order EXCEPT ![a] = r]
  /\ watch' = [watch EXCEPT ![a] = [Use(a, "start") EXCEPT !.last = r]]
  /\ UNCHANGED <<item, host, trouble>>

\* The grant was refused, taken back, or is for an old text.
Deny(a) ==
  /\ att[a].state = "issued"
  /\ att[a].start \in {"rejected", "revoked"} \/ ~SameText(a)
  /\ att' = [att EXCEPT ![a] = Ended(a, "denied", FALSE)]
  /\ LET i == att[a].item IN
     item' = [item EXCEPT ![i] = IF att[a].start = "rejected" THEN [@ EXCEPT !.status = "blocked"]
                                 ELSE IF TooMany(a) THEN Asked(i, a) ELSE Queued(i)]
  /\ UNCHANGED <<host, hold, order, trouble, watch>>

\* Sent once by the runner that saved the launch; the message may arrive late, and again.
Send(a) ==
  /\ order[a] # None
  /\ order' = [order EXCEPT ![a] = None]
  /\ host' = [host EXCEPT ![a].sent = TRUE]
  /\ UNCHANGED <<item, att, hold, trouble, watch>>

\* A lease is a right to supervise, not a sign of life: nothing is started here.
Lost(a) == \A r \in Runners : hold[r][a] # att[a].token
TakeOver(r, a) ==
  /\ att[a].state = "running" /\ hold[r][a] # att[a].token
  /\ IF Lost(a) THEN UNCHANGED trouble ELSE Trouble
  /\ att' = [att EXCEPT ![a].token = @ + 1]
  /\ hold' = [hold EXCEPT ![r][a] = att[a].token + 1]
  /\ watch' = [watch EXCEPT ![a].last = r]
  /\ UNCHANGED <<item, host, order>>

\* The write that ends an attempt compares the token with the one in the state that it replaces.
MayEnd(r, a) ==
  /\ hold[r][a] # 0
  /\ Rule("end-is-final", att[a].state = "running")
  /\ att[a].state \in {"running", "ended"}
  /\ Rule("fence", hold[r][a] = att[a].token)
EndedBy(r, a) == watch' = [watch EXCEPT ![a].ender = r]

\* The host does not know the key: a cancel seals it, and a late start is then refused.
Seal(r, a) ==
  /\ hold[r][a] # 0 /\ host[a].run = "absent" /\ att[a].state = "running"
  /\ host' = [host EXCEPT ![a].run = IF "seal" \in Off THEN "absent" ELSE "sealed"]
  /\ UNCHANGED <<item, att, hold, order, trouble, watch>>

\* A cancel does not change what became of the run; it only asks a person before the item goes on.
EndUnstarted(r, a) ==
  /\ MayEnd(r, a)
  /\ host[a].run = IF "seal" \in Off THEN "absent" ELSE "sealed"
  /\ LET i == att[a].item IN
     /\ att' = [att EXCEPT ![a] = Ended(a, "never-started", FALSE)]
     /\ item' = [item EXCEPT ![i] = IF att[a].cancel \/ TooMany(a) THEN Asked(i, a) ELSE Queued(i)]
  /\ EndedBy(r, a)
  /\ UNCHANGED <<host, hold, order, trouble>>

\* The host lost it, or cannot be reached for too long: it may still run, or it was sealed and the answer
\* was lost.
EndUnknown(r, a) ==
  /\ MayEnd(r, a)
  /\ IF host[a].run = "lost" THEN UNCHANGED trouble ELSE Trouble
  /\ LET i == att[a].item IN
     /\ att' = [att EXCEPT ![a] = Ended(a, "unknown", TRUE)]
     /\ item' = [item EXCEPT ![i] =
          IF "ask-after-unknown" \in Off THEN Queued(i)
          ELSE [Asked(i, a) EXCEPT !.stage = IF "only-delivered" \in Off THEN "review" ELSE @]]
  /\ EndedBy(r, a)
  /\ UNCHANGED <<host, hold, order>>

\* The receipt, the step of the item, the evidence and the charge are one write.
Commit(r, a) ==
  /\ MayEnd(r, a) /\ host[a].run = "ended"
  /\ LET i == att[a].item
         got == host[a].receipt
         \* an effect whose end is not known is never a success
         clean == got.end = "completed" /\ (att[a].effect = "consumed" => got.known)
         accepted == clean /\ (att[a].role = "reviewer" => GoodEvidence(i, EvidenceOf(a)))
         outcome == IF accepted THEN "accepted"
                    ELSE IF got.end = "cancelled" THEN "cancelled" ELSE "not-accepted"
     IN
     /\ att' = [att EXCEPT ![a] = [Ended(a, outcome, TRUE) EXCEPT !.receipt = TRUE]]
     /\ item' = [item EXCEPT ![i] =
          IF ~accepted THEN Asked(i, a)
          ELSE IF att[a].role = "worker"
               THEN [@ EXCEPT !.status = "todo", !.stage = "review",
                              !.subject = IF "new-subject" \in Off THEN @ ELSE @ + 1]
               ELSE [@ EXCEPT !.status = "awaiting_human", !.stage = "gate",
                              !.evidence = EvidenceOf(a)]]
  /\ EndedBy(r, a)
  /\ UNCHANGED <<host, hold, order, trouble>>

\* A receipt that comes after an unknown end replaces the guessed charge; the item does not move.
BookLate(a) ==
  /\ att[a].state = "ended" /\ ~att[a].receipt /\ host[a].run = "ended"
  /\ att' = [att EXCEPT ![a].receipt = TRUE,
                        ![a].charges = IF "late-replaces" \in Off THEN @ + 1 ELSE @]
  /\ UNCHANGED <<item, host, hold, order, trouble, watch>>

\* The host proves later that an attempt that ended as unknown never began: the charge is given back.
SealLate(a) ==
  /\ att[a].outcome = "unknown" /\ ~att[a].sealed /\ host[a].run \in {"absent", "sealed"}
  /\ host' = [host EXCEPT ![a].run = "sealed"]
  /\ att' = [att EXCEPT ![a].sealed = TRUE, ![a].charges = 0]
  /\ UNCHANGED <<item, hold, order, trouble, watch>>

Acknowledge(a) ==
  /\ host[a].run = "ended" /\ ~host[a].acked
  /\ att[a].state \in {"running", "ended"}
  /\ Rule("ack-after-commit", att[a].receipt)
  /\ host' = [host EXCEPT ![a].acked = TRUE]
  /\ UNCHANGED <<item, att, hold, order, trouble, watch>>

\* A person has no word yet, and somebody else answers: the runtime asks again, so nothing changes.
AnswerOfNobody(i) ==
  /\ "persons-word" \in Off
  /\ item[i].status = "awaiting_human" /\ item[i].asked # 0
  /\ item' = [item EXCEPT ![i] = [Queued(i) EXCEPT !.asked = 0]]
  /\ UNCHANGED <<att, host, hold, order, trouble, watch>>

----------------------------------------------------------------------------
(* Privileged effects: one grant and one key for each worker attempt.      *)

\* After a refusal or a revoke it may be asked again: that is a new grant.
AskEffect(a) ==
  /\ att[a].state = "running" /\ att[a].role = "worker" /\ host[a].run = "running"
  /\ att[a].effect \in {"none", "rejected", "revoked"} /\ ~att[a].cancel
  /\ Rule("effect-text", SameText(a))
  /\ att' = [att EXCEPT ![a].effect = "requested"]
  /\ UNCHANGED <<item, host, hold, order, trouble, watch>>

EffectIsCurrent(a) == att[a].state = "running" /\ ~att[a].cancel /\ GrantIsCurrent(a, att[a].effect)

\* The write that permits the effect. The host acts on it after the write, or never.
PermitEffect(a) ==
  /\ host[a].run = "running" /\ att[a].effect # "none"
  /\ att[a].effect # "consumed"
  /\ Rule("effect-grant", EffectIsCurrent(a))
  /\ att' = [att EXCEPT ![a].effect = "consumed"]
  /\ watch' = [watch EXCEPT ![a] = Use(a, "effect")]
  /\ UNCHANGED <<item, host, hold, order, trouble>>

DoEffect(a) ==
  /\ host[a].run \in {"running", "lost"} /\ att[a].effect = "consumed"
  /\ Rule("effect-once", host[a].effects = 0) /\ host[a].effects < 2
  /\ host' = [host EXCEPT ![a].effects = @ + 1]
  /\ UNCHANGED <<item, att, hold, order, trouble, watch>>

----------------------------------------------------------------------------
(* The host.                                                               *)

\* The message may come any number of times: a key that is known starts nothing.
HostStart(a) ==
  /\ host[a].sent /\ host[a].run = "absent"
  /\ host' = [host EXCEPT ![a].run = "running", ![a].begun = @ + 1]
  /\ UNCHANGED <<item, att, hold, order, trouble, watch>>

HostEnd(a) ==
  /\ host[a].run = "running"
  /\ \E end \in {"completed", "crashed"} \cup (IF att[a].cancel THEN {"cancelled"} ELSE {}),
        trusted \in (IF att[a].role = "reviewer" THEN BOOLEAN ELSE {TRUE}),
        known \in (IF att[a].effect = "consumed" THEN BOOLEAN ELSE {TRUE}) :
       host' = [host EXCEPT ![a].run = "ended",
                            ![a].receipt = [end |-> end, trusted |-> trusted, known |-> known]]
  /\ UNCHANGED <<item, att, hold, order, trouble, watch>>

HostLoses(a) ==
  /\ host[a].run \in {"running", "ended"} /\ ~host[a].acked
  /\ Trouble
  /\ host' = [host EXCEPT ![a].run = "lost", ![a].receipt = NoReceipt]
  /\ UNCHANGED <<item, att, hold, order, watch>>

----------------------------------------------------------------------------
(* The person, and what changes around a job.                              *)

Decide(a, grant) ==
  /\ att[a].state \in {"issued", "running"} /\ att[a][grant] = "requested"
  /\ \E word \in {"issued", "rejected"} :
       /\ att' = [att EXCEPT ![a][grant] = word]
       /\ watch' = [watch EXCEPT ![a].said[grant] = IF word = "issued" THEN Text(a) ELSE 0]
  /\ UNCHANGED <<item, host, hold, order, trouble>>

\* Before its use a revoke stops the use, or takes the question back; after it, the run is asked to stop.
Revoke(a, grant) ==
  /\ att[a].state \in {"issued", "running"} /\ att[a][grant] \in {"requested", "issued", "consumed"}
  /\ IF att[a][grant] # "consumed"
     THEN att' = [att EXCEPT ![a][grant] = "revoked"] /\ watch' = [watch EXCEPT ![a].said[grant] = 0]
     ELSE ~att[a].cancel /\ att' = [att EXCEPT ![a].cancel = TRUE] /\ UNCHANGED watch
  /\ UNCHANGED <<item, host, hold, order, trouble>>

Cancel(a) ==
  /\ ~att[a].cancel
  /\ \/ /\ att[a].state = "running"
        /\ att' = [att EXCEPT ![a].cancel = TRUE]
        /\ UNCHANGED item
     \/ /\ att[a].state = "issued"
        /\ att' = [att EXCEPT ![a] = [Ended(a, "cancelled", FALSE) EXCEPT !.cancel = TRUE]]
        /\ item' = [item EXCEPT ![att[a].item] = Asked(att[a].item, a)]
  /\ UNCHANGED <<host, hold, order, trouble, watch>>

\* "Plan it again", or "keep it stopped": the only way on after a bad end.
AnswerRetry(i) ==
  /\ item[i].status = "awaiting_human" /\ item[i].asked # 0
  /\ \E word \in {"approve", "reject"} :
       /\ att' = [att EXCEPT ![item[i].asked].answer = word]
       /\ item' = [item EXCEPT ![i].status = IF word = "approve" THEN "todo" ELSE "blocked",
                               ![i].asked = 0]
  /\ UNCHANGED <<host, hold, order, trouble, watch>>

ApproveGate(i) ==
  /\ item[i].status = "awaiting_human" /\ item[i].stage = "gate" /\ item[i].asked = 0
  /\ Fresh(i, item[i].evidence)
  /\ item' = [item EXCEPT ![i].status = "done"]
  /\ UNCHANGED <<att, host, hold, order, trouble, watch>>

EditSpec(i) ==
  /\ item[i].status # "done" /\ Trouble
  /\ item' = [item EXCEPT ![i].spec = @ + 1]
  /\ UNCHANGED <<att, host, hold, order, watch>>

\* Another commit is delivered, or this one is merged.
NewSubject(i) ==
  /\ item[i].status # "done" /\ item[i].subject > 0 /\ Trouble
  /\ item' = [item EXCEPT ![i].subject = @ + 1]
  /\ UNCHANGED <<att, host, hold, order, watch>>

\* It forgets everything, also an order it has not sent. It comes back as a new holder.
Crash(r) ==
  /\ \E a \in Attempts : hold[r][a] # 0 \/ order[a] = r
  /\ Trouble
  /\ hold' = [hold EXCEPT ![r] = [a \in Attempts |-> 0]]
  /\ order' = [a \in Attempts |-> IF order[a] = r THEN None ELSE order[a]]
  /\ UNCHANGED <<item, att, host, watch>>

----------------------------------------------------------------------------
Next ==
  \/ \E r \in Runners, a \in Attempts :
       \/ \E i \in Items, who \in Actors : Dispatch(r, i, a, who)
       \/ Launch(r, a) \/ TakeOver(r, a) \/ Seal(r, a)
       \/ EndUnstarted(r, a) \/ EndUnknown(r, a) \/ Commit(r, a)
  \/ \E a \in Attempts :
       \/ Deny(a) \/ Send(a) \/ BookLate(a) \/ SealLate(a) \/ Acknowledge(a)
       \/ AskEffect(a) \/ PermitEffect(a) \/ DoEffect(a)
       \/ HostStart(a) \/ HostEnd(a) \/ HostLoses(a)
       \/ Cancel(a)
       \/ \E grant \in {"start", "effect"} : Decide(a, grant) \/ Revoke(a, grant)
  \/ \E i \in Items : AnswerRetry(i) \/ AnswerOfNobody(i) \/ ApproveGate(i) \/ EditSpec(i) \/ NewSubject(i)
  \/ \E r \in Runners : Crash(r)

Spec == Init /\ [][Next]_vars

----------------------------------------------------------------------------
(* Safety. No property uses a definition of the part above that a guard  *)
(* uses, so a mistake in a guard is no mistake in its property.            *)

\* An item is done, or waits at its gate, only with evidence that a trusted host attested and whose actor did
\* no work in it; at `done` it is about the present text and artifact.
EvidenceBehindSuccess ==
  \A i \in Items :
    LET e == item[i].evidence IN
    /\ item[i].stage = "gate" =>
         /\ e.trusted
         /\ \A a \in Attempts :
              (att[a].item = i /\ att[a].role = "worker" /\ host[a].begun > 0) => att[a].actor # e.actor
    /\ item[i].status = "done" => e.spec = item[i].spec /\ e.subject = item[i].subject

\* The runner that ended an attempt is the one that got its lease last.
EndedByItsHolder == \A a \in Attempts : watch[a].ender # None => watch[a].ender = watch[a].last

\* A person said yes when the item had the text that was sent out, had not taken it back, and the item
\* had that text still at the use.
StartHasWord ==
  \A a \in Attempts :
    (att[a].role = "worker" /\ att[a].token > 0) => watch[a].used.start = <<att[a].spec, att[a].spec>>
EffectHasWord ==
  \A a \in Attempts : att[a].effect = "consumed" => watch[a].used.effect = <<att[a].spec, att[a].spec>>

OneStart == \A a \in Attempts : host[a].begun <= 1
OneEffect == \A a \in Attempts : host[a].effects <= 1
NoEffectWithoutUse == \A a \in Attempts : host[a].effects > 0 => att[a].effect = "consumed"
StartOnlyAfterLaunch == \A a \in Attempts : host[a].sent => att[a].token > 0

\* One charge for a run that began, none for one that is known never to have begun.
OneCharge ==
  \A a \in Attempts :
    /\ att[a].charges <= 1
    /\ (att[a].state = "ended" /\ host[a].begun > 0) => att[a].charges = 1
    /\ att[a].outcome \in {"never-started", "denied"} => att[a].charges = 0 /\ host[a].begun = 0

\* What is charged ran, or nobody knows yet that it did not.
ChargedMayHaveRun ==
  \A a \in Attempts :
    att[a].charges > 0 => host[a].begun > 0 \/ (att[a].outcome = "unknown" /\ ~att[a].sealed)

\* A later attempt of an item exists only after ends that need no person, or with a person's word. An
\* attempt that never started needs none, unless it was cancelled.
NoRetryWithoutAPerson ==
  \A a, b \in Attempts :
    (a < b /\ att[b].state # "none" /\ att[a].item = att[b].item) =>
      \/ att[a].outcome = "accepted" \/ att[a].answer = "approve"
      \/ att[a].outcome \in {"never-started", "denied"} /\ ~att[a].cancel

\* No fifth attempt after four in a row that never started, but with a person's word. Needs 5 attempts.
FourthUnstartedAsks ==
  \A a, b \in Attempts :
    LET row == {c \in a..(b - 1) : att[c].item = att[b].item} IN
    (att[b].state # "none" /\ Cardinality(row) = 4) =>
      \E c \in row : att[c].outcome \notin {"never-started", "denied"} \/ att[c].answer = "approve"

\* After a person refused the start, the item is not tried again, but with a later word of a person.
RejectedStays ==
  \A a, b \in Attempts :
    (a < b /\ att[b].state # "none" /\ att[a].item = att[b].item) =>
      att[a].start # "rejected" \/ att[a].answer = "approve"

\* What is reviewed, waits at its gate or is done was delivered: work on it was accepted, and it has an artifact.
ReviewedIsDelivered ==
  \A i \in Items : item[i].stage # "work" =>
    /\ item[i].subject > 0
    /\ \E a \in Attempts :
         att[a].item = i /\ att[a].role = "worker" /\ att[a].outcome = "accepted"

AcknowledgedIsCommitted == \A a \in Attempts : host[a].acked => att[a].receipt

\* Accepted is only what completed, with a known end of its effect; a review also is about the text and the
\* artifact that the item has at that moment.
CleanSuccess ==
  [][\A a \in Attempts : (att[a].outcome # "accepted" /\ att'[a].outcome = "accepted") =>
       /\ host[a].receipt.end = "completed"
       /\ att[a].effect = "consumed" => host[a].receipt.known
       /\ att[a].role = "reviewer" =>
            /\ att[a].spec = item[att[a].item].spec
            /\ att[a].subject = item[att[a].item].subject]_vars

NoUseAfterCancel ==
  [][\A a \in Attempts : (att[a].effect # "consumed" /\ att'[a].effect = "consumed") => ~att[a].cancel]_vars

\* An effect is asked for only while the item has the text that was sent out.
AsksOnItsText ==
  [][\A a \in Attempts : (att[a].effect # "requested" /\ att'[a].effect = "requested") =>
       item[att[a].item].spec = att[a].spec]_vars

\* An attempt that has ended never gets another end.
EndIsFinal ==
  [][\A a \in Attempts : att[a].state = "ended" =>
       att'[a].state = "ended" /\ att'[a].outcome = att[a].outcome]_vars

----------------------------------------------------------------------------
(* Liveness, for Ends.cfg: a run that was launched does not stay open.     *)
(* Assumed: the host starts and ends what it was sent, and there is always *)
(* a runner that goes on with what is lost. Nothing is assumed of a person.*)

RunnerGoesOn(a) ==
  \/ Lost(a) /\ \E r \in Runners : TakeOver(r, a)
  \/ host[a].run = "lost" /\ \E r \in Runners : EndUnknown(r, a)
  \/ \E r \in Runners : Seal(r, a) \/ EndUnstarted(r, a) \/ Commit(r, a)

FairSpec ==
  Spec /\ \A a \in Attempts : WF_vars(HostStart(a)) /\ WF_vars(HostEnd(a)) /\ WF_vars(RunnerGoesOn(a))

EveryRunEnds == \A a \in Attempts : (att[a].state = "running") ~> (att[a].state = "ended")

\* Bounds of single configurations; what lies behind them is not looked at.
NoEffects == \A a \in Attempts : att[a].effect = "none"
EffectsInTheLast == \A a \in Attempts : a # MaxAttempts => att[a].effect = "none"
OnlyUnstarted ==
  \A a \in Attempts : host[a].begun = 0 /\ att[a].outcome \in {"none", "never-started", "denied"}

Symmetry == {[x \in Items \cup Runners \cup Actors |->
                IF x \in Items THEN f[x] ELSE IF x \in Runners THEN g[x] ELSE h[x]] :
              f \in {p \in [Items -> Items] : {p[x] : x \in Items} = Items},
              g \in {p \in [Runners -> Runners] : {p[x] : x \in Runners} = Runners},
              h \in {p \in [Actors -> Actors] : {p[x] : x \in Actors} = Actors}}
=============================================================================
