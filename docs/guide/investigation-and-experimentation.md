[Guide](README.md)

# Standalone investigation and experimentation

**Investigation** runs an evidence-driven inquiry: one bounded question, competing falsifiable hypotheses, preregistered experiments, recorded observations, belief updates and an independent review before a conclusion is resolved. **Experimentation** compares isolated candidates against a frozen baseline and harness: independent validation at the exact submitted SHA, deterministic selection, and fresh validation of the integration SHA. Each runs in its own `.workflow/` state; neither nests inside, migrates into or coordinates Scrum, Kanban, Waterfall or the other. The host executes procedures, provisions workspaces, runs benchmarks and performs Git operations; the engine records and validates the resulting artifacts (see [Known limitations](limitations.md)).

Run the complete synthetic SDK examples from this repository:

```sh
pnpm exec tsx scripts/example-investigation.ts
pnpm exec tsx scripts/example-experimentation.ts
```

[Investigation example](../../scripts/example-investigation.ts) exercises execution, observation, rejected review, independent replay and a resolved conclusion. [Experimentation example](../../scripts/example-experimentation.ts) compares two candidates (one nonreproducible), records exact-SHA integration, validates it afresh and cleans up. Both use explicitly synthetic in-memory host outputs and assert their final outcomes; they do not execute procedures, benchmarks, Git or filesystem operations.

## Investigation

```ts
import { init } from "ex-workflow";
import { investigation } from "ex-workflow/investigation";

const m = investigation();
let { state } = init({ methodology: m, config: {
  question: "Why do repeated requests miss the cache?",
  maxRounds: 3, budget: { tokens: 100_000, turns: 20 },
} });
state = m.ceremonies["intake"]!(state, { by: "investigator", item: "CACHE" }).state;
state = m.ceremonies["hypotheses"]!(state, { by: "investigator", hypotheses: [
  { id: "key", claim: "Keys differ", falsifiedBy: "Identical keys" },
  { id: "expiry", claim: "Entries expire", falsifiedBy: "Live entries" },
] }).state;
```

Roles: `investigator` (intake, hypotheses, preregistration, observation, belief update, conclusion), `replay-worker` (executes a replay when the investigator ran the original), `conclusion-reviewer` (approves or rejects a conclusion; may not have executed any run). Stages: `intake` → `execute` → `observed`. Each preregistered experiment is an item: `next()` briefs the executor and `complete()` records `experiment-output` evidence before `observe`. A `resolved` conclusion needs a supported hypothesis, valid supporting evidence, a valid replay and an independent review; `inconclusive` and `stopped` are first-class outcomes. Config keys: [Configuration](configuration.md#investigation-investigationconfig). Ceremonies and their inputs: [Ceremonies](ceremonies.md).

## Experimentation

```ts
import { init, addItem } from "ex-workflow";
import { experimentation } from "ex-workflow/experimentation";

const m = experimentation();
let { state } = init({ methodology: m, config: {
  objective: "Lowest median latency", direction: "minimize", tieBreak: "candidate-id",
  concurrencyCap: 2, maxCandidates: 4,
  candidateBudget: { turns: 10 }, totalBudget: { turns: 40 },
} });
state = addItem(state, { id: "A", title: "Candidate A", acceptance: ["Pass frozen benchmark"] }, "coordinator");
state = m.ceremonies["freeze"]!(state, { by: "coordinator", baseSha: "a".repeat(40),
  harness: "bench-v1", candidates: [{ id: "a", item: "A", author: "builder" }],
}).state;
state = m.ceremonies["provision"]!(state, { by: "coordinator", candidate: "a", workspace: "/worktrees/a", baseSha: "a".repeat(40), isolated: true }).state;
```

Roles: `coordinator` (freeze, provision, compare, terminate, stop, cleanup), `builder` (start, submit), `validator` (validate, validate-integration), `integrator` (integrate). Stages: `candidate` → `building` → `validation` (gate `experiment-validation`) → `done`. Every candidate is an item dispatched to its author at `building`; `next()` admits at most `concurrencyCap` running candidates and reserves the tokens of in-flight work. Comparison ranks eligible validated candidates by score, then candidate id; when none is eligible the run stops without a winner. Config keys: [Configuration](configuration.md#experimentation-experimentationconfig). Ceremonies and their inputs: [Ceremonies](ceremonies.md).

## CLI

`exwf init investigation --config investigation.json` or `exwf init experimentation --config experimentation.json`, then the same `ceremony`, `next`, `complete`, `status`, `metrics` and persistence commands. A ceremony input file holds the object documented under [Ceremonies](ceremonies.md); pass the role with `--by`.
