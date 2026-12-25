// The definition of done as rows that can be counted (module `checks`, spec 33.7): where each row
// stands, and which item closes it.
import { fail } from "../../core/errors.ts";
import { getItem } from "../../core/items/record.ts";
import type { Violation, WorkItem } from "../../core/types.ts";
import { is, recordCheck, type ChecksOf } from "./fields.ts";
import type { DriveCeremony, DriveContext } from "./hooks.ts";
import { writeDrive } from "./record.ts";

export interface DoneRow {
  text: string;
  /** `n` of `of`; the row is met when they are equal. A row that is only true or false is of 1. */
  n: number;
  of: number;
  /** The value now, in words. */
  value?: string;
  /** The item that brings the row to its end. */
  closes?: string;
}

export const ROW = recordCheck(
  {
    text: is.text,
    n: is.whole,
    of: is.count,
    value: is.text,
    closes: is.text,
  } satisfies ChecksOf<DoneRow>,
  ["text", "n", "of"],
);
const INPUT = recordCheck({ row: is.text, n: is.whole, value: is.text, closes: is.text }, [
  "row",
  "n",
]);

const rowsOf = ({ drive }: DriveContext) => Object.entries(drive.job.done_rows ?? {});

function verify(ctx: DriveContext): void {
  for (const [id, row] of rowsOf(ctx)) {
    if (row.n > row.of)
      fail(
        "invalid-input",
        `row "${id}" of the definition of done says ${row.n} of ${row.of}`,
        "correct n, or raise of",
      );
    if (row.closes !== undefined) getItem(ctx.state, row.closes);
  }
}

/** Why an unmet row will stay unmet, when no work under way closes it. */
function stuck({ state }: DriveContext, { closes }: DoneRow): string | undefined {
  if (closes === undefined) return "no item closes it";
  const { status } = getItem(state, closes);
  return status === "done" || status === "dropped" ? `"${closes}" is ${status}` : undefined;
}

function close(ctx: DriveContext): Violation[] {
  return rowsOf(ctx).flatMap(([id, row]): Violation[] => {
    if (row.n === row.of) return [];
    const why = stuck(ctx, row);
    return [
      {
        rule: "drive-done-rows",
        severity: "error",
        message: `row "${id}" is at ${row.n} of ${row.of}${why === undefined ? "" : ` and ${why}`}`,
        fix:
          why === undefined
            ? `finish "${row.closes}"`
            : "name an item that closes it, or measure again",
      },
    ];
  });
}

const brief = (ctx: DriveContext, item: WorkItem): string[] =>
  rowsOf(ctx)
    .filter(([, row]) => row.closes === item.id && row.n < row.of)
    .map(([, { text, n, of }]) => `This unit closes "${text}": now ${n} of ${of}`);

function report(ctx: DriveContext): Record<string, unknown> {
  const rows = rowsOf(ctx).map(([id, row]) => ({
    id,
    ...row,
    met: row.n === row.of,
    stuck: row.n === row.of ? null : (stuck(ctx, row) ?? null),
  }));
  return { done: { met: rows.filter((r) => r.met).length, of: rows.length, rows } };
}

const ceremonies: Record<string, DriveCeremony> = {
  /** Says where a row stands: `{ row, n, value?, closes? }`. */
  measure: {
    capability: "facilitate",
    run({ state, drive }, input) {
      const problem = INPUT(input);
      if (problem !== undefined)
        fail(
          "invalid-input",
          `measure input${problem}`,
          'pass e.g. { "row": "R1", "n": 3 }; the text and the total change with the ceremony update',
        );
      const {
        row: id,
        n,
        value,
        closes,
      } = input as {
        row: string;
        n: number;
        value?: string;
        closes?: string;
      };
      const rows = drive.job.done_rows ?? {};
      if (!Object.hasOwn(rows, id))
        fail(
          "invalid-input",
          `the definition of done has no row ${JSON.stringify(id)}; rows: ${Object.keys(rows).join(", ") || "(none)"}`,
          "add it to job.done_rows with the ceremony update",
        );
      // words about the old value do not describe the new one
      const { value: _old, ...kept } = rows[id]!;
      const row: DoneRow = {
        ...kept,
        n,
        ...(value !== undefined && { value }),
        ...(closes !== undefined && { closes }),
      };
      return {
        state: writeDrive(state, {
          ...drive,
          job: { ...drive.job, done_rows: { ...rows, [id]: row } },
        }),
        data: { row: id, n, of: row.of, value: value ?? null, closes: row.closes ?? null },
      };
    },
  },
};

export const doneRows = { verify, brief, close, report, ceremonies };
