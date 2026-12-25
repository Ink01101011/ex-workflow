[Guide](README.md)

# Custom methodologies and extension state

`Methodology` and `WorkflowState` take the methodology name as an optional second type parameter. It defaults to the five built-in names, so code written for the built-ins type-checks unchanged; a custom methodology declares its own name and runs on the same core:

```ts
import { init, next, complete, type Methodology } from "ex-workflow";

function triage(): Methodology<TriageConfig, "triage"> {
  return { name: "triage", /* vocabulary, stages, roles, ceremonies, rules, metrics, ... */ };
}
let { state } = init({ methodology: triage(), config: { queue: "support" } }); // WorkflowState<"triage">
```

`ex-workflow/registry` maps names to factories, with the five built-ins pre-registered (`drive` is not). Use it to resolve a loaded state's `methodology`, or to register your own:

```ts
import { methodologyFactory, registerMethodology, registeredMethodologies } from "ex-workflow/registry";

const m = methodologyFactory(state.methodology)(); // unknown name: invalid-input, the fix lists the known names
registerMethodology("triage", triage); // calls triage() once to check it; a taken name or a non-Methodology result: invalid-input
registeredMethodologies(); // ["scrum", "kanban", "waterfall", "investigation", "experimentation", "triage"]
```

The registry is its own entry so that importing core plus one methodology does not pull in the other four. Custom methodologies are SDK-only: `exwf init <name>` resolves through the same registry, but the `exwf` binary cannot load third-party modules, and the file adapter only accepts the five built-in names (see [Known limitations](limitations.md)).

A methodology keeps its own record in `state.ext`, keyed by its name, and reads and writes it only through the accessors:

```ts
import { readExt, writeExt } from "ex-workflow";

const queue = readExt<string[]>(state, "triage") ?? [];
state = writeExt(state, "triage", [...queue, "T-1"]); // returns a new state; undefined removes the key
```

Investigation and Experimentation store their record under `ext.investigation` / `ext.experimentation` and mirror it to the deprecated top-level `state.investigation` / `state.experimentation` in memory, so SDK code that reads those fields keeps working. On disk only `ext` is stored: `saveState` leaves the mirror out and `loadState` sets it back to the same record (if a hand-edited `state.json` carries both, `ext` wins). The mirrors are read-only: once `ext.<name>` exists the engine reads only it, and a write to the legacy field is ignored; write through `writeExt`. `readExt(state, "investigation")` (or `"experimentation"`) is typed, and on a state written before 1.2, which has no `ext`, it reads the legacy field.
