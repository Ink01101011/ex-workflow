[Guide](README.md)

# Quick start: Kanban

```ts
import { init, addItem, next, complete } from "ex-workflow";
import { kanban, board, kanbanMetrics } from "ex-workflow/kanban";

const m = kanban(); // options → ready (commitment point, WIP 4) → dev (WIP 3) → review (WIP 2) → done
let state = init({
  methodology: m,
  config: { classesOfService: { standard: { sle: { percentile: 85, targetMs: 7 * 86_400_000 } } } },
}).state;
state = addItem(state, { id: "SEARCH", title: "search box", acceptance: ["finds by name"] }, "service-request-manager");
state = m.ceremonies["replenishment"]!(state, { by: "service-request-manager", items: ["SEARCH"] }).state; // the only push

const { state: s2, briefs, skipped } = next(state, m); // pulls ready → dev within WIP; expedite jumps the queue
board(s2, new Date().toISOString()); // columns, active/queued counts, card ages
kanbanMetrics(s2);                   // lead time, cycle time per column, throughput, WIP, flow efficiency, SLE compliance
```

`skipped` lists the ready cards the planner looked at and did not pull, with a `reason` (`entry-policy`, `wip`, `resource-cap`, `budget`) and a `detail`. With `items` it also answers for each named item (`not-candidate`, `dependency`, `concurrency-cap`), and `preview()` marks a card that a cap leaves for a later call (`later-call`). A card that is held back takes no place under a cap. Ordering is by class (expedite, fixed-date, standard, intangible), then priority; with `fairness.aging` on (default) a card passed over for `fairness.maxDeferralRounds` passes (default 5) is promoted, so nothing starves.

Keys and defaults: [Configuration](configuration.md#kanban-kanbanconfig). Inputs of each ceremony: [Ceremonies](ceremonies.md).
