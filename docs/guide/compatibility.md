[Guide](README.md)

# Compatibility and versioning

- Semver from 1.0.0. The public surface (exports of every entry point, the CLI commands, the eleven schema documents, the 75 event kinds) is frozen by test: a removal is a major version, an addition a minor one.
- A `.workflow/state.json` written by any earlier release loads unchanged. The test suite keeps state files written by the published CLI of every release, loads them and continues them with the current engine. The Scrum, Kanban and Waterfall files are projects in flight: completed work, recorded lessons, a blocked item (Scrum and Kanban) and a gate still pending (Waterfall).

<picture>
  <source media="(prefers-color-scheme: light)" srcset="https://raw.githubusercontent.com/Ink01101011/ex-workflow/main/docs/img/compat-fixtures-light.png">
  <img src="https://raw.githubusercontent.com/Ink01101011/ex-workflow/main/docs/img/compat-fixtures.png" alt="Before and after flow: a compatibility fixture used to stop after init, adding items and a first ceremony, and the test checked that the old state loads. Now the fixtures also hold completed work, a blocked item, lessons and a pending gate, and the test loads the old state and continues it with today's engine." width="100%">
</picture>

- **Deprecated in 1.2:** the top-level `state.investigation` and `state.experimentation` fields. They are still set in memory and for SDK readers, as read-only mirrors of `ext.investigation` / `ext.experimentation` (on disk only `ext` is written; `loadState` restores the mirror), so SDK code reading `state.investigation` / `state.experimentation` sees the same record; once `ext.<name>` exists a write to the legacy field is ignored. Read with `readExt` and write with `writeExt` instead. The mirrors do not make a 1.2 state loadable by 1.1.x (see [Known limitations](limitations.md)). 2.0 removes the mirrors.
- Behaviour changes are listed per release in [CHANGELOG.md](../../CHANGELOG.md).
