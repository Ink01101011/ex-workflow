# B2 plan — canonical execution, evidence and accounting contract (ex-workflow #60)

Spec: `docs/adlc/specs/B2-spec.md` (binding). Decisions: design spec section 32 (task T1). Group plan: `docs/adlc/group-b-plan.md`.

Every task below carries complete code. The whole sequence was run once in a scratch worktree from `c135e21` before this plan was written: after each task `pnpm format:check && pnpm lint && pnpm check:layers && pnpm typecheck && pnpm schema:check && pnpm test` was green (646 → 721 tests), and `pnpm run ci` (including `minify`, `check:dist` and `size`) was green at the end with no size-budget change.

Working rules for every task (implementer):

- Worktree `/Users/kktest/Documents/Codex/adlc-wt/ex-workflow`, branch `feat/adlc`. Start from a clean tree at the previous task's commit (`git status --short` empty apart from ignored files).
- Copy the code exactly as given: same file names, same text. Do not rename files, add exports, edit other files or "improve" the code. If something in the plan is wrong, stop and report it instead of working around it.
- Write the test first and see it fail, then add the implementation and see it pass.
- Gates: the task's `verify` command. It ends with `pnpm run ci` (`pnpm format:check && pnpm lint && pnpm check:layers && pnpm typecheck && pnpm schema:check && pnpm test && pnpm minify && pnpm check:dist && pnpm size`), the repository's definition of green (there is no `.github/workflows`). `pnpm lint` may print existing warnings; it must print none for the files you add.
- Commit only the task's files with the message given, followed by a blank line and `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. The pre-commit hook runs format, lint, layers, typecheck, schema drift and tests; never use `--no-verify`. If the hook fails, fix the cause (usually a copy mistake) and commit again.
- Then `git push origin feat/adlc`. No pull request, no merge, no publish.
- Do not read `node_modules`, `dist`, lock files or secrets. Do not spawn subagents.

## Task map

