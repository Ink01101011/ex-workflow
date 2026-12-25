[Guide](README.md)

# Persisting state

Core performs no I/O. The file adapter is the only part that touches disk, and the CLI is built on it.

```ts
import { loadState, saveState, withStateLock } from "ex-workflow/adapters";

await withStateLock(process.cwd(), async () => {
  const state = await loadState(process.cwd());
  await saveState(process.cwd(), complete(state, m, handoff, accounting).state);
});
```

Layout under the project root:

```
.workflow/
  state.json              the whole state (validated on load and before every write)
  briefs/<id>.json        written by `next`
  handoffs/<id>-<n>.json  written by `complete`
  state.lock              one writer at a time
  state.lock.<hash>       short-lived claim while the lock is used or removed
```

The lock is created exclusively, retried for about two seconds and taken over when older than 60 s. Only its holder removes it: inside `withStateLock`, `saveState`, `saveBrief` and `saveHandoff` fail `invalid-input` and write nothing once the lock is another's, deleted, or the call has ended. Run the command again. Read-only commands do not lock. If a crashed process left a lock behind and a command reports that another `exwf` holds it, delete the file.
