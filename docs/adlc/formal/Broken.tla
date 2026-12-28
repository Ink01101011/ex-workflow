------------------------------- MODULE Broken -------------------------------
(* For the broken models of broken.mjs: Lifecycle, with one rule left out  *)
(* by `Off`, and what leads TLC to the counterexample that is worth a test. *)
EXTENDS Lifecycle

\* Each is about one reason why a grant that was given may not be used; Lifecycle has all three. Alone, one
\* leads TLC to the counterexample with that reason, for the shortest of StartHasWord has no answer at all.
Used(a, grant) == att[a][grant] # "consumed" /\ att'[a][grant] = "consumed"
RevokedIsNotUsed ==
  [][\A a \in Attempts, grant \in {"start", "effect"} : Used(a, grant) => att[a][grant] # "revoked"]_vars
OldTextIsNotUsed ==
  [][\A a \in Attempts, grant \in {"start", "effect"} :
       (Used(a, grant) /\ att[a][grant] = "issued") => item[att[a].item].spec = att[a].spec]_vars
CancelledIsNotUsed ==
  [][\A a \in Attempts, grant \in {"start", "effect"} :
       (Used(a, grant) /\ att[a][grant] = "issued") => ~att[a].cancel]_vars

\* These leave steps out and add none: what is found with them, Lifecycle has too.
\* Only a grant that was given is revoked, not a question that is open.
RevokesWhatWasGiven ==
  \A a \in Attempts, grant \in {"start", "effect"} :
    (att[a][grant] # "revoked" /\ att'[a][grant] = "revoked") => att[a][grant] = "issued"

\* A person says yes before a cancel, not after it: the code takes no yes then.
YesBeforeTheCancel ==
  \A a \in Attempts : (att[a].effect = "requested" /\ att'[a].effect = "issued") => ~att[a].cancel

\* The item changes only when it waits at its gate: the text, or the commit.
NewTextAtTheGate ==
  \A i \in Items :
    /\ item'[i].spec # item[i].spec => item[i].stage = "gate"
    /\ item'[i].subject # item[i].subject => item[i].stage = "work"
NewCommitAtTheGate ==
  \A i \in Items :
    /\ item'[i].spec = item[i].spec
    /\ item'[i].subject # item[i].subject => item[i].stage # "review"

\* About a worker that failed: only the check before the dispatch sees it, for it gave no evidence. One
\* that was sealed never began.
FailedIsNoReviewer ==
  [][\A a, b \in Attempts :
       /\ a < b /\ att[a].role = "worker" /\ att[a].outcome = "unknown" /\ ~att[a].sealed
       /\ att[b].role = None /\ att'[b].role = "reviewer" /\ att'[b].item = att[a].item
       => att'[b].actor # att[a].actor]_vars
OneFailsOneDelivers ==
  \A a \in Attempts :
    /\ att'[a].role = "worker" => (a > 1 => att'[a].actor # att'[1].actor)
    /\ (att[a].outcome = "none" /\ att'[a].outcome # "none") => host[a].begun = 1
=============================================================================
