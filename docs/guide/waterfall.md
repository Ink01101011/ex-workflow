[Guide](README.md)

# Quick start: Waterfall

```ts
import { init, addItem, applyAction, next, complete, decide } from "ex-workflow";
import { waterfall } from "ex-workflow/waterfall";

const m = waterfall(); // requirements → design → implementation → verification → deployment → maintenance
let { state } = init({ methodology: m, config: {} });
const r1 = { id: "R1", title: "login", phase: "requirements", acceptance: ["user can log in"] };
state = applyAction(state, m, { type: "item.add", by: "business-analyst", payload: { item: r1 } }, (s) =>
  addItem(s, r1, "business-analyst"),
).state;
state = m.ceremonies["kickoff"]!(state, { by: "project-manager", phase: "requirements" }).state;
// next() → complete() as usual; items go work → review → done. When R1 is done and a handoff
// has produced the phase's deliverable (`srs`), ask for the gate:
// state = m.ceremonies["gateReview"]!(state, { by: "project-manager", phase: "requirements" }).state; // raises a pending decision
// state = decide(state, state.pending[0]!.id, "approve", "human", "ok", undefined, m);                 // baselines the phase
```

Phases open one at a time (`kickoff`) and close through a gate (`gateReview`), human-approved by default. An approved gate **baselines** the phase: its items are frozen and can only change through an approved change-request (`changeControlBoard`, with an impact analysis). Requirements must trace to design and verification items before those gates close; the engine generates the `traceability-matrix` deliverable. Default deliverables per phase: `srs`; `design-doc`, `interface-spec`; `code-baseline`; `test-report`, `traceability-matrix`; `release-notes`, `deployment-record`; `change-log`.

Keys and defaults: [Configuration](configuration.md#waterfall-waterfallconfig). Inputs of each ceremony: [Ceremonies](ceremonies.md).
