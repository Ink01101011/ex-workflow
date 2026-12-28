import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

function verify(
  label,
  core,
  scrum,
  kanban,
  waterfall,
  schema,
  investigation,
  experimentation,
  registry,
  policies,
  drive,
  driveImport,
) {
  try {
    let caught;
    try {
      scrum.validateScrumConfig({});
    } catch (e) {
      caught = e;
    }
    if (!(caught instanceof core.WorkflowError))
      throw new Error("scrum error is not instanceof core WorkflowError");
    if (caught.code !== "config-invalid") throw new Error(`unexpected code ${caught.code}`);
    if (scrum.scrum().name !== "scrum") throw new Error("scrum().name is not scrum");
    let kcaught;
    try {
      kanban.validateKanbanConfig({ columns: 5 });
    } catch (e) {
      kcaught = e;
    }
    if (!(kcaught instanceof core.WorkflowError))
      throw new Error("kanban error is not instanceof core WorkflowError");
    if (kcaught.code !== "config-invalid")
      throw new Error(`unexpected kanban code ${kcaught.code}`);
    if (kanban.kanban().name !== "kanban") throw new Error("kanban().name is not kanban");
    let wcaught;
    try {
      waterfall.validateWaterfallConfig({ phases: 5 });
    } catch (e) {
      wcaught = e;
    }
    if (!(wcaught instanceof core.WorkflowError))
      throw new Error("waterfall error is not instanceof core WorkflowError");
    if (wcaught.code !== "config-invalid")
      throw new Error(`unexpected waterfall code ${wcaught.code}`);
    if (waterfall.waterfall().name !== "waterfall")
      throw new Error("waterfall().name is not waterfall");
    for (const [name, module] of Object.entries({ investigation, experimentation })) {
      if (module[name]().name !== name) throw new Error(`${name} factory name`);
      let caught;
      try {
        module[`validate${name[0].toUpperCase()}${name.slice(1)}Config`]({});
      } catch (error) {
        caught = error;
      }
      if (!(caught instanceof core.WorkflowError) || caught.code !== "config-invalid")
        throw new Error(`${name} error identity or code differs from core WorkflowError`);
    }
    if (drive.drive().name !== "drive") throw new Error("drive factory name");
    let dcaught;
    try {
      drive.validateDriveConfig({ concurrency: 0 });
    } catch (e) {
      dcaught = e;
    }
    if (!(dcaught instanceof core.WorkflowError) || dcaught.code !== "config-invalid")
      throw new Error("drive error identity or code differs from core WorkflowError");
    if ("importDrive" in drive) throw new Error("drive carries importDrive");
    let icaught;
    try {
      driveImport.importDrive({});
    } catch (e) {
      icaught = e;
    }
    if (!(icaught instanceof core.WorkflowError) || icaught.code !== "invalid-input")
      throw new Error("drive-import error identity or code differs from core WorkflowError");
    let scaught;
    try {
      schema.assertValid(schema.roleSchema, { id: 1 }, "role");
    } catch (e) {
      scaught = e;
    }
    if (!(scaught instanceof core.WorkflowError))
      throw new Error("schema error is not instanceof core WorkflowError");
    if (scaught.code !== "invalid-input") throw new Error(`unexpected schema code ${scaught.code}`);
    if (schema.workflowStateSchema.$ref !== "#/definitions/WorkflowState")
      throw new Error("workflowStateSchema root ref");
    const builtins = ["scrum", "kanban", "waterfall", "investigation", "experimentation"];
    if (JSON.stringify(registry.registeredMethodologies().slice(0, 5)) !== JSON.stringify(builtins))
      throw new Error("registry does not pre-register the five built-ins");
    for (const name of builtins)
      if (registry.methodologyFactory(name)().name !== name)
        throw new Error(`registry ${name} factory name`);
    let rcaught;
    try {
      registry.methodologyFactory("not-registered");
    } catch (e) {
      rcaught = e;
    }
    if (!(rcaught instanceof core.WorkflowError) || rcaught.code !== "invalid-input")
      throw new Error("registry error identity or code differs from core WorkflowError");
    if (policies.withRiskGate(scrum.scrum(), { gates: ["review"] }).name !== "scrum")
      throw new Error("withRiskGate(scrum()).name is not scrum");
    if (policies.withContextGrounding(kanban.kanban(), { entry: ["dev"] }).name !== "kanban")
      throw new Error("withContextGrounding(kanban()).name is not kanban");
    let pcaught;
    try {
      const m = scrum.scrum();
      const st = core.createState({
        methodology: "scrum",
        config: {},
        stages: [],
        roles: [],
        now: "2026-11-06T00:00:00.000Z",
      });
      policies.recordRiskAssessment(st, m, {
        item: "A",
        level: "high",
        factors: [],
        ref: "r",
        by: "human",
        bogus: 1,
      });
    } catch (e) {
      pcaught = e;
    }
    if (!(pcaught instanceof core.WorkflowError) || pcaught.code !== "invalid-input")
      throw new Error("policies error identity or code differs from core WorkflowError");
  } catch (e) {
    console.error(`FAIL ${label}: ${e.message}`);
    process.exit(1);
  }
}

