// What the units report back (module `checks`, spec 33.7): lessons, and work that brought nothing.
// Every entry gets an answer before the job closes; otherwise it is collected and never used.
import { fail } from "../../core/errors.ts";
import { getItem } from "../../core/items/record.ts";
import { applyLessonInput, parseLessonInput } from "../../core/lessons.ts";
import { appendEvent } from "../../core/state.ts";
import type { Lesson, Violation, WorkItem } from "../../core/types.ts";
import { is, listCheck, recordCheck, type ChecksOf } from "./fields.ts";
import type { DriveCeremony, DriveContext } from "./hooks.ts";
import { writeDrive } from "./record.ts";

/** A field that is `true` was answered, also when the answer was an empty list. */
export interface UnitFeedback {
  lessons?: boolean;
  brought_nothing?: boolean;
}
/** A check, a rule or a step that a unit found to be of no use. */
export interface NothingEntry {
  id: string;
  item: string;
  text: string;
  /** `done`: changed already; `unit`: `unit` will change it; `no`: it stays. */
  answer?: "done" | "unit" | "no";
  because?: string;
  unit?: string;
}

export const FEEDBACK = recordCheck({
  lessons: is.flag,
  brought_nothing: is.flag,
} satisfies ChecksOf<UnitFeedback>);
const ANSWER = is.oneOf("done", "unit", "no");
export const ENTRY = recordCheck(
  {
    id: is.text,
    item: is.text,
    text: is.text,
    answer: ANSWER,
    because: is.text,
    unit: is.text,
  } satisfies ChecksOf<NothingEntry>,
  ["id", "item", "text"],
);
const GIVEN = recordCheck(
  {
    item: is.text,
    lessons: listCheck(
      recordCheck(
        { text: is.text, scope: is.oneOf("policy", "skill", "memory", "spec", "review") },
        ["text", "scope"],
      ),
    ),
    brought_nothing: is.texts,
  },
  ["item"],
);
const ANSWERS = recordCheck({
  adopt: is.texts,
  dismiss: is.texts,
  brought_nothing: listCheck(
    recordCheck({ id: is.text, answer: ANSWER, because: is.text, unit: is.text }, [
      "id",
      "answer",
      "because",
    ]),
  ),
});

/** The report fields a finished unit has not answered. */
function missing({ state, drive, config }: DriveContext, item: WorkItem): string[] {
  if (config.checks.feedback !== true || item.status !== "done" || item.type === "question")
    return [];
  const all = drive.feedback ?? {};
  const given = Object.hasOwn(all, item.id) ? all[item.id]! : {};
  return [
    // lessons of the handoff itself count; an empty list there leaves no trace in the state
    ...(given.lessons || state.lessons.some((l) => l.item === item.id) ? [] : ["lessons"]),
    ...(given.brought_nothing ? [] : ["brought_nothing"]),
  ];
}

const error = (message: string, fix: string, item?: string): Violation => ({
  rule: "drive-feedback",
  severity: "error",
  ...(item !== undefined && { item }),
  message,
  fix,
});
const quote = (id: string, item: string | undefined, text: string) =>
  `${id}${item === undefined ? "" : ` of "${item}"`} (${text})`;

/** Everything that waits for an answer. */
function close(ctx: DriveContext): Violation[] {
  return [
    ...Object.values(ctx.state.items).flatMap((item) =>
      missing(ctx, item).map((field) =>
        error(
          `"${item.id}" has not answered ${field}`,
          'pass the list with the ceremony "feedback"; [] when there is nothing',
          item.id,
        ),
      ),
    ),
    ...ctx.state.lessons
      .filter((l) => l.status === "raised")
      .map((l) =>
        error(
          `lesson ${quote(l.id, l.item, l.text)} is not answered`,
          'adopt or dismiss it with the ceremony "answer"',
          l.item,
        ),
      ),
    ...(ctx.drive.brought_nothing ?? [])
      .filter((e) => e.answer === undefined)
      .map((e) =>
        error(
          `brought_nothing ${quote(e.id, e.item, e.text)} is not answered`,
          'answer done, unit or no, and why, with the ceremony "answer"',
          e.item,
        ),
      ),
  ];
}

const brief = ({ config }: DriveContext, item: WorkItem): string[] =>
  config.checks.feedback === true && item.type !== "question"
    ? [
        "Report lessons and brought_nothing (checks, rules or steps that were of no use); an empty list is an answer, leaving the field out is not",
      ]
    : [];

