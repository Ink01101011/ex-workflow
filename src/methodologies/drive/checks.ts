// Rule module `checks` (spec 33.3 and 33.7). Named checks and their results, the rows of the
// definition of done, and what the units report back. Each topic has its own file; this one joins them.
import { CHECK, namedChecks, RESULT } from "./check-results.ts";
import type { CheckResult, NamedCheck } from "./check-results.ts";
import { doneRows, ROW } from "./done-rows.ts";
import type { DoneRow } from "./done-rows.ts";
import { ENTRY, FEEDBACK, feedback } from "./feedback.ts";
import type { NothingEntry, UnitFeedback } from "./feedback.ts";
import { is, listCheck, mapCheck, type ChecksOf } from "./fields.ts";
import type { DriveModule } from "./hooks.ts";

/** The module's fields of a unit. */
export interface ChecksUnit {
  /** Names of the checks the unit must pass. */
  checks?: string[];
}
/** The module's fields of the job. */
export interface ChecksJob {
  /** The checks of the job, by name. */
  checks?: Record<string, NamedCheck>;
  /** Names of the checks the job must pass on its last tree before it closes. */
  close_checks?: string[];
  /** The definition of done in rows that can be counted, by id. */
  done_rows?: Record<string, DoneRow>;
}
/** The module's fields at the top of `ext.drive`. */
export interface ChecksRecord {
  /** One entry per check and tree. */
  check_results?: CheckResult[];
  /** Which report fields each unit has answered, by item id. */
  feedback?: Record<string, UnitFeedback>;
  brought_nothing?: NothingEntry[];
}
/** `config.checks`. */
export interface ChecksConfig {
  /** Every finished unit must answer `lessons` and `brought_nothing`; an empty list is an answer. */
  feedback?: boolean;
}

const TOPICS = [namedChecks, doneRows, feedback];

export const checks: DriveModule = {
  id: "checks",
  unit: { checks: is.texts } satisfies ChecksOf<ChecksUnit>,
  job: {
    checks: mapCheck(CHECK),
    close_checks: is.texts,
    done_rows: mapCheck(ROW),
  } satisfies ChecksOf<ChecksJob>,
  record: {
    check_results: listCheck(RESULT),
    feedback: mapCheck(FEEDBACK),
    brought_nothing: listCheck(ENTRY),
  } satisfies ChecksOf<ChecksRecord>,
  config: { feedback: is.flag } satisfies ChecksOf<ChecksConfig>,
  brief: (ctx, item) => TOPICS.flatMap((t) => t.brief(ctx, item)),
  complete: namedChecks.complete,
  settle(ctx) {
    // open, add and update can name anything; a name that leads nowhere is refused with the call
    namedChecks.verify(ctx);
    doneRows.verify(ctx);
    return ctx.state;
  },
  close: (ctx) => TOPICS.flatMap((t) => t.close(ctx)),
  ceremonies: { ...namedChecks.ceremonies, ...doneRows.ceremonies, ...feedback.ceremonies },
  report: (ctx) => Object.assign({}, ...TOPICS.map((t) => t.report(ctx))),
};
