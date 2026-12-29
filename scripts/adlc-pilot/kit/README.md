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

A scorer reads `run.output` of each run with `run.manifest.valid`, and `run.manifest.scenario`
and `.variant` to know what to expect.
