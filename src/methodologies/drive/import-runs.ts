// The finished runs of an imported job (spec 33.14). Each is started and completed as `next()` and
// `complete()` would have done it at the time, so ids, lines, shares and spent come from the same code.
import { complete } from "../../core/complete.ts";
import { fail } from "../../core/errors.ts";
import { clearBlocker } from "../../core/items/blockers.ts";
import { moveItem } from "../../core/items/move.ts";
import { getItem, patchItem } from "../../core/items/record.ts";
import { assignRole } from "../../core/planner.ts";
import { roleOf } from "../../core/roles/lookup.ts";
import type { Handoff, Methodology, Verdict } from "../../core/types.ts";
import { readExt } from "../../interface/ext.ts";
import type { DriveModule, DriveWorkflow } from "./hooks.ts";
import type { DriveImport, ImportedHandoff, ImportedRun, ImportedUnit } from "./import-input.ts";
import { composeDrive } from "./methodology.ts";
import { MODULES } from "./modules.ts";
import { writeDrive } from "./record.ts";
import { WORK } from "./stages.ts";
import type { DriveState } from "./state.ts";
import { bookExits } from "./usage.ts";
import type { DriveAccounting, RunFacts } from "./usage-runs.ts";

/** Collects what the import accepted or could not know: `about` is listed under `what`. */
export type Note = (what: string, about: string) => void;
type Drive = Methodology<unknown, "drive">;

/** `drive` for runs that are over: what a rule refuses today is noted, and no review opens. */
export function pastDrive(note: Note): Drive {
  const modules = MODULES.map((m): DriveModule => {
    if (m.id === "usage") return { ...m, settle: (ctx, { exits }) => bookExits(ctx, exits, true) };
    if (m.id !== "review") return m;
    const { settle: _settle, ...rest } = m;
    return rest;
  });
  const past = composeDrive(modules) as Drive;
  const rules = past.rules.map((rule): (typeof past.rules)[number] => ({
    ...rule,
    check(state, action) {
      for (const v of rule.check(state, action)) {
        if (v.rule === "drive-checks") note("finished without a result of its checks", v.item!);
        else if (v.severity === "error") note("kept, although a rule refuses it now", v.message);
      }
      return [];
    },
  }));
  return { ...past, rules };
}

export function clearBlockers(state: DriveWorkflow, id: string, by: string, at: string) {
  let s = state;
  for (const b of getItem(s, id).blockers)
    if (!b.clearedAt) s = clearBlocker(s, id, b.id, by, at, "over before the import");
  return s;
}

interface PastRun {
  /** The id `drive` gives it. */
  id: string;
  run: ImportedRun;
  unit: ImportedUnit;
  last: boolean;
  start: string;
  handoff?: ImportedHandoff;
}

/** The runs in the order they ended, each with its number, its start and its handoff. */
function lineUp(input: DriveImport, note: Note): PastRun[] {
  const { units, runs = [], handoffs = [] } = input;
  const byItem = new Map(units.map((unit) => [unit.item.id, { unit, runs: [] as PastRun[] }]));
  const of = (item: string, what: string) =>
    byItem.get(item) ??
    fail(
      "unknown-item",
      `a ${what} names the unknown unit "${item}"`,
      `add it to units, or leave the ${what} out`,
      { items: [item] },
    );
  const ordered = [...runs];
  ordered.sort((a, b) => Date.parse(a.endedAt) - Date.parse(b.endedAt));
  const out = ordered.map((run) => {
    const { unit, runs: own } = of(run.item, "run");
    const id = `${run.item}#${own.length + 1}`;
    const { startedAt: given, endedAt: end } = run;
    const before = own.at(-1);
    if (before) before.last = false;
    let start = given ?? end;
    if (Date.parse(start) > Date.parse(end)) start = end;
    if (before && Date.parse(start) < Date.parse(before.run.endedAt)) start = before.run.endedAt;
    if (given === undefined) note("start not known, so its end stands there", id);
    else if (start !== given) note(`start moved, because it does not fit the unit's runs`, id);
    const entry: PastRun = { id, run, unit, last: true, start };
    own.push(entry);
    return entry;
  });
  const given = new Map<string, ImportedHandoff[]>();
  for (const h of handoffs) given.set(h.item, [...(given.get(h.item) ?? []), h]);
  for (const [item, list] of given) {
    const own = of(item, "handoff").runs;
    if (list.length > own.length)
      fail(
        "invalid-input",
        `"${item}" has ${list.length} handoff(s) and ${own.length} run(s)`,
        "add a run for each handoff; one with only item and endedAt says that its usage is unknown",
        { items: [item] },
      );
    // where some were lost, the older ones were
    list.forEach((h, i) => (own[own.length - list.length + i]!.handoff = h));
  }
  return out;
}

