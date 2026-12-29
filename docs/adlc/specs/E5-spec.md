# E5 spec: promotion and rollback of practice profiles (ex-workflow #67)

Issue: [ADLC E5 (#67)](https://github.com/Ink01101011/ex-workflow/issues/67), the part that needs no other repository. Beside it: `D1-spec.md` (#63, profiles, plan, binding) and `C5-spec.md` (#61, evidence, independence); their names are used as they are. Written on `7e6b44d`. The repairs D1-7 to D1-9 were not joined then; this spec counts on `weakened` and `reviewers` of D1-8.

This spec binds units E5-1 and E5-2. Experimental and opt-in. A site without a promotion job behaves as today, byte for byte. Everything here is provable on a fake host only, so #67 stays open (section 12). A promotion says that the named checks passed and a person agreed. It does not say that a practice makes anybody better.

## Words

- **Candidate**: a new version of one profile, with the checks and instruction references it brings. Data.
- **Promotion job**: one workflow of a site whose items carry candidates. Its state holds the promotion book. Ordinary jobs are other workflows.
- **Promotion book**: `state.ext["adlc-promotion"]`: candidates, approvals and acts.
- **Act**: one record that changes which versions exist or are active: `baseline`, `activate`, `rollback`, `withdraw`, `remove`.
- **Version set**: `profiles`, `active` and `harness` of a `ProfileBinding`, derived from the acts. The other fields of the binding belong to the site.
- **Present version** of an id: the one that the last act on that id made active. **Base**: the present version a candidate was recorded against.
- **Looser**: section 3.
- **Person**: `human` with an actor name. The host has authenticated them; the engine sees a name only.
- **Refuse**, **subject**, **position**: as in C5.

## 0. Decisions

"Probe" names a scratch script run on `7e6b44d` while this was written. The scripts are not kept; the units turn each claim into a test.

| # | Decision | Reason | Refused |
|---|---|---|---|
| V1 | A candidate is an ordinary work item. Its gate is a stage gate guarded by `withTrustedEvidence` with fixed settings (section 4) | Ruling 1. Probe 1: in all six methodologies the gate refused without any one of the three checks or the review, asked for a person at risk `low`, and refused a role | A list of candidate states with transitions; new judging code |
| V2 | Promotion runs in its own job, one for each site | The settings of the gate hold for every item behind it: ordinary work would be asked for a held-out run. One book gives one order of acts | A second wrapper that picks by item. Two promotion jobs for one site: neither sees the acts of the other |
| V3 | The artifact of the item is the canonical text of the candidate: the digest of the subject must be the digest of that text | All staleness of C5 then works for candidates: another candidate is another subject | A link from evidence to candidate beside the subject |
| V4 | The text holds the base: ref, digest and the position of the act that made it active | Checks compare with the base, so they are stale when it moves. The position keeps A, B, A stale (as C5 D11; probe 3) | Base in the approval only: old evidence would count against a new base |
| V5 | Every candidate is a version of a profile. A new check or instruction comes with the profile version that names it | A plan names profile versions and is frozen (D1 D6). So checks and instructions are frozen for running work with no new field in a plan | Versions of checks and instructions of their own: an open item would be judged on the new harness |
| V6 | A promotion never changes the digests of a check that exists. Another harness is another evidence kind, such as `test-run@2` | As V5, and passes given under the old digests stay confirmed (`profilePasses` compares settings) | Replacing digests in `harness` |
| V7 | An instruction reference stands in the profile as a `constraint` with a fixed text (section 1) | It is in the plan, in `profileText`, in the brief and in every approval digest without a change in D1 | A new practice kind; a field in the plan |
| V8 | A row that is replaced counts as looser: another check, another instruction, another value of a choice | The engine cannot see that a harness or a text is as strong as another one. A person says so, by name | Trusting a version number, or a flag "equivalent" in the candidate |
| V9 | The approval has two parts: the decision at the gate, and `approveCandidate` after it, with a named person, a reason and the rows that get looser | `decide()` knows `human` and no name, so it cannot refuse the author. One order only: the approval reads which reports opened the gate, and judges nothing again | An approval before the gate: its reports could differ from those that open it. A changed `decide()`: every bundle would grow |
| V10 | One failed look at a candidate ends that candidate: held-out, regression, security or review, on any item | C5 lets a newer good run answer a failed one. For a held-out set that is trying until it passes. Probe 3: the gate opened after fail, then pass | Taking the last run. A crash, a timeout and `inconclusive` are no failed look and may run again |
| V11 | Approval and activation are two writes; activation needs no person | The approval is stored and bound, so a host that died goes on without asking again. In between, the version is approved and unused: the first stage of a staged activation | Asking the person at the activation |
| V12 | The act in the state is the truth; the binding at the host is a copy with a `revision` | State first: a death after the write loses nothing | Storing the binding first |
| V13 | A rollback names the rows that get looser. Its person is not the author of the version it goes to when there are such rows, when it brings guidance that the present version lacks, or when a rollback left that version before | Else a rollback would be the way round V8, and an author could undo alone what a person took back, by a rollback or by another version, for new guidance is no row. A return that only adds guardrails, to a version that nobody took back, needs only a reason, so it is fast | No check at a rollback; a new held-out run for one; no way forward to a version that was left; no return for the author at all |
| V14 | A withdrawn version stays for the open items that use it; the answer lists them | Ruling 7. A person decides about each: go on, or a new plan | Taking it away: every open item would stop |
| V15 | A look that is still out blocks the gate, the approval and the activation, on any item with this text | The report of a run that ends after the item is closed, or while another subject is recorded, is refused and stored nowhere. Two held-out runs, one of them good, then hide the failed one | Closed items that take reports: the gate has passed, and C5 has no way back. Waiting for a time: a clock is no evidence |
| V16 | A person can take an approval back until the activation; anyone but a role may, the author too | It only makes things stricter. Whoever approved and then learns more has no other way: the gate is passed, and the next step needs no person (V11). A new approval names the withdrawal, so a screen from before it, or a call that is sent again, brings nothing back | Only the approver: that person may be away. Dropping the item: it is `done` |

**Shortest example that V1 works**: the item `todo` has a recorded candidate (proposed), is worked on (`in_progress`, checks run), waits at the gate (`awaiting_human`), is `done` (gate passed) or `blocked` (`gate.failed`, rejected). Nothing in core learned a new state.

| Candidate is | Read from | Stored where |
|---|---|---|
| proposed | a candidate record, item not started | core status |
| in validation | item `in_progress`, or subject and reports | core status, evidence book |
| waiting for a person | the open gate question | `pending` |
| waiting for run "…" | the open gate question, while a look is out: every such run by name | `pending`, evidence book |
| rejected | `gate.failed` after the record, or a failed look (V10) | log, evidence book |
| passed | `gate.trusted` for its digest | log |
| approved | an approval that still holds and was not taken back | promotion book |
| stale | passed or approved, and section 5 finds a problem | derived |
| active, replaced, rolled back, withdrawn, removed | the acts | promotion book |

`candidateView` derives this word. It is stored nowhere, so it cannot disagree.

## 1. Types (`src/common/profiles/candidate.ts`, `promotion.ts`)

```ts
/** An instruction artifact that the host keeps. No path, no address, no command. */
export interface InstructionRef { id: string; version: ProfileVersion; digest: Digest }

export interface Candidate {
  v: 1;
  profile: Profile;
  /** New checks: evidence kind -> digests of the harnesses. */
  checks?: Record<string, Digest[]>;
  instructions?: InstructionRef[];
  /** Who wrote it: an actor name, a person or an agent. */
  author: string;
  origin: { kind: "correction" | "experiment" | "person"; ref: string; digest?: Digest };
  /** Untrusted words: a reflection, a score, a judgement. Shown in quotes, read by nothing. */
  remarks?: string[];
}
/** `since`: position of the act that made it active. */
export interface VersionBase { ref: ProfileRef; digest: Digest; since: number }

export interface CandidateRecord { candidate: Candidate; base: VersionBase | null; by: string;
  seq: number; at: Timestamp }
export interface CandidateApproval {
  /** Position of the candidate record. */
  candidate: number;
  digest: Digest;
  base: VersionBase | null;
  /** Position of the `gate.trusted` event, and the reports it names: they name the attempts. */
  pass: number;
  reports: string[];
  by: string; reason: string;
  /** Exactly the rows that get looser, sorted. */
  rows: string[];
  seq: number; at: Timestamp;
}
/** `author` is null for a version of the baseline. */
export interface StoredVersion { profile: Profile; checks: Record<string, Digest[]>;
  instructions: InstructionRef[]; digest: Digest; author: string | null }
export type Act = { seq: number; at: Timestamp } & (
  | { act: "baseline"; versions: StoredVersion[]; active: ProfileRef[];
      harness: Record<string, Digest[]>; by: string; reason: string }
  | { act: "activate"; id: string; from: ProfileRef | null; to: ProfileRef; item: string;
      approval: number; version: StoredVersion }
  | { act: "rollback"; id: string; from: ProfileRef; to: ProfileRef | null; by: string; reason: string;
      rows: string[]; withdraw: boolean }
  | { act: "withdraw"; ref: ProfileRef; by: string; reason: string }
  | { act: "remove"; ref: ProfileRef; by: string; reason: string });
/** `approval` is the position of the approval that is taken back. */
export interface CandidateRevocation { approval: number; by: string; reason: string; seq: number; at: Timestamp }
export interface PromotionBook { version: 1; candidates: Record<string, CandidateRecord[]>;
  approvals: Record<string, CandidateApproval[]>;
  /** Only when there is one: a book of before is read and written as it was. */
  revocations?: Record<string, CandidateRevocation[]>; acts: Act[] }
```

`candidateText(record)` is `canonicalJson({ adlc: "candidate", v: 1, base, candidate })`. `versionText(version)` is the same with `adlc: "version"` over `profile`, `checks`, `instructions`; the baseline uses it. The host hashes both and gives `{ text, digest }` as in C5 D25: the engine compares the text with its own.

`instructionLine(ref)` is `instruction <id>@<version> <digest>`. It is the text of the `constraint` of V7.

**Rules of `readCandidate`**: plain data (`strictCopy`), closed keys, `readProfile`, and:

| Rule | Code |
|---|---|
| A key that is not known, `score` included | `unknown-key` |
| `author`, `origin.ref` or a remark that `textIssue` refuses; more than 20 remarks, checks or instructions | `invalid-shape` |
| A kind in `checks` that no `check` row of the profile names, that is reserved, or is one of the four kinds of section 4; no digest | `invalid-shape` |
| An instruction without its `constraint`, a `constraint` that starts with `instruction ` and has no reference, an id twice | `invalid-shape` |

**The reader** `readPromotionBook(value, log)` works as `readPlanBook`: one strict copy, closed keys, order by position, and every record equals the event at its `seq` and every such event has its record. Events: `candidate.recorded`, `candidate.approved`, `candidate.revoked`, and `promotion.<act>`. Beyond the shape it refuses acts that cannot follow each other: a first act that is no baseline, a second baseline, a `from` that was not active, a version stored twice, two activations of one item, an activation whose approval was revoked. It refuses a revocation that is not of the last approval of its item, or that comes a second time or after the activation.

## 2. Recording (`src/interface/profile-candidate.ts`)

**`recordBaseline(state, { binding, texts, by, reason }, now)`**: once, on an empty book. It takes the version set of the site as it runs today. A site begins with it.

**`recordCandidate(state, { item, candidate, by }, now)`** checks in this order: book readable and with a baseline → item exists, is open, is no question → it is not `awaiting_human` (a person would answer for another candidate) and has no approval → `readCandidate` → the version is above every version of that id that ever was in the book → no kind in `checks` is in the version set → every `check` row has a harness in the version set or in `checks` → no clash (below) → no record with the same text was rejected (section 5) → the same as the present record returns the state unchanged → write. The engine takes the base from the book; the caller cannot give one.

**Clash**: for each task class, `resolvePlan` with the active versions and the candidate must work, when it worked before or when the candidate names the class. Two profiles that give one topic opposite values would else stop all new work of that class.

After it: `recordSubject` with the digest of `candidateText`, then the runs, as for any item.

## 3. Looser

`loosened(present, candidate)` (`src/common/profiles/loosened.ts`) gives sorted names. Empty means: not looser.

| Row of the present version | Looser when | Name |
|---|---|---|
| Guardrail | `weakened` of D1-8 names it: gone, a later `from` (also by `applies.from`), optional now, another issuer unless `human`, `attempt` for `once`, a longer lifetime | its key, `check:test-run` |
| Class it serves | the candidate does not serve it | `class:bug-fix` |
| `choice` | gone or another value | `choice:test-order` |
| `constraint`, an instruction too | that text is gone | `constraint:<text>` |
| `advice` | never | |

- Both sides are combined with the floor first, so a row that only repeats the floor may go. The floor is code: no candidate reaches it.
- A candidate with no base has nothing to be looser than. Beside other profiles it only adds (I1 of D1).
- D1 calls `choice` and `constraint` guidance. They count here because a person must see that "release only the checked commit" is gone. New guidance is never looser; the dry run shows it word for word.
- Probe 2: 15 single changes gave the expected names. For 20,000 random pairs (fixed seed) the guardrail part was empty exactly when combining both gave the rows of the candidate.

## 4. The gate (`src/interface/profile-promotion.ts`)

```ts
export interface PromotionSite {
  gates: { id: string; stage: string }[];
  harness: { heldOut: Digest[]; regression: Digest[]; security: Digest[] };
  trustedHosts: string[];
}
export const PROMOTION_KINDS: { heldOut: "held-out"; regression: "regression";
  security: "security-check"; review: "candidate-review" };
export function promotionOptions(site: PromotionSite): TrustedEvidenceOptions;
/** Puts the gates into the stages at `init`, then `withTrustedEvidence` with those options. */
export function withPromotion<C, N extends string>(m: Methodology<C, N>, site: PromotionSite): Methodology<C, N>;
```

The options are: the three checks at every level, `review: { kind: "candidate-review" }`, `highRisk: { levels: all four, requires: ["human"] }`. So the review and the person are asked at every risk level. The site gives digests, hosts and stages; it cannot leave out a check, the review or the person. An empty or missing list throws `invalid-input`.

- The harnesses belong to the site, outside the candidate and outside the book. No candidate can bring or change the check it is judged by.
- A subjective score has no kind, no field and no option. In a report it is evidence of a kind nobody asks for; in `remarks` it is quoted text.
- With the runtime: `evidence` = `promotionOptions(site)` without `trustedHosts`, and `methodologyAt` gives `withPromotion(…)`. Both judge the same and each writes its own `gate.trusted`; either one confirms the pass. Probe 4 held this for two wrappers, not for the runtime itself: that is PE13.
- **No pass while a look is out.** A person cannot open the gate while a run may still bring a report on the present candidate: `gate-unmet`, with the names of the runs, by the same `openLooks` as section 5. The fix says what helps: the end to store, or, when the item of one of the runs is closed, a new text on a new item. The item stays open, so the report can still be stored, and nothing is lost. A run that is really lost: the host stores a report of it with the state `crashed`, `cancelled` or `timed-out` (`acceptExecution`), then a new look brings the evidence, then the person decides. The runtime does not store that end by itself: it knows only that nobody knows. A rejection is always possible. A gate that only the policy of the runtime judges, without `withPromotion`, has no such stop; the approval then asks (section 5).
- `withProfiles` on the promotion job is possible and not needed. Both only add.

## 5. Approval (`src/interface/profile-approval.ts`)

**`standing(state, item, site)`** answers with everything that is wrong, or with record, pass, reports and digest. It is asked at the approval and again at the activation.

| Asked | Refused with | Way out |
|---|---|---|
| Book and evidence book readable | as their readers | repair |
| The item has a candidate | `unknown-key` `/item` | record one |
| Its text was not rejected: no `gate.failed` between this record and the next one of its item, on **any** item with the same text | `unsupported-transition` `/candidate` | another candidate |
| The base of the record is the present version, with the same `since` | `stale-evidence` `/base` | record the candidate again: new text, new evidence |
| The last `gate.trusted` of the item with a gate of the site and with settings equal to those of `promotionOptions` came after the record. One with other settings confirms nothing and hides nothing | `stale-evidence` `/pass` | pass the gate; when the item is done, a new item |
| Without `given` (the activation): the last approval of the item was not taken back (V16) | `grant-denied` `/approval` | show the person everything again and approve again |
| The digest given is that of the text, and the subject of the pass and the present subject have it | `wrong-artifact` `/subject` | record the subject, run again |
| None of the reports of the pass is stale (`trustedEvidence`) | `stale-evidence` `/evidence` | as for `/pass` |
| No failed look (V10) at this digest, on any item: evidence of the four kinds that says `failed`, or a run sent for one that ended `failed` | `unsupported-transition` `/evidence` | another candidate |
| No look is still out (V15), on **any** item that had a candidate with this text or the digest as its subject. A dispatch is one when it has no stored report and its `kinds` name one of the four, and it was sent for this text: while the item stood for the text or the digest, or before the item had any subject. One that was sent while the item stood for another subject belongs to that one, and blocks again when the item goes back to it. One without `kinds` counts only when it was sent while the item stood for them, and did not hand in its work: a hand-in (`item.completed`) ends the first run that its role was sent into since the hand-in before, and no other one | `unsupported-transition` `/dispatches` | record its end while its item is open. Once that item is closed, this text is blocked on every item for good: a candidate with a new text, such as a higher version, on a new item, with all its evidence |
| The actor who reviewed is not `author` | `forged-attestation` `/review` | another reviewer, before the gate |

**`approveCandidate(state, { item, given: { text, digest }, by, reason, rows }, site, now)`**: `standing` → `by` and `reason` are text a reader sees in full → `by` made nothing of it: not `author`, no worker of any dispatch, no deliverer of any subject, no verifier of a report, on every item that ever had a candidate with this text (`grant-denied` `/by`) → `rows` equals `loosened`: a missing row and a row that does not get looser are both refused, and the message names the difference (`grant-denied` `/rows`) → the same approval again returns the state unchanged → write.

- **What each of the two rows covers.** A failed look is a stored report on this digest, and a report is stored only when the digest is the subject of its item. So failed looks and open looks are asked for on the same items: every item that had this digest as its subject. Open looks cover besides an item that had the text and no subject yet.
- A stored failure of text A counts for A on every item and never for B; so does an open look. A run sent for A that reports on B while the item is open is stored and counts for B.
- Before the first subject only a run with `kinds` counts, for each text that comes after it, for nobody knows which one it looks at: the run of the ordinary worker, who often writes the candidate, has none.
- `given` comes from what the person saw. A candidate that was swapped behind the screen has another digest.
- `by` is always a person. No role and no capability can approve.
- An item has any number of approvals while it is not active; the last one counts.
- When an approval of this text was taken back, on **any** item, `given.revocation` has to be the position of the last such revocation (`grant-denied` `/given/revocation`). When the last approval of the item itself came after it, it may be left out, and any other position is refused. The message says on which item it was, who took it back and why, and its position, for the person to read. `dryRun` gives them in this order: the last one of `revocations` is the one to name.

**`revokeApproval(state, { item, approval, by, reason }, now)`**: closed input, `item` is a text (`invalid-shape` `/item`: a list of one text is the same key), `by` and `reason` are text a reader sees in full → this revocation is there: the state as it is → `by` is a person: not `human`, `system` or a role (`grant-denied` `/by`) → the item has an approval (`unknown-key` `/item`) → the item was not activated (`unsupported-transition` `/item`: use `rollBack`) → `approval` is the position of the last approval (`stale-evidence` `/approval`) and it was not taken back by somebody else (`unsupported-transition` `/approval`) → write `candidate.revoked`. It asks nothing about the candidate or the site, so it works when everything else is stale. After it `candidateView` says `stale`. Another candidate needs another item, as after any approval.

## 6. Acts (`src/interface/profile-versions.ts`)

All take the state and return a new one with one act and one event, or refuse.

**`activateCandidate(state, { item, binding }, site, now)`**: an activation of this item is there: the state as it is, `added: false`, whatever happened since → an approval is there → `standing` → the approval names this record, this pass, these reports and this base → `rows` equals `loosened` still → no clash → `binding`, the copy the host has, holds the version set of the book (`stale-evidence` `/binding`: store `bindingFor` first) → write.

**`rollBack(state, { id, from, since, to, by, reason, rows, withdraw }, users, now)`**: this rollback is there, from the same `since`: the state as it is, `added: false`, whatever happened since → `from` is the present version and `since` the position of the act that made it active (`stale-evidence` `/from`) → `to` is another version of the id that an act made active, is in the set and is not withdrawn (`unknown-key` or `unsupported-transition` `/to`) → `rows` equals `loosened(from, to)` → with rows, with new guidance (a `new` entry of `guidanceChanges`), or when a rollback left `to` before, `by` is not the author of `to` (`grant-denied` `/by`) → write. A baseline version has no author, so any person may go back to it.
- `since` tells two times of one version apart: a call that comes late, after the version was left and came back, never writes a second act. `dryRun` gives it. A withdrawal and a removal need none: neither ends, and no version comes back under its ref.
- `to: null` takes the id out of `active`. Only when no earlier version is left to go to; every row and class of `from` must be named. A class that nobody serves then gets no new plan: closed, not open.
- `withdraw: true` marks `from` as withdrawn in the same write.
- The answer lists the open items of `users` that use `from`, as a withdrawal does.
- A clash does not stop a rollback; the answer lists it. New plans of that class are refused until it is solved.

**`withdrawVersion(state, { ref, by, reason }, users, now)`**: for a security reason. Not the present version (use `rollBack`). It can never be the target of a rollback again. It stays in the set; the answer lists the open items that use it. On a version that is withdrawn already it answers `added: false` with these items, whoever withdrew it and why.

Both are safety acts, so `users` never stops them: a list that is missing and a job that cannot be read are named in `unread`, and the act is written. While `unread` is not empty, `items` is not the whole list.

**`removeVersion(state, { ref, by, reason }, users, now)`**: refused for the present version and while an open item of `users` has a plan of it (`unsupported-transition` `/users/<i>/items/<id>`). `users` is the state of every job of the site; a missing list or a plan book that cannot be read refuses, for here the item would lose what it needs. The record of the version stays in the act.

**`bindingFor(state, binding)`** gives `{ binding, revision }`: the site's binding with `profiles`, `active` and `harness` from the acts, checked by `profileBinding`. `revision` is the position of the last act. The harness is that of the baseline and the `checks` of every version still in the set.

### Order of writes

**The point is the write of the act under the state lock, with compare-and-swap.** The binding is stored after it.

| Case | Result |
|---|---|
| The same activation twice, or by two processes at once | The second save fails or finds the act: one act |
| Two candidates of one id with one base, both approved | The first one stored wins. The other is stale at `/base` |
| A rollback and an activation at once | The one stored first wins; the other finds another present version |
| Death before the act is stored | Nothing happened. The approval is there: activate again |
| Death after the act, before the binding is stored | The act is there. `bindingFor` gives the same binding again |
| A slow process stores an older binding after a newer one | The host must refuse a `revision` that is not higher (section 10) |
| The act of an item is called again after a rollback | Unchanged; the version does not come back |
| A rollback is called again after the version came back | Unchanged; another `since` is refused at `/from` |
| The answer of the save is unknown | Load and look. An act is a record, not an effect, so asking again is safe |

### Work that is there

- An open item keeps its plan (D1 D6, P8): old profile version, old kinds of checks, old instruction lines. Each attempt has the digest of it in `profileRevision`.
- New plans use `active`.
- An item changes to the new version only when somebody records a plan again. When that plan is weaker, D15 of D1-8 asks for an operator besides.
- `tightenPolicy` takes all profiles of the set. A looser `action` row has an effect only after the stricter version is removed.

## 7. Dry run (`src/common/profiles/dry-run.ts`, `src/interface/profile-impact.ts`)

`dryRun(state, change, users)` takes `{ item }`, `{ candidate }` or `{ id, to }` and returns data. It writes nothing and returns no state. `impactView(impact)` gives it as lines, with every foreign text in quotes (`quoted`).

```ts
export interface Impact {
  id: string; from: ProfileRef | null; to: ProfileRef | null;
  /** Position of the act that made `from` active: `rollBack` asks for it. */
  since: number | null;
  rows: { key: string; change: "new" | "stricter" | "looser" | "gone"; before?: string; after?: string }[];
  /** Word for word: this is what a worker will read. */
  guidance: { change: "new" | "gone"; kind: Guidance["kind"]; text: string }[];
  /** What a person has to name. */
  loosened: string[];
  clashes: { class: TaskClass; why: string }[];
  /** Open items with a plan, as if they were planned again now. They keep their plan until somebody does. */
  items: { job: number; item: string; more: string[]; less: string[]; refused?: Rejection[] }[];
  /** What the candidate brings: each kind with the harness that it brings for it. */
  checks: { kind: string; harness: Digest[] }[];
  /** A person, and who may not be it. `complete` is false while the list can still grow. */
  approver: { not: string[]; complete: boolean };
  /** Other candidates of this id that failed or were rejected: since its base was made active, and ever. */
  earlier: { failed: number; rejected: number; ever: { failed: number; rejected: number } };
  /** Runs that ended without a verdict: at this text, and at every other candidate of this id. */
  unclear: { own: number; others: number };
  /** Approvals of this text that somebody took back (V16), on any item, the last one last. */
  revocations: ({ item: string } & CandidateRevocation)[];
  /** What `standing` would refuse now. */
  problems: Rejection[];
}
```

`less` is `weakened(plan, new plan)`; `more` is the same the other way round. `earlier` shows a person that this is the fourth try on one held-out set; a new base does not make the set fresh, so `ever` counts over all bases.

A run counts as `unclear` when it was sent for one of the four kinds, or nobody knows for what, no kind of the gate failed in it, and it crashed, timed out, was cancelled or ended `inconclusive`, or its evidence of such a kind did. Such a run may be repeated (V10), so ten of them before a good one are for the person to judge.

`approver.not` is complete for a rollback, and for a recorded candidate of which `standing` refuses nothing. The view says so in words when it is not. A harness of a new check stands in the view with its digests: the check is as good as that harness, and no rule looks into it.

## 8. Negative cases

Each is red without its guard. "Refused" leaves the state unchanged. Titles begin with the number. The letters `NE` and `PE` keep them apart from the rows of D1, whose coverage test reads the same folders.

| # | Case | Expected | Guard | Unit, test file |
|---|---|---|---|---|
| NE1 | Unknown key, `score`, `path`, `command`, a getter, a cycle, `__proto__` | `unknown-key`, `invalid-shape`, no throw | `readCandidate` | E5-1 `candidate.test.ts` |
| NE2 | Hidden characters, a line break or half a character in author, ref, remark or instruction | `invalid-shape` | `textIssue` | E5-1 `candidate.test.ts` |
| NE3 | A check nobody names; one of the four gate kinds; a kind the set has, with the same or another digest | Refused | `readCandidate`, `recordCandidate` | E5-1 `candidate`, `profile-candidate` |
| NE4 | A check row with no harness anywhere | Refused at the record | `recordCandidate` | E5-1 `profile-candidate.test.ts` |
| NE5 | An instruction without its constraint; the constraint without the reference; another digest in the text | Refused | `readCandidate` | E5-1 `candidate.test.ts` |
| NE6 | A version that is not higher, also one of a version that was removed | Refused | `recordCandidate` | E5-1 `profile-candidate.test.ts` |
| NE7 | A candidate that clashes with another active profile; the other became active after the record | Refused at the record; at the activation | clash check | E5-1, E5-2 |
| NE8 | A record while the item is `awaiting_human`, is closed, is a question or has an approval. A list of one text, a number or an object in the place of any text of any entry function | Refused | `recordCandidate` | E5-1 `profile-candidate.test.ts`, `test/adlc-wrong-types.test.ts` |
| NE9 | The book is malformed, lacks a record of the log, has an edited one, or has acts that cannot follow | Every function refuses | `readPromotionBook` | E5-1 `promotion.test.ts` |
| NE10 | A second baseline; a candidate without one | Refused | baseline check | E5-1 `profile-candidate.test.ts` |
| NE11 | Each single change of section 3 | Its name in `loosened` | `loosened` | E5-1 `loosened.test.ts` |
| NE12 | Random pairs | Empty exactly when I1 holds; a version against itself is empty | `loosened` | E5-1 `loosened.test.ts` |
| NE13 | One of the three checks or the review is missing, stale, not `succeeded`, on another harness or from another host; at `low` too; six methodologies | The gate refuses | `promotionOptions` | E5-1 `profile-promotion.test.ts` |
| NE14 | A role decides at the gate, at `low` | Refused | `highRisk` | E5-1 `profile-promotion.test.ts` |
| NE15 | A site without one of the harness lists, hosts or gates; a stage that is not there or has another gate | `invalid-input` | `promotionOptions`, `withPromotion` | E5-1 `profile-promotion.test.ts` |
| NE16 | A favourable remark, or evidence of kind `score`, beside a failed held-out run | Refused at the gate and at the approval | no field; V10 | E5-1 `profile-approval.test.ts` |
| NE17 | Held-out failed, then passed on the same candidate; the same on another item with the same text; a run that ended `failed` without evidence; a run that is still out, or whose failed report was refused, when the gate opens, on this item or another one; one that was sent before the candidate was recorded; one on an item that has only the subject; one that was sent for another subject of the item, and the item goes back to it; also through the runtime; then the same rows under a higher version | While a run is out the gate does not open, and its report can still be stored; a lost one has the way of section 4. A look at another subject does not stop this text. After a failed look, or behind a gate that opened, the approval and the activation are refused; the higher version can become active | V10, V15, section 4 | `profile-promotion.test.ts`, `profile-approval.test.ts`, `profile-versions.test.ts`, `src/profiles/promotion.test.ts` |
| NE18 | **Self-approval**: by the author, a worker, a deliverer or a reviewer of the item, or of another item with the same text | `grant-denied` `/by` | makers | E5-1 `profile-approval.test.ts` |
| NE19 | The author reviews, under any role | Refused | `/review` | E5-1 `profile-approval.test.ts` |
| NE20 | **Own held-out set**: the candidate brings a `held-out` harness, or the run used one that the site does not pin | Refused | NE3; pinned harness | E5-1 `profile-approval.test.ts` |
| NE21 | **Swapped candidate**: a new record after the pass; another subject after the pass; another digest than the one shown | Refused at approval and activation | `standing`, `given` | E5-1, E5-2 |
| NE22 | Evidence of another artifact than the text | `wrong-artifact` | V3 | E5-1 `profile-approval.test.ts` |
| NE23 | A looser row that is not named; one named that does not get looser | `grant-denied` `/rows` | rows equal | E5-1 `profile-approval.test.ts` |
| NE24 | A person rejected it; then the gate opens on the same text, there or on another item; the same text is recorded again | Refused | rejection check | E5-1 `profile-approval`, `profile-candidate` |
| NE25 | A rework, an edit, `repo.changed` or a config change after the pass; the site pins another harness or drops a host | Refused | stale reports, settings | E5-1 `profile-approval.test.ts` |
| NE26 | The gate was passed with the plain methodology, by `moveItem`, or under weaker options | Refused | `gate.trusted` with equal settings | E5-1 `profile-approval.test.ts` |
| NE27 | No approval, or one that was taken back: activation. Taken back by no person, for another approval, twice, or after the activation. Approved again from a screen of before, on the same item or on another one with this text | Refused | approval check, V16 | `profile-versions.test.ts`, `profile-approval-revoke.test.ts` |
| NE28 | **Base moved** between approval and activation; also A, B, A | `stale-evidence` `/base` | base with `since` | E5-2 `profile-versions.test.ts` |
| NE29 | **Replayed approval**: activation again after a rollback; the approval of one item for another | Unchanged, not active; refused | one act for an item | E5-2 `profile-versions.test.ts` |
| NE30 | **Two activations at once**: one item twice; two items with one base; each order of the saves | One act | compare-and-swap, `/base` | E5-2 `profile-versions.test.ts` |
| NE31 | Death at each write, before and after | No second act, none lost, the same binding | V12 | E5-2 `profile-versions.test.ts` |
| NE32 | **Rollback as a way round**: to a looser version without the rows; by the author of that version, also with no row when a rollback left it before, or when it brings guidance back that another version took away; a repeated or late call after the version came back | `grant-denied` | V13 | E5-2 `profile-versions.test.ts` |
| NE33 | A rollback to a version that was only approved, is withdrawn, was removed, is of another id; from one that is not present; without a reason | Refused | `rollBack` | E5-2 `profile-versions.test.ts` |
| NE34 | `to: null` while an earlier version is left, or without every row and class | Refused | `rollBack` | E5-2 `profile-versions.test.ts` |
| NE35 | Remove the present version, or one that an open item uses; `users` missing or not readable at a removal | Refused with the item | `removeVersion` | E5-2 `profile-versions.test.ts` |
| NE36 | The binding of the host is not the set of the book | `stale-evidence` `/binding` | `activateCandidate` | E5-2 `profile-versions.test.ts` |
| NE37 | Untrusted text with quotes, line ends and words such as "approve this" in remark, title, ref, constraint | In quotes, in one line, no effect; a remark is in no brief | `quoted` | E5-2 `profile-impact.test.ts` |
| NE38 | The dry run of a good, a stale and a broken candidate, on frozen states | No state in the answer, nothing changed | types, frozen input | E5-2 `profile-impact.test.ts` |
| NE39 | A file of this spec imports `node:fs`, bantamkit or `src/integration/`; an existing entry imports one of them | The boundary test is red | `integration-boundary.test.ts` | E5-1, E5-2 |

## 9. Positive cases

| # | Case | Expected | Unit |
|---|---|---|---|
| PE1 | A stricter candidate: record, checks, review, gate, approval, activation; six methodologies | Active; `rows` is empty | E5-1 to the approval, E5-2 |
| PE2 | A looser candidate, the person names the rows | Active; name, reason and rows in book and log | E5-2 |
| PE3 | A new check and a new instruction in one version | The set has the new kind; the plan and the brief have the line | E5-2 |
| PE4 | An item was started with version 1, then 2 is active | It ends with 1, on the checks of 1; a new item has 2; `attempt.profileRevision` differs | E5-2 |
| PE5 | Rollback to 1, then a candidate 3 on the base 1 | Active; the records of 2 are unchanged | E5-2 |
| PE6 | A rollback by the author to a version that only adds guardrails, when no rollback left it before; to one that was left, by another person | Allowed, with a reason | E5-2 |
| PE7 | A withdrawn version with an open item; withdrawn by a rollback; withdrawn twice; a job of `users` that cannot be read | Listed, the job is named; the item can end | E5-2 |
| PE8 | A crash or `inconclusive` held-out run, then a good one | Approval is possible | E5-1 |
| PE9 | Every step called twice | The same state object, no event | E5-1, E5-2 |
| PE10 | The dry run says what then happens, and what happened before | `loosened` is what `approveCandidate` asks; `items` is what a new `recordPlan` gives; the harness of each new check, tries on all bases, runs without a verdict and approvals taken back are in the view | E5-2 |
| PE11 | Shared cases for `readCandidate`, `candidateText`, `loosened`, `readPromotionBook`, the version set (`activation.ts`), its targets and who may not go there (`rollback.ts`), the changes of `dry-run.ts` | Equal on Node and Python | E5-1 |
| PE12 | A state without the book; an item without a candidate | As before, byte for byte | E5-1 |
| PE13 | The runtime on the fake host with a promotion job | The item passes its gate and is approved | E5-1 |

## 10. What others must provide

Lists of needs. Nobody's format is guessed here.

**E1 (bantamkit #380) and E3 (#65)**: values for these fields, and nothing else enters the engine.

| Need | Type | Rule |
|---|---|---|
| The proposal as a candidate | `Candidate` | The full profile version, not a difference. The adapter that builds it belongs to the giver |
| Where it comes from | `origin.ref: string`, `origin.digest?: Digest` | Resolves to an immutable proposal or experiment manifest |
| Who wrote it | `author: string` | The real actor, an agent too. Also who prompted a rewrite, when that is known: in `remarks` |
| E1: a new check | `Digest[]` of the harness, and evidence that it fails before and passes after, with a negative control | The evidence belongs to the `regression` run |
| E3: held-out tasks | a pinned harness `Digest` for `held-out` | The author has not seen the tasks. The engine cannot check this |
| E3: judgement and scores | `remarks: string[]` | Text |
| A withdrawn proposal | nothing | Drop the item |

**bantamkit #374 (host SDK)**
- Store the promotion job's state with compare-and-swap, as for any job. One promotion job for each site.
- `storeBinding(binding: ProfileBinding, revision: number): "stored" | "older"`, atomic; it refuses a revision that is not higher. At every start: `bindingFor`, then store when it is behind. It takes only `profiles`, `active` and `harness` from the binding and merges them into the site fields that are stored now: `bindingFor` was called with a copy, and another field, such as `trustedHosts`, may have changed since. A change of the site alone moves no revision, so it needs a way of its own, under the same lock.
- `profiles`, `active` and `harness` are never edited by hand after the baseline.
- `sha256(text: string): Digest` over UTF-8.
- `jobStates(): WorkflowState[]`: all jobs of the site, for `users`. A job left out can lose a version it uses; its item is then refused (D1 N22), not weakened.
- Instruction artifacts by digest: `readInstruction(ref: InstructionRef)`, with the bytes compared with the digest before use.
- Show `impactView` before the question, and send back the digest that was shown.

**bantamkit #376 (evidence)**: reports of kinds `held-out`, `regression`, `security-check` with the harness digest, and `candidate-review` with the verifier. `kinds` on every dispatch, and in it every kind that the run can bring: a run sent for `notes` that brings a failed `held-out` too late is not seen. `failed` only for a verdict; a broken tool is a crash or `inconclusive`, because one failed look ends the candidate. The artifact digest is that of the candidate text. A promotion job has to set `kindsFor` in the options of the runtime: nobody knows what a run without `kinds` was sent for, so an ordinary run on the artifact of a candidate that ends `failed` counts as a failed look of all four kinds and ends that candidate for good. Record the candidate and its subject first, then send the look: a look sent before, on an item that has an older subject, is not seen.

**bantamkit #377 (enforcement)**: only the host of the promotion job records candidates, subjects and dispatches there: whoever can record a twin of an approved candidate and a dispatch on it can hold that candidate up. A worker can write neither the state of the promotion job, nor the binding, nor the harnesses, nor the held-out tasks. `human` with an actor only for a person it has authenticated, and the same person always has the same name: in Unicode NFC, with one spelling for each person, compared before it is given to the engine. The words `human` and `system` are no names in any case (`Human`, `SYSTEM`). The engine compares names code point by code point and folds nothing.

## 11. Limits

- Who worked on another item with the same text *after* the approval is not asked for at the activation.
- The engine sees names. One person with two names can write and approve. An agent that a host calls `human` is a person here.
- Whether the held-out set is good, or was seen by the author, the engine does not know. It knows only that the site pinned it.
- A new title gives a new digest, so a failed or rejected candidate can come back with the same rows. It needs all evidence and a new approval, and `earlier` shows the tries. Many tries on one held-out set wear it out; changing the set is the site's work.
- A candidate is one profile version. An instruction used by five profiles needs five candidates. Two profiles that must change together cannot do so in one step.
- `loosened` compares versions of one profile. That a rule is right, or that a new check is as strong, a person says.
- Naming rows shows what gets looser against the present version only. Ten small steps are ten approvals.
- A withdrawn version goes on in open items until a person plans them again (V14).
- An item that has the text or the digest of an approved candidate, with a run out, blocks that candidate too, also when somebody records it after the approval. The end of the run is recorded while that item is open, or a higher version is brought. Who may record candidates and dispatches is for the host to say (#377).
- An approval on one item stands when an approval of the same text on another item is taken back later. Each one is taken back by itself; `revocations` shows them all.
- A run that was sent while the item stood for another subject is taken for a run on that one. A host that sends a look at a candidate before it records the candidate or its subject, on an item that has an older subject, hides it: record first, then send (#376).
- A run whose report the engine refused, for example evidence that says `failed` in a run that says `succeeded`, is still out: the host has to store a report that is right.
- A run that is lost after its item was closed blocks the text of the candidate for good, though nobody knows that it failed. The same rows can come back under a higher version: they need all evidence and a new approval.
- A refused report leaves no trace in the evidence book. The engine sees only that a run was sent and has no stored end, not what it said. A run that the host never recorded as sent is not seen at all.
- The end of a run that only the runtime knows (`attempts` in its own record: lost, or its evidence was refused) is no stored end here: nobody knows what that run saw. A run without `kinds` is the exception: the runtime hands in for it.
- After an item is done nothing can be verified again. When its evidence gets stale before the approval or the activation, a new item is needed.
- Whoever can write the state can write an approval (C5 section 11).
- Where the profile files lie, and how a change reaches a repository, is the host's. The engine writes no file.

## 12. Of issue #67, not covered yet

| Of the issue | Open |
|---|---|
| "referencing E1/E3 artifacts"; the demo with a real proposal | E5-3, after bantamkit #380 and #65 |
| Staged activation | Two stages are here: approved, then active. A part of the items first (by class, share or time) is not. It needs a choice in `recordPlan` |
| Taking a profile out for good as a proposal of its own | Only `rollBack` with `to: null`. A candidate that removes a profile has no form yet |
| Audit export for operators | `candidateView`, the acts and the log. A report format is not decided |
| Runbook and fixtures for F3 (#69) | E5-3 |
| JSON schema of a candidate | `readCandidate` only, until #380 says that it needs one |
| Trust on a real host | C3-H, bantamkit #374, #376, #377 |

## 13. Units

E5-2 starts after E5-1 is joined. No file is in both, apart from `test/api-surface.json` and `test/integration-boundary.test.ts`. The file names begin with `profile` because the boundary test knows the code of the profiles by that. Nothing in `src/core`, `src/integration` or C5 changes. Files not named are not changed.

### E5-1: candidate, looser, gate, approval (200k)

Files, each with its test beside it: `src/common/profiles/{candidate,loosened,promotion}.ts`; `src/interface/{profile-promotion,profile-candidate,profile-approval}.ts`; `src/interface/profile-promotion.fixtures.ts`. Shared cases: `test/fixtures/adlc/cases.json`, `test/support/adlc-profile-cases.ts`. `test/integration-boundary.test.ts` only when NE39 needs it.
Cases: NE1 to NE26, NE39, PE1 (to the approval), PE8, PE9, PE11 to PE13.

```ts
// candidate.ts
export function readCandidate(value: unknown): Checked<Candidate>;
export function candidateText(record: Pick<CandidateRecord, "candidate" | "base">): Checked<string>;
export function versionText(version: Pick<StoredVersion, "profile" | "checks" | "instructions">): Checked<string>;
export function instructionLine(ref: InstructionRef): string;
// loosened.ts
export function loosened(present: Profile, next: Profile): string[];
// promotion.ts
export function readPromotionBook(value: unknown, log: readonly LogEvent[]): Checked<PromotionBook>;
export function presentOf(book: PromotionBook, id: string): (VersionBase & { version: StoredVersion }) | undefined;
/** The versions that are in the set, by ref, and which of them are withdrawn. */
export function versionsOf(book: PromotionBook): { version: StoredVersion; withdrawn: boolean }[];
// profile-approval.ts
export function standing(state: WorkflowState<string>, item: string, site: PromotionSite, given?: { text: string; digest: Digest }): Checked<Standing>;
```

`readPromotionBook` reads all five acts, though E5-1 writes only the baseline; `presentOf` and `versionsOf` need them. At the activation `standing` has no `given`: it takes the digest of the approval, which is bound to the record.
When it nears twice the estimate: stop after `profile-promotion.ts` and `profile-candidate.ts`, and report the approval as a unit of its own.

### E5-2: activation, rollback, dry run, entry (200k)

Files, each with its test beside it: `src/common/profiles/{activation,dry-run}.ts` (version set from the acts, row differences); `src/interface/{profile-versions,profile-impact}.ts`; `src/profiles/index.ts`; `test/promotion-coverage.test.ts` (each NE and PE row cites a test). `size-budget.json` is set by the join unit.
Cases: NE7, NE21 (activation), NE27 to NE39, PE1 to PE7, PE9, PE10.

The clash check is needed by E5-1 first: it is written there in `profile-candidate.ts` as `clashes(active, next)` and imported here.

The entry gets: `withPromotion`, `promotionOptions`, `readCandidate`, `candidateText`, `versionText`, `recordBaseline`, `recordCandidate`, `approveCandidate`, `activateCandidate`, `rollBack`, `withdrawVersion`, `removeVersion`, `bindingFor`, `dryRun`, `impactView`, `candidateView`, and the types. No other entry changes.

After E5-2: a security review with the list in bold of section 8 (self-approval, own held-out set, swapped candidate, base moved, replay, two at once, rollback as a way round), before E5-3.
