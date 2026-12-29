// Regenerates test/fixtures/compat/<version>/<methodology>/ with the published CLI of every release.
// Needs the npm registry (network); the fixtures themselves are committed.
// Run: node scripts/gen-compat-fixtures.mjs [--out <dir>] [version ...]
// With no version every release is regenerated; --out writes somewhere else (to inspect a run before committing it).
// Then run `pnpm format`: the committed files carry oxfmt's JSON whitespace, nothing else is edited by hand.
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const USAGE = "node scripts/gen-compat-fixtures.mjs [--out <dir>] [version ...]";
let outArg;
const only = [];
for (let argv = process.argv.slice(2), i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === "--out") {
    const dir = argv[++i];
    if (outArg !== undefined || dir === undefined || dir.startsWith("--"))
      throw new Error(`--out takes one directory, once; usage: ${USAGE}`);
    outArg = dir;
  } else if (a.startsWith("--")) throw new Error(`unknown option ${a}; usage: ${USAGE}`);
  else only.push(a);
}
const out = outArg === undefined ? join(root, "test", "fixtures", "compat") : resolve(outArg);
const npm = process.platform === "win32" ? "npm.cmd" : "npm";

// 0.5.0-stage was never published to npm (versions: 0.1.0 .. 0.4.0, 0.6.0), so it has no fixture.
// 1.0.1 and 1.4.1 are releases with the same code as 1.0.0 and 1.4.0, so they have none either.
// version -> methodologies it ships (scrum 0.1.0, kanban 0.2.0, waterfall 0.3.0, investigation and experimentation 1.1.0)
const VERSIONS = {
  "0.1.0-stage": ["scrum"],
  "0.2.0-stage": ["scrum", "kanban"],
  "0.3.0-stage": ["scrum", "kanban", "waterfall"],
  "0.4.0-stage": ["scrum", "kanban", "waterfall"],
  "0.6.0-stage": ["scrum", "kanban", "waterfall"],
  "1.0.0": ["scrum", "kanban", "waterfall"],
  "1.1.0": ["scrum", "kanban", "waterfall", "investigation", "experimentation"],
  "1.1.1": ["scrum", "kanban", "waterfall", "investigation", "experimentation"],
  "1.2.0": ["scrum", "kanban", "waterfall", "investigation", "experimentation"],
  "1.3.0": ["scrum", "kanban", "waterfall", "investigation", "experimentation"],
  "1.4.0": ["scrum", "kanban", "waterfall", "investigation", "experimentation"],
  "1.4.2": ["scrum", "kanban", "waterfall", "investigation", "experimentation"],
  "1.5.0": ["scrum", "kanban", "waterfall", "investigation", "experimentation"],
  "1.5.1": ["scrum", "kanban", "waterfall", "investigation", "experimentation"],
};
const MIN = 60_000;
const CONFIGS = {
  scrum: {
    sprintBudget: { tokens: 100000 },
    productGoal: "ship the checkout",
    definitionOfDone: [{ kind: "evidence", evidenceKind: "test-output" }],
  },
  kanban: {
    classesOfService: { standard: { sle: { percentile: 85, targetMs: 60 * MIN } } },
    cadences: { replenishment: { everyTurns: 4 } },
    throughputWindowMs: 60 * MIN,
  },
  waterfall: {
    phases: [
      { id: "requirements" },
      { id: "design" },
      { id: "implementation", budget: { tokens: 5000 } },
      { id: "verification" },
      { id: "deployment" },
      { id: "maintenance" },
    ],
  },
  investigation: {
    question: "cache miss: key mismatch or expiry?",
    maxRounds: 3,
    budget: { tokens: 100000, turns: 10 },
  },
  experimentation: {
    objective: "lowest median latency",
    direction: "minimize",
    tieBreak: "candidate-id",
    concurrencyCap: 2,
    maxCandidates: 2,
    candidateBudget: { turns: 5 },
    totalBudget: { turns: 20 },
  },
};
const ITEMS = [
  { id: "A1", title: "first item", weight: 3, priority: 5, acceptance: ["it works"] },
  { id: "A2", title: "second item", priority: 1, acceptance: ["it is documented"] },
];
const SHA = "a".repeat(40);
// investigation: an intake, two hypotheses and one preregistered run (its item is dispatched by next)
const INVESTIGATION = [
  ["intake", { item: "CACHE" }],
  [
    "hypotheses",
    {
      hypotheses: [
        { id: "key", claim: "keys differ", falsifiedBy: "identical keys" },
        { id: "expiry", claim: "entries expire", falsifiedBy: "live entry" },
      ],
    },
  ],
  [
    "preregister",
    {
      experiment: {
        id: "run-1",
        procedureRef: "synthetic:compare-cache-keys",
        predictions: [
          { hypothesis: "key", prediction: "different keys, live entry" },
          { hypothesis: "expiry", prediction: "identical keys, expired entry" },
        ],
      },
    },
  ],
];
// experimentation: a frozen baseline over the two items, one candidate provisioned and started
const EXPERIMENTATION = [
  [
    "freeze",
    {
      baseSha: SHA,
      harness: "synthetic:latency-harness-v1",
      candidates: ITEMS.map(({ id }) => ({ id, item: id, author: "builder" })),
    },
  ],
  ["provision", { candidate: "A1", workspace: "synthetic:workspace-A1", baseSha: SHA, isolated: true }],
  ["start", { candidate: "A1" }, "builder"],
];
const CEREMONIES = {
  investigation: { by: "investigator", steps: INVESTIGATION, items: false },
  experimentation: { by: "coordinator", steps: EXPERIMENTATION, items: true },
};

