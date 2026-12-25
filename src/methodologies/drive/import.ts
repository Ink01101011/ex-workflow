// A job that began elsewhere (spec 33.14): its state as if `drive` had run it so far. This file is the
// entry `ex-workflow/drive-import` (33.15); nothing that `ex-workflow/drive` loads may import it.
import { failTransition, WorkflowError } from "../../core/errors.ts";
import { raiseBlocker } from "../../core/items/blockers.ts";
import { moveItem } from "../../core/items/move.ts";
import { addItem, editItem, getItem, patchItem } from "../../core/items/record.ts";
import { init } from "../../core/methodology.ts";
import { rolesWith } from "../../core/roles/lookup.ts";
import { appendEvent } from "../../core/state.ts";
import type { Lesson, Methodology } from "../../core/types.ts";
import { driveEngine } from "./engine.ts";
import type { DriveWorkflow } from "./hooks.ts";
import { checkedImport, type DriveImport, type ImportedUnit } from "./import-input.ts";
import { clearBlockers, pastDrive, replay } from "./import-runs.ts";
import { composeDrive } from "./methodology.ts";
import { MODULES } from "./modules.ts";
import { writeDrive } from "./record.ts";
import { unreviewed } from "./review-open.ts";
import { settle } from "./settle.ts";

export type {
  DriveImport,
  ImportedHandoff,
  ImportedLesson,
  ImportedQuestion,
  ImportedRun,
  ImportedUnit,
} from "./import-input.ts";

type Drive = Methodology<unknown, "drive">;
interface Call {
  by: string;
  at: string;
}

function ask(
  state: DriveWorkflow,
  { questions = [], units, job }: DriveImport,
  { by, at }: Call,
): DriveWorkflow {
  let s = state;
  for (const { text, item } of questions) {
    const stem = item === undefined ? "question-" : `${getItem(s, item).id}-q`;
    let n = 1;
    while (Object.hasOwn(s.items, `${stem}${n}`)) n++;
    const id = `${stem}${n}`;
    s = addItem(
      s,
      {
        id,
        type: "question",
        title: text,
        role: rolesWith(s, "escalate")[0]!.id,
        priority: Number.MAX_SAFE_INTEGER,
        iteration: job.id,
        ...(item !== undefined && { parent: item }),
      },
      by,
      at,
    );
    const status = units.find((u) => u.item.id === item)?.status;
    if (status === "todo" || status === "blocked")
      s = editItem(s, item!, { dependsOn: [...getItem(s, item!).dependsOn, id] }, by, at);
  }
  return s;
}

function learn(state: DriveWorkflow, { lessons = [] }: DriveImport, call: Call): DriveWorkflow {
  let s = state;
  for (const { text, scope, item, status = "raised", at = call.at } of lessons) {
    const from = (item === undefined ? undefined : getItem(s, item).role) ?? call.by;
    const about = item === undefined ? {} : { item };
    const lesson: Lesson = { id: `L${s.lessons.length + 1}`, at, text, scope, status, from };
    s = { ...s, lessons: [...s.lessons, { ...lesson, ...about }] };
    s = appendEvent(s, "lesson.raised", call.by, { id: lesson.id, from, ...about, scope }, at);
  }
  return s;
}

const hasParent = ({ type, parent }: ImportedUnit["item"]) =>
  type === "question" && parent !== undefined;

function withoutParent({ parent: _parent, ...item }: ImportedUnit["item"]) {
  return item;
}

/** The ceremony offers a choice in `dependents`, which an import does not have. */
function dropped<T>(state: DriveWorkflow, id: string, run: () => T): T {
  try {
    return run();
  } catch (e) {
    const waiting = (e instanceof WorkflowError && e.items) || [];
    if (!waiting.length || !waiting.every((w) => getItem(state, w).dependsOn.includes(id))) throw e;
    return failTransition(
      (e as WorkflowError).message,
      `take "${id}" out of the dependsOn of ${waiting.join(", ")}, or import them as dropped too`,
      { items: waiting },
    );
  }
}