| Task | Title | Requirements | Files |
|---|---|---|---|
| T1 | Design spec section 32: the B2 contract decisions | R20 (and records the decisions behind R1–R22) | `docs/superpowers/specs/2026-10-19-ex-workflow-design.md` |
| T2 | Contract types and the generated ADLC schema | R1, R2, R3, R4, R5 (schema), R6, R9, R21 | `src/common/adlc/types.ts`<br>`scripts/gen-schema.mjs`<br>`src/schema/types.ts`<br>`src/schema/adlc.test.ts`<br>`src/schema/generated.ts` |
| T3 | Contract version negotiation | R8 | `src/common/adlc/checked.ts`<br>`src/common/adlc/version.ts`<br>`src/common/adlc/version.test.ts` |
| T4 | Attempt state machine: pending, terminal, timeout, retry | R4, R12 | `src/common/adlc/attempt.ts`<br>`src/common/adlc/attempt.test.ts` |
| T5 | Budget ledger: reserve, reconcile, release, unique keys | R5, R11 | `src/common/adlc/ledger.ts`<br>`src/common/adlc/ledger.test.ts` |
| T6 | Usage to and from Accounting lines | R5, R17 | `src/common/adlc/usage.ts`<br>`src/common/adlc/usage.test.ts` |
| T7 | Fail-closed authorization grant check | R15 | `src/common/adlc/grant.ts`<br>`src/common/adlc/grant.test.ts` |
| T8 | Host execution report check | R1, R2, R10, R12, R13, R14 | `src/common/adlc/fixtures.ts`<br>`src/common/adlc/report.ts`<br>`src/common/adlc/report.test.ts` |
| T9 | Read contract documents: version first, then the generated schema | R5, R7, R8, R21 | `src/schema/adlc.ts`<br>`src/schema/adlc.test.ts` |
| T10 | Shared cross-runtime fixtures | R14, R16 (Node side; Python side gated on crabpot #27) | `test/fixtures/adlc/cases.json`<br>`test/adlc-fixtures.test.ts` |
| T11 | Contract boundary: purity, no reverse dependency, internal, legacy, fingerprint | R9, R17, R18, R19, R21, R22 (Node side) | `test/adlc-boundary.test.ts`<br>`test/fixtures/adlc/schema-fingerprint.json` |

Order: T1 → T2 → … → T11, strictly sequential (each task builds on the files of the previous ones). Each task is followed by its reviewer unit; B2-REV reviews the whole issue at the end.

## T1 — Design spec section 32: the B2 contract decisions

Requirements: R20 (and records the decisions behind R1–R22).

Files: `docs/superpowers/specs/2026-10-19-ex-workflow-design.md` (append only).

**Failing check first.** Run:

```
grep -c "Trusted host enforcement limit" docs/superpowers/specs/2026-10-19-ex-workflow-design.md
```

It prints `0` (exit 1): the section does not exist yet.

**Implementation.** Append the block below to the END of `docs/superpowers/specs/2026-10-19-ex-workflow-design.md`, after the last line of section 31 (the file ends with section 31's **Out of scope** paragraph). The block starts with an empty line. Do not change any other line of the file.

````markdown

## 32. Experimental ADLC execution, evidence and accounting contract (B2, #60)

Date: 2026-12-18. Branch `feat/adlc`. Status: experimental and internal, for owner review with the ADLC group B pull request. Input: [ADLC B2 (#60)](https://github.com/Ink01101011/ex-workflow/issues/60), the charter in section 31 and the A2 audit ([bantamkit #373](https://github.com/Ink01101011/bantamkit/issues/373)). The requirements and their proofs are in `docs/adlc/specs/B2-spec.md`; this section records the decisions. No entry point, export, CLI command, `state.json` field, schema document, event kind, error code or size budget changes.

| Topic | Decision |
|---|---|
| Placement | The contract lives in `src/common/adlc/` (types, `checked`, `version`, `attempt`, `ledger`, `usage`, `grant`, `report`) and its structural reader in `src/schema/adlc.ts`. `common`, not `core`: it reuses `independenceConflicts` from `src/common/independence.ts`, which `core` may not import, and the kernel stays untouched so standalone mode cannot regress. No entry point exports it: a new entry point is an owner decision under section 31.2 and CONTRIBUTING §5, proposed by group C. |
| Reuse | `ExecutionEvidence` extends `Evidence`; `DispatchEnvelope.brief` is the existing `Brief`; `ExecutionReport.handoff` is the existing `Handoff`; `usageToAccounting` writes the existing `Accounting` line (`estimate: true` for estimated usage) and `usageFromAccounting` reads one back. No business rule is restated. |
| Identity | `runId` (one state lineage), `dispatchId` (one engine decision to hand an item to a role; rework issues a new one), `itemId`, `attemptId` (one host execution; a retry is a new `attemptId` under the same `dispatchId`), `role`, `actor`. Ids match the `assertId` alphabet, so the accounting key `<runId>/<dispatchId>/<attemptId>` is unambiguous. |
| Revisions and digests | `workflowRevision`, `profileRevision` and `inputDigest` bind a dispatch; evidence carries an exact `commit` (40 or 64 hex), `artifactDigest` and optional `harnessDigest` (`sha256:<64 hex>`). The trusted host computes every digest; the engine compares strings and never hashes (as for context snapshots in section 27). |
| Schema | Generated from `src/common/adlc/types.ts` by a new `ADLC` group in `scripts/gen-schema.mjs` into `ADLC_DEFINITIONS` in `src/schema/generated.ts`; `pnpm schema:check` catches drift. Formats are `@pattern` / `@minimum` tags on the type aliases, so the generated schema carries them. `src/schema/index.ts` does not serve it. `test/fixtures/adlc/schema-fingerprint.json` pins the SHA-256 of the definitions for both runtimes. |
| Tuples | `Brief` reaches `ContextAssumption.source.lines: [number, number]`, which the generator emits with `minItems` / `maxItems`. `JsonSchema` gains both as annotations only: the validator ignores them, like `deprecated`, because enforcing them grows the `schema` bundle past its budget and raising a budget is an owner decision. A wrong-length `lines` tuple therefore passes a structural read. |
| Versioning | `contractVersion` is an integer major; the engine writes `CONTRACT_VERSION` 1 and reads `SUPPORTED_CONTRACT_VERSIONS` [1]. Negotiation picks the highest common version and never downgrades; a document's version is checked before its shape (`unknown-schema`). The schema is closed (`additionalProperties: false`), so any shape change either bumps the major or updates every reader in the same release; the fingerprint makes that a conscious change. |
| Results | `AttemptResult` is `succeeded`, `failed` or `inconclusive`; `completed` requires one and no other state carries one. Inconclusive never counts as a pass. |
| Attempt states | Pending: `issued`, `running`. Terminal: `completed`, `timed-out`, `cancelled`, `crashed`; none has a successor. `issued` → `running`, `cancelled`, `timed-out`; `running` → `completed`, `timed-out`, `cancelled`, `crashed`. Timeout is `now >= deadlineAt` with an injected `now`. A retry follows only `timed-out` or `crashed`; `cancelled` ends the dispatch; a `failed` or `inconclusive` completion is reworked through a new dispatch. A repeated pending state in a report is a heartbeat. |
| Usage | `actual`, `estimated` (with a `basis`) or `unknown` (no figures at all; the schema refuses even `0`). `usageToAccounting` writes no line for `unknown`. |
| Budget ledger | `reserve` holds tokens under a unique key (a second reserve of the key is `duplicate-usage`); `reconcile` charges once (a second is `duplicate-usage`); `unknown` usage charges the whole reservation and is counted in `ledgerTotals().unknown`, never read as 0; `release` returns an unused reservation, and a receipt that arrives after a release is still charged (the A2 finding: a cancel marker must not hide real consumption); a reconciled line cannot be released. The ledger reconciles tokens; the reserved wall clock is recorded, not reconciled. |
| Provenance | `host` (with a `hostId`), `agent` (self-report) or `legacy` (written before this contract). Only `host` provenance from a host in the injected trusted list is attestation. Actual usage must come from the reporting host; every evidence entry must be host-attested; a verifier must be on a trusted host and must not be the worker (`independenceConflicts`). The agent's claims stay in `handoff` and are never read as attestation. |
| Rejections | Checks return `Checked<T>` (`{ ok, value }` or `{ ok: false, rejections }`) and never throw on bad input, so the contract is transport-neutral and adds no `ErrorCode`. Codes: `unknown-schema`, `invalid-shape`, `wrong-dispatch`, `wrong-attempt`, `forged-attestation`, `wrong-artifact`, `stale-evidence`, `duplicate-usage`, `unsupported-transition`, `unknown-key`, `grant-denied`. Every rejection is listed, not only the first. |
| Stale evidence | Evidence from another attempt (an earlier attempt or a dispatch before rework) or for a commit other than the expected one is `stale-evidence`; for another artifact it is `wrong-artifact`. This is the contract-level twin of `freshEvidence` (section 26), which keeps ordering state evidence by events. |
| Authorization grant | `grantId`, `resource`, `action`, `actor`, `attempt`, `workflowRevision`, `issuedBy`, `issuedAt`, `expiresAt`, `use` (`once` or `attempt`). `checkGrant` fails closed: any mismatch, `now` before `issuedAt` or at/after `expiresAt`, or a `once` grant whose id the host already consumed (replay) is `grant-denied`. An `attempt` grant is idempotent within its attempt until it expires. C5 owns the issuing decision and policy, C1 the host enforcement. |
| Shared fixtures | `test/fixtures/adlc/cases.json` holds one base document set and cases that edit it by JSON pointer; `test/adlc-fixtures.test.ts` runs them on Node. The Python side runs the same file through the core generated by crabpot once [crabpot #27](https://github.com/Ink01101011/crabpot/issues/27) (B3) lands; it is never hand-ported. |
| Trusted host enforcement limit | The engine checks the consistency of what a trusted host reports: ids, digests, revisions, provenance labels, the trusted host list, grant fields and times. It cannot detect a compromised or lying trusted host, cannot tell that a digest matches any bytes, cannot enforce a grant (the host does), cannot see a side effect the host did not observe, and takes the injected `now` as given. In B2 a host id is trusted because the operator configures it, not because a signature proves it; transport authentication and receipt signing belong to C1 and C2. |
| Out of scope | Host adapters, any bantamkit import or port binding, a new entry point or public export, `state.json` changes, CLI commands, publication, production rollout, automatic user-state migration, the Python run of the shared fixtures (gated on crabpot #27), and enforcing tuple lengths in the validator. |
````

**Verify** (must exit 0):

```
grep -q "^## 32. Experimental ADLC execution, evidence and accounting contract (B2, #60)$" docs/superpowers/specs/2026-10-19-ex-workflow-design.md && grep -q "Trusted host enforcement limit" docs/superpowers/specs/2026-10-19-ex-workflow-design.md && pnpm run ci
```

**Commit message:**

```
docs(spec): add section 32, ADLC B2 contract decisions (#60)

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
```

## T2 — Contract types and the generated ADLC schema

Requirements: R1, R2, R3, R4, R5 (schema), R6, R9, R21.

Files: `src/common/adlc/types.ts` (new); `scripts/gen-schema.mjs` (edit); `src/schema/types.ts` (edit: two optional annotation fields); `src/schema/adlc.test.ts` (new); `src/schema/generated.ts` (regenerated by `pnpm schema:gen`, never hand-edited).

This task touches four hand-edited files plus the generated one: the generator, its input, the `JsonSchema` type its output must satisfy and the test cannot be split without a red commit (ruling in `.shiftwork/reports/B2-SP.md`).

**1. Failing test first.** Create `src/schema/adlc.test.ts`:

````ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { ADLC_DEFINITIONS } from "./generated.ts";
import * as schemaEntry from "./index.ts";

test("the ADLC schema is generated from src/common/adlc/types.ts and reuses the core types", () => {
  for (const name of [
    "DispatchEnvelope",
    "ExecutionReport",
    "Brief",
    "Handoff",
    "AuthorizationGrant",
  ])
    assert.ok(Object.hasOwn(ADLC_DEFINITIONS, name), name);
  // ExecutionEvidence extends Evidence: every Evidence property is present
  const evidence = ADLC_DEFINITIONS.ExecutionEvidence?.properties ?? {};
  for (const k of ["kind", "ref", "by", "at", "data", "attemptId", "commit", "artifactDigest"])
    assert.ok(Object.hasOwn(evidence, k), k);
});

test("unknown usage has no token figures in the schema", () => {
  const branches = ADLC_DEFINITIONS.Usage?.anyOf ?? [];
  const unknown = branches.find((b) => b.properties?.kind?.const === "unknown");
  assert.ok(unknown);
  assert.equal(unknown.additionalProperties, false);
  assert.ok(!Object.hasOwn(unknown.properties ?? {}, "tokensIn"));
});

test("the public schema entry does not serve the experimental contract", () => {
  assert.ok(!Object.keys(schemaEntry).some((k) => /adlc|dispatch|execution/i.test(k)));
});
````

Run `pnpm exec tsx --test src/schema/adlc.test.ts`. It fails: `ADLC_DEFINITIONS` does not exist in `generated.ts` (an import of an undefined binding / `TypeError`).

**2. Contract types.** Create `src/common/adlc/types.ts`:

````ts
// ADLC B2 (ex-workflow #60): the canonical execution, evidence and accounting contract between the
// pure engine and a trusted host. Experimental and internal: no entry point exports it (spec §32).
// The JSON Schema in src/schema/generated.ts (ADLC_DEFINITIONS) is generated from this file.
import type { Brief, Evidence, Handoff } from "../../core/types.ts";

/**
 * A content digest computed by the trusted host; the engine compares digests, it never hashes.
 * @pattern ^sha256:[0-9a-f]{64}$
 */
export type Digest = string;
/**
 * An exact Git commit: 40 hex (SHA-1) or 64 hex (SHA-256).
 * @pattern ^([0-9a-f]{40}|[0-9a-f]{64})$
 */
export type CommitId = string;
/**
 * A UTC timestamp, ISO 8601 with milliseconds, as `nowOf` writes it.
 * @pattern ^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$
 */
export type Timestamp = string;
/**
 * An id as `assertId` accepts it (letters, digits, `.`, `_`, `-`); never contains `/`.
 * @pattern ^[A-Za-z0-9][A-Za-z0-9._-]*$
 */
export type ContractId = string;

/**
 * A non-negative measured or reserved quantity (tokens, milliseconds).
 * @minimum 0
 */
export type Count = number;

/** Which execution a document is about. A retry is a new `attemptId` under the same `dispatchId`. */
export interface AttemptRef {
  /** One workflow run (one state lineage). */
  runId: ContractId;
  /** One engine decision to hand `itemId` to a role; rework issues a new dispatch. */
  dispatchId: ContractId;
  itemId: ContractId;
  /** One host execution of the dispatch. */
  attemptId: ContractId;
}
/** An attempt and who runs it. */
export interface AttemptIdentity extends AttemptRef {
  role: ContractId;
  /** The executing agent, as the host identifies it. */
  actor: string;
}
/** What the dispatch was decided against. */
export interface ContractRevisions {
  /** The engine state the dispatch was decided on (e.g. `seq:<last event seq>`). */
  workflowRevision: string;
  /** The methodology/profile configuration revision. */
  profileRevision: string;
  /** The host's digest of the canonical brief. */
  inputDigest: Digest;
}

/** Who stated a fact. Only `host` from a trusted host id is attestation; `agent` is a self-report. */
export type Provenance =
  | { source: "host"; hostId: string }
  | { source: "agent"; actor: string }
  /** recorded by a release before this contract; history, never attestation */
  | { source: "legacy" };

/** Resource use of one attempt. `unknown` has no figures at all: it is never read as 0. */
export type Usage =
  | {
      kind: "actual";
      tokensIn: Count;
      tokensOut: Count;
      durationMs: Count;
      model: string;
      provenance: Provenance;
    }
  | {
      kind: "estimated";
      tokensIn: Count;
      tokensOut: Count;
      durationMs: Count;
      model: string;
      provenance: Provenance;
      /** how the estimate was made */
      basis: string;
    }
  | { kind: "unknown"; reason: string; model?: string; provenance: Provenance };

/** The classified outcome of a completed attempt or of one evidence check. Inconclusive never passes. */
export type AttemptResult = "succeeded" | "failed" | "inconclusive";
/** Attempt states before an outcome is known. */
export type PendingAttemptState = "issued" | "running";
/** Attempt states that end the attempt; none has a successor. */
export type TerminalAttemptState = "completed" | "timed-out" | "cancelled" | "crashed";
export type AttemptState = PendingAttemptState | TerminalAttemptState;

export type ErrorClass =
  | "timeout"
  | "cancelled"
  | "crash"
  | "tool-error"
  | "policy-denied"
  | "budget-exhausted"
  | "infrastructure";
export interface ErrorClassification {
  class: ErrorClass;
  retryable: boolean;
  message: string;
}

/** The host-bound identity of whoever verified an artifact. */
export interface VerifierIdentity {
  actor: string;
  role: ContractId;
  hostId: string;
}

/** `Evidence` bound to an attempt, an exact commit and an artifact digest by the host. */
export interface ExecutionEvidence extends Evidence {
  attemptId: ContractId;
  commit: CommitId;
  artifactDigest: Digest;
  /** digest of the harness (test runner, probe) that produced the result */
  harnessDigest?: Digest;
  result: AttemptResult;
  provenance: Provenance;
  verifier?: VerifierIdentity;
}

/**
 * Permission for one action on one resource within one attempt. Fail closed: anything that does not
 * match exactly, has expired or was already consumed (`use: "once"`) is denied.
 */
export interface AuthorizationGrant {
  grantId: ContractId;
  /** e.g. `git:owner/repo#branch` */
  resource: string;
  /** e.g. `git.push` */
  action: string;
  actor: string;
  attempt: AttemptRef;
  /** the workflow revision the grant was decided on */
  workflowRevision: string;
  /** the engine decision or approver that issued it */
  issuedBy: string;
  issuedAt: Timestamp;
  expiresAt: Timestamp;
  /** `once`: consumed by its first use; `attempt`: reusable until it expires, within its attempt */
  use: "once" | "attempt";
}
/** What the host asks to do, checked against a grant. */
export interface AuthorizationRequest {
  resource: string;
  action: string;
  actor: string;
  attempt: AttemptRef;
  workflowRevision: string;
}

/** Tokens and wall clock held for one attempt before it runs. */
export interface BudgetReservation {
  /** `accountingKey(attempt)`: unique per attempt */
  key: string;
  tokens: Count;
  wallclockMs: Count;
}

/** Engine → host: run this attempt. */
export interface DispatchEnvelope {
  contractVersion: number;
  kind: "dispatch";
  identity: AttemptIdentity;
  revisions: ContractRevisions;
  brief: Brief;
  reservation: BudgetReservation;
  grants: AuthorizationGrant[];
  issuedAt: Timestamp;
  /** the attempt times out at this instant (checked with an injected `now`) */
  deadlineAt?: Timestamp;
}

/** Host → engine: what the host observed about an attempt. The handoff inside is the agent's untrusted report. */
export interface ExecutionReport {
  contractVersion: number;
  kind: "execution-report";
  identity: AttemptIdentity;
  inputDigest: Digest;
  reportedBy: { hostId: string };
  state: AttemptState;
  /** required when `state` is `completed`, absent otherwise */
  result?: AttemptResult;
  error?: ErrorClassification;
  usage: Usage;
  startedAt?: Timestamp;
  endedAt?: Timestamp;
  observedAt: Timestamp;
  evidence: ExecutionEvidence[];
  handoff?: Handoff;
}

/** Why the contract refused a document, a transition, a grant or a ledger operation. */
export type RejectionCode =
  | "unknown-schema"
  | "invalid-shape"
  | "wrong-dispatch"
  | "wrong-attempt"
  | "forged-attestation"
  | "wrong-artifact"
  | "stale-evidence"
  | "duplicate-usage"
  | "unsupported-transition"
  | "unknown-key"
  | "grant-denied";
export interface Rejection {
  code: RejectionCode;
  /** JSON pointer to the offending value ("/" for the whole input) */
  path: string;
  message: string;
}
/** Every contract check answers with a value or the full list of rejections; it never throws on bad input. */
export type Checked<T> = { ok: true; value: T } | { ok: false; rejections: Rejection[] };
````

**3. `JsonSchema` annotation fields.** In `src/schema/types.ts` replace

````ts
  items?: JsonSchema;
  anyOf?: JsonSchema[];
````

with

````ts
  items?: JsonSchema;
  /** annotation only (a fixed-length tuple such as `[number, number]`); the validator ignores it */
  minItems?: number;
  /** annotation only (a fixed-length tuple such as `[number, number]`); the validator ignores it */
  maxItems?: number;
  anyOf?: JsonSchema[];
````

(`Brief` reaches `ContextAssumption.source.lines: [number, number]`, which the generator emits with `minItems`/`maxItems`; the validator deliberately ignores them, design spec §32 "Tuples". Do NOT change `src/schema/validate.ts`: enforcing them breaks the `schema` size budget.)

**4. Generator group.** In `scripts/gen-schema.mjs` replace

````js
  { name: "EXPERIMENTATION", path: "src/methodologies/experimentation/config.ts", types: ["ExperimentationConfig"] },
];
````

with

````js
  { name: "EXPERIMENTATION", path: "src/methodologies/experimentation/config.ts", types: ["ExperimentationConfig"] },
  // ADLC B2 contract (spec §32): experimental and internal, not served by src/schema/index.ts
  { name: "ADLC", path: "src/common/adlc/types.ts", types: ["DispatchEnvelope", "ExecutionReport"] },
];
````

and replace

````js
    "// GENERATED by scripts/gen-schema.mjs from src/core/types.ts and methodology config.ts files.",
````

with

````js
    "// GENERATED by scripts/gen-schema.mjs from src/core/types.ts, methodology config.ts files and src/common/adlc/types.ts.",
````

**5. Generate.** Run `pnpm schema:gen`. It rewrites `src/schema/generated.ts`: line 1 (the header) changes and an `export const ADLC_DEFINITIONS` block of about 1,300 lines is appended after `EXPERIMENTATION_DEFINITIONS`; no other existing line changes (`git diff --stat src/schema/generated.ts` shows about 1,315 insertions and 1 deletion). Commit the generated file as written.

**Verify** (must exit 0):

```
pnpm exec tsx --test src/schema/adlc.test.ts && pnpm run ci
```

**Commit message:**

```
feat(adlc): add the contract types and generate their schema (#60)

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
```

## T3 — Contract version negotiation

Requirements: R8.

Files: `src/common/adlc/checked.ts` (new); `src/common/adlc/version.ts` (new); `src/common/adlc/version.test.ts` (new).

**1. Failing test first.** Create `src/common/adlc/version.test.ts`:

````ts
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  CONTRACT_VERSION,
  SUPPORTED_CONTRACT_VERSIONS,
  checkContractVersion,
  negotiateContractVersion,
} from "./version.ts";

test("the engine writes version 1 and reads only version 1", () => {
  assert.equal(CONTRACT_VERSION, 1);
  assert.deepEqual(SUPPORTED_CONTRACT_VERSIONS, [1]);
  assert.ok(Object.isFrozen(SUPPORTED_CONTRACT_VERSIONS));
});

test("negotiation picks the highest common version", () => {
  assert.deepEqual(negotiateContractVersion([1]), { ok: true, value: 1 });
  assert.deepEqual(negotiateContractVersion([3, 1, 2]), { ok: true, value: 1 });
  assert.deepEqual(negotiateContractVersion([1, 2], [1, 2]), { ok: true, value: 2 });
});

test("negotiation with no common version is unknown-schema, never a downgrade", () => {
  for (const offered of [[], [2], [0], [1.5]]) {
    const r = negotiateContractVersion(offered);
    assert.equal(r.ok, false);
    if (!r.ok)
      assert.deepEqual(
        r.rejections.map((x) => x.code),
        ["unknown-schema"],
      );
  }
});

test("a document version outside the supported list is unknown-schema", () => {
  assert.deepEqual(checkContractVersion(1), { ok: true, value: 1 });
  for (const v of [2, 0, "1", undefined, null, 1.1]) {
    const r = checkContractVersion(v);
    assert.equal(r.ok, false);
    if (!r.ok) {
      assert.equal(r.rejections[0]?.code, "unknown-schema");
      assert.equal(r.rejections[0]?.path, "/contractVersion");
    }
  }
});
````

Run `pnpm exec tsx --test src/common/adlc/version.test.ts`. It fails: it cannot find the module under test.

**2. Implementation.** Create `src/common/adlc/checked.ts`:

````ts
import type { Checked, Rejection, RejectionCode } from "./types.ts";

/** A passing contract check. */
export const accept = <T>(value: T): Checked<T> => ({ ok: true, value });

/** A failing contract check with one or more rejections; an empty list is a programming error. */
export function refuse<T = never>(rejections: Rejection[]): Checked<T> {
  if (rejections.length === 0) throw new TypeError("refuse: no rejection given");
  return { ok: false, rejections };
}

/** One rejection; `path` is a JSON pointer ("/" for the whole input). */
export const rejection = (code: RejectionCode, path: string, message: string): Rejection => ({
  code,
  path: path === "" ? "/" : path,
  message,
});
````

**3. Implementation.** Create `src/common/adlc/version.ts`:

````ts
import { accept, refuse, rejection } from "./checked.ts";
import type { Checked } from "./types.ts";

/** The contract major version this engine writes. */
export const CONTRACT_VERSION = 1;
/** Every contract major version this engine reads, ascending. */
export const SUPPORTED_CONTRACT_VERSIONS: readonly number[] = Object.freeze([1]);

/**
 * Picks the highest version both sides speak. `offered` is the peer's list (any order); a peer
 * that offers nothing this engine supports is refused with `unknown-schema`, never downgraded.
 */
export function negotiateContractVersion(
  offered: readonly number[],
  supported: readonly number[] = SUPPORTED_CONTRACT_VERSIONS,
): Checked<number> {
  const common = offered.filter((v) => Number.isInteger(v) && supported.includes(v));
  if (common.length === 0)
    return refuse([
      rejection(
        "unknown-schema",
        "/",
        `no common contract version: peer offers [${offered.join(", ")}], engine supports [${supported.join(", ")}]`,
      ),
    ]);
  return accept(Math.max(...common));
}

/** Refuses a document whose `contractVersion` this engine does not read. */
export function checkContractVersion(
  version: unknown,
  supported: readonly number[] = SUPPORTED_CONTRACT_VERSIONS,
): Checked<number> {
  if (typeof version === "number" && Number.isInteger(version) && supported.includes(version))
    return accept(version);
  return refuse([
    rejection(
      "unknown-schema",
      "/contractVersion",
      `contract version ${JSON.stringify(version)} is not one of [${supported.join(", ")}]`,
    ),
  ]);
}
````

`checked.ts` holds the `Checked<T>` constructors every later contract module uses.

**Verify** (must exit 0):

```
pnpm exec tsx --test src/common/adlc/version.test.ts && pnpm run ci
```

**Commit message:**

```
feat(adlc): add contract version negotiation (#60)

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
```

## T4 — Attempt state machine: pending, terminal, timeout, retry

Requirements: R4, R12.

Files: `src/common/adlc/attempt.ts` (new); `src/common/adlc/attempt.test.ts` (new).

**1. Failing test first.** Create `src/common/adlc/attempt.test.ts`:

````ts
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  expireAttempt,
  isTerminal,
  issueAttempt,
  retryAttempt,
  transitionAttempt,
  type AttemptRecord,
} from "./attempt.ts";
import type { AttemptState, Checked } from "./types.ts";

const T0 = "2026-12-18T00:00:00.000Z";
const T1 = "2026-12-18T00:01:00.000Z";
const T2 = "2026-12-18T00:02:00.000Z";
const ref = { runId: "run-1", dispatchId: "d-1", itemId: "T-1", attemptId: "a-1" };

const value = <T>(r: Checked<T>): T => {
  assert.equal(r.ok, true, JSON.stringify(r));
  return (r as { value: T }).value;
};
const codes = (r: Checked<unknown>) => (r.ok ? [] : r.rejections.map((x) => x.code));
const at = (state: AttemptState): AttemptRecord => ({ ref, state, at: T0 });

test("issued -> running -> completed with a result, inconclusive included", () => {
  const issued = issueAttempt(ref, T0);
  assert.deepEqual(issued, { ref, state: "issued", at: T0 });
  const running = value(transitionAttempt(issued, "running", T1));
  for (const result of ["succeeded", "failed", "inconclusive"] as const)
    assert.deepEqual(value(transitionAttempt(running, "completed", T2, result)), {
      ref,
      state: "completed",
      result,
      at: T2,
    });
});

test("completed needs a result and no other state takes one", () => {
  assert.deepEqual(codes(transitionAttempt(at("running"), "completed", T1)), ["invalid-shape"]);
  assert.deepEqual(codes(transitionAttempt(at("running"), "crashed", T1, "failed")), [
    "invalid-shape",
  ]);
});

test("pending and terminal states: every terminal state refuses every move", () => {
  const all: AttemptState[] = [
    "issued",
    "running",
    "completed",
    "timed-out",
    "cancelled",
    "crashed",
  ];
  assert.deepEqual(all.filter(isTerminal), ["completed", "timed-out", "cancelled", "crashed"]);
  for (const from of all.filter(isTerminal))
    for (const to of all)
      assert.deepEqual(codes(transitionAttempt(at(from), to, T1, "succeeded")), [
        "unsupported-transition",
      ]);
});

test("unsupported transitions from pending states", () => {
  assert.deepEqual(codes(transitionAttempt(at("issued"), "completed", T1, "succeeded")), [
    "unsupported-transition",
  ]);
  assert.deepEqual(codes(transitionAttempt(at("issued"), "crashed", T1)), [
    "unsupported-transition",
  ]);
  assert.deepEqual(codes(transitionAttempt(at("running"), "issued", T1)), [
    "unsupported-transition",
  ]);
  for (const to of ["cancelled", "timed-out"] as const) {
    assert.equal(transitionAttempt(at("issued"), to, T1).ok, true);
    assert.equal(transitionAttempt(at("running"), to, T1).ok, true);
  }
});

test("timeout is decided by the injected now only", () => {
  const running = at("running");
  assert.equal(expireAttempt(running, T1, T0), running);
  assert.equal(expireAttempt(running, undefined, T2), running);
  assert.deepEqual(expireAttempt(running, T1, T1), { ref, state: "timed-out", at: T1 });
  assert.deepEqual(expireAttempt(at("issued"), T1, T2), { ref, state: "timed-out", at: T2 });
  const done: AttemptRecord = { ref, state: "completed", result: "succeeded", at: T0 };
  assert.equal(expireAttempt(done, T1, T2), done);
  // same inputs, same output
  assert.deepEqual(expireAttempt(running, T1, T2), expireAttempt(running, T1, T2));
});

test("retry: only after timed-out or crashed, under a new attempt id of the same dispatch", () => {
  for (const state of ["timed-out", "crashed"] as const)
    assert.deepEqual(value(retryAttempt(at(state), "a-2", T1)), {
      ref: { ...ref, attemptId: "a-2" },
      state: "issued",
      at: T1,
    });
  for (const state of ["issued", "running", "completed", "cancelled"] as const)
    assert.deepEqual(codes(retryAttempt(at(state), "a-2", T1)), ["unsupported-transition"]);
  assert.deepEqual(codes(retryAttempt(at("crashed"), "a-1", T1)), ["wrong-attempt"]);
});
````

Run `pnpm exec tsx --test src/common/adlc/attempt.test.ts`. It fails: it cannot find the module under test.

**2. Implementation.** Create `src/common/adlc/attempt.ts`:

````ts
import { accept, refuse, rejection } from "./checked.ts";
import type {
  AttemptRef,
  AttemptResult,
  AttemptState,
  Checked,
  TerminalAttemptState,
  Timestamp,
} from "./types.ts";

/** The engine's view of one attempt. */
export interface AttemptRecord {
  ref: AttemptRef;
  state: AttemptState;
  /** set only when `state` is `completed` */
  result?: AttemptResult;
  /** when the record last changed */
  at: Timestamp;
}

const TERMINAL: readonly TerminalAttemptState[] = [
  "completed",
  "timed-out",
  "cancelled",
  "crashed",
];
/** Allowed successors of each state. A terminal state has none. */
const NEXT: Readonly<Record<AttemptState, readonly AttemptState[]>> = {
  issued: ["running", "cancelled", "timed-out"],
  running: ["completed", "timed-out", "cancelled", "crashed"],
  completed: [],
  "timed-out": [],
  cancelled: [],
  crashed: [],
};
/** Terminal states after which the same dispatch may run again under a new attempt id. */
const RETRYABLE: readonly AttemptState[] = ["timed-out", "crashed"];

export const isTerminal = (state: AttemptState): state is TerminalAttemptState =>
  (TERMINAL as readonly string[]).includes(state);

/** A new attempt of a dispatch, in state `issued`. */
export const issueAttempt = (ref: AttemptRef, at: Timestamp): AttemptRecord => ({
  ref: { ...ref },
  state: "issued",
  at,
});

/**
 * Moves an attempt to `to`. `completed` needs a `result`; any other state refuses one. A move that the
 * table does not allow (from a terminal state, or backwards) is `unsupported-transition`.
 */
export function transitionAttempt(
  record: AttemptRecord,
  to: AttemptState,
  at: Timestamp,
  result?: AttemptResult,
): Checked<AttemptRecord> {
  if (!NEXT[record.state].includes(to))
    return refuse([
      rejection(
        "unsupported-transition",
        "/state",
        `attempt "${record.ref.attemptId}" cannot move from ${record.state} to ${to}`,
      ),
    ]);
  if ((to === "completed") !== (result !== undefined))
    return refuse([
      rejection(
        "invalid-shape",
        "/result",
        to === "completed"
          ? `completing attempt "${record.ref.attemptId}" needs a result`
          : `a ${to} attempt carries no result`,
      ),
    ]);
  return accept({ ref: record.ref, state: to, ...(result ? { result } : {}), at });
}

/** Times a pending attempt out once `now` reaches `deadlineAt`; otherwise returns it unchanged. Pure: `now` is injected. */
export function expireAttempt(
  record: AttemptRecord,
  deadlineAt: Timestamp | undefined,
  now: Timestamp,
): AttemptRecord {
  if (deadlineAt === undefined || isTerminal(record.state) || now < deadlineAt) return record;
  return { ref: record.ref, state: "timed-out", at: now };
}

/**
 * The next attempt of the same dispatch after a timeout or a crash. A cancelled dispatch stays
 * cancelled, a completed one is reworked through a new dispatch, and a pending one cannot be retried.
 */
export function retryAttempt(
  previous: AttemptRecord,
  attemptId: string,
  at: Timestamp,
): Checked<AttemptRecord> {
  if (!RETRYABLE.includes(previous.state))
    return refuse([
      rejection(
        "unsupported-transition",
        "/state",
        `attempt "${previous.ref.attemptId}" is ${previous.state}; only a timed-out or crashed attempt is retried`,
      ),
    ]);
  if (attemptId === previous.ref.attemptId)
    return refuse([
      rejection(
        "wrong-attempt",
        "/attemptId",
        `a retry needs a new attempt id, not "${attemptId}"`,
      ),
    ]);
  return accept(issueAttempt({ ...previous.ref, attemptId }, at));
}
````

**Verify** (must exit 0):

```
pnpm exec tsx --test src/common/adlc/attempt.test.ts && pnpm run ci
```

**Commit message:**

```
feat(adlc): add the attempt state machine (#60)

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
```

## T5 — Budget ledger: reserve, reconcile, release, unique keys

Requirements: R5, R11.

Files: `src/common/adlc/ledger.ts` (new); `src/common/adlc/ledger.test.ts` (new).

**1. Failing test first.** Create `src/common/adlc/ledger.test.ts`:

````ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { accountingKey, ledgerTotals, reconcile, release, reserve, type Ledger } from "./ledger.ts";
import type { Checked, Usage } from "./types.ts";

const T0 = "2026-12-18T00:00:00.000Z";
const T1 = "2026-12-18T00:01:00.000Z";
const host = { source: "host", hostId: "host-1" } as const;
const actual = (tokensIn: number, tokensOut: number): Usage => ({
  kind: "actual",
  tokensIn,
  tokensOut,
  durationMs: 10,
  model: "m",
  provenance: host,
});
const unknown: Usage = {
  kind: "unknown",
  reason: "host crashed before the usage report",
  provenance: host,
};
const empty: Ledger = { lines: {} };
const key = accountingKey({ runId: "run-1", dispatchId: "d-1", itemId: "T-1", attemptId: "a-1" });

const value = <T>(r: Checked<T>): T => {
  assert.equal(r.ok, true, JSON.stringify(r));
  return (r as { value: T }).value;
};
const codes = (r: Checked<unknown>) => (r.ok ? [] : r.rejections.map((x) => x.code));
const reserved = () => value(reserve(empty, { key, tokens: 1000, wallclockMs: 60000 }, T0));

test("the accounting key is unique per attempt: run, dispatch and attempt", () => {
  assert.equal(key, "run-1/d-1/a-1");
  const retry = accountingKey({
    runId: "run-1",
    dispatchId: "d-1",
    itemId: "T-1",
    attemptId: "a-2",
  });
  assert.notEqual(retry, key);
});

test("reserve holds tokens once per key", () => {
  const l = reserved();
  assert.deepEqual(l.lines[key], { key, reserved: 1000, status: "reserved", charged: 0, at: T0 });
  assert.deepEqual(ledgerTotals(l), { held: 1000, charged: 0, unknown: 0 });
  assert.deepEqual(codes(reserve(l, { key, tokens: 5, wallclockMs: 0 }, T1)), ["duplicate-usage"]);
  assert.deepEqual(codes(reserve(empty, { key, tokens: -1, wallclockMs: 0 }, T0)), [
    "invalid-shape",
  ]);
});

test("reconcile charges actual usage once; a second usage for the key is duplicate-usage", () => {
  const l = value(reconcile(reserved(), key, actual(300, 200), T1));
  assert.deepEqual(ledgerTotals(l), { held: 0, charged: 500, unknown: 0 });
  assert.deepEqual(codes(reconcile(l, key, actual(300, 200), T1)), ["duplicate-usage"]);
  assert.deepEqual(codes(reconcile(empty, key, actual(1, 1), T1)), ["unknown-key"]);
});

test("unknown usage is not zero: it charges the whole reservation and is counted", () => {
  const l = value(reconcile(reserved(), key, unknown, T1));
  assert.equal(l.lines[key]?.charged, 1000);
  assert.equal(l.lines[key]?.usage?.kind, "unknown");
  assert.deepEqual(ledgerTotals(l), { held: 0, charged: 1000, unknown: 1 });
  const zero = value(reconcile(reserved(), key, actual(0, 0), T1));
  assert.deepEqual(ledgerTotals(zero), { held: 0, charged: 0, unknown: 0 });
});

test("release returns an unused reservation; a receipt after a release is still charged", () => {
  const released = value(release(reserved(), key, T1));
  assert.deepEqual(ledgerTotals(released), { held: 0, charged: 0, unknown: 0 });
  assert.deepEqual(codes(release(released, key, T1)), ["unsupported-transition"]);
  const charged = value(reconcile(released, key, actual(10, 5), T1));
  assert.deepEqual(ledgerTotals(charged), { held: 0, charged: 15, unknown: 0 });
  assert.deepEqual(codes(release(charged, key, T1)), ["unsupported-transition"]);
  assert.deepEqual(codes(release(empty, key, T1)), ["unknown-key"]);
});

test("ledger operations never mutate their input", () => {
  const l = reserved();
  const before = JSON.stringify(l);
  reconcile(l, key, actual(1, 1), T1);
  release(l, key, T1);
  reserve(l, { key: "run-1/d-1/a-2", tokens: 1, wallclockMs: 1 }, T1);
  assert.equal(JSON.stringify(l), before);
});
````

Run `pnpm exec tsx --test src/common/adlc/ledger.test.ts`. It fails: it cannot find the module under test.

**2. Implementation.** Create `src/common/adlc/ledger.ts`:

````ts
import { accept, refuse, rejection } from "./checked.ts";
import type { AttemptRef, BudgetReservation, Checked, Timestamp, Usage } from "./types.ts";

/** One attempt's budget line. */
export interface LedgerLine {
  key: string;
  /** tokens held by `reserve` */
  reserved: number;
  status: "reserved" | "reconciled" | "released";
  /**
   * Tokens charged: 0 while reserved or released; the usage total once reconciled, except
   * `unknown` usage, which charges the whole reservation (never 0).
   */
  charged: number;
  /** the usage the line was reconciled with */
  usage?: Usage;
  at: Timestamp;
}
/** Budget lines keyed by `accountingKey`. */
export interface Ledger {
  lines: Record<string, LedgerLine>;
}

/** The unique accounting key of an attempt: `<runId>/<dispatchId>/<attemptId>` (ids never contain `/`). */
export const accountingKey = (ref: AttemptRef): string =>
  `${ref.runId}/${ref.dispatchId}/${ref.attemptId}`;

const lineOf = (ledger: Ledger, key: string): LedgerLine | undefined =>
  Object.hasOwn(ledger.lines, key) ? ledger.lines[key] : undefined;
const put = (ledger: Ledger, line: LedgerLine): Ledger => ({
  lines: { ...ledger.lines, [line.key]: line },
});
const counts = (n: number) => Number.isFinite(n) && n >= 0;

/** Holds tokens for an attempt before it runs. A key is reserved once, ever. */
export function reserve(
  ledger: Ledger,
  reservation: BudgetReservation,
  at: Timestamp,
): Checked<Ledger> {
  if (!counts(reservation.tokens) || !counts(reservation.wallclockMs))
    return refuse([
      rejection("invalid-shape", "/reservation", "reserved tokens and wallclockMs must be >= 0"),
    ]);
  if (lineOf(ledger, reservation.key))
    return refuse([
      rejection(
        "duplicate-usage",
        "/reservation/key",
        `accounting key "${reservation.key}" is already in the ledger`,
      ),
    ]);
  return accept(
    put(ledger, {
      key: reservation.key,
      reserved: reservation.tokens,
      status: "reserved",
      charged: 0,
      at,
    }),
  );
}

/**
 * Charges the usage the host observed for an attempt, once. A released line may still be
 * reconciled: a receipt of real consumption outranks a release (a cancel never hides cost).
 */
export function reconcile(
  ledger: Ledger,
  key: string,
  usage: Usage,
  at: Timestamp,
): Checked<Ledger> {
  const line = lineOf(ledger, key);
  if (!line) return refuse([rejection("unknown-key", "/key", `no reservation for "${key}"`)]);
  if (line.status === "reconciled")
    return refuse([
      rejection("duplicate-usage", "/key", `usage for "${key}" is already reconciled`),
    ]);
  if (usage.kind !== "unknown" && (!counts(usage.tokensIn) || !counts(usage.tokensOut)))
    return refuse([rejection("invalid-shape", "/usage", "token counts must be >= 0")]);
  const charged = usage.kind === "unknown" ? line.reserved : usage.tokensIn + usage.tokensOut;
  return accept(put(ledger, { ...line, status: "reconciled", charged, usage, at }));
}

/** Returns a reservation unused: for an attempt that never ran. A reconciled line cannot be released. */
export function release(ledger: Ledger, key: string, at: Timestamp): Checked<Ledger> {
  const line = lineOf(ledger, key);
  if (!line) return refuse([rejection("unknown-key", "/key", `no reservation for "${key}"`)]);
  if (line.status !== "reserved")
    return refuse([
      rejection(
        "unsupported-transition",
        "/key",
        `"${key}" is ${line.status}; only a reserved line is released`,
      ),
    ]);
  return accept(put(ledger, { ...line, status: "released", charged: 0, at }));
}

/** Tokens still held, tokens charged, and how many charged lines rest on unknown usage. */
export function ledgerTotals(ledger: Ledger): { held: number; charged: number; unknown: number } {
  let held = 0;
  let charged = 0;
  let unknown = 0;
  for (const line of Object.values(ledger.lines)) {
    if (line.status === "reserved") held += line.reserved;
    charged += line.charged;
    if (line.usage?.kind === "unknown") unknown++;
  }
  return { held, charged, unknown };
}
````

**Verify** (must exit 0):

```
pnpm exec tsx --test src/common/adlc/ledger.test.ts && pnpm run ci
```

**Commit message:**

```
feat(adlc): add the budget reservation ledger (#60)

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
```

## T6 — Usage to and from Accounting lines

Requirements: R5, R17.

Files: `src/common/adlc/usage.ts` (new); `src/common/adlc/usage.test.ts` (new).

**1. Failing test first.** Create `src/common/adlc/usage.test.ts`:

````ts
import { test } from "node:test";
import assert from "node:assert/strict";
import type { Accounting } from "../../core/types.ts";
import { usageFromAccounting, usageToAccounting } from "./usage.ts";

const T0 = "2026-12-18T00:00:00.000Z";
const T1 = "2026-12-18T00:01:00.000Z";
const identity = {
  runId: "run-1",
  dispatchId: "d-1",
  itemId: "T-1",
  attemptId: "a-1",
  role: "dev",
  actor: "agent-7",
};
const host = { source: "host", hostId: "host-1" } as const;
const figures = { tokensIn: 300, tokensOut: 200, durationMs: 60000, model: "m" };

test("actual usage becomes a plain Accounting line", () => {
  assert.deepEqual(
    usageToAccounting(identity, { kind: "actual", ...figures, provenance: host }, T0, T1),
    {
      item: "T-1",
      role: "dev",
      ...figures,
      startedAt: T0,
      endedAt: T1,
    },
  );
});

test("estimated usage is marked estimate, as complete() and correctAccounting expect", () => {
  const line = usageToAccounting(
    identity,
    { kind: "estimated", ...figures, provenance: host, basis: "per-weight" },
    T0,
    T1,
  );
  assert.equal(line?.estimate, true);
});

test("unknown usage writes no Accounting line, never a 0-token one", () => {
  assert.equal(
    usageToAccounting(identity, { kind: "unknown", reason: "crash", provenance: host }, T0, T1),
    undefined,
  );
});

test("a legacy Accounting line reads back with legacy provenance", () => {
  const legacy: Accounting = { item: "T-1", role: "dev", ...figures, startedAt: T0, endedAt: T1 };
  assert.deepEqual(usageFromAccounting(legacy), {
    kind: "actual",
    ...figures,
    provenance: { source: "legacy" },
  });
  const est = usageFromAccounting({ ...legacy, estimate: true });
  assert.equal(est.kind, "estimated");
  assert.deepEqual(est.provenance, { source: "legacy" });
});
````

Run `pnpm exec tsx --test src/common/adlc/usage.test.ts`. It fails: it cannot find the module under test.

**2. Implementation.** Create `src/common/adlc/usage.ts`:

````ts
import type { Accounting } from "../../core/types.ts";
import type { AttemptIdentity, Timestamp, Usage } from "./types.ts";

/**
 * The `Accounting` line `complete()` records for an attempt's usage, or `undefined` for `unknown`
 * usage: an unknown figure is never written as 0 tokens.
 */
export function usageToAccounting(
  identity: AttemptIdentity,
  usage: Usage,
  startedAt: Timestamp,
  endedAt: Timestamp,
): Accounting | undefined {
  if (usage.kind === "unknown") return undefined;
  return {
    item: identity.itemId,
    role: identity.role,
    model: usage.model,
    tokensIn: usage.tokensIn,
    tokensOut: usage.tokensOut,
    durationMs: usage.durationMs,
    startedAt,
    endedAt,
    ...(usage.kind === "estimated" ? { estimate: true } : {}),
  };
}

/** Reads a line written before this contract: `legacy` provenance, never host attestation. */
export function usageFromAccounting(line: Accounting): Usage {
  const figures = {
    tokensIn: line.tokensIn,
    tokensOut: line.tokensOut,
    durationMs: line.durationMs,
    model: line.model,
    provenance: { source: "legacy" as const },
  };
  return line.estimate === true
    ? { kind: "estimated", ...figures, basis: "legacy estimate (Accounting.estimate)" }
    : { kind: "actual", ...figures };
}
````

**Verify** (must exit 0):

```
pnpm exec tsx --test src/common/adlc/usage.test.ts && pnpm run ci
```

**Commit message:**

```
feat(adlc): map contract usage to accounting lines (#60)

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
```

## T7 — Fail-closed authorization grant check

Requirements: R15.

Files: `src/common/adlc/grant.ts` (new); `src/common/adlc/grant.test.ts` (new).

**1. Failing test first.** Create `src/common/adlc/grant.test.ts`:

````ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { checkGrant } from "./grant.ts";
import type { AuthorizationGrant, AuthorizationRequest, Checked } from "./types.ts";

const attempt = { runId: "run-1", dispatchId: "d-1", itemId: "T-1", attemptId: "a-1" };
const grant: AuthorizationGrant = {
  grantId: "g-1",
  resource: "git:acme/alpha-service#feat-x",
  action: "git.push",
  actor: "agent-7",
  attempt,
  workflowRevision: "seq:42",
  issuedBy: "pending:P3",
  issuedAt: "2026-12-18T00:00:00.000Z",
  expiresAt: "2026-12-18T01:00:00.000Z",
  use: "once",
};
const request: AuthorizationRequest = {
  resource: grant.resource,
  action: grant.action,
  actor: grant.actor,
  attempt,
  workflowRevision: grant.workflowRevision,
};
const NOW = "2026-12-18T00:30:00.000Z";
const denied = (r: Checked<unknown>) => (r.ok ? [] : r.rejections.map((x) => x.path));

test("an exact match within its window is granted", () => {
  assert.deepEqual(checkGrant(grant, request, NOW, []), { ok: true, value: grant });
});

test("every mismatch is denied, fail closed, and listed", () => {
  assert.deepEqual(
    denied(checkGrant(grant, { ...request, resource: "git:acme/beta-web#main" }, NOW, [])),
    ["/resource"],
  );
  assert.deepEqual(denied(checkGrant(grant, { ...request, action: "git.force-push" }, NOW, [])), [
    "/action",
  ]);
  assert.deepEqual(denied(checkGrant(grant, { ...request, actor: "agent-8" }, NOW, [])), [
    "/actor",
  ]);
  assert.deepEqual(denied(checkGrant(grant, { ...request, workflowRevision: "seq:43" }, NOW, [])), [
    "/workflowRevision",
  ]);
  assert.deepEqual(
    denied(checkGrant(grant, { ...request, attempt: { ...attempt, attemptId: "a-2" } }, NOW, [])),
    ["/attempt/attemptId"],
  );
  const r = checkGrant(grant, { ...request, actor: "x", action: "y" }, NOW, []);
  assert.equal(r.ok, false);
  if (!r.ok) assert.ok(r.rejections.every((x) => x.code === "grant-denied"));
});

test("expiry and not-yet-valid use the injected now", () => {
  assert.deepEqual(denied(checkGrant(grant, request, "2026-12-18T01:00:00.000Z", [])), [
    "/expiresAt",
  ]);
  assert.deepEqual(denied(checkGrant(grant, request, "2026-12-17T23:59:59.999Z", [])), [
    "/issuedAt",
  ]);
});

test("a once grant presented again is a replay; an attempt grant is reusable in its attempt", () => {
  assert.deepEqual(denied(checkGrant(grant, request, NOW, ["g-1"])), ["/grantId"]);
  const reusable = { ...grant, use: "attempt" as const };
  assert.equal(checkGrant(reusable, request, NOW, ["g-1"]).ok, true);
});
````

Run `pnpm exec tsx --test src/common/adlc/grant.test.ts`. It fails: it cannot find the module under test.

**2. Implementation.** Create `src/common/adlc/grant.ts`:

````ts
import { accept, refuse, rejection } from "./checked.ts";
import type {
  AuthorizationGrant,
  AuthorizationRequest,
  Checked,
  Rejection,
  Timestamp,
} from "./types.ts";

const REF_KEYS = ["runId", "dispatchId", "itemId", "attemptId"] as const;

/**
 * Fail-closed grant check, pure (`now` and the consumed grant ids are injected). Every mismatch is
 * listed as `grant-denied`: resource, action, actor, attempt, workflow revision, not yet valid,
 * expired, and a `once` grant presented again (replay).
 */
export function checkGrant(
  grant: AuthorizationGrant,
  request: AuthorizationRequest,
  now: Timestamp,
  consumed: readonly string[],
): Checked<AuthorizationGrant> {
  const denied: Rejection[] = [];
  for (const k of ["resource", "action", "actor", "workflowRevision"] as const)
    if (grant[k] !== request[k])
      denied.push(
        rejection(
          "grant-denied",
          `/${k}`,
          `grant "${grant.grantId}" is for ${k} ${JSON.stringify(grant[k])}, not ${JSON.stringify(request[k])}`,
        ),
      );
  for (const k of REF_KEYS)
    if (grant.attempt[k] !== request.attempt[k])
      denied.push(
        rejection(
          "grant-denied",
          `/attempt/${k}`,
          `grant "${grant.grantId}" belongs to ${k} "${grant.attempt[k]}", not "${request.attempt[k]}"`,
        ),
      );
  if (now < grant.issuedAt)
    denied.push(
      rejection(
        "grant-denied",
        "/issuedAt",
        `grant "${grant.grantId}" is not valid before ${grant.issuedAt}`,
      ),
    );
  if (now >= grant.expiresAt)
    denied.push(
      rejection(
        "grant-denied",
        "/expiresAt",
        `grant "${grant.grantId}" expired at ${grant.expiresAt}`,
      ),
    );
  if (grant.use === "once" && consumed.includes(grant.grantId))
    denied.push(
      rejection("grant-denied", "/grantId", `grant "${grant.grantId}" was already used (replay)`),
    );
  return denied.length ? refuse(denied) : accept(grant);
}
````

**Verify** (must exit 0):

```
pnpm exec tsx --test src/common/adlc/grant.test.ts && pnpm run ci
```

**Commit message:**

```
feat(adlc): add the fail-closed authorization grant check (#60)

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
```

## T8 — Host execution report check

Requirements: R1, R2, R10, R12, R13, R14.

Files: `src/common/adlc/fixtures.ts` (new); `src/common/adlc/report.ts` (new); `src/common/adlc/report.test.ts` (new).

**1. Failing test first.** Create `src/common/adlc/report.test.ts`:

````ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { ARTIFACT, COMMIT, T1, sampleAttempt, sampleDispatch, sampleReport } from "./fixtures.ts";
import { checkReport, type ReportContext } from "./report.ts";
import type { Checked, ExecutionReport } from "./types.ts";

const ctx = (over: Partial<ReportContext> = {}): ReportContext => ({
  dispatch: sampleDispatch(),
  attempt: sampleAttempt(),
  trustedHosts: ["host-1"],
  expected: { commit: COMMIT, artifactDigest: ARTIFACT },
  ...over,
});
const codes = (r: Checked<unknown>) => (r.ok ? [] : r.rejections.map((x) => x.code));
const withReport = (patch: (r: ExecutionReport) => void) => {
  const r = sampleReport();
  patch(r);
  return r;
};

test("a matching host report completes the attempt", () => {
  assert.deepEqual(checkReport(sampleReport(), ctx()), {
    ok: true,
    value: { ...sampleAttempt(), state: "completed", result: "succeeded", at: T1 },
  });
});

test("wrong dispatch: run, dispatch, item, role, actor or input digest", () => {
  for (const k of ["runId", "dispatchId", "itemId", "role", "actor"] as const) {
    const r = checkReport(
      withReport((x) => (x.identity[k] = "other")),
      ctx(),
    );
    assert.ok(codes(r).includes("wrong-dispatch"), k);
  }
  const digest = withReport((x) => (x.inputDigest = `sha256:${"c".repeat(64)}`));
  assert.deepEqual(codes(checkReport(digest, ctx())), ["wrong-dispatch"]);
});

test("wrong attempt: a superseded attempt's late report is refused", () => {
  const late = withReport((x) => {
    x.identity.attemptId = "a-0";
    for (const e of x.evidence) e.attemptId = "a-0";
  });
  assert.deepEqual(codes(checkReport(late, ctx())), ["wrong-attempt"]);
});

test("forged self-attestation: untrusted host, agent-sourced actual usage or evidence, self-verification", () => {
  assert.deepEqual(
    codes(checkReport(sampleReport(), ctx({ trustedHosts: [] }))),
    Array(4).fill("forged-attestation"),
  );
  const agentUsage = withReport(
    (x) => (x.usage.provenance = { source: "agent", actor: "agent-7" }),
  );
  assert.deepEqual(codes(checkReport(agentUsage, ctx())), ["forged-attestation"]);
  const otherHostUsage = withReport(
    (x) => (x.usage.provenance = { source: "host", hostId: "host-2" }),
  );
  assert.deepEqual(
    codes(checkReport(otherHostUsage, ctx({ trustedHosts: ["host-1", "host-2"] }))),
    ["forged-attestation"],
  );
  const agentEvidence = withReport(
    (x) => (x.evidence[0]!.provenance = { source: "agent", actor: "agent-7" }),
  );
  assert.deepEqual(codes(checkReport(agentEvidence, ctx())), ["forged-attestation"]);
  const selfVerified = withReport(
    (x) => (x.evidence[0]!.verifier = { actor: "agent-7", role: "qa", hostId: "host-1" }),
  );
  assert.deepEqual(codes(checkReport(selfVerified, ctx())), ["forged-attestation"]);
});

test("estimated or unknown usage from the agent is not attestation and is accepted as such", () => {
  const est = withReport(
    (x) =>
      (x.usage = {
        kind: "estimated",
        tokensIn: 1,
        tokensOut: 1,
        durationMs: 1,
        model: "m",
        provenance: { source: "agent", actor: "agent-7" },
        basis: "self-estimate",
      }),
  );
  assert.equal(checkReport(est, ctx()).ok, true);
});

test("wrong artifact and stale evidence (another attempt, or a commit before rework)", () => {
  const wrong = withReport((x) => (x.evidence[0]!.artifactDigest = `sha256:${"d".repeat(64)}`));
  assert.deepEqual(codes(checkReport(wrong, ctx())), ["wrong-artifact"]);
  const otherAttempt = withReport((x) => (x.evidence[0]!.attemptId = "a-0"));
  assert.deepEqual(codes(checkReport(otherAttempt, ctx())), ["stale-evidence"]);
  const oldCommit = withReport((x) => (x.evidence[0]!.commit = "f".repeat(40)));
  assert.deepEqual(codes(checkReport(oldCommit, ctx())), ["stale-evidence"]);
});

test("unsupported transition: a second terminal report, or completed without a result", () => {
  const done = { ...sampleAttempt(), state: "completed" as const, result: "succeeded" as const };
  assert.deepEqual(codes(checkReport(sampleReport(), ctx({ attempt: done }))), [
    "unsupported-transition",
  ]);
  const noResult = withReport((x) => delete x.result);
  assert.deepEqual(codes(checkReport(noResult, ctx())), ["invalid-shape"]);
});

test("a repeated pending state is a heartbeat; a crash keeps its usage for reconciliation", () => {
  const beat = withReport((x) => {
    x.state = "running";
    delete x.result;
  });
  assert.deepEqual(checkReport(beat, ctx()), { ok: true, value: { ...sampleAttempt(), at: T1 } });
  const crash = withReport((x) => {
    x.state = "crashed";
    delete x.result;
    x.error = { class: "crash", retryable: true, message: "worker exited 137" };
  });
  const r = checkReport(crash, ctx());
  assert.equal(r.ok && r.value.state, "crashed");
});

test("all rejections are listed, not only the first", () => {
  const many = withReport((x) => {
    x.identity.runId = "other";
    x.evidence[0]!.artifactDigest = `sha256:${"d".repeat(64)}`;
  });
  assert.deepEqual(codes(checkReport(many, ctx())), ["wrong-dispatch", "wrong-artifact"]);
});
````

Run `pnpm exec tsx --test src/common/adlc/report.test.ts`. It fails: it cannot find the module under test.

**2. Implementation.** Create `src/common/adlc/fixtures.ts`:

````ts
// Test support: one valid dispatch, its current attempt and a valid completed report. The shared
// cross-runtime fixture test/fixtures/adlc/cases.json carries the same documents as its `base`.
import type { AttemptRecord } from "./attempt.ts";
import type { DispatchEnvelope, ExecutionReport } from "./types.ts";

export const T0 = "2026-12-18T00:00:00.000Z";
export const T1 = "2026-12-18T00:10:00.000Z";
export const COMMIT = "0123456789abcdef0123456789abcdef01234567";
export const ARTIFACT = `sha256:${"a".repeat(64)}`;
export const INPUT = `sha256:${"b".repeat(64)}`;

const identity = {
  runId: "run-1",
  dispatchId: "d-1",
  itemId: "T-1",
  attemptId: "a-1",
  role: "dev",
  actor: "agent-7",
};

export function sampleDispatch(): DispatchEnvelope {
  return {
    contractVersion: 1,
    kind: "dispatch",
    identity: { ...identity },
    revisions: { workflowRevision: "seq:42", profileRevision: "scrum@1", inputDigest: INPUT },
    brief: {
      item: {
        id: "T-1",
        type: "task",
        title: "Add the parser",
        dependsOn: [],
        stage: "build",
        status: "in_progress",
        role: "dev",
        acceptance: ["parses the sample"],
        evidence: [],
        blockers: [],
        transitions: [],
      },
      role: {
        id: "dev",
        name: "Developer",
        modelTier: "medium",
        capabilities: ["deliver"],
        canApprove: [],
        inputs: [],
        outputs: [],
        do_not: [],
      },
      modelTier: "medium",
      invariants: [],
      do_not: [],
      acceptance: ["parses the sample"],
      upstream: [],
      priorHandoffs: [],
      relatedBugs: [],
      budgetRemaining: { tokens: 50000 },
    },
    reservation: { key: "run-1/d-1/a-1", tokens: 20000, wallclockMs: 600000 },
    grants: [],
    issuedAt: T0,
    deadlineAt: "2026-12-18T01:00:00.000Z",
  };
}

export function sampleAttempt(): AttemptRecord {
  return {
    ref: { runId: "run-1", dispatchId: "d-1", itemId: "T-1", attemptId: "a-1" },
    state: "running",
    at: T0,
  };
}

export function sampleReport(): ExecutionReport {
  return {
    contractVersion: 1,
    kind: "execution-report",
    identity: { ...identity },
    inputDigest: INPUT,
    reportedBy: { hostId: "host-1" },
    state: "completed",
    result: "succeeded",
    usage: {
      kind: "actual",
      tokensIn: 1200,
      tokensOut: 800,
      durationMs: 540000,
      model: "model-x",
      provenance: { source: "host", hostId: "host-1" },
    },
    startedAt: T0,
    endedAt: T1,
    observedAt: T1,
    evidence: [
      {
        kind: "test-run",
        ref: "ci/run/1",
        by: "host-1",
        at: T1,
        attemptId: "a-1",
        commit: COMMIT,
        artifactDigest: ARTIFACT,
        result: "succeeded",
        provenance: { source: "host", hostId: "host-1" },
        verifier: { actor: "verifier-2", role: "qa", hostId: "host-1" },
      },
    ],
  };
}
````

**3. Implementation.** Create `src/common/adlc/report.ts`:

````ts
import { independenceConflicts } from "../independence.ts";
import { transitionAttempt, type AttemptRecord } from "./attempt.ts";
import { accept, refuse, rejection } from "./checked.ts";
import type {
  Checked,
  CommitId,
  Digest,
  DispatchEnvelope,
  ExecutionReport,
  Provenance,
  Rejection,
} from "./types.ts";

/** What the engine checks a host report against. */
export interface ReportContext {
  dispatch: DispatchEnvelope;
  /** the engine's current attempt of the dispatch */
  attempt: AttemptRecord;
  /** host ids whose observations count as attestation */
  trustedHosts: readonly string[];
  /** SUPERSEDED by R13: `expected` is required and both fields are checked; this plan text is historical */
  /** when set, every evidence entry must name exactly this commit and artifact */
  expected?: { commit?: CommitId; artifactDigest?: Digest };
}

const IDENTITY_KEYS = ["runId", "dispatchId", "itemId", "role", "actor"] as const;

const trustedHost = (p: Provenance, trusted: readonly string[]) =>
  p.source === "host" && trusted.includes(p.hostId);

/**
 * Checks a structurally valid host report against its dispatch and the current attempt and, when
 * every check passes, returns the attempt after the reported transition. All rejections are
 * listed, not just the first. Agent self-report (the handoff) is never read as attestation.
 */
export function checkReport(report: ExecutionReport, ctx: ReportContext): Checked<AttemptRecord> {
  const out: Rejection[] = [];
  const { dispatch, attempt } = ctx;
  for (const k of IDENTITY_KEYS)
    if (report.identity[k] !== dispatch.identity[k])
      out.push(
        rejection(
          "wrong-dispatch",
          `/identity/${k}`,
          `report ${k} "${report.identity[k]}" is not the dispatch's "${dispatch.identity[k]}"`,
        ),
      );
  if (report.identity.attemptId !== attempt.ref.attemptId)
    out.push(
      rejection(
        "wrong-attempt",
        "/identity/attemptId",
        `attempt "${report.identity.attemptId}" is not the current attempt "${attempt.ref.attemptId}"`,
      ),
    );
  if (report.inputDigest !== dispatch.revisions.inputDigest)
    out.push(
      rejection(
        "wrong-dispatch",
        "/inputDigest",
        "the report's input digest is not the dispatch's",
      ),
    );
  const host = report.reportedBy.hostId;
  if (!ctx.trustedHosts.includes(host))
    out.push(
      rejection("forged-attestation", "/reportedBy/hostId", `host "${host}" is not trusted`),
    );
  if (
    report.usage.kind === "actual" &&
    !(
      trustedHost(report.usage.provenance, ctx.trustedHosts) &&
      report.usage.provenance.source === "host" &&
      report.usage.provenance.hostId === host
    )
  )
    out.push(
      rejection(
        "forged-attestation",
        "/usage/provenance",
        "actual usage must be observed by the reporting trusted host",
      ),
    );
  report.evidence.forEach((e, i) => {
    const at = `/evidence/${i}`;
    if (!trustedHost(e.provenance, ctx.trustedHosts))
      out.push(
        rejection(
          "forged-attestation",
          `${at}/provenance`,
          `evidence "${e.ref}" is not host-attested`,
        ),
      );
    if (e.verifier) {
      if (!ctx.trustedHosts.includes(e.verifier.hostId))
        out.push(
          rejection(
            "forged-attestation",
            `${at}/verifier/hostId`,
            `verifier host "${e.verifier.hostId}" is not trusted`,
          ),
        );
      if (independenceConflicts(e.verifier.actor, [report.identity.actor]).length)
        out.push(
          rejection(
            "forged-attestation",
            `${at}/verifier/actor`,
            `"${e.verifier.actor}" cannot verify its own work`,
          ),
        );
    }
    if (e.attemptId !== report.identity.attemptId)
      out.push(
        rejection(
          "stale-evidence",
          `${at}/attemptId`,
          `evidence "${e.ref}" is from attempt "${e.attemptId}", not "${report.identity.attemptId}"`,
        ),
      );
    if (ctx.expected?.commit !== undefined && e.commit !== ctx.expected.commit)
      out.push(
        rejection(
          "stale-evidence",
          `${at}/commit`,
          `evidence "${e.ref}" is for commit ${e.commit}, not ${ctx.expected.commit}`,
        ),
      );
    if (
      ctx.expected?.artifactDigest !== undefined &&
      e.artifactDigest !== ctx.expected.artifactDigest
    )
      out.push(
        rejection(
          "wrong-artifact",
          `${at}/artifactDigest`,
          `evidence "${e.ref}" is for another artifact`,
        ),
      );
  });
  if (out.length) return refuse(out);
  // a pending state reported again is a heartbeat: same state, newer time
  if (report.state === attempt.state && (attempt.state === "issued" || attempt.state === "running"))
    return accept({ ...attempt, at: report.observedAt });
  return transitionAttempt(attempt, report.state, report.observedAt, report.result);
}
````

`fixtures.ts` is test support (check-layers treats `fixtures.ts` as support): later tasks and `test/fixtures/adlc/cases.json` reuse its documents.

**Verify** (must exit 0):

```
pnpm exec tsx --test src/common/adlc/report.test.ts && pnpm run ci
```

**Commit message:**

```
feat(adlc): check host execution reports (#60)

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
```

## T9 — Read contract documents: version first, then the generated schema

Requirements: R5, R7, R8, R21.

Files: `src/schema/adlc.ts` (new); `src/schema/adlc.test.ts` (replace).

**1. Failing test first.** Replace the whole content of `src/schema/adlc.test.ts` (created in T2) with:

````ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { sampleDispatch, sampleReport } from "../common/adlc/fixtures.ts";
import { readContractDocument } from "./adlc.ts";
import { ADLC_DEFINITIONS } from "./generated.ts";
import * as schemaEntry from "./index.ts";

test("the ADLC schema is generated from src/common/adlc/types.ts and reuses the core types", () => {
  for (const name of [
    "DispatchEnvelope",
    "ExecutionReport",
    "Brief",
    "Handoff",
    "AuthorizationGrant",
  ])
    assert.ok(Object.hasOwn(ADLC_DEFINITIONS, name), name);
  // ExecutionEvidence extends Evidence: every Evidence property is present
  const evidence = ADLC_DEFINITIONS.ExecutionEvidence?.properties ?? {};
  for (const k of ["kind", "ref", "by", "at", "data", "attemptId", "commit", "artifactDigest"])
    assert.ok(Object.hasOwn(evidence, k), k);
});

test("unknown usage has no token figures in the schema", () => {
  const branches = ADLC_DEFINITIONS.Usage?.anyOf ?? [];
  const unknown = branches.find((b) => b.properties?.kind?.const === "unknown");
  assert.ok(unknown);
  assert.equal(unknown.additionalProperties, false);
  assert.ok(!Object.hasOwn(unknown.properties ?? {}, "tokensIn"));
});

test("the public schema entry does not serve the experimental contract", () => {
  assert.ok(!Object.keys(schemaEntry).some((k) => /adlc|dispatch|execution/i.test(k)));
});

test("valid documents are read", () => {
  assert.equal(readContractDocument("DispatchEnvelope", sampleDispatch()).ok, true);
  assert.equal(readContractDocument("ExecutionReport", sampleReport()).ok, true);
});

test("an unknown contract version is unknown-schema and nothing else is checked", () => {
  const r = readContractDocument("ExecutionReport", { contractVersion: 2, junk: true });
  assert.deepEqual(r.ok ? [] : r.rejections.map((x) => [x.code, x.path]), [
    ["unknown-schema", "/contractVersion"],
  ]);
});

test("shape errors are invalid-shape with a JSON pointer", () => {
  const notObject = readContractDocument("DispatchEnvelope", []);
  assert.deepEqual(notObject.ok ? [] : notObject.rejections.map((x) => x.code), ["invalid-shape"]);
  const zeroUnknown = {
    ...sampleReport(),
    usage: { kind: "unknown", reason: "x", tokensIn: 0, provenance: { source: "legacy" } },
  };
  const r = readContractDocument("ExecutionReport", zeroUnknown);
  assert.equal(r.ok, false);
  if (!r.ok) assert.ok(r.rejections.every((x) => x.code === "invalid-shape"));
  const badDigest = { ...sampleReport(), inputDigest: "md5:abc" };
  const d = readContractDocument("ExecutionReport", badDigest);
  assert.deepEqual(d.ok ? [] : d.rejections.map((x) => [x.code, x.path]), [
    ["invalid-shape", "/inputDigest"],
  ]);
  const negative = { ...sampleDispatch(), reservation: { key: "k", tokens: -1, wallclockMs: 0 } };
  const n = readContractDocument("DispatchEnvelope", negative);
  assert.deepEqual(n.ok ? [] : n.rejections.map((x) => x.path), ["/reservation/tokens"]);
});
````

Run `pnpm exec tsx --test src/schema/adlc.test.ts`. It fails: `./adlc.ts` does not exist.

**2. Implementation.** Create `src/schema/adlc.ts`:

````ts
// ADLC B2 (spec §32): structural reading of the contract documents with the schema generated from
// src/common/adlc/types.ts. Experimental and internal: src/schema/index.ts does not export it.
import { accept, refuse, rejection } from "../common/adlc/checked.ts";
import type { Checked, DispatchEnvelope, ExecutionReport } from "../common/adlc/types.ts";
import { checkContractVersion } from "../common/adlc/version.ts";
import { ADLC_DEFINITIONS } from "./generated.ts";
import { validate } from "./validate.ts";

export interface ContractDocuments {
  DispatchEnvelope: DispatchEnvelope;
  ExecutionReport: ExecutionReport;
}
export type ContractDocumentName = keyof ContractDocuments;

/**
 * Reads one contract document from untrusted JSON: the version first (`unknown-schema`, nothing
 * else is checked), then the generated schema (`invalid-shape`, one rejection per schema error).
 */
export function readContractDocument<K extends ContractDocumentName>(
  name: K,
  doc: unknown,
): Checked<ContractDocuments[K]> {
  if (typeof doc !== "object" || doc === null || Array.isArray(doc))
    return refuse([rejection("invalid-shape", "/", `a ${name} must be a JSON object`)]);
  const version = checkContractVersion((doc as { contractVersion?: unknown }).contractVersion);
  if (!version.ok) return version;
  const errors = validate({ $ref: `#/definitions/${name}`, definitions: ADLC_DEFINITIONS }, doc);
  if (errors.length)
    return refuse(
      errors.map((e) => rejection("invalid-shape", e.path, `${e.message} (found ${e.found})`)),
    );
  return accept(doc as ContractDocuments[K]);
}
````

Do not export it from `src/schema/index.ts` (R21).

**Verify** (must exit 0):

```
pnpm exec tsx --test src/schema/adlc.test.ts && pnpm run ci
```

**Commit message:**

```
feat(schema): read ADLC contract documents (#60)

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
```

## T10 — Shared cross-runtime fixtures

Requirements: R14, R16 (Node side; Python side gated on crabpot #27).

Files: `test/fixtures/adlc/cases.json` (new); `test/adlc-fixtures.test.ts` (new).

**1. Failing test first.** Create `test/adlc-fixtures.test.ts`:

````ts
// ADLC B2 (ex-workflow #60): runs the shared cross-runtime fixtures in test/fixtures/adlc/cases.json
// against the TypeScript contract. The Python side runs the same file through the generated core
// once crabpot #27 (B3) lands; it is never hand-ported.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { AttemptRecord } from "../src/common/adlc/attempt.ts";
import { sampleAttempt, sampleDispatch, sampleReport } from "../src/common/adlc/fixtures.ts";
import { checkGrant } from "../src/common/adlc/grant.ts";
import {
  ledgerTotals,
  reconcile,
  release,
  reserve,
  type Ledger,
} from "../src/common/adlc/ledger.ts";
import { checkReport, type ReportContext } from "../src/common/adlc/report.ts";
import type {
  AuthorizationGrant,
  AuthorizationRequest,
  Checked,
  DispatchEnvelope,
  ExecutionReport,
  Usage,
} from "../src/common/adlc/types.ts";
import { negotiateContractVersion } from "../src/common/adlc/version.ts";
import { readContractDocument, type ContractDocumentName } from "../src/schema/adlc.ts";

const FILE = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "fixtures",
  "adlc",
  "cases.json",
);
const T = "2026-12-18T00:10:00.000Z";

interface Base {
  dispatch: DispatchEnvelope;
  report: ExecutionReport;
  attempt: AttemptRecord;
  context: Pick<ReportContext, "trustedHosts" | "expected">;
  grant: AuthorizationGrant;
  request: AuthorizationRequest;
}
type LedgerStep =
  | { op: "reserve"; key: string; tokens: number; wallclockMs: number }
  | { op: "reconcile"; key: string; usage: Usage }
  | { op: "release"; key: string };
interface Case {
  name: string;
  check: "document" | "report" | "ledger" | "grant" | "negotiate";
  document?: ContractDocumentName;
  set?: Record<string, unknown>;
  remove?: string[];
  ops?: LedgerStep[];
  now?: string;
  consumed?: string[];
  offered?: number[];
  expect: { ok: boolean; codes?: string[]; state?: string; totals?: unknown; version?: number };
}
const file = JSON.parse(readFileSync(FILE, "utf8")) as {
  contractVersion: number;
  base: Base;
  cases: Case[];
};

/** Splits a JSON pointer into keys (RFC 6901 unescaping). */
const keys = (pointer: string) =>
  pointer
    .split("/")
    .slice(1)
    .map((k) => k.replace(/~1/g, "/").replace(/~0/g, "~"));
function edit(root: Record<string, unknown>, pointer: string, value: unknown, remove: boolean) {
  const ks = keys(pointer);
  const last = ks.pop()!;
  let at = root as Record<string, unknown>;
  for (const k of ks) at = at[k] as Record<string, unknown>;
  if (remove) delete at[last];
  else at[last] = structuredClone(value);
}
function prepare(c: Case): Base {
  const b = structuredClone(file.base) as unknown as Record<string, unknown>;
  for (const [p, v] of Object.entries(c.set ?? {})) edit(b, p, v, false);
  for (const p of c.remove ?? []) edit(b, p, undefined, true);
  return b as unknown as Base;
}
// no Array#toSorted: it needs Node 20 and the tests run on Node 18
// oxlint-disable-next-line unicorn/no-array-sort
const sorted = (xs: string[]): string[] => xs.sort();
const codeSet = (r: Checked<unknown>) =>
  r.ok ? [] : sorted([...new Set(r.rejections.map((x) => x.code))]);

function run(c: Case, b: Base): { result: Checked<unknown>; extra: Record<string, unknown> } {
  switch (c.check) {
    case "document": {
      const doc = c.document === "DispatchEnvelope" ? b.dispatch : b.report;
      return { result: readContractDocument(c.document!, doc), extra: {} };
    }
    case "report": {
      const read = readContractDocument("ExecutionReport", b.report);
      if (!read.ok) return { result: read, extra: {} };
      const r = checkReport(read.value, { dispatch: b.dispatch, attempt: b.attempt, ...b.context });
      return { result: r, extra: r.ok ? { state: r.value.state } : {} };
    }
    case "ledger": {
      let ledger: Ledger = { lines: {} };
      for (const s of c.ops ?? []) {
        const r =
          s.op === "reserve"
            ? reserve(ledger, { key: s.key, tokens: s.tokens, wallclockMs: s.wallclockMs }, T)
            : s.op === "reconcile"
              ? reconcile(ledger, s.key, s.usage, T)
              : release(ledger, s.key, T);
        if (!r.ok) return { result: r, extra: {} };
        ledger = r.value;
      }
      return { result: { ok: true, value: ledger }, extra: { totals: ledgerTotals(ledger) } };
    }
    case "grant":
      return { result: checkGrant(b.grant, b.request, c.now!, c.consumed ?? []), extra: {} };
    case "negotiate": {
      const r = negotiateContractVersion(c.offered ?? []);
      return { result: r, extra: r.ok ? { version: r.value } : {} };
    }
  }
}

test("the fixture file is contract version 1 and its base matches the TypeScript samples", () => {
  assert.equal(file.contractVersion, 1);
  assert.deepEqual(file.base.dispatch, sampleDispatch());
  assert.deepEqual(file.base.report, sampleReport());
  assert.deepEqual(file.base.attempt, sampleAttempt());
  const names = file.cases.map((c) => c.name);
  assert.equal(new Set(names).size, names.length, "case names are unique");
});

test("every rejection code of the contract has at least one fixture", () => {
  const seen = new Set(file.cases.flatMap((c) => c.expect.codes ?? []));
  for (const code of [
    "unknown-schema",
    "invalid-shape",
    "wrong-dispatch",
    "wrong-attempt",
    "forged-attestation",
    "wrong-artifact",
    "stale-evidence",
    "duplicate-usage",
    "unsupported-transition",
    "grant-denied",
  ])
    assert.ok(seen.has(code), code);
});

for (const c of file.cases)
  test(`fixture: ${c.name}`, () => {
    const { result, extra } = run(c, prepare(c));
    assert.equal(result.ok, c.expect.ok, JSON.stringify(result));
    if (!c.expect.ok) assert.deepEqual(codeSet(result), c.expect.codes);
    for (const k of ["state", "totals", "version"] as const)
      if (c.expect[k] !== undefined) assert.deepEqual(extra[k], c.expect[k], k);
  });
````

Run `pnpm exec tsx --test test/adlc-fixtures.test.ts`. It fails: `test/fixtures/adlc/cases.json` does not exist (ENOENT).

**2. Shared fixture.** Create `test/fixtures/adlc/cases.json` with exactly this content (it is already in the formatter's layout; `pnpm format:check` must stay green, so do not reflow it):

````json
{
  "about": "ADLC B2 shared contract fixtures (ex-workflow #60). Each case applies `set` (JSON pointer -> value) and `remove` to a copy of `base`, runs `check`, and compares the outcome; `codes` is the sorted set of rejection codes. Run by test/adlc-fixtures.test.ts (Node) and, once crabpot #27 lands, by the generated Python core.",
  "contractVersion": 1,
  "base": {
    "dispatch": {
      "contractVersion": 1,
      "kind": "dispatch",
      "identity": {
        "runId": "run-1",
        "dispatchId": "d-1",
        "itemId": "T-1",
        "attemptId": "a-1",
        "role": "dev",
        "actor": "agent-7"
      },
      "revisions": {
        "workflowRevision": "seq:42",
        "profileRevision": "scrum@1",
        "inputDigest": "sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
      },
      "brief": {
        "item": {
          "id": "T-1",
          "type": "task",
          "title": "Add the parser",
          "dependsOn": [],
          "stage": "build",
          "status": "in_progress",
          "role": "dev",
          "acceptance": ["parses the sample"],
          "evidence": [],
          "blockers": [],
          "transitions": []
        },
        "role": {
          "id": "dev",
          "name": "Developer",
          "modelTier": "medium",
          "capabilities": ["deliver"],
          "canApprove": [],
          "inputs": [],
          "outputs": [],
          "do_not": []
        },
        "modelTier": "medium",
        "invariants": [],
        "do_not": [],
        "acceptance": ["parses the sample"],
        "upstream": [],
        "priorHandoffs": [],
        "relatedBugs": [],
        "budgetRemaining": {
          "tokens": 50000
        }
      },
      "reservation": {
        "key": "run-1/d-1/a-1",
        "tokens": 20000,
        "wallclockMs": 600000
      },
      "grants": [],
      "issuedAt": "2026-12-18T00:00:00.000Z",
      "deadlineAt": "2026-12-18T01:00:00.000Z"
    },
    "report": {
      "contractVersion": 1,
      "kind": "execution-report",
      "identity": {
        "runId": "run-1",
        "dispatchId": "d-1",
        "itemId": "T-1",
        "attemptId": "a-1",
        "role": "dev",
        "actor": "agent-7"
      },
      "inputDigest": "sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
      "reportedBy": {
        "hostId": "host-1"
      },
      "state": "completed",
      "result": "succeeded",
      "usage": {
        "kind": "actual",
        "tokensIn": 1200,
        "tokensOut": 800,
        "durationMs": 540000,
        "model": "model-x",
        "provenance": {
          "source": "host",
          "hostId": "host-1"
        }
      },
      "startedAt": "2026-12-18T00:00:00.000Z",
      "endedAt": "2026-12-18T00:10:00.000Z",
      "observedAt": "2026-12-18T00:10:00.000Z",
      "evidence": [
        {
          "kind": "test-run",
          "ref": "ci/run/1",
          "by": "host-1",
          "at": "2026-12-18T00:10:00.000Z",
          "attemptId": "a-1",
          "commit": "0123456789abcdef0123456789abcdef01234567",
          "artifactDigest": "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
          "result": "succeeded",
          "provenance": {
            "source": "host",
            "hostId": "host-1"
          },
          "verifier": {
            "actor": "verifier-2",
            "role": "qa",
            "hostId": "host-1"
          }
        }
      ]
    },
    "attempt": {
      "ref": {
        "runId": "run-1",
        "dispatchId": "d-1",
        "itemId": "T-1",
        "attemptId": "a-1"
      },
      "state": "running",
      "at": "2026-12-18T00:00:00.000Z"
    },
    "context": {
      "trustedHosts": ["host-1"],
      "expected": {
        "commit": "0123456789abcdef0123456789abcdef01234567",
        "artifactDigest": "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
      }
    },
    "grant": {
      "grantId": "g-1",
      "resource": "git:acme/alpha-service#feat-x",
      "action": "git.push",
      "actor": "agent-7",
      "attempt": {
        "runId": "run-1",
        "dispatchId": "d-1",
        "itemId": "T-1",
        "attemptId": "a-1"
      },
      "workflowRevision": "seq:42",
      "issuedBy": "pending:P3",
      "issuedAt": "2026-12-18T00:00:00.000Z",
      "expiresAt": "2026-12-18T01:00:00.000Z",
      "use": "once"
    },
    "request": {
      "resource": "git:acme/alpha-service#feat-x",
      "action": "git.push",
      "actor": "agent-7",
      "attempt": {
        "runId": "run-1",
        "dispatchId": "d-1",
        "itemId": "T-1",
        "attemptId": "a-1"
      },
      "workflowRevision": "seq:42"
    }
  },
  "cases": [
    {
      "name": "valid dispatch document",
      "check": "document",
      "document": "DispatchEnvelope",
      "expect": {
        "ok": true
      }
    },
    {
      "name": "valid execution report document",
      "check": "document",
      "document": "ExecutionReport",
      "expect": {
        "ok": true
      }
    },
    {
      "name": "unknown schema: report contractVersion 2",
      "check": "document",
      "document": "ExecutionReport",
      "set": {
        "/report/contractVersion": 2
      },
      "expect": {
        "ok": false,
        "codes": ["unknown-schema"]
      }
    },
    {
      "name": "unknown schema: dispatch contractVersion missing",
      "check": "document",
      "document": "DispatchEnvelope",
      "remove": ["/dispatch/contractVersion"],
      "expect": {
        "ok": false,
        "codes": ["unknown-schema"]
      }
    },
    {
      "name": "unknown usage carries no token figure, not even 0",
      "check": "document",
      "document": "ExecutionReport",
      "set": {
        "/report/usage": {
          "kind": "unknown",
          "reason": "crash",
          "tokensIn": 0,
          "provenance": {
            "source": "host",
            "hostId": "host-1"
          }
        }
      },
      "expect": {
        "ok": false,
        "codes": ["invalid-shape"]
      }
    },
    {
      "name": "evidence commit is not an exact commit id",
      "check": "document",
      "document": "ExecutionReport",
      "set": {
        "/report/evidence/0/commit": "main"
      },
      "expect": {
        "ok": false,
        "codes": ["invalid-shape"]
      }
    },
    {
      "name": "valid host report completes the attempt",
      "check": "report",
      "expect": {
        "ok": true,
        "state": "completed"
      }
    },
    {
      "name": "inconclusive result is a distinct completed outcome",
      "check": "report",
      "set": {
        "/report/result": "inconclusive",
        "/report/evidence/0/result": "inconclusive"
      },
      "expect": {
        "ok": true,
        "state": "completed"
      }
    },
    {
      "name": "wrong dispatch id",
      "check": "report",
      "set": {
        "/report/identity/dispatchId": "d-9"
      },
      "expect": {
        "ok": false,
        "codes": ["wrong-dispatch"]
      }
    },
    {
      "name": "wrong attempt: superseded attempt reports late",
      "check": "report",
      "set": {
        "/report/identity/attemptId": "a-0",
        "/report/evidence/0/attemptId": "a-0"
      },
      "expect": {
        "ok": false,
        "codes": ["wrong-attempt"]
      }
    },
    {
      "name": "forged self-attestation: agent-reported actual usage",
      "check": "report",
      "set": {
        "/report/usage/provenance": {
          "source": "agent",
          "actor": "agent-7"
        }
      },
      "expect": {
        "ok": false,
        "codes": ["forged-attestation"]
      }
    },
    {
      "name": "forged self-attestation: untrusted reporting host",
      "check": "report",
      "set": {
        "/report/reportedBy/hostId": "host-9"
      },
      "expect": {
        "ok": false,
        "codes": ["forged-attestation"]
      }
    },
    {
      "name": "forged self-attestation: worker verifies its own work",
      "check": "report",
      "set": {
        "/report/evidence/0/verifier/actor": "agent-7"
      },
      "expect": {
        "ok": false,
        "codes": ["forged-attestation"]
      }
    },
    {
      "name": "wrong artifact",
      "check": "report",
      "set": {
        "/report/evidence/0/artifactDigest": "sha256:dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd"
      },
      "expect": {
        "ok": false,
        "codes": ["wrong-artifact"]
      }
    },
    {
      "name": "stale evidence: commit before rework",
      "check": "report",
      "set": {
        "/report/evidence/0/commit": "ffffffffffffffffffffffffffffffffffffffff"
      },
      "expect": {
        "ok": false,
        "codes": ["stale-evidence"]
      }
    },
    {
      "name": "stale evidence: from an earlier attempt",
      "check": "report",
      "set": {
        "/report/evidence/0/attemptId": "a-0"
      },
      "expect": {
        "ok": false,
        "codes": ["stale-evidence"]
      }
    },
    {
      "name": "unsupported transition: second terminal report",
      "check": "report",
      "set": {
        "/attempt/state": "completed",
        "/attempt/result": "succeeded"
      },
      "expect": {
        "ok": false,
        "codes": ["unsupported-transition"]
      }
    },
    {
      "name": "duplicate usage for one accounting key",
      "check": "ledger",
      "ops": [
        {
          "op": "reserve",
          "key": "run-1/d-1/a-1",
          "tokens": 20000,
          "wallclockMs": 600000
        },
        {
          "op": "reconcile",
          "key": "run-1/d-1/a-1",
          "usage": {
            "kind": "actual",
            "tokensIn": 1200,
            "tokensOut": 800,
            "durationMs": 1000,
            "model": "model-x",
            "provenance": {
              "source": "host",
              "hostId": "host-1"
            }
          }
        },
        {
          "op": "reconcile",
          "key": "run-1/d-1/a-1",
          "usage": {
            "kind": "actual",
            "tokensIn": 1200,
            "tokensOut": 800,
            "durationMs": 1000,
            "model": "model-x",
            "provenance": {
              "source": "host",
              "hostId": "host-1"
            }
          }
        }
      ],
      "expect": {
        "ok": false,
        "codes": ["duplicate-usage"]
      }
    },
    {
      "name": "duplicate reservation of one accounting key",
      "check": "ledger",
      "ops": [
        {
          "op": "reserve",
          "key": "run-1/d-1/a-1",
          "tokens": 20000,
          "wallclockMs": 600000
        },
        {
          "op": "reserve",
          "key": "run-1/d-1/a-1",
          "tokens": 20000,
          "wallclockMs": 600000
        }
      ],
      "expect": {
        "ok": false,
        "codes": ["duplicate-usage"]
      }
    },
    {
      "name": "unknown usage charges the reservation and is counted, never 0",
      "check": "ledger",
      "ops": [
        {
          "op": "reserve",
          "key": "run-1/d-1/a-1",
          "tokens": 20000,
          "wallclockMs": 600000
        },
        {
          "op": "reconcile",
          "key": "run-1/d-1/a-1",
          "usage": {
            "kind": "unknown",
            "reason": "crash",
            "provenance": {
              "source": "host",
              "hostId": "host-1"
            }
          }
        }
      ],
      "expect": {
        "ok": true,
        "totals": {
          "held": 0,
          "charged": 20000,
          "unknown": 1
        }
      }
    },
    {
      "name": "measured zero usage is zero",
      "check": "ledger",
      "ops": [
        {
          "op": "reserve",
          "key": "run-1/d-1/a-1",
          "tokens": 20000,
          "wallclockMs": 600000
        },
        {
          "op": "reconcile",
          "key": "run-1/d-1/a-1",
          "usage": {
            "kind": "actual",
            "tokensIn": 0,
            "tokensOut": 0,
            "durationMs": 1000,
            "model": "model-x",
            "provenance": {
              "source": "host",
              "hostId": "host-1"
            }
          }
        }
      ],
      "expect": {
        "ok": true,
        "totals": {
          "held": 0,
          "charged": 0,
          "unknown": 0
        }
      }
    },
    {
      "name": "a receipt after a release is still charged",
      "check": "ledger",
      "ops": [
        {
          "op": "reserve",
          "key": "run-1/d-1/a-1",
          "tokens": 20000,
          "wallclockMs": 600000
        },
        {
          "op": "release",
          "key": "run-1/d-1/a-1"
        },
        {
          "op": "reconcile",
          "key": "run-1/d-1/a-1",
          "usage": {
            "kind": "actual",
            "tokensIn": 10,
            "tokensOut": 5,
            "durationMs": 1000,
            "model": "model-x",
            "provenance": {
              "source": "host",
              "hostId": "host-1"
            }
          }
        }
      ],
      "expect": {
        "ok": true,
        "totals": {
          "held": 0,
          "charged": 15,
          "unknown": 0
        }
      }
    },
    {
      "name": "release after reconcile is unsupported",
      "check": "ledger",
      "ops": [
        {
          "op": "reserve",
          "key": "run-1/d-1/a-1",
          "tokens": 20000,
          "wallclockMs": 600000
        },
        {
          "op": "reconcile",
          "key": "run-1/d-1/a-1",
          "usage": {
            "kind": "actual",
            "tokensIn": 10,
            "tokensOut": 5,
            "durationMs": 1000,
            "model": "model-x",
            "provenance": {
              "source": "host",
              "hostId": "host-1"
            }
          }
        },
        {
          "op": "release",
          "key": "run-1/d-1/a-1"
        }
      ],
      "expect": {
        "ok": false,
        "codes": ["unsupported-transition"]
      }
    },
    {
      "name": "grant matches its attempt within its window",
      "check": "grant",
      "now": "2026-12-18T00:30:00.000Z",
      "consumed": [],
      "expect": {
        "ok": true
      }
    },
    {
      "name": "grant expired",
      "check": "grant",
      "now": "2026-12-18T01:00:00.000Z",
      "consumed": [],
      "expect": {
        "ok": false,
        "codes": ["grant-denied"]
      }
    },
    {
      "name": "grant replayed",
      "check": "grant",
      "now": "2026-12-18T00:30:00.000Z",
      "consumed": ["g-1"],
      "expect": {
        "ok": false,
        "codes": ["grant-denied"]
      }
    },
    {
      "name": "grant for another attempt",
      "check": "grant",
      "now": "2026-12-18T00:30:00.000Z",
      "consumed": [],
      "set": {
        "/request/attempt/attemptId": "a-2"
      },
      "expect": {
        "ok": false,
        "codes": ["grant-denied"]
      }
    },
    {
      "name": "negotiation picks the highest common version",
      "check": "negotiate",
      "offered": [2, 1],
      "expect": {
        "ok": true,
        "version": 1
      }
    },
    {
      "name": "negotiation with no common version",
      "check": "negotiate",
      "offered": [2],
      "expect": {
        "ok": false,
        "codes": ["unknown-schema"]
      }
    }
  ]
}
````

**Verify** (must exit 0):

```
pnpm exec tsx --test test/adlc-fixtures.test.ts && pnpm run ci
```

**Commit message:**

```
test(adlc): add shared cross-runtime contract fixtures (#60)

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
```

## T11 — Contract boundary: purity, no reverse dependency, internal, legacy, fingerprint

Requirements: R9, R17, R18, R19, R21, R22 (Node side).

Files: `test/adlc-boundary.test.ts` (new); `test/fixtures/adlc/schema-fingerprint.json` (new).

**1. Failing test first.** Create `test/adlc-boundary.test.ts`:

````ts
// ADLC B2 (ex-workflow #60): the contract's boundary. It stays pure, host-neutral, internal and
// additive: no bantamkit or host import, no clock read, no public export, legacy states unchanged.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { sampleAttempt, sampleDispatch, sampleReport } from "../src/common/adlc/fixtures.ts";
import { checkReport } from "../src/common/adlc/report.ts";
import { usageFromAccounting } from "../src/common/adlc/usage.ts";
import { ADLC_DEFINITIONS } from "../src/schema/generated.ts";
import { validate, workflowStateSchema } from "../src/schema/index.ts";
import * as core from "../src/index.ts";
import type { WorkflowState } from "../src/index.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(here, "..");
const ADLC_DIR = path.join(ROOT, "src", "common", "adlc");
const CONTRACT_FILES = [
  ...readdirSync(ADLC_DIR)
    .filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"))
    .map((f) => path.join(ADLC_DIR, f)),
  path.join(ROOT, "src", "schema", "adlc.ts"),
];

function specifiers(file: string): string[] {
  const sf = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, false);
  const out: string[] = [];
  for (const st of sf.statements)
    if ((ts.isImportDeclaration(st) || ts.isExportDeclaration(st)) && st.moduleSpecifier)
      out.push((st.moduleSpecifier as ts.StringLiteral).text);
  return out;
}

test("the contract imports only relative ex-workflow modules: no bantamkit, crabpot, host or node: import", () => {
  assert.ok(CONTRACT_FILES.length >= 8);
  for (const file of CONTRACT_FILES)
    for (const spec of specifiers(file))
      assert.ok(spec.startsWith("."), `${path.relative(ROOT, file)} imports ${spec}`);
});

test("the contract reads no clock and no randomness: time is always injected", () => {
  for (const file of CONTRACT_FILES) {
    const text = readFileSync(file, "utf8");
    for (const banned of ["Date.now", "new Date(", "Math.random", "nowOf("])
      assert.ok(!text.includes(banned), `${path.relative(ROOT, file)} uses ${banned}`);
  }
  const ctx = { dispatch: sampleDispatch(), attempt: sampleAttempt(), trustedHosts: ["host-1"] };
  assert.deepEqual(checkReport(sampleReport(), ctx), checkReport(sampleReport(), ctx));
});

test("the contract is experimental: the root entry exports none of it", () => {
  for (const name of [
    "checkReport",
    "checkGrant",
    "reserve",
    "reconcile",
    "negotiateContractVersion",
  ])
    assert.ok(!Object.hasOwn(core, name), name);
});

test("schema fingerprint: the generated contract schema matches the pinned digest", () => {
  const pinned = JSON.parse(
    readFileSync(path.join(here, "fixtures", "adlc", "schema-fingerprint.json"), "utf8"),
  ) as { sha256: string };
  const actual = createHash("sha256").update(JSON.stringify(ADLC_DEFINITIONS)).digest("hex");
  assert.equal(
    actual,
    pinned.sha256,
    "the ADLC schema changed: update test/fixtures/adlc/schema-fingerprint.json in the same commit, and bump CONTRACT_VERSION if an existing reader would refuse the new shape",
  );
});

test("legacy states load unchanged and their accounting reads back as legacy usage", () => {
  const compat = path.join(here, "fixtures", "compat");
  let states = 0;
  let lines = 0;
  for (const version of readdirSync(compat))
    for (const name of readdirSync(path.join(compat, version))) {
      const state = JSON.parse(
        readFileSync(path.join(compat, version, name, "state.json"), "utf8"),
      ) as WorkflowState;
      states++;
      assert.deepEqual(validate(workflowStateSchema, state), [], `${version}/${name}`);
      for (const line of state.accounting) {
        lines++;
        const usage = usageFromAccounting(line);
        assert.notEqual(usage.kind, "unknown");
        assert.deepEqual(usage.provenance, { source: "legacy" });
      }
    }
  assert.equal(states, 40);
  assert.ok(lines > 0, "the deep compat fixtures carry accounting lines");
});
````

Run `pnpm exec tsx --test test/adlc-boundary.test.ts`. It fails: `test/fixtures/adlc/schema-fingerprint.json` does not exist (ENOENT in the fingerprint test); the other four tests pass.

**2. Pinned fingerprint.** Compute the digest:

```
pnpm exec tsx -e 'import { ADLC_DEFINITIONS } from "./src/schema/generated.ts"; import { createHash } from "node:crypto"; console.log(createHash("sha256").update(JSON.stringify(ADLC_DEFINITIONS)).digest("hex"))'
```

It must print `450bbbdeb5266934f64f2c116e7ce28b17f15255cf4f8f27d03ddc98042206d1`. If it prints anything else, `src/common/adlc/types.ts` or `src/schema/generated.ts` differs from the plan: STOP, do not commit, and report the difference (status BLOCKED). Then create `test/fixtures/adlc/schema-fingerprint.json`:

````json
{
  "about": "sha256 of JSON.stringify(ADLC_DEFINITIONS) from src/schema/generated.ts; both runtimes compare against it (ex-workflow #60).",
  "sha256": "450bbbdeb5266934f64f2c116e7ce28b17f15255cf4f8f27d03ddc98042206d1"
}
````

**Verify** (must exit 0):

```
pnpm exec tsx --test test/adlc-boundary.test.ts && pnpm run ci
```

**Commit message:**

```
test(adlc): pin the contract boundary and schema fingerprint (#60)

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
```

