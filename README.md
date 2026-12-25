<p align="center">
  <img src="https://raw.githubusercontent.com/Ink01101011/ex-workflow/main/docs/img/logo.png" alt="ex-workflow: a sheepdog in a green bandana holds up a paw: wait, not yet." width="140">
</p>

# ex-workflow

**Rules for a team of AI agents: what may start now, who may approve, and when the work is finished.**

ex-workflow is a TypeScript library for people who build with several AI agents. You choose a way of working, such as Scrum, Kanban or a job of many units. The library keeps the state and applies the rules. Your own code runs the agents, with any model.

[![npm](https://img.shields.io/npm/v/ex-workflow)](https://www.npmjs.com/package/ex-workflow) [![license](https://img.shields.io/npm/l/ex-workflow)](https://github.com/Ink01101011/ex-workflow/blob/main/LICENSE)

[Install](#install) · [Quick start](#quick-start) · [Guide](https://github.com/Ink01101011/ex-workflow/blob/main/docs/guide/README.md) · [Changelog](https://github.com/Ink01101011/ex-workflow/blob/main/CHANGELOG.md) · [Contributing](https://github.com/Ink01101011/ex-workflow/blob/main/CONTRIBUTING.md)

## How a run works

<picture>
  <source media="(prefers-color-scheme: light)" srcset="https://raw.githubusercontent.com/Ink01101011/ex-workflow/main/docs/img/how-a-run-works-light.png">
  <img src="https://raw.githubusercontent.com/Ink01101011/ex-workflow/main/docs/img/how-a-run-works.png" alt="Map of a run: your host adds items, runs ceremonies and calls next(); ex-workflow decides what may move, sends briefs to your agents and takes their handoffs, leaves pending gates to a human, and records state as plain JSON with an event history. The rules come from one of six methodologies: Scrum, Kanban, Waterfall, Investigation, Experimentation or drive." width="100%">
</picture>

Your host calls `next()`, your agents work from the briefs and hand back, a human approves the gates, and the engine records it all as plain JSON under the rules of the methodology you picked: Scrum, Kanban, Waterfall, Investigation, Experimentation or `drive`.

1. Your code adds **items** and calls `next()`.
2. The engine picks the items that may start and returns a **brief** for each: the task, its acceptance criteria, the results it builds on and what not to do.
3. Your agent does the work and returns a **handoff**: what it made, a verdict and open questions.
4. `complete()` records the handoff with its tokens and time, and moves the item on, sends it back or stops it.
5. What needs a person, such as a gate, waits as **pending** until `decide()` answers it.

The engine never calls a model. Each operation takes a state and returns a new one, and every error says what to change. More in [How a run works](https://github.com/Ink01101011/ex-workflow/blob/main/docs/guide/how-a-run-works.md).

## Pick a methodology

| Methodology | Fits | What limits the work | Import |
|---|---|---|---|
| [Scrum](https://github.com/Ink01101011/ex-workflow/blob/main/docs/guide/scrum.md) | a goal delivered in budgeted sprints | a sprint budget of tokens, turns or time | `ex-workflow/scrum` |
| [Kanban](https://github.com/Ink01101011/ex-workflow/blob/main/docs/guide/kanban.md) | a continuous flow of requests | a limit on the cards in each column | `ex-workflow/kanban` |
| [Waterfall](https://github.com/Ink01101011/ex-workflow/blob/main/docs/guide/waterfall.md) | a project in phases with a frozen baseline | a gate after each phase, approved by a person by default | `ex-workflow/waterfall` |
| [Investigation](https://github.com/Ink01101011/ex-workflow/blob/main/docs/guide/investigation-and-experimentation.md#investigation) | one question answered by planned experiments | rounds, a budget, an independent replay and review | `ex-workflow/investigation` |
| [Experimentation](https://github.com/Ink01101011/ex-workflow/blob/main/docs/guide/investigation-and-experimentation.md#experimentation) | competing candidates against one baseline | budgets per candidate and in total, independent validation | `ex-workflow/experimentation` |
| [drive](https://github.com/Ink01101011/ex-workflow/blob/main/docs/guide/drive.md) | one job of many units that depend on each other | dependencies, claimed paths, slots, reviews | `ex-workflow/drive` |

Not sure? Start with Kanban for a stream of tasks, or with `drive` for one large job. The [full comparison](https://github.com/Ink01101011/ex-workflow/blob/main/docs/guide/choosing.md) has the roles, stages, ceremonies and metrics of the first five.

## Install

```sh
npm install ex-workflow
```

Node 18 or later, on macOS, Linux or Windows. ESM and CommonJS, with types. Two runtime dependencies: [`ex-flow`](https://www.npmjs.com/package/ex-flow) and [`exsorted`](https://www.npmjs.com/package/exsorted).

## Quick start

A Kanban board with two cards, where `UI` waits for `API`. Save it as `quickstart.mjs` and run `node quickstart.mjs`. It needs no model and no key.

```js
import { init, addItem, next, complete } from "ex-workflow";
import { kanban } from "ex-workflow/kanban";

const m = kanban(); // options → ready → dev → review → done
let { state } = init({ methodology: m, config: {} });

const add = (item) => { state = addItem(state, item, "service-request-manager"); };
add({ id: "API", title: "search API", acceptance: ["finds by name"] });
add({ id: "UI", title: "search box", acceptance: ["shows results"], dependsOn: ["API"] });
state = m.ceremonies["replenishment"](state, { by: "service-request-manager", items: ["API", "UI"] }).state;

// Replace this with a call to your agent or model. It gets a brief and returns a handoff.
async function runAgent(brief) {
  console.log(`${brief.role.id} works on ${brief.item.id} in ${brief.item.stage}`);
  return {
    item: brief.item.id, role: brief.role.id, notes: "made up for this demo",
    produced: [{ kind: "test-output", ref: `ci/${brief.item.id}` }], do_not: [], open_questions: [],
  };
}

for (;;) {
  const planned = next(state, m); // who may start now? writes nothing, calls no model
  state = planned.state;
  if (planned.briefs.length === 0) break;
  for (const brief of planned.briefs) {
    const startedAt = new Date().toISOString();
    const handoff = await runAgent(brief);
    const endedAt = new Date().toISOString();
    state = complete(state, m, handoff, {
      item: handoff.item, role: handoff.role, model: "demo",
      tokensIn: 1000, tokensOut: 200, durationMs: 1000, startedAt, endedAt,
    }).state;
  }
}
for (const item of Object.values(state.items)) console.log(item.id, item.stage, item.status);
```

It prints:

```text
worker works on API in dev
worker works on API in review
worker works on UI in dev
worker works on UI in review
API done done
UI done done
```

`next()` did not start `UI` before `API` was done. To use it for real, change `runAgent` and pass the real token counts: the engine uses them to estimate later work.

## One job, many units: `drive`

`drive` splits one job into units, runs the ready ones side by side unless they claim the same path, has finished units reviewed by someone who did not work on them when a review is planned or a rule opens one, and closes the job only when nothing is owed. It needs version 1.5.0 or later.

<picture>
  <source media="(prefers-color-scheme: light)" srcset="https://raw.githubusercontent.com/Ink01101011/ex-workflow/main/docs/img/drive-split-and-join-light.png">
  <img src="https://raw.githubusercontent.com/Ink01101011/ex-workflow/main/docs/img/drive-split-and-join.png" alt="How drive runs a job: one job with one goal is split into units with dependencies and claimed paths. Ready units that share no path may run side by side; a unit with an open dependency, or one that wants a path a running unit has claimed, waits until it is freed. Finished units go to a review, planned or opened by a rule, by someone who is not the author. The job closes when nothing is owed." width="700">
</picture>

A unit can claim the paths it changes. Two units that claim the same path do not run at the same time:

```js
import { init, preview } from "ex-workflow";
import { drive } from "ex-workflow/drive";

const m = drive();
let { state } = init({ methodology: m, config: { concurrency: 2 } });
state = m.ceremonies["open"](state, {
  by: "planner",
  job: { id: "search", goal: "Ship product search" },
  units: [
    { item: { id: "API", title: "search API" }, unit: { touches: ["src/api"] } },
    { item: { id: "INDEX", title: "faster index" }, unit: { touches: ["src/api/index.ts"] } },
    { item: { id: "UI", title: "search box", dependsOn: ["API"] } },
  ],
}).state;

const { ready, held, skipped } = preview(state, m);
console.log("ready:", ready, "\nheld:", held);
for (const s of skipped) console.log(`${s.id}: ${s.detail}`);
```

It prints:

```text
ready: [ 'API' ] 
held: [ { id: 'UI', by: [ 'API' ], reason: 'dependency' } ]
INDEX: it wants "src/api/index.ts", and "src/api" is claimed (held by "API")
```

`preview()` changes nothing. `next()` starts the units that are ready, and `close` refuses while something is still owed, such as an open unit or an unanswered question. Read the [drive guide](https://github.com/Ink01101011/ex-workflow/blob/main/docs/guide/drive.md), or run the [longer example](https://github.com/Ink01101011/ex-workflow/blob/main/scripts/example-drive.ts), which takes a job to its end.

## Where the state is kept

The state is one plain JSON object. The core reads and writes no files, so you may keep the state where you like.

- **File adapter:** `ex-workflow/adapters` stores it in `.workflow/state.json` in your project, checks it on load and before each write, and has a lock so that one process writes at a time. See [Persisting state](https://github.com/Ink01101011/ex-workflow/blob/main/docs/guide/state.md).
- **Command line:** `exwf` works on the same `.workflow/` folder and prints JSON. See the [CLI reference](https://github.com/Ink01101011/ex-workflow/blob/main/docs/guide/cli.md).
- **`drive` and custom methodologies** do not work with either. Store their state as JSON yourself.

A `.workflow/state.json` from any earlier release loads unchanged.

## What it does not do

- **It runs nothing.** No model, command, test or Git operation. Your code does the work and reports it.
- **It believes what you report.** It checks the form of a handoff and the links between records, not whether the work is good.
- **It knows roles, not people.** "Independent" means another role id. Your code must make sure who runs which role.
- **It has no scheduler.** Kanban cadences count turns, not hours.
- **`drive` and the [policies](https://github.com/Ink01101011/ex-workflow/blob/main/docs/guide/policies.md) are for the SDK only.** `exwf` has no command for them.

All limits, with what to do about each: [Known limitations](https://github.com/Ink01101011/ex-workflow/blob/main/docs/guide/limitations.md).

## Guide

| Page | What is in it |
|---|---|
| [Guide index](https://github.com/Ink01101011/ex-workflow/blob/main/docs/guide/README.md) | every page, by topic |
| [Configuration](https://github.com/Ink01101011/ex-workflow/blob/main/docs/guide/configuration.md) and [ceremonies](https://github.com/Ink01101011/ex-workflow/blob/main/docs/guide/ceremonies.md) | keys, defaults and inputs for each methodology |
| [Items, briefs and handoffs](https://github.com/Ink01101011/ex-workflow/blob/main/docs/guide/items-and-handoffs.md) | the shapes your agents read and write |
| [Errors](https://github.com/Ink01101011/ex-workflow/blob/main/docs/guide/errors.md) and [JSON Schema](https://github.com/Ink01101011/ex-workflow/blob/main/docs/guide/schema.md) | error codes, documents and a validator |
| [Extending](https://github.com/Ink01101011/ex-workflow/blob/main/docs/guide/extending.md) and [policies](https://github.com/Ink01101011/ex-workflow/blob/main/docs/guide/policies.md) | your own methodology, gates by risk, comparing runs |
| [Entry points](https://github.com/Ink01101011/ex-workflow/blob/main/docs/guide/entry-points.md) and [compatibility](https://github.com/Ink01101011/ex-workflow/blob/main/docs/guide/compatibility.md) | what each import holds, and what a version promises |
| [Engine principles](https://github.com/Ink01101011/ex-workflow/blob/main/docs/principles.md) | the rules the engine keeps, each with its file and test |

## Contributing

Issues and pull requests are welcome at [github.com/Ink01101011/ex-workflow](https://github.com/Ink01101011/ex-workflow). Read [CONTRIBUTING.md](https://github.com/Ink01101011/ex-workflow/blob/main/CONTRIBUTING.md) first.

## License

[MIT](https://github.com/Ink01101011/ex-workflow/blob/main/LICENSE)
