------------------------------- MODULE Broken -------------------------------
(* For the broken models of broken.mjs: Lifecycle, with one rule left out  *)
(* by `Off`, and what leads TLC to the counterexample that is worth a test. *)
EXTENDS Lifecycle

\* It does not read the note `bad`: a revoked grant is seen to be used.
RevokedStaysRevoked ==
  [][\A a \in Attempts, grant \in {"start", "effect"} :
       att[a][grant] = "revoked" => att'[a][grant] = "revoked"]_vars

\* These two leave steps out and add none: what is found with them, Lifecycle has too.
\* The text stays, and another commit comes only when the item waits at its gate.
NewCommitAtTheGate ==
  \A i \in Items :
    /\ item'[i].spec = item[i].spec
    /\ item'[i].subject # item[i].subject => item[i].stage # "review"

\* What waits at its gate is not changed any more, so evidence is old before it is given.
ChangesInReview ==
  \A i \in Items :
    item[i].stage = "gate" => item'[i].spec = item[i].spec /\ item'[i].subject = item[i].subject
=============================================================================