const ceremonies: Record<string, DriveCeremony> = {
  /** Takes a unit's report: `{ item, lessons?, brought_nothing? }`; a list may be empty. */
  feedback: {
    capability: "facilitate",
    run({ state, drive }, input, { by, at }) {
      const problem = GIVEN(input);
      if (problem !== undefined)
        fail(
          "invalid-input",
          `feedback input${problem}`,
          'pass e.g. { "item": "A", "lessons": [], "brought_nothing": ["the second full gate"] }',
        );
      const { item: id, ...given } = input as {
        item: string;
        lessons?: Array<Pick<Lesson, "text" | "scope">>;
        brought_nothing?: string[];
      };
      const item = getItem(state, id);
      if (!given.lessons && !given.brought_nothing)
        fail("no-op", "feedback answers nothing", "pass lessons, brought_nothing or both");
      let s = state;
      const from = item.role ?? by;
      const lessons: string[] = [];
      for (const { text, scope } of given.lessons ?? []) {
        const lesson = `L${s.lessons.length + 1}`;
        s = {
          ...s,
          lessons: [
            ...s.lessons,
            { id: lesson, at, text, scope, status: "raised", from, item: id },
          ],
        };
        s = appendEvent(s, "lesson.raised", by, { id: lesson, from, item: id, scope }, at);
        lessons.push(lesson);
      }
      const known = drive.brought_nothing ?? [];
      const entries = (given.brought_nothing ?? []).map(
        (text, i): NothingEntry => ({ id: `N${known.length + i + 1}`, item: id, text }),
      );
      const all = drive.feedback ?? {};
      const answered: UnitFeedback = {
        ...(Object.hasOwn(all, id) ? all[id] : {}),
        ...(given.lessons && { lessons: true }),
        ...(given.brought_nothing && { brought_nothing: true }),
      };
      return {
        state: writeDrive(s, {
          ...drive,
          feedback: { ...all, [id]: answered },
          brought_nothing: [...known, ...entries],
        }),
        data: {
          item: id,
          lessons: given.lessons ? lessons : null,
          brought_nothing: given.brought_nothing ? entries.map((e) => e.id) : null,
        },
      };
    },
  },
  /** Answers entries: `{ adopt?, dismiss?, brought_nothing?: [{ id, answer, because, unit? }] }`. */
  answer: {
    capability: "facilitate",
    run({ state, drive }, input, { by, at }) {
      const problem = ANSWERS(input);
      if (problem !== undefined)
        fail(
          "invalid-input",
          `answer input${problem}`,
          'pass e.g. { "adopt": ["L1"], "brought_nothing": [{ "id": "N1", "answer": "no", "because": "..." }] }',
        );
      const {
        adopt = [],
        dismiss = [],
        brought_nothing: answers = [],
      } = input as {
        adopt?: string[];
        dismiss?: string[];
        brought_nothing?: Array<
          Required<Pick<NothingEntry, "id" | "answer" | "because">> & NothingEntry
        >;
      };
      if (adopt.length + dismiss.length + answers.length === 0)
        fail("no-op", "answer answers nothing", "name a lesson or a brought_nothing entry");
      const entries = [...(drive.brought_nothing ?? [])];
      for (const { id, answer, because, unit } of answers) {
        const place = entries.findIndex((e) => e.id === id);
        const entry = entries[place];
        if (entry?.answer !== undefined || !entry)
          fail(
            "invalid-input",
            entry ? `"${id}" is already answered` : `no brought_nothing entry "${id}"`,
            `not answered yet: ${
              entries
                .filter((e) => e.answer === undefined)
                .map((e) => e.id)
                .join(", ") || "(none)"
            }`,
          );
        if ((answer === "unit") !== (unit !== undefined))
          fail(
            "invalid-input",
            `the answer to "${id}" is "${answer}" and names ${unit === undefined ? "no unit" : `the unit "${unit}"`}`,
            'name the item in "unit" with the answer "unit", and only then',
          );
        if (unit !== undefined) getItem(state, unit);
        entries[place] = { ...entry, answer, because, ...(unit !== undefined && { unit }) };
      }
      const parsed = parseLessonInput(
        state,
        { adopt: adopt.map((id) => ({ id })), dismiss },
        "answer",
      );
      const { state: s } = applyLessonInput(state, parsed, by, at);
      return {
        state: writeDrive(s, { ...drive, brought_nothing: entries }),
        data: { adopted: adopt, dismissed: dismiss, brought_nothing: answers },
      };
    },
  },
};

export const feedback = {
  brief,
  close,
  report: (ctx: DriveContext) => ({ unanswered: close(ctx).map((v) => v.message) }),
  ceremonies,
};
