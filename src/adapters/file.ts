import { readdir } from "node:fs/promises";
import path from "node:path";
import { fail, failInput, isReserved } from "../core/errors.ts";
import { withLegacyMirrors, withoutLegacyMirrors } from "../interface/ext.ts";
import { assertValid, roleSchema, workflowStateSchema } from "../schema/index.ts";
import { WORKFLOW_DIR, statePath } from "./paths.ts";
import { NotAFile, parseJson, readRegular, shownError } from "./read.ts";
import { writeAtomic } from "./write.ts";
import type { Brief, Handoff, Role, WorkflowState } from "../core/types.ts";

export { WORKFLOW_DIR, statePath };
export { withStateLock, type LockOptions } from "./lock.ts";

/** Runs `fn`, turning the stack overflow a pathologically deep value causes into a WorkflowError. */
function notTooDeep<T>(what: string, fn: () => T): T {
  try {
    return fn();
  } catch (e) {
    // only the stack overflow (V8: "Maximum call stack size exceeded"); any other RangeError,
    // such as "Invalid string length", is not about nesting and is rethrown as it is
    if (e instanceof RangeError && /maximum call stack size exceeded/i.test(e.message))
      failInput(
        `${what} is nested too deeply to process (${e.message})`,
        "flatten the deeply nested value (an array or object thousands of levels deep)",
      );
    throw e;
  }
}

export async function saveState(root: string, state: WorkflowState): Promise<void> {
  const json = notTooDeep(statePath(root), () => {
    // on disk only ext.<key>; loadState rebuilds the legacy mirror (spec 26)
    const out = JSON.stringify(withoutLegacyMirrors(state), null, 2) + "\n";
    assertValid(workflowStateSchema, JSON.parse(out), statePath(root));
    return out;
  });
  await writeAtomic(root, statePath(root), json);
}

/** Run `fn`, which judges the content of `file`; its refusal shows nothing of a linked file. */
async function judging<T>(root: string, file: string, fn: () => T | Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    throw await shownError(root, [file], e);
  }
}

function readState(file: string, raw: string): WorkflowState {
  const restore = "restore it from git or re-run exwf init";
  const parsed = notTooDeep(file, () => parseJson(raw, file, restore));
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed))
    failInput(`${file} does not contain a workflow state object`, restore);
  const state = parsed as WorkflowState;
  const version: unknown = state.version;
  if (version !== 1)
    fail(
      "state-version",
      `${file} has ${typeof version === "number" ? `schema version ${version}` : "no schema version (a number)"}; this ex-workflow reads version 1`,
      "upgrade ex-workflow, or run the migration this version documents in its changelog",
    );
  notTooDeep(file, () => assertValid(workflowStateSchema, parsed, file));
  for (const [key, item] of Object.entries(state.items))
    if (item.id !== key)
      failInput(
        `${file}: /items/${key} holds item id ${JSON.stringify(item.id)}`,
        `make the key and the id the same at /items/${key}, or restore the file from git`,
      );
  return state;
}

export async function loadState(root: string): Promise<WorkflowState> {
  const file = statePath(root);
  let raw: string;
  try {
    raw = await readRegular(file);
  } catch (e) {
    if (e instanceof NotAFile)
      failInput(
        `cannot read ${file}: ${e.message}`,
        "put the state file in its place, or delete it",
      );
    failInput(
      `no workflow state at ${file}`,
      "run `exwf init <scrum|kanban|waterfall> --config <file>` in this directory first",
    );
  }
  const state = await judging(root, file, () => readState(file, raw));
  const rolesDir = path.join(root, WORKFLOW_DIR, "roles");
  let manifests: string[] = [];
  try {
    manifests = (await readdir(rolesDir)).filter((f) => f.endsWith(".json"));
  } catch {
    /* no extra roles */
  }
  const roles = { ...state.roles };
  for (const f of manifests) {
    const manifestPath = path.join(rolesDir, f);
    const what = `role manifest ${manifestPath}`;
    const role = await judging(root, manifestPath, async () => {
      const text = await readRegular(manifestPath).catch((e: Error) =>
        failInput(`cannot read ${what}: ${e.message}`, "fix or delete that manifest"),
      );
      const value = notTooDeep(what, () => parseJson(text, what, "fix or delete that manifest"));
      notTooDeep(what, () => assertValid(roleSchema, value, what));
      const { id } = value as Role;
      // a role that the state holds already stays: the core refuses its work and names the way out
      if (isReserved(id) && !Object.hasOwn(roles, id))
        failInput(`${what}: role id "${id}" is reserved`, "give the role another id there");
      return value as Role;
    });
    // an existing manifest keeps the 1.1 id rules (spec 26, "Role manifests"); as in 1.1.1 the id
    // "__proto__" is skipped, since assigning it would set the prototype of roles
    if (role.id === "__proto__") continue;
    if (!Object.hasOwn(roles, role.id)) roles[role.id] = role;
  }
  return withLegacyMirrors({ ...state, roles });
}

