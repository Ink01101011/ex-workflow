# F1 spec: the npm and the Python artifact of one TypeScript source (ex-workflow #68)

Issue: [ADLC F1 (#68)](https://github.com/Ink01101011/ex-workflow/issues/68). Binds units I68-1 (built, `scripts/adlc-build/`), I68-2 and I68-3. Beside it: `C3-spec.md` (runtime and ports), `C5-spec.md` (evidence, grants), `D1-spec.md` and `E5-spec.md` (profiles). Written on `ebf538e`.

**State.** Experimental. Nothing here publishes, tags or changes a release. #68 closes only after #62, #64 and #67, on the frozen source; every command below can be run again then.

**Owner, 2026-12-29.** Our source is not changed for the compiler. crabpot 1.0.0 refuses `new AbortController()`, and so does 1.1.0, which is frozen; a later version is to bring it. Until then the integrated run loop does not compile, and its Python part is **blocked by crabpot**. It is never written as passed, and no Python of our own stands in for it.

## 0. Decisions

| # | Decision | Reason | Refused |
|---|---|---|---|
| F1 | An artifact is built from a clean export of a commit, two times, and the two must be the same bytes | A working tree holds files that no commit has | Packing the checkout |
| F2 | The pin of the compiler is the sha256 of its binary and of its helper, by platform (`pins.mjs`). A platform without a pin is refused. A new version is a new pin | A version string proves nothing: any program can print it | "1.0.0 or later" |
| F3 | The digest of the source covers every file that an entry imports, types too, and the files that steer the build | A changed `.d.ts` is a changed artifact | The commit alone: a text elsewhere would make each artifact stale |
| F4 | The empty consumer gets the **locked** versions of the dependencies, packed from the locked install | Seen on this Mac: a plain `npm install --offline` took exsorted 1.3.1 from the cache, while the lockfile and the Python build have 1.2.3 | What the cache holds |
| F5 | The shared cases run on the installed package through its **public** entries. A case that needs another function is counted as not run | The entries are what a user has. The code of the package is minified: an inner name is not there any more | Inner files of the package; a new entry for tests, which would be public surface |
| F6 | What the shared cases cannot reach is shown on both artifacts by **scenarios through public entries** (section 4) | The issue asks for lifecycle results on installed artifacts, not for inner functions | Counting the run on the source tree as a run on the package |
| F7 | Exit 0 needs every case. Exit 3 says that all that ran is equal and some did not run | A limit must not look like a pass to a script | Exit 0 with a remark |

## 1. The two artifacts

| | npm | Python |
|---|---|---|
| What | `ex-workflow-<version>.tgz`, as `npm pack` makes it after `pnpm minify`, which is what a release ships | A wheel `ex_workflow` with the compiled files, the helper `_crabpot_runtime.py` and the thin ports of section 3 |
| Made by | tsup, from the lockfile | crabpot 1.0.0 (section 5), from the same commit |
| Holds | The 16 entries of `exports` and the program `exwf` | The decisions, the profiles and the methodologies. The run loop is **blocked by crabpot** |
| Needs at run time | `ex-flow`, `exsorted`; no compiler | The standard library only: `ex-flow` and `exsorted` are compiled into it; no compiler |
| Must not hold | bantamkit, crabpot, a file that nothing imports | A file that is kept by hand, except the ports; a second copy of a rule |
| State | Built and checked (section 6) | Not built: I68-2. Today `scripts/adlc-parity` compiles two case runners, not a package |

## 2. Dependency closure and platforms

| Part | Version | From | Licence | npm | Python |
|---|---|---|---|---|---|
| ex-flow | 1.1.1 | lockfile; for Python the tag `1.1.1` of its repository | MIT | dependency | compiled in |
| exsorted | 1.2.3 | lockfile; for Python the tag `1.2.3` | MIT | dependency | compiled in |
| helper of crabpot | 1.0.0 | `crabpot --emit-runtime` | MIT | not in it | a file of the wheel |

`package.json` allows `^1.1.1` and `^1.2.3`, so a user may get a newer exsorted than the one tested here. This spec claims the locked versions only.
crabpot itself carries `THIRD_PARTY_LICENSES.txt`. Whether a text of it has to go with the helper is checked in I68-3; it is not known yet.

| Platform | npm | Python |
|---|---|---|
| macOS arm64, Node 26 | **run** (section 6) | parity of the decisions: **run** from compiled source. Wheel: not run |
| Linux x64 and arm64 (Docker) | not run, I68-3 | not run, I68-3. crabpot has a package for both; its binary is not pinned yet, so the build **refuses** there |
| macOS x64 | not run | no pin: **refused** |
| Windows | not run here | **refused**: crabpot has no package for it. No claim is made |
| Node 18, 20, 22 | not run on the tarball; `engines` says >= 18 | - |
| Python 3.13, 3.15 | - | parity: 3.15 run at this commit, both run earlier (spec section 39). Others: not run |

"Not run" is never written as "supported". A platform moves to "run" with a manifest made on it.

## 3. What Python needs by hand

Only a port that touches the machine is written by hand. Each is thin: it calls the standard library and holds no rule. The rule stays in the TypeScript file that is named here and reaches Python by the compiler.

| Port (`src/integration/ports.ts`) | By hand in Python | Rule and its owner in TypeScript |
|---|---|---|
| `StateStorePort` | read a file, lock, write beside and rename, flush | which value is compared, `revisionOf` in `integration/node-ports.ts`; the shape of a state, `schema/validate.ts`; old fields, `interface/ext.ts` |
| `ClockPort` | the time as text; wait | what an instant is and what a clock that went back means, `integration/recover-rules.ts`, `lease.ts` |
| `IdPort` | a random id | which ids are good, `assertId` in `core/errors.ts` |
| `DigestPort` | sha256 of UTF-8 | the text that is digested, `common/adlc/canonical.ts` |
| `RunnerPort`, `ReceiptPort`, `facts` | a socket to a host program in lines of JSON | what each answer means, `integration/recover-rules.ts`, `ingest.ts`, `admission.ts` |

- `revisionOf` and the read of a `drive` state live in `node-ports.ts`, which imports `node:` modules and does not compile. I68-2 first tries to compile the files they call; when a rule can be had only by writing it again in Python, I68-2 stops and asks. It is not copied.
- Each port has a test against the Node port with the same table of inputs: the text of an instant, a digest of text outside ASCII, a lost race of two writers, a file that was cut off.
- The number and the size of the files by hand are in the manifest. A file of the wheel that is neither compiled nor in that list is refused.

## 4. Fixtures by group

"Case" is a row of `test/fixtures/adlc/cases.json` (311) or `launch-cases.json` (41). "On npm" is the installed package. All 352 are equal on the source tree and on compiled Python; that is the parity run, not a run of an artifact.

| Group of the issue | Shared cases that exist | On npm today | To write in I68-3 (public entries) | Python |
|---|---|---|---|---|
| State transitions | 45: `ingest` 29, `plan-launch` 16 | 0 | T1: an item from start to done in Kanban, Scrum and `drive` with `runIntegrated` | loop blocked by crabpot |
| Trusted evidence | 89: `report` 20, `report-direct` 17, `acceptance` 16, `standing` 13, `evidence-book` 10, `document` 7, `fails-kind` 6 | 0 | T2: `recordDispatch`, `recordSubject`, `acceptExecution`: good, forged, stale, of another artifact | can be written now |
| Failures | 27: `recover-step` | 0 | T3: `recoverIntegrated` after a lost receipt, an unreachable host, a crash after the intent | loop blocked by crabpot |
| Cancellation | 8: `grant-revoke` | 0 | T4: `cancelAttempt` before, during and after a run; `revokeGrant` | loop blocked by crabpot |
| Idempotence | in `ingest` (a receipt twice, thrice, late) and `ledger` | 0 | T5: two runners on one state file; the same receipt twice; one charge | loop blocked by crabpot |
| Budget and usage | 10: `ledger` | 0 | T6: measured, unknown and zero usage of a run, read from the state | loop blocked by crabpot |
| Profile resolution | 50: `plan` 14, `plan-book` 12, `profile` 11, `profile-text` 7, `brief-text` 6 | 25 | T7: `recordPlan` and `planOf` for the plan book and the brief | can be written now |
| Approval | 72: `authorization` 28, `grant` 27, `grant-effect` 10, `grant-expiry` 7 | 0 | T8: `requestEffect`, `answerPending`, `authorizeEffect`: yes, no, expired, used twice | loop blocked by crabpot |
| Promotion and rollback | 47: `candidate` 16, `promotion-book` 15, `loosened` 5, `version-set` 5, `profile-change` 3, `candidate-text` 2, `version-text` 1 | 19 | T9: baseline, candidate, approval, activation, `rollBack`, with `dryRun` and `impactView` | can be written now |
| Old states | none shared. `test/compat.test.ts` loads the states of 14 releases on Node, from the source | 0 | T10: each of them through `ex-workflow/adapters` | needs the store port (I68-2) |
| Contract version | 4: `negotiate` | 0 | in T1: a host that offers no known version starts nothing | loop blocked by crabpot |

- The sum is 352, of which 44 run on the installed package.
- T1, T3 to T6 and T8 need a host. The fake host is not exported and stays so: I68-3 compiles it from the commit as test support, as the case runners are compiled today. It proves behaviour, not enforcement.
- A scenario is data (steps and the state that is read afterwards) with a `why`, like the cases. Its answer is written before it is run, from the spec, and is the same file for both artifacts.
- F6 is how this spec reads "each executes the same portable contract fixtures". The driver puts this reading to the owner before #68 closes. I68-2 and I68-3 do not wait for it: the scenarios are needed either way.

## 5. Manifest

`scripts/adlc-build/manifest.mjs` writes one JSON file for one build and holds a stored one against the tree.

| Field | What |
|---|---|
| `commit`, `cleanTree` | the commit; a tree with a changed or untracked file is refused |
| `source` | the sha256 of each file of the closure, and one digest over that list |
| `lockfile` | sha256 of `pnpm-lock.yaml` |
| `versions` | contract version, fingerprint of the contract schema, digest of the profile schema (a profile format has no number of its own) |
| `tools` | Node, pnpm, platform; of the compiler: version, sha256 of the binary and of the helper |
| `artifacts[]` | name, file, sha256, digest of the source it was built from, each file with size and sha256, installed packages with licence, counts of the cases |

| Refused | Code |
|---|---|
| Changed or untracked file | `dirty-tree` |
| No pin for the platform; other bytes, version or helper | `unpinned-compiler`, `other-compiler` |
| Another pnpm than `packageManager` | `other-pnpm` |
| An artifact of another source; other bytes than the manifest says | `stale-artifact`, `changed-artifact` |
| Source, lockfile, versions or compiler are not what the tree gives | `changed-manifest` |
| No file, no licence inventory, another licence than MIT | `empty-artifact`, `no-licence`, `other-licence` |
| A file that is missing, an import of an unknown package | `missing-source`, `unknown-package` |

A binary whose digest is not the pinned one is not started. The manifest is not signed: it says what was built, and does not prove who built it.

## 6. The npm artifact

```
node scripts/adlc-build/npm.mjs --compiler <crabpot> --out <empty folder outside the repository>
node scripts/adlc-build/manifest.mjs <folder>/manifest.json --compiler <crabpot>
node --import tsx --test scripts/adlc-build/manifest.test.mjs scripts/adlc-build/npm.test.mjs
```

It needs the packages of the lockfile in the pnpm store, and no network. The tests are run by name: `pnpm test` collects `src` and `test` only.

1. Refuse a dirty tree, another pnpm, another compiler.
2. Two times: export the commit, install from the lockfile offline without scripts, `pnpm minify`, `npm pack`. The two tarballs must have one sha256.
3. Install the tarball offline and without scripts in an empty project with the locked dependencies. What is installed must be exactly the package, ex-flow and exsorted. So bantamkit and crabpot are not there.
4. Load the 16 entries with `import` and with `require`. For the 13 entries that `test/api-surface.json` lists the names must be the same; of `adapters`, `cli` and `types` only the load is checked. `exwf init` and `exwf status` run.
5. Run the shared cases. The case runner imports source files; each import becomes the same function of a public entry of the installed package, found by where it is declared, not by its name. A function that no entry exports becomes a stand-in that records the call, and the case does not count. A case is equal when it gives the recorded answer and the same bytes as the source tree.
6. Write the manifest and the tarball to the folder.

**Result** at `b3287fe` (macOS arm64, Node 26.13.0, pnpm 10.24.0, crabpot 1.0.0; 18 seconds): exit 3.

| What | Result |
|---|---|
| Two builds | one sha256, `6cd6183dbeb745ea318ce14e38361178035344dafd5f317b914e487bc95a6f65`, 224 files |
| Source | 286 files, digest `fe2dc9f94e937a2103424cb7a5a3680e6514cd455838031dce561e621c72e622` |
| Installed | ex-workflow 1.5.2, ex-flow 1.1.1, exsorted 1.2.3, all MIT |
| Entries | 16 of 16 load both ways |
| Shared cases on the installed package | **44 of 352 ran, 44 equal**; 308 did not run: the package does not export what they need |
| Parity from source at the same commit, Python 3.15.2 | 352 of 352 (311 and 41), hash seeds 0 and 4242 |

## 7. How a failure blocks

- A case with another answer, a missing row, another closure or two different builds end the program with exit 1 and **no manifest is written**. Without a manifest for the present source there is no artifact for F3, G4 and G6.
- Exit 3 writes a manifest with the counts. It is good for the work on #68 and not for its close: `cases.notPublic` must be 0, or each of its groups must have its scenarios of section 4 passed on both artifacts.
- A Python part that did not run is written `blocked by crabpot` with the refusal of the compiler. The close of #68 waits for it.
- A fault of the compiler goes to crabpot with a small sample. It is not repaired in the generated file or in a port.
- After any change of source, contract, profile or lockfile the stored manifest is refused, and the build and the cases run again.

## 8. Licences and provenance

- Allowed in an artifact: MIT (`LICENCES` in `pins.mjs`). Another licence is a decision of the owner.
- The tarball of the compiler for macOS arm64 has the sha512 that the npm registry gives; read on 2026-12-29. The registry's values for Linux are in `pins.mjs` too: I68-3 checks a download against them before it writes the sha256 of the binary.
- The packages of the lockfile are checked by pnpm against the integrity in it.
- No signature and no attestation: nothing is published. They belong to a release.

## 9. The next units

**I68-2, the Python artifact** (`scripts/adlc-build/python.mjs`, `python/`; 300k). Cut in two, the second starts after the first:

- **a** (150k): compile the entries that compile today (methodologies, `profiles`, the decision files) into one package; the wheel, two times the same bytes; install in an empty `venv` without index and without crabpot on the path; import each module; the 352 cases on the installed wheel; artifact `python` in the manifest, with the list of files by hand. The run loop is tried with the pinned compiler, and its refusal is recorded word for word.
- **b** (150k): the ports of section 3, each with its table against the Node port, and T10 (old states). Stop when a rule would have to be written twice.

**I68-3, both artifacts, both hosts, Linux** (`test/adlc-artifacts/`; 300k). Cut in three:

- **a** (120k): the scenarios T2, T7, T9, which need no loop, on both artifacts.
- **b** (100k): T1, T3 to T6, T8 on npm with the fake host from the commit; the same on Python when crabpot compiles the loop, until then `blocked by crabpot`.
- **c** (80k): Linux x64 and arm64 in Docker with checked pins; Node 18 and 22; the licence text of the helper; the commands of section 6 from an empty machine.

At the freeze after #62, #64 and #67: all of it again on that commit, and the manifest goes to #69.

**Out of scope:** publishing, a release, Windows for Python, a change of `src/`, `package.json` or the parity runner, a new public entry.
