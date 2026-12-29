[Guide](README.md)

# Promote a new version of a profile (experimental)

> **`@experimental`.** Part of `ex-workflow/profiles`, in no release yet. Its names and shapes may change at any time, and it has only run against a fake host. That shows that its decisions hold. It does not show that any host enforces them.

A [practice profile](profiles.md) says what work has to show. Somebody, often an agent, proposes a better version. This page is the way from that proposal to the active version, and back:

**record** the candidate → **prove** it at a gate → a person **approves** it → **activate** → **roll back** when it was wrong

Nothing here is automatic. A good score opens no gate, the author cannot approve, and work that is running keeps the version it was planned with.

## Set up once

Promotion runs in a workflow of its own, one for each site. Its items carry candidates.

```ts
import { kanban } from "ex-workflow/kanban";
import {
  activateCandidate,
  approveCandidate,
  bindingFor,
  candidateText,
  dryRun,
  impactView,
  recordBaseline,
  recordCandidate,
  revokeApproval,
  rollBack,
  versionText,
  withPromotion,
  type Checked,
  type PromotionBook,
  type PromotionSite,
} from "ex-workflow/profiles";

const site: PromotionSite = {
  gates: [{ id: "release", stage: "review" }],
  // the digests of your harnesses; no candidate can name them
  harness: { heldOut: [harness], regression: [harness], security: [harness] },
  trustedHosts: ["host-1"],
};
const methodology = withPromotion(kanban(), site); // give it to init(), next(), complete(), decide()

const must = <T>(read: Checked<T>): T => {
  if (!read.ok) throw new Error(JSON.stringify(read.rejections));
  return read.value;
};
```

Then record what is active today. `binding` is the one you give to `withProfiles`, and `sha256` is yours: the engine hashes nothing.

```ts
const texts = Object.fromEntries(
  binding.profiles.map((profile) => {
    const text = must(versionText({ profile, checks: {}, instructions: [] }));
    return [`${profile.id}@${profile.version}`, { text, digest: sha256(text) }];
  }),
);
state = must(recordBaseline(state, { binding, texts, by: "kk", reason: "as it runs today" }, now));
```

From now on nobody edits `profiles`, `active` and `harness` of the binding by hand.

## Record and prove

A candidate is the full next version of one profile, on an item of the promotion job.

```ts
const present = binding.profiles.find((p) => p.id === "bug-fix")!;
const candidate = {
  v: 1,
  profile: {
    ...present,
    version: present.version + 1,
    practices: [...present.practices, { kind: "constraint", text: "Say what broke." }],
  },
  author: "agent-7", // the real one, an agent too
  origin: { kind: "correction", ref: "incident 12" },
};
state = must(recordCandidate(state, { item: "T-1", candidate, by: "kk" }, now));
```

The item now goes through the job like any other. Its artifact is the text of the candidate: the digest of the subject is `sha256(candidateText(record))`. The gate asks for four things at every risk level, and then for a person:

| Evidence kind | From |
|---|---|
| `held-out` | your harness, on tasks that the author has not seen |
| `regression` | your harness |
| `security-check` | your harness |
| `candidate-review` | a reviewer who is not the author |

**One failed look ends a candidate.** Trying again until it passes would make the held-out set worthless. A crash or an `inconclusive` run is no verdict and may run again. So set `kindsFor` in the options of the runtime for a promotion job: a run that was sent without `kinds` and ends `failed` counts against all four.

**A run that is still out blocks too.** When a run was sent for one of the four kinds and its end is not stored, nobody can open the gate, and `candidateView` says `waiting for run "…"`: its report could be the failed one. Wait for it. A run belongs to the text that its item stood for when it was sent, so record the candidate and its subject first, and send the runs then. A run that is lost needs your word, because the runtime does not know what it saw: store a report with the state `crashed` with `acceptExecution`, then send a new run. A run that goes out later, or on another item with this text, stops the approval and the activation in the same way (`/dispatches`). A closed item takes no report any more, and then this text is blocked on every item. The way on is a new text: record the same rows under a higher version, on a new item, and prove that one.