// Scrum, Kanban and Waterfall are driven past the first ceremony (#30) so a fixture carries what a real
// project file does: accounting, evidence and lessons in all three; a blocker in Scrum and Kanban; an
// agreement wherever that version adopts lessons; a closed sprint in Scrum; and for Waterfall a baseline,
// a traceability.computed event and a gate decision still pending.
// Each step runs on every published version unless a `since` comment says otherwise.
// The `-stage` suffix is ignored: every stage release is the only release of its number.
const atLeast = (version, min) => {
  const n = (v) => v.split("-")[0].split(".").map(Number);
  const [a, b] = [n(version), n(min)];
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i];
  return true;
};
const AGREEMENT = { kind: "agreement", text: "acceptance names the evidence it expects" };
const HANDOFF_LESSON = { text: "acceptance did not name the evidence", scope: "spec" };
const RETRO_LESSON = { text: "ask for credentials before the work starts", scope: "memory" };
const DEEP = {
  scrum({ exwf, ceremony, work, json, version }) {
    exwf("edit", "A2", json("weight", { weight: 2 }), "--by", "product-owner");
    ceremony("plan", { goal: "customers can pay", items: ["A1", "A2"] }, "scrum-master");
    // A1: work then review, raising a lesson; A2: blocked, so it is carried over
    work((b, n) =>
      b.item.id === "A2"
        ? { verdict: "blocked", notes: "payment sandbox credentials missing", produced: [] }
        : n === 1
          ? { lessons: [HANDOFF_LESSON] }
          : {},
    );
    ceremony("daily", {}, "scrum-master");
    ceremony("review", { accepted: true, goalMet: false }, "human");
    ceremony(
      "retro",
      { lessons: [RETRO_LESSON], adopt: [{ id: "L1", suggestedChange: AGREEMENT }] },
      "scrum-master",
    );
    // a second sprint left open with its item dispatched
    // a carried item is re-estimated before it is planned again; `reestimate` exists since 0.6.0-stage
    ceremony(
      "refine",
      atLeast(version, "0.6.0")
        ? { reestimate: ["A2"] }
        : { items: [{ id: "A2", patch: { weight: 3 } }] },
      "product-owner",
    );
    ceremony("plan", { goal: "the carried item ships", items: ["A2"] }, "scrum-master");
    exwf("next");
  },
  kanban({ ceremony, work, version }) {
    ceremony("replenishment", { items: ["A1", "A2"] }, "service-request-manager");
    work((b, n) =>
      b.item.id === "A2"
        ? { verdict: "blocked", notes: "payment sandbox credentials missing", produced: [] }
        : n === 1
          ? { lessons: [HANDOFF_LESSON] }
          : {},
    );
    ceremony("operations-review", {}, "service-delivery-manager");
    // since 1.0.0 (#27): the review records and adopts lessons; before it only tunes the board
    ceremony(
      "service-delivery-review",
      atLeast(version, "1.0.0")
        ? {
            wip: { dev: 2 },
            lessons: [RETRO_LESSON],
            adopt: [{ id: "L1", suggestedChange: AGREEMENT }],
          }
        : { wip: { dev: 2 } },
      "service-delivery-manager",
    );
    ceremony("delivery-planning", { items: ["A1"] }, "service-delivery-manager");
  },
  waterfall({ exwf, ceremony, work, json }) {
    const kinds = (...ks) => (b, n) => ({
      produced: n === 1 ? ks.map((kind) => ({ kind, ref: `${b.item.id}/${kind}` })) : [],
      ...(n === 1 && b.item.id === "A1" ? { lessons: [HANDOFF_LESSON] } : {}),
    });
    ceremony("kickoff", { phase: "requirements" }, "project-manager");
    work(kinds("srs"));
    ceremony("gateReview", { phase: "requirements" }, "project-manager");
    // the human approval baselines the phase
    exwf("decide", exwf("pending").pending[0].id, "approve", "--by", "human", "--note", "srs ok");
    ceremony(
      "phaseRetrospective",
      { lessons: [RETRO_LESSON], adopt: [{ id: "L1", suggestedChange: AGREEMENT }] },
      "project-manager",
    );
    // design traces every requirement, so its gate computes the matrix; the decision stays pending
    [
      { id: "D1", title: "first design", phase: "design", weight: 1, traces: ["A1"] },
      { id: "D2", title: "second design", phase: "design", weight: 1, traces: ["A2"] },
    ].forEach((item) => exwf("add", json(item.id, item), "--by", "architect"));
    ceremony("kickoff", { phase: "design" }, "project-manager");
    work(kinds("design-doc", "interface-spec"));
    ceremony("gateReview", { phase: "design" }, "project-manager");
  },
};