const url = (p) => pathToFileURL(resolve(p)).href;
verify(
  "esm",
  await import(url("dist/index.mjs")),
  await import(url("dist/scrum/index.mjs")),
  await import(url("dist/kanban/index.mjs")),
  await import(url("dist/waterfall/index.mjs")),
  await import(url("dist/schema/index.mjs")),
  await import(url("dist/investigation/index.mjs")),
  await import(url("dist/experimentation/index.mjs")),
  await import(url("dist/registry/index.mjs")),
  await import(url("dist/policies/index.mjs")),
  await import(url("dist/drive/index.mjs")),
  await import(url("dist/drive-import/index.mjs")),
);
const require = createRequire(import.meta.url);
verify(
  "cjs",
  require("./../dist/index.cjs"),
  require("./../dist/scrum/index.cjs"),
  require("./../dist/kanban/index.cjs"),
  require("./../dist/waterfall/index.cjs"),
  require("./../dist/schema/index.cjs"),
  require("./../dist/investigation/index.cjs"),
  require("./../dist/experimentation/index.cjs"),
  require("./../dist/registry/index.cjs"),
  require("./../dist/policies/index.cjs"),
  require("./../dist/drive/index.cjs"),
  require("./../dist/drive-import/index.cjs"),
);

// spec 33.15: loading the drive entry loads no code of the import, in whatever chunk the bundler put it
function loads(file, seen = new Set()) {
  if (seen.has(file)) return seen;
  seen.add(file);
  for (const [, to] of readFileSync(file, "utf8").matchAll(
    /(?:from|import|require\()\s*["'](\.[^"']+)["']/g,
  ))
    loads(resolve(dirname(file), to), seen);
  return seen;
}
for (const ext of ["mjs", "cjs"]) {
  const holds = (entry) =>
    [...loads(resolve(`dist/${entry}/index.${ext}`))].some((f) =>
      readFileSync(f, "utf8").includes("importDrive input"),
    );
  if (!holds("drive-import"))
    throw new Error("the mark of the import code is gone; update this check");
  if (holds("drive")) throw new Error(`dist/drive/index.${ext} loads the import code`);
}
// C3-spec section 14: the integrated entry in both formats, and no other entry loads code of it
const INTEGRATED = [
  "CONTRACT_VERSION",
  "answerPending",
  "authorizeEffect",
  "cancelAttempt",
  "fileStore",
  "nodeClock",
  "nodeDigest",
  "nodeIds",
  "recordArtifact",
  "recoverIntegrated",
  "requestEffect",
  "revokeGrant",
  "runIntegrated",
  "verifyAgain",
];
for (const [ext, core, integrated] of [
  ["mjs", await import(url("dist/index.mjs")), await import(url("dist/integrated/index.mjs"))],
  ["cjs", require("./../dist/index.cjs"), require("./../dist/integrated/index.cjs")],
]) {
  const names = Object.keys(integrated).sort().join();
  if (names !== [...INTEGRATED].sort().join())
    throw new Error(`integrated ${ext} exports ${names}`);
  let caught;
  try {
    await integrated.fileStore(resolve("dist/no-such-project")).load();
  } catch (e) {
    caught = e;
  }
  if (!(caught instanceof core.WorkflowError) || caught.code !== "invalid-input")
    throw new Error(`integrated ${ext} error identity or code differs from core WorkflowError`);
  if (!/^sha256:[0-9a-f]{64}$/.test(integrated.nodeDigest().sha256("x")))
    throw new Error(`integrated ${ext} digest`);

}
// Neither the runtime nor the profiles are in another entry: a text of each that only it may load.
for (const [own, mark] of [
  ["integrated", "the runner was interrupted"],
  ["profiles", "withProfiles: this methodology has profiles already"],
])
  for (const [ext, kind] of [
    ["mjs", "import"],
    ["cjs", "require"],
  ]) {
    const holds = (entry) =>
      [...loads(resolve(entry))].some((f) => readFileSync(f, "utf8").includes(mark));
    if (!holds(`dist/${own}/index.${ext}`))
      throw new Error(`the mark of the ${own} code is gone; update this check`);
    const pkg = JSON.parse(readFileSync("package.json", "utf8"));
    for (const [name, target] of Object.entries(pkg.exports)) {
      const file = target[kind].default;
      if (name !== `./${own}` && holds(file)) throw new Error(`${file} loads the ${own} code`);
    }
  }

// C3-spec section 14: a job with the runtime of one format and the methodology of the other. The job does
// not allow the model that ran, so the methodology refuses with the error class of its own copy.
async function mixedJob(integrated, core, drive) {
  const methodology = drive.drive();
  const at = { now: "2026-12-27T09:00:00.000Z" };
  const empty = core.init({ methodology, config: {}, ...at }).state;
  const job = { id: "job1", goal: "g", models: { implementer: ["model-x"] } };
  const units = [{ item: { id: "U-1", title: "one", acceptance: ["ok"] } }];
  let state = methodology.ceremonies.open(empty, { by: "planner", ...at, job, units }).state;
  let revision = 0;
  const clock = integrated.nodeClock();
  const receipts = new Map();
  const ports = {
    clock,
    ids: integrated.nodeIds(),
    digest: integrated.nodeDigest(),
    store: {
      load: async () => ({ state: structuredClone(state), revision: String(revision) }),
      save: async (next, expected) => {
        if (expected !== String(revision)) return { kind: "conflict" };
        state = structuredClone(next);
        return { kind: "saved", revision: String(++revision) };
      },
    },
    runner: {
      capacity: async () => 1,
      start: async ({ envelope: { identity, revisions } }) => {
        const report = {
          contractVersion: 1,
          kind: "execution-report",
          identity,
          inputDigest: revisions.inputDigest,
          reportedBy: { hostId: "host-1" },
          state: "completed",
          result: "succeeded",
          usage: {
            kind: "actual",
            tokensIn: 3,
            tokensOut: 2,
            durationMs: 1,
            model: "model-z",
            provenance: { source: "host", hostId: "host-1" },
          },
          evidence: [],
          observedAt: clock.now(),
          handoff: {
            item: identity.itemId,
            role: identity.role,
            produced: [],
            notes: "n",
            do_not: [],
            open_questions: [],
          },
        };
        receipts.set(identity.attemptId, { ref: refOf(identity), receipt: { report } });
        return { kind: "started" };
      },
      status: async () => ({ kind: "finished" }),
      cancel: async () => ({ kind: "finished" }),
    },
    receipts: {
      pending: async () => [...receipts.values()].map(({ ref }) => ref),
      read: async ({ attemptId }) =>
        receipts.has(attemptId)
          ? { kind: "receipt", receipt: receipts.get(attemptId).receipt }
          : { kind: "none" },
      acknowledge: async ({ attemptId }) => void receipts.delete(attemptId),
    },
    facts: async () => ({
      hostId: "host-1",
      tableId: "table-1",
      kind: "fake",
      contractVersions: [1],
      idempotentStart: true,
      fencing: true,
      seals: true,
      durableReceipts: true,
      grants: "enforced",
      isolation: "enforced",
      usage: "actual",
    }),
  };
  const refOf = ({ runId, dispatchId, itemId, attemptId }) => ({
    runId,
    dispatchId,
    itemId,
    attemptId,
  });
  const result = await integrated.runIntegrated(ports, {
    methodologyAt: () => methodology,
    trustedHosts: ["host-1"],
    evidence: "none",
    policy: { actions: {} },
    facts: (s, item) => ({ job: s.ext.drive.job, unit: s.ext.drive.units[item.id] ?? {} }),
    startGrant: () => undefined,
    actorFor: () => "agent-7",
    modelFor: () => "model-x",
  });
  const [line] = state.accounting;
  const seen = `${result.status}, ${JSON.stringify(result.problems)}, ${JSON.stringify(line)}`;
  // booked under the model that was asked for, and a person is asked
  if (result.status !== "waiting" || line?.model !== "model-x" || line.tokensIn !== 3)
    throw new Error(`a job with two copies of the package ended as ${seen}`);
}
const both = {
  esm: await Promise.all(
    ["index", "drive/index", "integrated/index"].map((f) => import(url(`dist/${f}.mjs`))),
  ),
  cjs: ["index", "drive/index", "integrated/index"].map((f) => require(`./../dist/${f}.cjs`)),
};
await mixedJob(both.esm[2], both.cjs[0], both.cjs[1]);
await mixedJob(both.cjs[2], both.esm[0], both.esm[1]);

// D1-spec section 8 and P14: the profiles entry
const PROFILES = [
  "acceptExecution",
  "planOf",
  "planView",
  "profileGuard",
  "profilePasses",
  "profileSchema",
  "readProfile",
  "recordDispatch",
  "recordPlan",
  "recordSubject",
  "resolvePlan",
  "resolvedPlanSchema",
  "tightenPolicy",
  "withProfiles",
];
/** A host without the runtime: one item from its plan to a gate that opens on accepted evidence. */
function gateOpens(name, { core, kanban, profiles }) {
  const names = Object.keys(profiles).sort().join();
  if (names !== [...PROFILES].sort().join()) throw new Error(`profiles ${name} exports ${names}`);
  const now = "2026-12-28T09:00:00.000Z";
  const hex = (c, n) => c.repeat(n);
  const commit = hex("1", 40);
  const artifactDigest = `sha256:${hex("a", 64)}`;
  const harnessDigest = `sha256:${hex("b", 64)}`;
  const inputDigest = `sha256:${hex("c", 64)}`;
  const must = (r) => {
    if (r.ok) return r.value;
    throw new Error(`profiles ${name}: ${JSON.stringify(r.rejections)}`);
  };
  const profile = {
    id: "bug-fix",
    version: 1,
    title: "Fix a fault",
    applies: { classes: ["bug-fix"] },
    practices: [{ kind: "check", evidence: "test-run" }],
  };
  const binding = {
    profiles: [profile],
    active: ["bug-fix@1"],
    start: ["dev"],
    gates: [{ id: "release", stage: "review" }],
    harness: { "test-run": [harnessDigest] },
    reviewers: ["assessor"],
    trustedHosts: ["host-1"],
  };
  let wrong;
  try {
    profiles.profileGuard({ ...binding, gates: [] });
  } catch (e) {
    wrong = e;
  }
  if (!(wrong instanceof core.WorkflowError) || wrong.code !== "invalid-input")
    throw new Error(`profiles ${name} error identity or code differs from core WorkflowError`);

  const m = profiles.withProfiles(kanban.kanban(), binding);
  const assessor = {
    id: "assessor",
    name: "assessor",
    modelTier: "small",
    capabilities: ["verify"],
    canApprove: [],
    inputs: [],
    outputs: [],
    do_not: [],
  };
  const by = "service-request-manager";
  const roles = [...m.defaultRoles(m.validateConfig({})), assessor];
  let s = core.init({ methodology: m, config: {}, roles, now }).state;
  const item = { id: "T-1", title: "one", type: "bug", weight: 1, acceptance: ["ok"] };
  s = core.addItem(s, item, by, now);
  s = m.ceremonies.replenishment(s, { by, now, items: ["T-1"] }).state;
  const start = () => core.next(s, m, { now });
  if (start().briefs.length) throw new Error(`profiles ${name}: an item started without a plan`);
  s = must(profiles.recordPlan(s, { item: "T-1", by: "human" }, binding, now)).state;
  const complete = () => {
    const { role } = s.items["T-1"];
    const handoff = {
      item: "T-1",
      role,
      produced: [{ kind: "test-output", ref: "ci" }],
      notes: "n",
      do_not: [],
      open_questions: [],
    };
    const times = { durationMs: 1, startedAt: now, endedAt: now };
    const usage = { item: "T-1", role, model: "x", tokensIn: 1, tokensOut: 1, ...times };
    return core.complete(s, m, handoff, usage, now).state;
  };
  /** The run of the item now: dispatched, reported and accepted as the host saw it. */
  const work = (attemptId) => {
    const planned = start();
    s = planned.state;
    const ref = { runId: "run-1", dispatchId: "d-1", itemId: "T-1", attemptId };
    const worker = { actor: "agent-1", role: s.items["T-1"].role };
    const provenance = { source: "host", hostId: "host-1" };
    s = must(profiles.recordDispatch(s, { attempt: ref, worker }, now));
    const subject = { item: "T-1", commit, artifactDigest, stage: "delivered", hostId: "host-1" };
    s = must(profiles.recordSubject(s, { ...subject, by: worker }, ["host-1"], now));
    const identity = { ...ref, ...worker };
    const seq = `seq:${s.events.at(-1).seq}`;
    const dispatch = {
      contractVersion: 1,
      kind: "dispatch",
      identity,
      revisions: { workflowRevision: seq, profileRevision: inputDigest, inputDigest },
      brief: planned.briefs[0],
      reservation: { key: `run-1/d-1/${attemptId}`, tokens: 1, wallclockMs: 1000 },
      grants: [],
      issuedAt: now,
      deadlineAt: "2026-12-28T10:00:00.000Z",
    };
    const evidence = {
      kind: "test-run",
      ref: `ci/${attemptId}`,
      by: worker.actor,
      at: now,
      attemptId,
      commit,
      artifactDigest,
      harnessDigest,
      result: "succeeded",
      provenance,
    };
    const report = {
      contractVersion: 1,
      kind: "execution-report",
      identity,
      inputDigest,
      reportedBy: { hostId: "host-1" },
      state: "completed",
      result: "succeeded",
      startedAt: now,
      endedAt: now,
      observedAt: now,
      evidence: [evidence],
      usage: { kind: "unknown", reason: "not measured", provenance },
      handoff: {
        item: "T-1",
        role: worker.role,
        produced: [],
        notes: "n",
        do_not: [],
        open_questions: [],
      },
    };
    const attempt = { ref, state: "running", at: now };
    const ctx = { dispatch, attempt, trustedHosts: ["host-1"] };
    return () => (s = must(profiles.acceptExecution(s, report, ctx, now)).state);
  };
  // the first report never comes: its item goes on, and the gate has nothing to stand on
  work("a-1");
  s = complete();
  const accept = work("a-2");
  const data = { level: "low", factors: [] };
  s = core.addEvidence(s, "T-1", { kind: "risk-assessment", ref: "r", by: "assessor", data }, now);
  let refused;
  try {
    complete();
  } catch (e) {
    refused = e;
  }
  if (!(refused instanceof core.WorkflowError) || !/"test-run" is missing/.test(refused.message))
    throw new Error(`profiles ${name}: the gate does not ask for its evidence: ${refused}`);
  accept();
  s = complete();
  const passed = s.events.some((e) => e.type === "gate.trusted" && e.payload.item === "T-1");
  if (!passed || s.items["T-1"].status !== "done")
    throw new Error(`profiles ${name}: the gate did not open: ${JSON.stringify(s.items["T-1"])}`);
  if (profiles.profilePasses(s, binding).length)
    throw new Error(`profiles ${name}: a pass is not confirmed`);
}

/** The package as a user installs it: packed, unpacked, and loaded by its names. */
async function installed(use) {
  const dir = mkdtempSync(join(tmpdir(), "exwf-pack-"));
  try {
    const shell = process.platform === "win32";
    const pack = ["pack", "--ignore-scripts", "--json", "--pack-destination", dir];
    execFileSync("npm", pack, { shell, stdio: ["ignore", "ignore", "inherit"] });
    const tarball = readdirSync(dir).find((f) => f.endsWith(".tgz"));
    execFileSync("tar", ["-xzf", tarball], { cwd: dir });
    const modules = join(dir, "node_modules");
    mkdirSync(modules);
    renameSync(join(dir, "package"), join(modules, "ex-workflow"));
    const { dependencies } = JSON.parse(readFileSync("package.json", "utf8"));
    for (const name of Object.keys(dependencies))
      symlinkSync(realpathSync(join("node_modules", name)), join(modules, name), "junction");
    const names = { core: "ex-workflow", kanban: "ex-workflow/kanban", profiles: "ex-workflow/profiles" };
    const each = (line) => Object.entries(names).map(line).join("\n");
    writeFileSync(
      join(dir, "host.mjs"),
      each(([key, name]) => `export * as ${key} from "${name}";`),
    );
    writeFileSync(
      join(dir, "host.cjs"),
      each(([key, name]) => `exports.${key} = require("${name}");`),
    );
    use("esm", await import(pathToFileURL(join(dir, "host.mjs")).href));
    use("cjs", require(join(dir, "host.cjs")));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
await installed(gateOpens);
console.log("ok");
