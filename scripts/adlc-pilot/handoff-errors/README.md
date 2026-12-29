# Handoff error pilot (#53)

Preregistration: `docs/research/handoff-error-propagation.md`.

## Run it

```sh
P=scripts/adlc-pilot/handoff-errors/run.ts
node --import tsx $P plan                      # the 110 calls and the limits; starts nothing
node --import tsx $P run --model <full id> --store <folder> --max-calls 1
node --import tsx $P report --store <folder>   # JSON; starts nothing
node --import tsx --test scripts/adlc-pilot/handoff-errors/run.test.ts   # stand-in only
```

- The store is a folder outside of the repository. Do not commit anything from it.
- Start 1 call, read `<store>/runs/r0001` (`stream.jsonl`, `manifest.json`), start the 2nd, then
  go on with a larger `--max-calls`. A restart reads the kept calls and pays none twice.
- Exit code 0: finished or `--max-calls` reached; 1: a stop or a refusal; 2: wrong command line.

| Stop | When |
| --- | --- |
| `budget` | 1.95M tokens kept (1.5 times 1.3M) |
| `per-call` | one of the first two calls cost more than 18k tokens |
| `invalid-notes` | 3 stage-1 notes are wrong or unreadable |
| `invalid-calls` | 2 calls have no usable answer |
| `unknown-cost` | a kept run has no token figures; answered by `--unknown-run-tokens <n>` |

A person's yes to a stop is `--allow-stop <name>`, once for each stop, for that invocation only.
A killed driver leaves `<store>/driver.lock`: remove it when no driver runs. A call that was
started and has no kept answer is invalid and never starts again.
