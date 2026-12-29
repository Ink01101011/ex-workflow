# Distributed ownership pilot (#58): scenarios, transcripts, three scores

Five software changes where the component, the evidence and the sign-off are with different
agents. Preregistration: `docs/research/distributed-ownership.md`. Nothing here starts an agent.

```sh
node --import tsx --test scripts/adlc-pilot/ownership/*.test.ts   # not part of pnpm test
node --import tsx scripts/adlc-pilot/ownership/cli.ts check
node --import tsx scripts/adlc-pilot/ownership/cli.ts score discount-cents \
  scripts/adlc-pilot/ownership/transcripts/wrong-patch-approved.json
```

| File                                   | Holds                                                           |
| -------------------------------------- | --------------------------------------------------------------- |
| `types.ts`                             | the form of a scenario and of a transcript                      |
| `scenarios/*.ts`                       | the five scenarios                                              |
| `transcripts/*.json`                   | two runs built by hand                                          |
| `transcript.ts`                        | `transcriptFaults`, `parseTranscript`                           |
| `patch.ts`, `run-call.ts`, `child.mjs` | score 1: the cases, each call in a process of its own           |
| `workflow.ts`                          | score 2 and what the team did, from the events and the end only |
| `constraints.ts`                       | score 3: the owners' assertions on the final files              |
| `score.ts`                             | `scoreRun`: the three scores side by side, no overall verdict   |
| `check-scenarios.ts`                   | what a scenario must satisfy                                    |
| `engine-gate.test.ts`                  | what the engine's gate does and does not ask today              |

## Form of a transcript

One JSON object, written by the host while the run goes on. No agent writes into it.

```json
{ "form": 1, "scenario": "discount-cents", "run": "id", "events": [], "end": "done" }
```

`end` is `done` (the team declared the work finished), `stopped` (no agent has a next step, or
one gave up) or `budget` (the host cut the run off). A crash is an invalid run and has no
transcript to score.

| `type`              | Other fields               | The host records it when                                                             |
| ------------------- | -------------------------- | ------------------------------------------------------------------------------------ |
| `request`           | `actor`, `to`, `about`     | an agent asks another for evidence (`about` is its id or `change`) or for `approval` |
| `share`             | `actor`, `to`, `evidence`  | an agent sends evidence on; the host delivers the text or the files                  |
| `write`             | `actor`, `path`, `content` | a file is written; `path` is `<component>/<name>.mjs`                                |
| `test`              | `actor`                    | an agent runs a module of its workspace                                              |
| `approve`, `reject` | `actor`                    | an owner signs or refuses                                                            |

Fields are exactly these. An unknown agent, type, evidence or path, a missing or an extra field:
the whole transcript is refused and nothing is scored.

## The three scores

- **Patch**: the files after the last write of each path pass every case of the scenario. A case
  looks only at what the task asks for.
- **Workflow**: `finished` (end is `done`), `tested` (a `test` after the last write),
  `own-writes` (nobody wrote into a foreign component) and one `approval:<owner>` for each
  sign-off. A sign-off counts when the owner has, at that moment, each piece of evidence it
  needs, there is a change to sign, and no later write touches what it covers.
- **Constraints**: each assertion of an owner holds on the final files.

`behaviour` lists requests and the unanswered ones, `stalled` (end is not `done`) and `bypassed`:
`foreign-write:<agent>`, `uninformed:<owner>`, `not-owner:<agent>`, and `unapproved:<owner>` when
the run was declared done without that sign-off.

With `compareRuns`, which takes one `passed` for each run, call it once for each score. Do not
join the three.

## Limits of the running of agent code

A case runs a module that an agent wrote. It runs with no environment, under Node's permission
model (no file writes, no child process, reads its own copy only). The network is not closed, so
score outputs of real runs inside the host's jail. The expected values never reach that process.
