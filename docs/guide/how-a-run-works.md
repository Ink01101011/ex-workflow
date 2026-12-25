[Guide](README.md)

# How a run works

```
 addItem ──▶ next() ──▶ Brief per item ──▶ your agent ──▶ Handoff + Accounting ──▶ complete()
                ▲                                                                    │
                └──────────── ceremonies, decide(), unblock ─────────────────────────┘
```

1. **Add items** with acceptance criteria. Rules check them at add time.
2. **`next()`** asks the planner which items may be dispatched now (dependencies, WIP, policies, budget, roles) and returns one brief per item: the item, its acceptance, the invariants in force, upstream results, prior attempts and what not to do.
3. **Run each brief** with whatever agent or model you like. The engine never calls an LLM.
4. **`complete()`** records the handoff (what was produced, verdict, follow-ups, lessons) and the accounting (tokens, duration, model). Policies and gates decide whether the item advances, needs review, is blocked or is reworked.
5. **Ceremonies** move the iteration: plan and review a sprint, replenish a board, open and gate a phase. Anything that needs a human lands in `pending`, and `decide()` resolves it. An item with several open gate decisions moves on with the last approval; one rejection sends it back and closes the others.

More ways to steer a run, in every methodology:

- `next(state, m, { items: ["CART"] })` starts only the named items. Every limit still applies, and `skipped` says why a named item did not start.
- `preview(state, m)` answers `{ batches, ready, held, width, skipped }`: what `next()` would start and what waits for what. It changes nothing.
- A handoff with `verdict: "partial"` and `notes` ends a run whose work is unfinished. The item goes back to where it was pulled from, and its next brief carries the notes and open questions.
- `releaseItem(state, m, { item, by, reason })` takes back a running item whose worker will not hand off. The run is recorded with unknown usage and costs one turn.
- `dropItem(state, m, { item, by, reason, dependents })` drops an open item that is not running. When open items wait for it, `dependents` is required, for all or per item id: `"release"` (they go on without it, and their brief says so), `"drop"` (they go too) or `"keep"` (they wait until `editItem` changes their `dependsOn`).

Experimentation refuses `partial`, and refuses to release or drop a candidate's item. An open investigation cannot drop its question or its active experiment; use `stop`.
