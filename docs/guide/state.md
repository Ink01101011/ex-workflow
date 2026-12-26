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

The lock is created exclusively and retried for about two seconds. A lock whose process has ended on this computer is taken over at once; any other lock when it is older than 60 s. Only its holder removes it: inside `withStateLock`, `saveState`, `saveBrief` and `saveHandoff` fail `invalid-input` and write nothing once the lock is another's, deleted, or the call has ended. Run the command again. Read-only commands do not lock.

What a killed process leaves behind (its lock, its claim, files named `*.tmp-<pid>-...`) is removed by the next call of `withStateLock`, so by the next `exwf` command that writes. "On this computer" means the same host name and, on Linux, the same boot and the same process namespace: a leftover of another container or machine is never judged by its process id. When a command still reports that another `exwf` holds the lock and none is running, delete `state.lock`.

## Links, pipes and modes

- **Writes stay in `.workflow/`.** `briefs` and `handoffs` must be folders: a link in their place is refused with `invalid-input`. A link in the place of a file is replaced by the file, and what it led to stays as it is.
- **`.workflow` itself may be a link to a folder inside the project.** When it leads anywhere else, every write is refused; reading still works. To keep the state in another place on purpose, name that folder `.workflow` and use the folder that holds it as the root: run `exwf` from it, or pass it to the adapter.
- **A folder replaced during a write** is noticed before content is written and again before the file is put in place. Node cannot tie a file name to an opened folder, so a program that may change `.workflow/` and swaps the folder at the right moment can make an empty temp file or lock file appear where its link leads. Do not share a writable `.workflow/` with somebody you do not trust.
- **Only regular files are read.** A pipe, a device or a folder is refused at once, as state file, role manifest or input file. `exwf` reads a pipe that you name yourself as `/dev/stdin` or `/dev/fd/<n>` (`exwf add <(...)`).
- **Errors do not quote a file that a link leads to**, nor a state file that is not JSON: the message then says only that the file was refused. Name the file itself to see the reason.
- **A write keeps the mode of the file it replaces** (`chmod 600 .workflow/state.json` stays). A new file gets the mode your umask gives.
