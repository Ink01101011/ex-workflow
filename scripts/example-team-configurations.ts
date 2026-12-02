/**
 * Synthetic, in-memory SDK demo for #40 (versioned team configurations). No model, agent,
 * worktree, Git operation or benchmark is actually run. Every score, token count and outcome
 * below is made up to exercise the records; it proves nothing about which team configuration
 * is better. See docs/research/versioned-team-configurations.md.
 *
 * What it shows with existing mechanisms only: three host-side team configurations (single
 * agent, builder then reviewer, builder then tester), each with a deterministic identity; one
 * Experimentation run per (configuration, bug) at the same frozen base SHA, harness, budget and
 * model; the identity carried by existing record fields; and a `compareRuns` ranking.
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { init, addItem, next, complete } from "../src/index.ts";
import type { WorkflowState } from "../src/index.ts";
import { experimentation } from "../src/methodologies/experimentation/index.ts";
import { compareRuns } from "../src/policies/index.ts";
import type { RunRecord } from "../src/policies/index.ts";
import { assertValid, workflowStateSchema } from "../src/schema/index.ts";

/** Host-side contract (not an engine type): what a team configuration pins. */
interface TeamConfiguration {
  contract: "team-configuration/1";
  name: string;
  version: string;
  model: string;
  topology: { step: string; role: string; prompt: string; tools: string[] }[];
  parameters: { temperature: number; maxTurnsPerStep: number };
}

/** JSON with object keys sorted at every level, so key order never changes the identity. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (typeof value === "object" && value !== null)
    return `{${Object.keys(value)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical((value as Record<string, unknown>)[k])}`)
      .join(",")}}`;
  return JSON.stringify(value);
}
const digestOf = (c: TeamConfiguration): string =>
  createHash("sha256").update(canonical(c)).digest("hex");
/** A valid engine id (assertId): name, version and the first 16 hex digits of the digest. */
const identityOf = (c: TeamConfiguration): string =>
  `${c.name}.v${c.version}.${digestOf(c).slice(0, 16)}`;

// ---- frozen inputs, shared by every candidate --------------------------------------------
const NOW = "2026-12-02T00:00:00Z";
const frozen = {
  baseSha: "a".repeat(40),
  harness: "synthetic:bug-set-harness-v1",
  model: "synthetic-model-2026-11",
  config: {
    objective: "Resolve the frozen bug with the fewest failing harness tests",
    direction: "minimize",
    tieBreak: "candidate-id",
    concurrencyCap: 1,
    maxCandidates: 1,
    candidateBudget: { tokens: 10_000, turns: 4 },
    totalBudget: { tokens: 20_000, turns: 8 },
  },
} as const;
const step = (s: string, role: string, tools: string[]) => ({
  step: s,
  role,
  prompt: `synthetic:prompts/${role}@v1`,
  tools,
});
const parameters = { temperature: 0, maxTurnsPerStep: 2 };
const teams: TeamConfiguration[] = [
  {
    contract: "team-configuration/1",
    name: "single-agent",
    version: "1.0.0",
    model: frozen.model,
    topology: [step("build", "solo", ["edit", "run-tests"])],
    parameters,
  },
  {
    contract: "team-configuration/1",
    name: "builder-reviewer",
    version: "1.0.0",
    model: frozen.model,
    topology: [
      step("build", "builder", ["edit", "run-tests"]),
      step("review", "reviewer", ["read"]),
    ],
    parameters,
  },
  {
    contract: "team-configuration/1",
    name: "builder-tester",
    version: "1.0.0",
    model: frozen.model,
    topology: [
      step("build", "builder", ["edit", "run-tests"]),
      step("test", "tester", ["write-tests", "run-tests"]),
    ],
    parameters,
  },
];

// Identity: stable across computations and key order, and changed by any configuration field.
const ids = teams.map(identityOf);
assert.deepEqual(teams.map(identityOf), ids);
const reordered = JSON.parse(
  JSON.stringify({ ...teams[0]!, parameters: { maxTurnsPerStep: 2, temperature: 0 } }),
) as TeamConfiguration;
assert.equal(identityOf(reordered), ids[0]);
assert.notEqual(
  identityOf({ ...teams[0]!, parameters: { ...parameters, temperature: 0.2 } }),
  ids[0],
);
assert.equal(new Set(ids).size, teams.length);
for (const t of teams) assert.equal(t.model, frozen.model); // the model is frozen, not compared

// ---- synthetic host outcomes: [resolved, tokens] per bug ---------------------------------
const bugs = ["bug-101", "bug-102", "bug-103"];
const outcomes: Record<string, [boolean, number][]> = {
  "single-agent": [
    [true, 1200],
    [true, 1400],
    [false, 1600],
  ],
  "builder-reviewer": [
    [true, 2100],
    [true, 2300],
    [false, 2500],
  ],
  "builder-tester": [
    [true, 2600],
    [true, 2800],
    [true, 3000],
  ],
};

const method = experimentation();
const zero = { tokens: 0, turns: 0, wallclockMs: 0 };