function run(cmd, args, cwd) {
  const r = spawnSync(cmd, args, {
    cwd,
    // npm.cmd needs a shell on Windows since the CVE-2024-27980 fix; node itself never does
    shell: cmd === npm && process.platform === "win32",
    encoding: "utf8",
  });
  if (r.status !== 0)
    throw new Error(`${cmd} ${args.join(" ")} failed in ${cwd}: ${r.stderr || r.stdout || r.error}`);
  return r.stdout;
}
const writeJson = (file, v) => writeFileSync(file, JSON.stringify(v, null, 2));
// temp directories are removed on exit, a failed step included
const temps = [];
const temp = (name) => {
  const dir = mkdtempSync(join(tmpdir(), `exwf-gen-${name}-`));
  temps.push(dir);
  return dir;
};
process.on("exit", () => temps.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

const unknown = only.filter((v) => !Object.hasOwn(VERSIONS, v));
if (unknown.length > 0)
  throw new Error(`unknown version ${unknown.join(", ")}; known: ${Object.keys(VERSIONS).join(", ")}`);
if (outArg !== undefined && Object.hasOwn(VERSIONS, outArg))
  throw new Error(`--out ${outArg} names a version, not a directory; usage: ${USAGE}`);

for (const [version, methodologies] of Object.entries(VERSIONS)) {
  if (only.length > 0 && !only.includes(version)) continue;
  const tool = temp(version);
  writeJson(join(tool, "package.json"), { name: "gen", version: "0.0.0", private: true });
  run(npm, ["install", "--no-save", "--no-audit", "--no-fund", `ex-workflow@${version}`], tool);
  const bin = join(tool, "node_modules", "ex-workflow", "dist", "cli", "bin.cjs");
  for (const m of methodologies) {
    const dir = temp(`${version}-${m}`);
    const exwf = (...args) => JSON.parse(run(process.execPath, [bin, ...args], dir));
    /** Writes one input file and returns its name. */
    const json = (name, value) => {
      writeJson(join(dir, `${name}.json`), value);
      return `${name}.json`;
    };
    let seq = 0;
    const ceremony = (name, input, by) =>
      exwf("ceremony", name, json(`deep${seq++}-${name}`, input), "--by", by);
    /** next → complete until nothing is dispatched; `over(brief, attempt)` adds to the handoff. */
    const work = (over) => {
      const attempts = {};
      for (let round = 0; round < 10; round++) {
        const { briefs } = exwf("next");
        if (briefs.length === 0) return;
        for (const b of briefs) {
          const id = b.item.id;
          const role = typeof b.role === "string" ? b.role : b.role.id;
          attempts[id] = (attempts[id] ?? 0) + 1;
          const handoff = {
            item: id,
            role,
            produced: [{ kind: "test-output", ref: `ci/${id}` }],
            notes: `${id} by ${role}`,
            do_not: [],
            open_questions: [],
            ...over(b, attempts[id]),
          };
          exwf(
            ...["complete", id, json(`handoff-${id}-${attempts[id]}`, handoff)],
            ...["--tokens-in", "600", "--tokens-out", "400", "--duration-ms", "1000"],
            ...["--model", "small-worker"],
          );
        }
      }
      throw new Error(`${version}/${m}: work did not settle in 10 rounds`);
    };
    writeJson(join(dir, "config.json"), CONFIGS[m]);
    exwf("init", m, "--config", "config.json");
    const flow = CEREMONIES[m];
    if (!flow || flow.items)
      ITEMS.forEach((item, i) => {
        writeJson(join(dir, `item${i}.json`), m === "waterfall" ? { ...item, phase: "requirements" } : item);
        exwf("add", `item${i}.json`);
      });
    DEEP[m]?.({ exwf, ceremony, work, json, version });
    (flow?.steps ?? []).forEach(([name, input, by], i) => {
      writeJson(join(dir, `ceremony${i}.json`), input);
      exwf("ceremony", name, `ceremony${i}.json`, "--by", by ?? flow.by);
    });
    const dest = join(out, version, m);
    rmSync(dest, { recursive: true, force: true });
    mkdirSync(dest, { recursive: true });
    cpSync(join(dir, ".workflow", "state.json"), join(dest, "state.json"));
    const roles = join(dir, ".workflow", "roles");
    if (existsSync(roles)) cpSync(roles, join(dest, "roles"), { recursive: true });
    console.log(`${version}/${m}${existsSync(roles) ? ` (+${readdirSync(roles).length} roles)` : ""}`);
  }
}
