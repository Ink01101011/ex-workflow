[Guide](README.md)

# Practice profiles (experimental)

> **`@experimental`.** `ex-workflow/profiles` is in no release yet. Its names and shapes may change at any time, and it has only run against a fake host. That shows that its decisions hold. It does not show that any host enforces them.

A methodology says how work flows. A profile says what a piece of work has to show before it counts as done: a regression test for a bug, a rollback check for a release, a review at medium risk. The same profiles work in all six methodologies, so one task has the same mandatory checks in Scrum and in Kanban, and only its way through the stages differs.

A profile and a binding. The binding is what your site sets, and it names the stages of one methodology:

<!-- example: shared -->

```ts
import { addItem, init, next } from "ex-workflow";
import {
  planOf,
  planView,
  recordPlan,
  withProfiles,
  type Profile,
  type ProfileBinding,
} from "ex-workflow/profiles";

const bugFix: Profile = {
  id: "bug-fix",
  version: 1,
  title: "Fix a reported fault",
  applies: { classes: ["bug-fix"] },
  practices: [
    { kind: "acceptance" },
    { kind: "check", evidence: "regression-test" },
    { kind: "review", evidence: "code-review", from: "medium" },
  ],
};

const bindingFor = (start: string): ProfileBinding => ({
  profiles: [bugFix],
  active: ["bug-fix@1"],
  start: [start], // the stage in which work starts
  gates: [{ id: "release", stage: "review" }],
  harness: { "regression-test": [`sha256:${"0".repeat(64)}`] }, // the digest of your harness
  reviewers: ["reviewer"], // a role you register, which does not work on the items
  trustedHosts: ["my-host"],
});

const reviewer = {
  id: "reviewer",
  name: "Reviewer",
  modelTier: "small" as const,
  capabilities: ["verify" as const],
  canApprove: [],
  inputs: [],
  outputs: [],
  do_not: [],
};

const now = new Date().toISOString();
const bug = {
  id: "BUG-1",
  type: "bug" as const, // the class: `bug-fix`
  title: "The total is wrong",
  weight: 1,
  acceptance: ["the total is right"],
};
```

## With Kanban

Work starts in `dev`, after the commitment point. Replenish, record the plan, then start:

<!-- example: kanban -->

```ts
import { kanban } from "ex-workflow/kanban";

const binding = bindingFor("dev");
const methodology = withProfiles(kanban(), binding);
const config = {};
const roles = [...kanban().defaultRoles(kanban().validateConfig(config)), reviewer];

let state = init({ methodology, config, roles, now }).state;
state = addItem(state, bug, "service-request-manager", now);
state = methodology.ceremonies["replenishment"]!(state, {
  by: "service-request-manager",
  now,
  items: ["BUG-1"],
}).state;

const early = next(state, methodology, { now }); // no plan yet: no brief

const planned = recordPlan(state, { item: "BUG-1", by: "human" }, binding, now);
if (!planned.ok) throw new Error(JSON.stringify(planned.rejections));
const started = next(planned.value.state, methodology, { now });

const record = planOf(started.state, "BUG-1");
// what the item has to show at medium risk
const asked = record.ok && record.value ? planView(record.value.plan, "medium") : undefined;
```

## With Scrum

The same profile gives the same plan. The item goes into a sprint first, and work starts in `in_progress`:

<!-- example: scrum -->

```ts
import { scrum } from "ex-workflow/scrum";

const binding = bindingFor("in_progress");
const methodology = withProfiles(scrum(), binding);
const config = { sprintBudget: { tokens: 300_000 }, productGoal: "ship", definitionOfDone: [] };
const roles = [...scrum().defaultRoles(scrum().validateConfig(config)), reviewer];

let state = init({ methodology, config, roles, now }).state;
state = addItem(state, bug, "product-owner", now);
state = methodology.ceremonies["plan"]!(state, {
  by: "scrum-master",
  now,
  goal: "right totals",
  items: ["BUG-1"],
}).state;

const early = next(state, methodology, { now }); // no plan yet: no brief

const planned = recordPlan(state, { item: "BUG-1", by: "human" }, binding, now);
if (!planned.ok) throw new Error(JSON.stringify(planned.rejections));
const started = next(planned.value.state, methodology, { now });

const record = planOf(started.state, "BUG-1");
const asked = record.ok && record.value ? planView(record.value.plan, "medium") : undefined;
```