/** The verdict that is recorded: only the last run of a unit can have finished it. */
function verdictOf({ id, unit, last, handoff }: PastRun, input: DriveImport, note: Note): Verdict {
  const closes = last && unit.status === "done";
  if (!handoff) return closes ? "done" : "partial";
  const said = handoff.verdict ?? "done";
  const item = unit.item.id;
  const asked =
    input.questions?.some((q) => q.item === item) ||
    input.units.some((u) => u.item.type === "question" && u.item.parent === item);
  const stands =
    said === "done" || said === "needs-review"
      ? closes
      : said !== "escalate" ||
        (last && !asked && (unit.status === "todo" || unit.status === "blocked"));
  if (stands) return said;
  note("recorded as partial, because the unit went on or its question is known", `${id} (${said})`);
  return "partial";
}

export function replay(
  opened: DriveWorkflow,
  { live, past }: { live: Drive; past: Drive },
  input: DriveImport,
  by: string,
  note: Note,
): DriveWorkflow {
  const { models = {} } = input.job;

  function start(state: DriveWorkflow, { run, handoff, start: at }: PastRun): DriveWorkflow {
    const s = clearBlockers(state, run.item, by, at);
    const role =
      run.role ??
      handoff?.role ??
      assignRole(s, getItem(s, run.item), live.plannerOptions(s).roleFor).id;
    if (!roleOf(s, role))
      fail(
        "unknown-role",
        `a run of "${run.item}" names the unknown role "${role}"`,
        `use one of: ${Object.keys(s.roles).join(", ")}`,
        { items: [run.item] },
      );
    const moved = moveItem(s, run.item, { stage: WORK, status: "in_progress" }, role, at);
    return patchItem(moved, run.item, (i) => ({ ...i, role }));
  }

  function end(state: DriveWorkflow, entry: PastRun): DriveWorkflow {
    const { id, run, unit, last, handoff } = entry;
    const {
      item,
      role: _role,
      model,
      tokensIn = 0,
      tokensOut = 0,
      durationMs = 0,
      startedAt: _start,
      endedAt,
      ...facts
    } = run;
    const role = getItem(state, item).role!;
    if (tokensIn + tokensOut === 0) note("usage not known, so nothing is charged", id);
    if (model !== undefined && Object.hasOwn(models, role) && !models[role]!.includes(model))
      note("ran on a model that job.models does not allow", `${id} (${model})`);
    const closes = last && unit.status === "done";
    if (!handoff && !closes && tokensIn + tokensOut + durationMs === 0)
      return named(
        past.ceremonies["release"]!(state, {
          by,
          now: endedAt,
          item,
          reason: run.note ?? "it left no handoff and no usage",
        }).state,
        id,
        { ...facts, ...(model !== undefined && { model }) },
      );
    if (!handoff) note("no handoff", id);
    if (model === undefined) note("model not known", id);
    const verdict = verdictOf(entry, input, note);
    const line: DriveAccounting = {
      item,
      role,
      model: model ?? "unknown",
      tokensIn,
      tokensOut,
      durationMs,
      startedAt: entry.start,
      endedAt,
      ...(tokensIn + tokensOut === 0 && { estimate: true }),
      run: facts,
    };
    const full: Handoff = {
      role,
      produced: [],
      do_not: [],
      open_questions: [],
      ...handoff,
      item,
      verdict,
      notes: handoff?.notes?.trim() ? handoff.notes : "(no notes were recorded)",
    };
    return complete(state, past, full, line, endedAt).state;
  }

  const steps = lineUp(input, note).flatMap((entry) => [
    { at: Date.parse(entry.start), run: (s: DriveWorkflow) => start(s, entry) },
    { at: Date.parse(entry.run.endedAt), run: (s: DriveWorkflow) => end(s, entry) },
  ]);
  // stable: at one time a run that ended first comes first, and its start before its end
  steps.sort((a, b) => a.at - b.at);
  return steps.reduce((s, step) => step.run(s), opened);
}

/** A released run keeps only its times; this adds who ran it. */
function named(state: DriveWorkflow, id: string, facts: RunFacts & { model?: string }) {
  const { basis: _basis, scope: _scope, ...who } = facts;
  const record = readExt<DriveState>(state, "drive")!;
  const runs = record.runs!.map((r) => (r.id === id ? { ...r, ...who } : r));
  return writeDrive(state, { ...record, runs });
}
