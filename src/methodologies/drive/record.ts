import { failInput } from "../../core/errors.ts";
import { readExt, writeExt } from "../../interface/ext.ts";
import { is, mapCheck, recordCheck, type ChecksOf, type FieldChecks } from "./fields.ts";
import type { DriveModule, DriveWorkflow } from "./hooks.ts";
import type { DriveJob, DriveState, DriveUnit } from "./state.ts";

type OwnUnit = Pick<DriveUnit, "brief_path" | "verify" | "irreversible" | "prove">;
type OwnJob = Pick<
  DriveJob,
  "id" | "goal" | "done" | "constraints" | "repo" | "files" | "next" | "notes" | "do_not"
>;
const UNIT = {
  brief_path: is.text,
  verify: is.text,
  irreversible: is.flag,
  prove: is.text,
} satisfies ChecksOf<OwnUnit>;
const JOB = {
  id: is.text,
  goal: is.text,
  done: is.text,
  constraints: is.texts,
  repo: is.text,
  files: is.texts,
  next: is.text,
  notes: is.text,
  do_not: is.texts,
} satisfies ChecksOf<OwnJob>;

const merged = (own: FieldChecks, parts: FieldChecks[]): FieldChecks =>
  Object.assign({}, own, ...parts) as FieldChecks;

const unitFields = (modules: readonly DriveModule[]) =>
  merged(
    UNIT,
    modules.map((m) => m.unit),
  );
export const unitCheck = (modules: readonly DriveModule[]) => recordCheck(unitFields(modules));
/** A unit as `update` takes it: its fields, and the item's dependencies. */
export const unitUpdateCheck = (modules: readonly DriveModule[]) =>
  recordCheck({ ...unitFields(modules), depends_on: is.texts });
export const jobCheck = (modules: readonly DriveModule[]) =>
  recordCheck(
    merged(
      JOB,
      modules.map((m) => m.job),
    ),
    ["id", "goal"],
  );
const stateCheck = (modules: readonly DriveModule[]) =>
  recordCheck(
    merged(
      { job: jobCheck(modules), settled: is.whole, units: mapCheck(unitCheck(modules)) },
      modules.map((m) => m.record),
    ),
    ["job", "settled", "units"],
  );

const broken = (what: string): never =>
  failInput(
    `the drive record is not valid: ext.drive${what}`,
    "restore the state file, or correct the named field",
  );

/** A reader of `ext.drive` that checks a record once per reader; nothing when no job is open yet. */
export function driveReader(
  modules: readonly DriveModule[],
): (state: DriveWorkflow) => DriveState | undefined {
  const check = stateCheck(modules);
  const good = new WeakSet<object>();
  return (state) => {
    const raw = readExt(state, "drive");
    if (raw === undefined) return undefined;
    if (good.has(raw as object)) return raw as DriveState;
    const problem = check(raw);
    if (problem !== undefined) broken(problem);
    const stray = Object.keys((raw as DriveState).units).find(
      (id) => !Object.hasOwn(state.items, id),
    );
    if (stray !== undefined) broken(`.units[${JSON.stringify(stray)}] has no item`);
    good.add(raw as object);
    return raw as DriveState;
  };
}

export const writeDrive = (state: DriveWorkflow, drive: DriveState): DriveWorkflow =>
  writeExt(state, "drive", drive);

/** The item's unit; an item without one has no extra facts. */
export const unitOf = (drive: DriveState, id: string): DriveUnit =>
  Object.hasOwn(drive.units, id) ? drive.units[id]! : {};
