import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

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

  const holds = (entry) =>
    [...loads(resolve(entry))].some((f) =>
      readFileSync(f, "utf8").includes("the runner was interrupted"),
    );
  if (!holds(`dist/integrated/index.${ext}`))
    throw new Error("the mark of the integrated code is gone; update this check");
  const pkg = JSON.parse(readFileSync("package.json", "utf8"));
  for (const [name, target] of Object.entries(pkg.exports)) {
    const file = target[ext === "mjs" ? "import" : "require"].default;
    if (name !== "./integrated" && holds(file))
      throw new Error(`${file} loads the integrated code`);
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
console.log("ok");
