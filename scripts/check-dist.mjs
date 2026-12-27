import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

function verify(label, core, scrum, kanban, waterfall, schema, investigation, experimentation, registry, policies, drive, driveImport) {
  try {
    let caught;
    try {
      scrum.validateScrumConfig({});
    } catch (e) {
      caught = e;
    }
    if (!(caught instanceof core.WorkflowError)) throw new Error("scrum error is not instanceof core WorkflowError");
    if (caught.code !== "config-invalid") throw new Error(`unexpected code ${caught.code}`);
    if (scrum.scrum().name !== "scrum") throw new Error("scrum().name is not scrum");
    let kcaught;
    try {
      kanban.validateKanbanConfig({ columns: 5 });
    } catch (e) {
      kcaught = e;
    }
    if (!(kcaught instanceof core.WorkflowError)) throw new Error("kanban error is not instanceof core WorkflowError");
    if (kcaught.code !== "config-invalid") throw new Error(`unexpected kanban code ${kcaught.code}`);
    if (kanban.kanban().name !== "kanban") throw new Error("kanban().name is not kanban");
    let wcaught;
    try {
      waterfall.validateWaterfallConfig({ phases: 5 });
    } catch (e) {
      wcaught = e;
    }
    if (!(wcaught instanceof core.WorkflowError)) throw new Error("waterfall error is not instanceof core WorkflowError");
    if (wcaught.code !== "config-invalid") throw new Error(`unexpected waterfall code ${wcaught.code}`);
    if (waterfall.waterfall().name !== "waterfall") throw new Error("waterfall().name is not waterfall");
    for (const [name, module] of Object.entries({ investigation, experimentation })) {
      if (module[name]().name !== name) throw new Error(`${name} factory name`);
      let caught;
      try { module[`validate${name[0].toUpperCase()}${name.slice(1)}Config`]({}); } catch (error) { caught = error; }
      if (!(caught instanceof core.WorkflowError) || caught.code !== "config-invalid")
        throw new Error(`${name} error identity or code differs from core WorkflowError`);
    }
    if (drive.drive().name !== "drive") throw new Error("drive factory name");
    let dcaught;
    try { drive.validateDriveConfig({ concurrency: 0 }); } catch (e) { dcaught = e; }
    if (!(dcaught instanceof core.WorkflowError) || dcaught.code !== "config-invalid")
      throw new Error("drive error identity or code differs from core WorkflowError");
    if ("importDrive" in drive) throw new Error("drive carries importDrive");
    let icaught;
    try { driveImport.importDrive({}); } catch (e) { icaught = e; }
    if (!(icaught instanceof core.WorkflowError) || icaught.code !== "invalid-input")
      throw new Error("drive-import error identity or code differs from core WorkflowError");
    let scaught;
    try {
      schema.assertValid(schema.roleSchema, { id: 1 }, "role");
    } catch (e) {
      scaught = e;
    }
    if (!(scaught instanceof core.WorkflowError)) throw new Error("schema error is not instanceof core WorkflowError");
    if (scaught.code !== "invalid-input") throw new Error(`unexpected schema code ${scaught.code}`);
    if (schema.workflowStateSchema.$ref !== "#/definitions/WorkflowState") throw new Error("workflowStateSchema root ref");
    const builtins = ["scrum", "kanban", "waterfall", "investigation", "experimentation"];
    if (JSON.stringify(registry.registeredMethodologies().slice(0, 5)) !== JSON.stringify(builtins))
      throw new Error("registry does not pre-register the five built-ins");
    for (const name of builtins)
      if (registry.methodologyFactory(name)().name !== name) throw new Error(`registry ${name} factory name`);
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
      const st = core.createState({ methodology: "scrum", config: {}, stages: [], roles: [], now: "2026-11-06T00:00:00.000Z" });
      policies.recordRiskAssessment(st, m, { item: "A", level: "high", factors: [], ref: "r", by: "human", bogus: 1 });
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
verify("esm", await import(url("dist/index.mjs")), await import(url("dist/scrum/index.mjs")), await import(url("dist/kanban/index.mjs")), await import(url("dist/waterfall/index.mjs")), await import(url("dist/schema/index.mjs")), await import(url("dist/investigation/index.mjs")), await import(url("dist/experimentation/index.mjs")), await import(url("dist/registry/index.mjs")), await import(url("dist/policies/index.mjs")), await import(url("dist/drive/index.mjs")), await import(url("dist/drive-import/index.mjs")));
const require = createRequire(import.meta.url);
verify("cjs", require("./../dist/index.cjs"), require("./../dist/scrum/index.cjs"), require("./../dist/kanban/index.cjs"), require("./../dist/waterfall/index.cjs"), require("./../dist/schema/index.cjs"), require("./../dist/investigation/index.cjs"), require("./../dist/experimentation/index.cjs"), require("./../dist/registry/index.cjs"), require("./../dist/policies/index.cjs"), require("./../dist/drive/index.cjs"), require("./../dist/drive-import/index.cjs"));

// spec 33.15: loading the drive entry loads no code of the import, in whatever chunk the bundler put it
function loads(file, seen = new Set()) {
  if (seen.has(file)) return seen;
  seen.add(file);
  for (const [, to] of readFileSync(file, "utf8").matchAll(/(?:from|import|require\()\s*["'](\.[^"']+)["']/g))
    loads(resolve(dirname(file), to), seen);
  return seen;
}
for (const ext of ["mjs", "cjs"]) {
  const holds = (entry) =>
    [...loads(resolve(`dist/${entry}/index.${ext}`))].some((f) => readFileSync(f, "utf8").includes("importDrive input"));
  if (!holds("drive-import")) throw new Error("the mark of the import code is gone; update this check");
  if (holds("drive")) throw new Error(`dist/drive/index.${ext} loads the import code`);
}
// C3-spec section 14: the integrated entry in both formats, and no other entry loads code of it
const INTEGRATED = [
  "CONTRACT_VERSION", "answerPending", "authorizeEffect", "cancelAttempt", "fileStore", "nodeClock",
  "nodeDigest", "nodeIds", "recordArtifact", "recoverIntegrated", "requestEffect", "revokeGrant",
  "runIntegrated", "verifyAgain",
];
for (const [ext, core, integrated] of [
  ["mjs", await import(url("dist/index.mjs")), await import(url("dist/integrated/index.mjs"))],
  ["cjs", require("./../dist/index.cjs"), require("./../dist/integrated/index.cjs")],
]) {
  const names = Object.keys(integrated).sort().join();
  if (names !== [...INTEGRATED].sort().join()) throw new Error(`integrated ${ext} exports ${names}`);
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
    [...loads(resolve(entry))].some((f) => readFileSync(f, "utf8").includes("the runner was interrupted"));
  if (!holds(`dist/integrated/index.${ext}`)) throw new Error("the mark of the integrated code is gone; update this check");
  const pkg = JSON.parse(readFileSync("package.json", "utf8"));
  for (const [name, target] of Object.entries(pkg.exports)) {
    const file = target[ext === "mjs" ? "import" : "require"].default;
    if (name !== "./integrated" && holds(file)) throw new Error(`${file} loads the integrated code`);
  }
}
console.log("ok");
