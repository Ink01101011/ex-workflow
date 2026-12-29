# Pilot kit (#53, #54, #58, #64, #65, #69)

## Interface

A pilot gives the kit **requests** and gets **kept runs** back. Fixtures should be able to
produce these two shapes; everything else is the kit's.

```ts
// One start. `variant` is the arm, `scenario` is the task: both are ids (`e2-clean`, `t01`).
interface RunRequest {
  variant: string;
  scenario: string;
  prompt: string; // the instruction, held fixed across tasks; not empty
  input: string;  // the task material; may be empty
}
// What the model gets on stdin: `prompt`, then "\n\n" and `input` when `input` is not empty.

interface PilotConfig {
  store: string;            // folder for all kept runs of one pilot
  model: string;            // full model name; a run that reports another one is invalid
  command: Command;         // injected: { program, args, env? }. Real runs: claudeCommand(model)
  timeoutMs: number;
  estimateTokens: number;   // preregistered total of the whole pilot; the stop is 1.5 times this
  unknownRunTokens?: number; // what a person allows to charge for a run with unknown usage
  clock?: () => number;     // milliseconds; default Date.now
}

runText(config, request): Promise<Checked<KeptRun>>; // refused (no start) or one kept run
readRuns(store): Checked<KeptRun[]>;                 // all runs, invalid ones too
blindRuns(runs, seed): Checked<{ pack, key, leftOut }>;        // for a judge
unblindVerdicts(key, verdicts): Checked<Scores>;     // verdicts: { blindId, passed }[]
toRunRecords(runs, scores, { onInvalid? }): Checked<{ records, excluded }>; // for compareRuns

type Scores = Record<string /* runId */, boolean>;   // a deterministic scorer writes this itself
type Checked<T> = { ok: true; value: T } | { ok: false; reason: string };
```

## How it behaves

- **One run** is a fresh empty folder as working directory, the prompt on stdin and one
  `result` event. `claudeCommand` asks for no tools, no MCP server, no settings, no slash
  commands and no auto memory, never `--restricted` (it keeps Read and Write).
- **The run ends with its starter.** The command runs under `supervise.mjs`, which kills the
  process group when the starter is gone, also after SIGKILL. The unfinished run then has no
  manifest, so its cost is unknown and stops the pilot.
- **Invalid runs** are kept with their reasons: crash, timeout, more than 8 MiB of output, a
  line that is not JSON, no `init` event, any tool or MCP server, another model, a tool call,
  no or more than one result, an error result. Nothing is retried.
- **Meter**: input, output, cache write and cache read apart, from `modelUsage` when the result
  has it, else `usage`. A figure that is missing is `{ unknown: reason }`, never 0.
- **Store**: `<store>/runs/rNNNN/` with `prompt.txt`, `input.txt`, `output.txt`, `stream.jsonl`,
  `stderr.txt`, `manifest.json`. Nothing is overwritten. A run whose files no longer match
  their digests is read as invalid with unknown cost. The manifest has no digest of itself:
  keep a copy (a commit) where a later edit would matter.
- **Budget**: checked before each start, stops once the four figures of all kept runs reach 1.5
  times `estimateTokens`. The run that crosses the line has already run. A run of unknown cost,
  also one still open, stops the pilot until a person sets `unknownRunTokens`. Runs of one
  store go one after another.
- **Blinding**: the judge gets `pack` only (blind id, scenario, output). An output that names
  an arm or the model refuses the pack; nothing is rewritten.
- **compareRuns**: `tokens` is the sum of the four figures, `turns` is 1. An invalid run refuses
  the conversion unless the preregistration chose `onInvalid: "list"`; listed runs belong in
  the report, because `compareRuns` does not see them.

**Limits.** All tests use `stand-in.mjs`. The shape of the real `stream-json` output is taken
from the documentation, not from a run: a person must read the first real run of a pilot (is
`tools` empty, is the model name the one asked for, are the four figures there?). Tokens of a
run that crashed or timed out are unknown. Stopping a whole process group assumes POSIX. A
process that the program moves to a new group or session is not stopped, and SIGKILL of the
supervisor alone leaves the program running.

Tests (not part of `pnpm test`, which looks in `src` and `test` only):

```sh
node --import tsx --test scripts/adlc-pilot/kit/kit.test.ts
```

## Scoring

A scorer reads `run.output` of each run with `run.manifest.valid`, and `run.manifest.scenario`
and `.variant` to know what to expect.
