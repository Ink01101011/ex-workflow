# ADLC group B — delivery plan

Anchor: [ex-workflow #59](https://github.com/Ink01101011/ex-workflow/issues/59). Scope ruled by the owner on 2026-12-18:
group B only (B1, B2, B3, B4). The loop then stops for owner review before group C starts.

## Branches and the end state

| Repo | ADLC branch | Base | Final PR into |
|---|---|---|---|
| crabpot | `experimental/adlc` (exists; cp3–cp14 merged) | `main` | `main` |
| ex-workflow | `feat/adlc` | `main` @ 1a3b711 | `main` |
| bantamkit | `feat/adlc` | `release/1.0.0` @ 7a760ea6 | `release/1.0.0` |

The loop commits and pushes directly to the ADLC branch. It opens no per-task PRs. At the end it opens one PR per repo;
the owner reviews and merges. The loop never merges into a base branch and never publishes a package.

## Method: spec-driven, subagent-driven, clocked by bantamkit shiftwork

Every issue goes through the same four stages:

1. **Spec** (planner unit). Turn the issue's acceptance criteria into `docs/adlc/specs/<id>-spec.md` in the issue's repo:
   - observable requirements, each with the command or fixture that proves it;
   - out-of-scope items, copied from the issue;
   - the evidence list the issue's Handoff section asks for.

   The spec is the binding authority for everything after it.
2. **Plan** (same planner unit). Write `docs/adlc/plans/<id>-plan.md` with bite-sized tasks:
   - each task names its files, carries complete code or exact values, and has a `verify` command;
   - the planner then appends one implementer unit and one reviewer unit per task to the checkpoint.
3. **Tasks.** For each task:
   - an implementer subagent follows its brief file, runs the repo's gates, and commits;
   - a reviewer subagent checks the commit range against the brief and the spec. The verdicts are spec ✅/❌ and quality.
   - Findings go through a fix loop of at most 5 rounds. A finding still open at the cap is parked with a recorded ruling.
4. **Issue review** (reviewer unit). One whole-issue review against the spec on the most capable model. The evidence
   is attached to the issue as a comment. The issue is closed only when its acceptance criteria are met.

Shiftwork mechanics:
- One checkpoint per repo at `<worktree>/.shiftwork/checkpoint.json`. `.shiftwork/` is excluded via `.git/info/exclude`.
- Each unit runs as `shiftwork_clock_in` → spawn the subagent with the returned brief verbatim → `shiftwork_clock_out`.
  The clock-out carries status, the handoff patch, a history entry, and accounting (tokens, duration_ms, model).
- `escalate` stops the loop and asks the owner.

### Model per role (fixed, logged on every clock-out)

| Role | Model | Why |
|---|---|---|
| Spec + plan (planner) | opus | Design judgement; the plan must carry complete code so the tasks stay cheap |
| Implementer, plan text holds the complete code | haiku | Transcription plus running the gates |
| Implementer, plan text is prose or the task spans several files | sonnet | The cheapest tier takes 2–3× the turns on multi-step work |
| Task reviewer | sonnet | Scoped diff; the floor for reviewers |
| Fix-loop rounds 4–5 | one tier above the stuck implementer | |
| Issue review (final) | opus | Whole-issue judgement |

### Schedule

The loop runs only in Claude's shift, 20:00–08:00 Asia/Bangkok, under the owner's standing rule. At 08:00 it pauses and
leaves a Thai summary. The checkpoint and the ledger carry the position across sessions and compaction.

## Order and gates

```
B3 crabpot ──────────────► B4 bantamkit (gated)
B2 ex-workflow (contract)
B1 bantamkit: spec + ADR now ─► implementation (gated)
```

1. **B3, crabpot #27** (critical path). Owner rulings bind:
   - localeCompare = an ASCII ICU root collation table, non-ASCII refused at run time;
   - structuredClone = a deep clone of subset values that keeps cycles and shared references, with class instances
     and functions refused at run time.

   Known remaining work:
   - 11 refusals in ex-flow `src/core/exFlow.ts`;
   - `export { default as X } from` in ex-flow `index.ts`;
   - the ex-workflow core closure, to be measured by the spec unit;
   - the issue's cross-runtime fixtures: scheduler tie-breaks/cycles, sorting, error classes, JSON/undefined, Unicode,
     async;
   - byte-reproducibility, no partial output on refusal, pinned versions and checksums;
   - a coverage record.
2. **B2, ex-workflow #60.** The canonical TypeScript contract, generated JSON Schema, shared valid/invalid fixtures for
   both runtimes, and rejection cases. The issue allows contract design before 1.0.0. Integration with the host waits
   for the release gate.
3. **B1, bantamkit #374.** The issue says implementation starts only after the stable 1.0.0 release (bantamkit #318).
   The loop writes the spec and the port ADR. It then waits on an external gate:
   `gh issue view 318 -R Ink01101011/bantamkit --json state -q .state | grep -qx CLOSED`.
4. **B4, bantamkit #375.** Gated on bantamkit #318, bantamkit #337, crabpot #5 and B3. The loop records the gate and
   escalates instead of bypassing it.

## Stop conditions

- An escalate from shiftwork.
- An irreversible, security-sensitive, or out-of-branch action.
- A plan so broken that every path is a guess.
- All B units reach done or gated. The loop then opens the three PRs and reports to the owner in Thai.

Every other ambiguity is ruled in the ledger as `Ruling: <decision> — <why> — <cost if wrong>`, and the loop continues.

## Repo gates every implementer runs

- crabpot: `cargo fmt --all -- --check`, `cargo clippy --locked --all-targets --all-features -- -D warnings`,
  `cargo test --locked --all-features`. Use `CRABPOT_PYTHON=python3.15` and `git checkout Cargo.lock` before committing.
- ex-workflow, bantamkit: the repo's own CI commands. The spec unit reads them from the workflow files and copies them
  into each brief.

## Standing constraints

- No renamed files in consumer repos.
- No hand-ported domain logic; unsupported syntax fails loudly.
- No reads of secrets, `node_modules`, `dist`, or lock files.
- Commits end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