In both, the item is completed with `complete()` and a person decides with `decide()`, as without profiles. The gate opens only with the [evidence](#evidence) of the plan.

Ready profiles for seven classes of work are in [`docs/adlc/profiles`](../adlc/profiles).

## From an item to its plan

1. The class comes from the item: `type: "bug"` is `bug-fix`, `type: "story"` is `feature`, and a tag such as `class:release` names any class. An item with no class, or with two, needs an operator who says one.
2. `recordPlan` joins the active profiles of that class with a floor that nobody can drop, and stores the result. The stricter row wins. A plan that your binding could never satisfy is refused here and not at the gate.
3. The plan is frozen. A new version of a profile applies to new plans only; keep the old version in `profiles` as long as an item still uses it.

`withProfiles` then asks for the plan three times: before the item starts, when it is completed at a guarded gate, and when a person approves there. An item without a plan does not start. `planView(plan, "high")` lists what is asked at a level.

### When a plan gets weaker

Whoever may edit an item can give it another class. So a new plan that lacks or loosens a row of the present one is refused at `/operator`, with the names of the rows. There are two ways on:

- Undo the edit. The item has its plan already.
- An operator gives a reason: `recordPlan(state, { item: "T-1", by: "human", operator: { by: "human", reason: "only a number changes" } }, binding, now)`. The same holds when you go back to an older version of a profile that asks for less.

The operator is a person, or a role with `approve-gate` that made nothing of the item: it did not work on it, was not sent into a run of the author, and did not deliver the artifact. What was let go stays in the record. Show it to the person who decides:

```ts
const record = planOf(state, "T-1"); // { ok: true, value: { plan, gone, ... } }
if (record.ok && record.value) planView(record.value.plan, "high", record.value.gone);
```

## Risk, and the floor

The level comes from `risk-assessment` evidence. Only a role that made nothing of the item can lower it, and only after the artifact is known. Without such an assessment the item counts as critical.

At high risk and above, no profile, operator or methodology can take these away: an independent `security-review`, and the approval of a person.

## Evidence

What a worker writes in a handoff is not evidence for a `check` or a `review`. The host fills the evidence book:

| When                       | Call                                                |
| -------------------------- | --------------------------------------------------- |
| Before each run starts     | `recordDispatch`: who runs it                       |
| When the artifact is known | `recordSubject`: commit and digest                  |
| When the run has ended     | `acceptExecution`: the report, checked against both |

**Record the dispatch of the author too.** Without it the engine cannot tell who made the work, so no review counts as independent, and the gate says "not independent" although the reviewer is another agent.

**Somebody else has to review.** In Scrum and Kanban the default roles have one worker for both stages, and that worker is the author. Do three things:

1. Give `init()` one role more, for example `reviewer` with the capability `verify`, beside the default roles.
2. Name it in `reviewers` of the binding.
3. Have the host name it as the `verifier` of the evidence.

Every plan has a review, because the floor has one. So `recordPlan` refuses a plan at `/binding/reviewers` when no reviewer is registered, or when each of them works on the item. As long as nobody has the item, every role that can deliver counts as working on it: name a reviewer that cannot, or assign the item first. That another role exists, such as the Scrum Master, is no answer.

**In `drive`, `investigation` and `experimentation` each kind of review needs its own reviewer.** The gate is on the stage of the author there, so reviewers are sent into the author's run. Such a run frees its worker for the one kind of review it was sent for, and for the others they count as a helper of the author. A plan with a `code-review` and the `security-review` of the floor needs two roles:

```ts
reviewers: ["code-reviewer", "security-reviewer"], // both registered, neither works on the items
```

Dispatch each with its own kind, `kinds: ["code-review"]` and `kinds: ["security-review"]`, and as different actors. With only one of the two in the binding, `recordPlan` refuses the plan before anything starts and says how many are missing. In Kanban, Scrum and Waterfall the review comes after the author's run, and one reviewer may bring both.

## With the integrated runtime

[The runtime](integrated.md) records dispatches and reports itself. Give it the plain methodology and a guard:

```ts
import { profileGuard } from "ex-workflow/profiles";

const options: IntegratedOptions = {
  methodologyAt: () => kanban(), // not wrapped: the runtime does that
  trustedHosts: ["my-host"], // the same hosts as in the binding
  evidence: { guard: profileGuard(binding) },
  // the rest as before
};
```

- If the items have plans and `evidence` is no guard, or if the two lists of hosts differ, the runtime refuses with `engine-refused`. It starts nothing and takes no receipt and no answer until the options are right. A receipt stays with the host.
- After a change of the binding the runtime looks at every old pass of a guarded gate again. A pass that the new binding does not confirm stops new starts with `untrusted-pass`. A person looks at it and sets `trustSince`.
- The `action` rows of your profiles make `policy` stricter for the whole job. A host that does not enforce grants is then refused, unless you set `advisory`.

## What to know before you use it

- **Call the ceremonies of the wrapped methodology**, also when the runtime does the rest: `withProfiles(kanban(), binding).ceremonies`. The service delivery review of plain Kanban writes the policies of a column anew, and the question for the plan is lost. The next start is then refused.
- **An approval by a capability** (`{ kind: "approval", by: { capability: "approve-gate" } }`) is given by the role that completes the item in the review stage. If that role lacks the capability, its completion fails; it does not wait for another role. A gate on the stage of the author cannot have such a row.
- **A new workflow is needed.** Nothing adds a gate to the stages of a state that exists.
- **Without the runtime there are no grants.** `tightenPolicy` gives you the stricter policy, and your own code has to ask for it.
- **The unwrapped methodology is not guarded.** `profilePasses(state, binding)` lists every pass that went around the plan.
- **Waterfall** keeps its phase gates; they are not the gates of a binding. **Experimentation** starts a candidate with `next()` and not with the ceremony `start`.

To replace a version by a better one, with proof and a way back, see [promotion](promotion.md).

The whole design is in [D1-spec](../adlc/specs/D1-spec.md).
