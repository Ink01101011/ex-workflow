[Guide](README.md)

# Items, briefs, handoffs, accounting

**Item** (`NewItem`): `id`, `title`, `acceptance[]`, and optionally `type` (`epic`, `story`, `task`, `bug`, `change-request`, `deliverable`, `question`), `description`, `dependsOn[]`, `priority`, `weight`, `deadline`, `classOfService`, `role`, `traces[]`, `tags[]`, `phase` (Waterfall), and for bugs and change-requests `affects[]` and `impactAnalysis`. Status moves through `todo`, `in_progress`, `blocked`, `review`, `awaiting_human`, `done` or `dropped`.

**Brief** (what `next` gives your agent):

```ts
{ item, role, modelTier, invariants, do_not, acceptance,
  upstream,        // results of the items this one depends on
  priorHandoffs,   // earlier attempts at this item (rework feedback, partial work)
  relatedBugs, budgetRemaining, gateAhead,
  parent,          // question items only: the last handoff of the item that escalated
  context }        // with withContextGrounding: the item's context snapshot
```

**Handoff** (what your agent gives back):

```ts
{ item, role,
  produced: [{ kind, ref }],          // evidence; policies match on `kind`
  notes, do_not: string[], open_questions: string[],
  verdict?: "done" | "blocked" | "needs-review" | "rework" | "escalate" | "partial",
  follow_ups?: NewItem[],             // new work; lands in the first stage, never in the iteration
  lessons?: [{ text, scope }] }
```

`escalate` creates a question item for a role that can answer it, and the original item is re-briefed with the decision as upstream. `partial` needs `notes` and leaves the item open. `blocked` raises a blocker that `unblock` clears. An item whose `done` handoff still has `open_questions` is reported under `status.openQuestions`.

**Accounting**: `{ item, role, model, tokensIn, tokensOut, durationMs, startedAt, endedAt, estimate? }`. The planner uses accounting history to price future candidates against the budget, so record real figures; `--estimate` plus `account` is the path when the host reports them late. For an item with a released run, `account` needs `--line`.
