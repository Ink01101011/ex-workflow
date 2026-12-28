# ex-workflow guide

The [project README](../../README.md) has the short version: what it is, install and a first run. These pages hold the details, one topic each.

**Start here**

- [Pick a methodology](choosing.md): the comparison table.
- [How a run works](how-a-run-works.md): the loop, and more ways to steer it.
- [Items, briefs, handoffs, accounting](items-and-handoffs.md): the shapes that pass between your code and the engine.

**Methodologies**

- [Scrum](scrum.md)
- [Kanban](kanban.md)
- [Waterfall](waterfall.md)
- [drive](drive.md): one job of many units, and the import of a job that began elsewhere.
- [Investigation and Experimentation](investigation-and-experimentation.md)
- [Configuration](configuration.md): the keys and defaults of each one.
- [Ceremonies](ceremonies.md): the name, input and caller of each ceremony.

**Running it**

- [Persisting state](state.md): the file adapter, the `.workflow/` layout, the lock.
- [CLI reference](cli.md): `exwf`.
- [The integrated runtime](integrated.md) (experimental): run the work on your host, and what the host must provide.
- [Practice profiles](profiles.md) (experimental): the checks a task needs, the same in every methodology.
- [Promote a new version of a profile](promotion.md) (experimental): prove it, approve it, activate it, and go back.
- [Errors](errors.md)
- [JSON Schema](schema.md)

**Building on it**

- [Custom methodologies and extension state](extending.md)
- [Composable policies](policies.md): gates by risk, context grounding, comparing runs.
- [Package entry points](entry-points.md)

**What to expect**

- [Compatibility and versioning](compatibility.md)
- [Known limitations](limitations.md)
- [Engine principles](../principles.md): the invariants the engine enforces, each with the file and the test behind it.

## Contributing

```sh
pnpm install
pnpm test        # unit, e2e scenarios per methodology, compatibility fixtures, API-surface freeze
pnpm run ci      # format, lint, typecheck, schema drift, tests, minified build, dist checks, size ratchet
```

Conventions for branches, commits, tests, the frozen public surface, size budgets, docs and releases are in [CONTRIBUTING.md](../../CONTRIBUTING.md). The design, including every decision log since the first release, lives in [docs/superpowers/specs/2026-10-19-ex-workflow-design.md](../superpowers/specs/2026-10-19-ex-workflow-design.md). The end-to-end scenarios (`test/sprint.e2e.test.ts`, `test/kanban.e2e.test.ts`, `test/waterfall.e2e.test.ts`) are the best long-form examples: rework, blockers, escalations, retros, change-requests and metrics in one run each. Issues and pull requests: [github.com/Ink01101011/ex-workflow](https://github.com/Ink01101011/ex-workflow).
