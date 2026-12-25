// What `importDrive` takes (spec 33.14): the types, and the check of the parts that no ceremony checks.
import { fail } from "../../core/errors.ts";
import type { Budget, Handoff, Lesson } from "../../core/types.ts";
import type { DriveConfig } from "./config.ts";
import { is, isRecord, listCheck, recordCheck, type ChecksOf, type FieldCheck } from "./fields.ts";
import type { DriveJob } from "./state.ts";
import type { NewDriveUnit } from "./units.ts";
import { CORRECTION, FACTS, type Correction } from "./usage-runs.ts";

/** A unit as `open` takes it, and where it stands. A unit that was running is `todo`. */
export interface ImportedUnit extends NewDriveUnit {
  status: "todo" | "blocked" | "done" | "dropped";
  /** Why it is blocked or dropped. */
  reason?: string;
}
/** A run that is over, with the figures as the ceremony `usage` takes them. No tokens: usage unknown. */
export interface ImportedRun extends Correction {
  item: string;
  /** Left out: the role the planner would choose. */
  role?: string;
  startedAt?: string;
  endedAt: string;
}
/**
 * How a run ended. The handoffs of a unit belong to its last runs, in order. A follow-up is not
 * listed here: it is a unit of its own.
 */
export interface ImportedHandoff extends Partial<Omit<Handoff, "item" | "follow_ups">> {
  item: string;
}
export interface ImportedLesson extends Pick<Lesson, "text" | "scope"> {
  item?: string;
  /** Default `raised`: it still waits for an answer. */
  status?: Lesson["status"];
  at?: string;
}
/** A question that is still open. The open unit it names waits for the answer. */
export interface ImportedQuestion {
  text: string;
  item?: string;
}
export interface DriveImport {
  job: DriveJob;
  units: ImportedUnit[];
  config?: DriveConfig;
  budget?: Budget;
  agreements?: string[];
  runs?: ImportedRun[];
  handoffs?: ImportedHandoff[];
  lessons?: ImportedLesson[];
  questions?: ImportedQuestion[];
  /** ISO 8601 time of the import. */
  now: string;
  /** Who imports; default `planner`. */
  by?: string;
}

/** The import's own copy of the input. What `init`, `open` and `complete()` check is left to them. */
export function checkedImport(raw: DriveImport): DriveImport {
  const later: FieldCheck = () => undefined;
  const check = recordCheck(
    {
      job: later,
      units: listCheck(
        recordCheck(
          {
            item: (v) => (isRecord(v) ? undefined : " must be an object"),
            unit: later,
            status: is.oneOf("todo", "blocked", "done", "dropped"),
            reason: is.text,
          } satisfies ChecksOf<ImportedUnit>,
          ["item", "status"],
        ),
      ),
      config: later,
      budget: later,
      agreements: later,
      runs: listCheck(
        recordCheck(
          {
            ...CORRECTION,
            basis: FACTS.basis,
            item: is.text,
            role: is.text,
            startedAt: is.date,
            endedAt: is.date,
          } satisfies ChecksOf<ImportedRun>,
          ["item", "endedAt"],
        ),
      ),
      handoffs: listCheck(
        recordCheck(
          {
            item: is.text,
            role: is.text,
            verdict: later,
            produced: later,
            notes: (v) => (typeof v === "string" ? undefined : " must be a text"),
            do_not: is.texts,
            open_questions: is.texts,
            lessons: later,
          } satisfies ChecksOf<ImportedHandoff>,
          ["item"],
        ),
      ),
      lessons: listCheck(
        recordCheck(
          {
            text: is.text,
            scope: is.oneOf("policy", "skill", "memory", "spec", "review"),
            item: is.text,
            status: is.oneOf("raised", "adopted", "dismissed"),
            at: is.date,
          } satisfies ChecksOf<ImportedLesson>,
          ["text", "scope"],
        ),
      ),
      questions: listCheck(
        recordCheck({ text: is.text, item: is.text } satisfies ChecksOf<ImportedQuestion>, [
          "text",
        ]),
      ),
      now: is.date,
      by: is.text,
    } satisfies ChecksOf<DriveImport>,
    ["job", "units", "now"],
  );
  let input: DriveImport;
  try {
    input = structuredClone(raw);
  } catch {
    return fail(
      "invalid-input",
      "the import holds a value that is not data",
      "pass JSON values only",
    );
  }
  const problem = check(input);
  if (problem !== undefined)
    fail(
      "invalid-input",
      `importDrive input${problem}`,
      "correct the named field; leave out what is not known; list a follow-up as a unit",
    );
  const late = input.runs?.find((r) => Date.parse(r.endedAt) > Date.parse(input.now));
  if (late)
    fail(
      "invalid-input",
      `a run of "${late.item}" ends at ${late.endedAt}, after now (${input.now})`,
      "import only runs that are over, and pass the time of the import as now",
      { items: [late.item] },
    );
  return input;
}