function inWorkflowDir(root: string, file: string): string {
  if (!path.resolve(file).startsWith(path.resolve(root, WORKFLOW_DIR) + path.sep))
    failInput(
      `${file} resolves outside ${WORKFLOW_DIR}/`,
      "use a plain item id (letters, digits, - _ .)",
    );
  return file;
}

// what makes `<id>.json` a safe file name. The creation-time rules of assertId (pattern, length cap,
// device and prototype names) are not applied to an id that already exists (spec 26)
function assertFileId(id: unknown, what: string): asserts id is string {
  if (
    typeof id !== "string" ||
    id === "" ||
    id.startsWith(".") ||
    id.includes("..") ||
    /[/\\\0]/.test(id)
  )
    failInput(
      `${what} ${JSON.stringify(id)} cannot be a file name under ${WORKFLOW_DIR}/`,
      "use an id with no / \\ NUL or .. and no leading . (e.g. CART-12)",
    );
}

/**
 * Checks the brief file names of one dispatch before any is written: each id is a safe file name
 * and no two names, in the batch or against `.workflow/briefs/`, differ only in letter case.
 */
export async function checkBriefNames(root: string, ids: readonly string[]): Promise<void> {
  const dir = path.join(root, WORKFLOW_DIR, "briefs");
  const taken = new Map<string, string>();
  for (const f of await readdir(dir).catch(() => [] as string[])) taken.set(f.toLowerCase(), f);
  const batch = new Map<string, string>();
  for (const id of ids) {
    assertFileId(id, "brief item id");
    const name = `${id}.json`;
    inWorkflowDir(root, path.join(dir, name));
    const key = name.toLowerCase();
    // on a case-insensitive file system A.json and a.json are one file
    const clash = [batch.get(key), taken.get(key)].find((f) => f !== undefined && f !== name);
    if (clash)
      failInput(
        `item "${id}": its brief ${name} differs only in letter case from the brief ${clash} of another item`,
        "give ids that differ by more than letter case (re-add one item under a new id); briefs/<id>.json would overwrite each other on macOS and Windows",
      );
    batch.set(key, name);
  }
}

export async function saveBrief(root: string, brief: Brief): Promise<string> {
  await checkBriefNames(root, [brief.item.id]);
  const file = path.join(root, WORKFLOW_DIR, "briefs", `${brief.item.id}.json`);
  await writeAtomic(root, file, JSON.stringify(brief, null, 2) + "\n");
  return file;
}

export async function saveHandoff(root: string, handoff: Handoff, seq: number): Promise<string> {
  assertFileId(handoff.item, "handoff item id");
  if (!Number.isSafeInteger(seq) || seq < 0)
    failInput(
      `handoff seq ${String(seq)} is not a non-negative integer`,
      "pass the state's event count after complete (res.state.events.length)",
    );
  const file = inWorkflowDir(
    root,
    path.join(root, WORKFLOW_DIR, "handoffs", `${handoff.item}-${seq}.json`),
  );
  await writeAtomic(root, file, JSON.stringify(handoff, null, 2) + "\n");
  return file;
}
