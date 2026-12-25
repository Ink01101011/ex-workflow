import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";

function verify(label, core, scrum, kanban, waterfall, schema, investigation, experimentation, registry, policies, drive) {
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
verify("esm", await import(url("dist/index.mjs")), await import(url("dist/scrum/index.mjs")), await import(url("dist/kanban/index.mjs")), await import(url("dist/waterfall/index.mjs")), await import(url("dist/schema/index.mjs")), await import(url("dist/investigation/index.mjs")), await import(url("dist/experimentation/index.mjs")), await import(url("dist/registry/index.mjs")), await import(url("dist/policies/index.mjs")), await import(url("dist/drive/index.mjs")));
const require = createRequire(import.meta.url);
verify("cjs", require("./../dist/index.cjs"), require("./../dist/scrum/index.cjs"), require("./../dist/kanban/index.cjs"), require("./../dist/waterfall/index.cjs"), require("./../dist/schema/index.cjs"), require("./../dist/investigation/index.cjs"), require("./../dist/experimentation/index.cjs"), require("./../dist/registry/index.cjs"), require("./../dist/policies/index.cjs"), require("./../dist/drive/index.cjs"));
console.log("ok");
