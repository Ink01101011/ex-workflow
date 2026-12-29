// Maps the JSON results of check-formal.mjs to what a host reports for the check "formal-model" (#66).
// Opt-in, with docs/adlc/formal/verifier-profile.json: it runs no model checker.
//   node scripts/adlc-formal-evidence.mjs <result.json>...   exit 0 for a full pass only
//   node scripts/adlc-formal-evidence.mjs --harness          the digest that a binding pins
// A full pass is a pass of every configuration of the model, on the files that are there now. The result
// names no commit: the host has to run the check on the artifact it reports it for.
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const FORMAL = "docs/adlc/formal";
const MODEL = "Lifecycle.tla";
const KIND = "formal-model";
/** status of the runner -> outcome of the run; a later one here is worse and decides */
const OUTCOMES = {
  "holds-within-bounds": "succeeded",
  inconclusive: "inconclusive",
  "tool-failure": "crashed",
  violated: "failed",
};

const sha256 = (file) => createHash("sha256").update(readFileSync(file)).digest("hex");
const configsOf = (root) =>
  readdirSync(path.join(root, FORMAL))
    .filter((f) => f.endsWith(".cfg"))
    .toSorted();

/** Every file that makes or reads a result, from the root of the repository. */
export function harnessFiles(root = ROOT) {
  const model = [MODEL, ...configsOf(root), "broken.mjs", "drift.mjs", "mapping.json"];
  return [
    ...[...model, "tool.json", "traces.mjs"].map((f) => `${FORMAL}/${f}`),
    "scripts/adlc-formal-evidence.mjs",
    "scripts/check-formal.mjs",
  ];
}

/** One digest over the names and contents of `harnessFiles`. */
export function harnessDigest(root = ROOT) {
  const lines = harnessFiles(root).map((f) => `${f} ${sha256(path.join(root, f))}\n`);
  return `sha256:${createHash("sha256").update(lines.join("")).digest("hex")}`;
}

/** Why a result that says "holds" is no pass of the files that are there; undefined when it is one. */
function notAPass(result, configs) {
  const formal = path.join(ROOT, FORMAL);
  const { model, config, tool, statesLeft, distinctStates, depth } = result;
  if (model?.file !== MODEL || model.sha256 !== sha256(path.join(formal, MODEL)))
    return "a pass of another model";
  if (!configs.includes(config?.file) || config.sha256 !== sha256(path.join(formal, config.file)))
    return "a pass of another configuration";
  const pinned = JSON.parse(readFileSync(path.join(formal, "tool.json"), "utf8"));
  if (tool?.sha256 !== pinned.sha256 || tool.version !== pinned.version)
    return "a pass of another tool";
  if (statesLeft !== 0 || !(distinctStates > 0) || !(depth > 0))
    return "a pass that has not searched the whole space";
  return undefined;
}

const refused = (reason) => ({ ok: false, reason });

/**
 * `{ ok: true, value: { state, result?, error?, evidence } }` for a report of the host, or
 * `{ ok: false, reason }`: then there is nothing to report as evidence.
 */
export function formalEvidence(results) {
  if (!Array.isArray(results) || results.length === 0) return refused("no list of results");
  const configs = configsOf(ROOT);
  for (const result of results) {
    const status = result?.status;
    if (status === "model-drift") return refused("the model is behind the code (model-drift)");
    if (!Object.hasOwn(OUTCOMES, status ?? "")) return refused("a result of unknown status");
    if (status !== "holds-within-bounds") continue;
    const why = notAPass(result, configs);
    if (why !== undefined) return refused(why);
  }
  const order = Object.keys(OUTCOMES);
  const worst = order[Math.max(...results.map((r) => order.indexOf(r.status)))];
  const outcome = OUTCOMES[worst];
  if (outcome === "crashed") {
    const message = "the model checker gave no result";
    const error = { class: "tool-error", retryable: false, message };
    return { ok: true, value: { state: "crashed", error, evidence: [] } };
  }
  // only a pass has to be complete: one violation is enough to fail
  if (outcome === "succeeded") {
    const passed = results.map((r) => r.config.file);
    const missing = configs.filter((c) => !passed.includes(c));
    if (missing.length) return refused(`no pass of ${missing.join(", ")}`);
  }
  const evidence = [{ kind: KIND, result: outcome, harnessDigest: harnessDigest() }];
  return { ok: true, value: { state: "completed", result: outcome, evidence } };
}

function commandOf(args) {
  if (args[0] === "--harness") return { out: { harnessDigest: harnessDigest() }, code: 0 };
  let out;
  try {
    out = formalEvidence(args.map((f) => JSON.parse(readFileSync(f, "utf8"))));
  } catch (error) {
    out = refused(error.message);
  }
  return { out, code: out.value?.result === "succeeded" ? 0 : 1 };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { out, code } = commandOf(process.argv.slice(2));
  process.stdout.write(`${JSON.stringify(out, null, 2)}\n`);
  process.exitCode = code;
}