/** One Experimentation run: one candidate (the configuration) on one bug, at the frozen inputs. */
function run(team: TeamConfiguration, bug: string, resolved: boolean, tokens: number) {
  const identity = identityOf(team);
  const digest = `sha256:${digestOf(team)}`;
  const fixSha = createHash("sha1").update(`${identity}:${bug}`).digest("hex"); // synthetic commit
  const workspace = `synthetic:workspace/${bug}/${identity}`;
  const log = `synthetic:${bug}:${identity}:harness-log`;
  let { state } = init({ methodology: method, config: frozen.config, now: NOW });
  const ceremony = (name: string, input: Record<string, unknown>, by = "coordinator") => {
    state = method.ceremonies[name]!(state, { by, now: NOW, ...input }).state;
  };
  state = addItem(
    state,
    {
      id: bug,
      title: `Resolve ${bug}`,
      acceptance: [`${bug} passes the frozen harness`],
      tags: [identity],
      description: `Team configuration ${identity} (${digest})`,
    },
    "coordinator",
    NOW,
  );
  ceremony("freeze", {
    baseSha: frozen.baseSha,
    harness: frozen.harness,
    candidates: [{ id: identity, item: bug, author: "builder" }],
  });
  // A real host creates the isolated workspace at baseSha before attesting it.
  ceremony("provision", {
    candidate: identity,
    workspace,
    baseSha: frozen.baseSha,
    isolated: true,
  });
  const dispatched = next(state, method, { now: NOW });
  assert.deepEqual(
    dispatched.briefs.map((b) => b.item.id),
    [bug],
  );
  state = dispatched.state;
  // A real host runs every step of the topology here and reports the team's total usage.
  const spent = { tokens, turns: team.topology.length, wallclockMs: tokens * 10 };
  ceremony(
    "submit",
    {
      candidate: identity,
      sha: fixSha,
      score: resolved ? 0 : 1, // failing harness tests after the attempt
      spent,
      baseSha: frozen.baseSha,
      workspace,
      harness: frozen.harness,
      command: `synthetic:run-team --config ${identity} --digest ${digest}`,
      log,
    },
    "builder",
  );
  state = complete(
    state,
    method,
    {
      item: bug,
      role: "builder",
      produced: [
        { kind: "candidate-sha", ref: fixSha },
        { kind: "benchmark-result", ref: log },
        { kind: "team-configuration", ref: digest },
      ],
      notes: `synthetic attempt by ${identity}`,
      do_not: [],
      open_questions: [],
    },
    {
      item: bug,
      role: "builder",
      model: team.model,
      tokensIn: tokens / 2,
      tokensOut: tokens / 2,
      durationMs: spent.wallclockMs,
      startedAt: NOW,
      endedAt: NOW,
    },
    NOW,
  ).state;
  ceremony(
    "validate",
    {
      candidate: identity,
      sha: fixSha,
      harness: frozen.harness,
      passed: resolved,
      reproducible: true,
      evidence: `synthetic:${bug}:${identity}:independent-validation`,
      spent: zero,
    },
    "validator",
  );
  ceremony("compare", {});
  return { state, identity, digest };
}

const runs: RunRecord[] = [];
const states: WorkflowState[] = [];
for (const team of teams)
  bugs.forEach((bug, i) => {
    const [resolved, tokens] = outcomes[team.name]![i]!;
    const { state, identity, digest } = run(team, bug, resolved, tokens);
    const e = state.experimentation!;
    const c = e.candidates[identity]!;
    // Same frozen inputs for every candidate.
    assert.equal(e.baseSha, frozen.baseSha);
    assert.equal(e.harness, frozen.harness);
    assert.deepEqual(state.config, frozen.config);
    assert.deepEqual(
      state.accounting.map((a) => a.model),
      [frozen.model],
    );
    // The configuration identity travels in existing fields only.
    assert.equal(c.id, identity);
    assert.ok(c.command!.includes(identity) && c.command!.includes(digest));
    assert.deepEqual(state.items[bug]!.tags, [identity]);
    assert.ok(
      state.items[bug]!.evidence.some(
        (ev) => ev.kind === "team-configuration" && ev.ref === digest,
      ),
    );
    assert.equal(c.status, resolved ? "validated" : "failed");
    assert.equal(e.status, resolved ? "selected" : "stopped");
    assertValid(workflowStateSchema, state, `${identity} on ${bug}`);
    states.push(state);
    runs.push({ variant: identity, scenario: bug, state, passed: resolved });
  });

// ---- comparison ----------------------------------------------------------------------------
const [single, reviewer, tester] = ids as [string, string, string];
const result = compareRuns(runs, { baseline: single, passTolerance: 0.34 });
assert.deepEqual(
  result.variants.map((v) => v.variant),
  [tester, single, reviewer],
);
// One bug of three is inside the declared noise: no configuration is declared better.
assert.equal(result.winner, null);
assert.match(result.reason, /within noise/);
const costPerResolved = Object.fromEntries(
  result.variants.map((v) => [v.variant, v.passed ? (v.mean.tokens * v.runs) / v.passed : null]),
);
assert.deepEqual(costPerResolved, { [single]: 2100, [reviewer]: 3450, [tester]: 2800 });
// The same inputs give the same comparison.
assert.deepEqual(
  compareRuns([...runs].reverse(), { baseline: single, passTolerance: 0.34 }),
  result,
);
console.log(
  JSON.stringify({
    synthetic: true,
    identities: ids,
    ranking: result.variants.map((v) => ({
      variant: v.variant,
      passRate: Number(v.passRate.toFixed(3)),
      meanTokens: v.mean.tokens,
      costPerResolved: costPerResolved[v.variant],
    })),
    winner: result.winner,
    reason: result.reason,
    runs: states.length,
  }),
);