## Look, then approve

`users` are the states of all ordinary jobs of the site. The dry run writes nothing.

```ts
const book = state.ext!["adlc-promotion"] as PromotionBook;
const record = book.candidates["T-1"]!.at(-1)!;
const text = must(candidateText(record));
const shown = { text, digest: sha256(text) };
const impact = must(dryRun(state, { item: "T-1", digest: shown.digest }, users, site));
impactView(impact).join("\n"); // show this to the person who decides
```

It lists the rows that change, what gets looser, the harness of each new check, which open items would get another plan, who may not approve, and approvals that were taken back. It also counts the candidates that failed before this one, on this base and ever, and the runs that ended without a verdict: ten of those before a good one are a question to ask.

```ts
state = must(
  approveCandidate(
    state,
    {
      item: "T-1",
      given: shown, // what the person saw
      by: "kk", // authenticated by you; not the author, a worker or a reviewer
      reason: "two bugs came back without it",
      rows: impact.loosened, // each row that gets looser, named by the person
    },
    site,
    now,
  ),
);
```

Take `rows` from the person and not from the dry run when there are any: they are the question.

**An approval can be taken back until the activation.** Any person may do it, the author too:

```ts
const { approvals } = state.ext!["adlc-promotion"] as PromotionBook;
const approval = approvals["T-1"]!.at(-1)!.seq;
const word = { item: "T-1", approval, by: "kk", reason: "one case was missed" };
const revoked = must(revokeApproval(state, word, now)); // save it in place of `state`
```

To approve this text again, on this item or another one, show everything again, the withdrawal with it, and add its position as `given.revocation`: that is `impact.revocations.at(-1)!.seq`. After the activation the way back is `rollBack`.

## Activate

```ts
const done = must(activateCandidate(state, { item: "T-1", binding }, site, now));
state = done.state; // 1. save the state, with compare-and-swap
const next = must(bindingFor(state, binding)); // 2. then store the binding
binding = next.binding;
```

Keep this order. The act in the state is the truth and the binding is a copy, so a crash in between loses nothing: call `bindingFor` at every start. Store a binding only when `next.revision` is higher than that of the one you have.

- New plans use the new version. An open item keeps its plan, its old checks included, until somebody records a plan again.
- Called twice, or by two processes at once, it gives one act. After a rollback the same call does not bring the version back.
- When another version became active since the candidate was recorded, it is refused at `/base`. Record the candidate again on a new item.

## Go back

A rollback needs no gate, so it is fast. It needs a person, a reason and the rows that get looser. The author of the version you go to does not decide when there are such rows, when it brings back guidance that the present one lacks, or when it was rolled back before: then another person has to. The dry run says who may not, in `approver.not`.

```ts
const plan = must(dryRun(state, { id: "bug-fix", to: "bug-fix@1" }, users, site));
const back = must(
  rollBack(
    state,
    {
      id: "bug-fix",
      from: "bug-fix@2",
      since: plan.since!, // when it became active, as the person saw it
      to: "bug-fix@1",
      by: "kk",
      reason: "it stops good fixes",
      rows: ["constraint:Say what broke."],
      withdraw: false, // true: nobody goes back to version 2 later
    },
    users,
    now,
  ),
);
state = back.state; // back.items: open items that still use version 2; a person decides about each
binding = must(bindingFor(state, binding)).binding;
```

| To | Call |
|---|---|
| Take a profile out of use when no earlier version is left | `rollBack` with `to: null` |
| Mark an old version as unsafe; the answer lists the open items that use it | `withdrawVersion` |
| Take a version out of the set when nothing uses it | `removeVersion` |
| See where a candidate is, from `proposed` to `removed` | `candidateView` |

A rollback and `withdrawVersion` are written even when a job of `users` cannot be read; `unread` names it, and `items` lacks its items. The dry run wants to read all of them: give it the jobs that can be read. `removeVersion` refuses then.

At least one profile of the site stays active: a binding without one is not valid.

The whole design is in [E5-spec](../adlc/specs/E5-spec.md), and what a host has to provide is in its section 10.