/** Drops the units, those that wait for another one of them first. */
function drop(
  state: DriveWorkflow,
  past: Drive,
  units: readonly ImportedUnit[],
  { by, at }: Call,
  note: (what: string, about: string) => void,
): DriveWorkflow {
  let s = state;
  let left = units.filter((u) => u.status === "dropped");
  while (left.length > 0) {
    const needed = new Set(left.flatMap((u) => getItem(s, u.item.id).dependsOn));
    const free = left.filter((u) => !needed.has(u.item.id));
    for (const { item, reason = "dropped before the import" } of free) {
      const r = dropped(s, item.id, () =>
        past.ceremonies["drop"]!(s, { by, now: at, item: item.id, reason }),
      );
      s = r.state;
      for (const w of r.warnings) note("still open", w.message);
    }
    left = left.filter((u) => !free.includes(u));
  }
  return s;
}

/**
 * The state of a job that began elsewhere, and what a reader of it should know. The input is checked
 * as by `open` and `complete()`; a past run that breaks a rule of today is kept and noted.
 */
export function importDrive(raw: DriveImport): { state: DriveWorkflow; notes: string[] } {
  const input = checkedImport(raw);
  const { job, units, config = {}, budget, agreements, runs = [], lessons = [], now } = input;
  const call: Call = { by: input.by ?? "planner", at: now };
  const { by } = call;
  const found = new Map<string, Set<string>>();
  const note = (what: string, about: string) => {
    const list = found.get(what);
    if (list) list.add(about);
    else found.set(what, new Set([about]));
  };
  const live = composeDrive(MODULES) as Drive;
  const past = pastDrive(note);

  // the job is as old as the oldest thing it holds
  const times = [now, ...runs.flatMap((r) => [r.startedAt ?? r.endedAt, r.endedAt])];
  for (const { at } of lessons) if (at !== undefined) times.push(at);
  const first = times.reduce((a, b) => (Date.parse(b) < Date.parse(a) ? b : a));
  let s = live.ceremonies["open"]!(init({ methodology: live, config, now: first }).state, {
    by,
    now: first,
    job,
    ...(budget !== undefined && { budget }),
    ...(agreements !== undefined && { agreements }),
    units: units.map(({ item, unit }) => ({
      // a question and the unit that waits for it name each other, so the parent is set below
      item: hasParent(item) ? withoutParent(item) : item,
      ...(unit !== undefined && { unit }),
    })),
  }).state;
  for (const { item } of units)
    if (hasParent(item)) {
      const { id: parent } = getItem(s, item.parent!);
      s = patchItem(s, item.id, (i) => ({ ...i, parent }));
    }
  s = replay(s, { live, past }, input, by, note);
  s = learn(ask(s, input, call), input, call);

  for (const { item, status, reason = "blocked before the import" } of units) {
    const { id } = item;
    if (status !== "blocked") s = clearBlockers(s, id, by, now);
    else if (getItem(s, id).status !== "blocked") s = raiseBlocker(s, id, reason, by, by, now);
    if (status !== "done" || getItem(s, id).status === "done") continue;
    s = moveItem(s, id, { stage: s.stages.at(-1)!.id, status: "done" }, by, now);
    note("done, but no run says so", id);
  }
  s = drop(s, past, units, call, note);

  // the live rules see the result once, so a later call cannot be the first to refuse it
  const engine = driveEngine(MODULES, {});
  s = settle(engine, s, now);
  const ctx = engine.context(s)!;
  if (ctx.config.checks.feedback === true) {
    const feedback = { ...ctx.drive.feedback };
    for (const { item, status } of units)
      if (status === "done" && item.type !== "question") {
        feedback[item.id] = { lessons: true, brought_nothing: true };
        note("finished before the import, so not asked for lessons and brought_nothing", item.id);
      }
    s = writeDrive(s, { ...ctx.drive, feedback });
  }
  const { everyMerges, everyMs } = ctx.config.review;
  if (everyMerges !== undefined || everyMs !== undefined)
    for (const i of unreviewed(ctx)) note("finished without a review; close asks for one", i.id);

  const notes = [...found].map(([what, about]) => `${what}: ${[...about].join(", ")}`);
  const data = { units: units.length, runs: runs.length, notes };
  s = appendEvent(s, "drive.changed", by, { ceremony: "import", data }, now);
  engine.context(s);
  return { state: s, notes };
}
