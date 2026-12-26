import { violation } from "../../core/violation.ts";
import type { Handoff, Rule, Violation } from "../../core/types.ts";
import type { DriveEngine } from "./engine.ts";
import type { DriveAccounting } from "./usage-runs.ts";
import { droppedAmong, NOT_FOR_DROPPED, WAITS_FOR_DROPPED } from "./units.ts";

/** Checks of a completion: the two of `drive` itself, then the modules' `complete` hooks. */
export function driveRules(engine: DriveEngine): Rule<"drive">[] {
  return [
    {
      id: "drive-complete",
      severity: "error",
      check(state, action): Violation[] {
        if (action.type !== "item.complete") return [];
        const { handoff, accounting } = action.payload as {
          handoff: Handoff;
          accounting: DriveAccounting;
        };
        const item = state.items[handoff.item]!;
        const verdict = handoff.verdict ?? "done";
        const out: Violation[] = [];
        if ((verdict === "done" || verdict === "needs-review") && handoff.open_questions.length)
          out.push(
            violation(
              "drive-open-questions",
              `"${item.id}" is finished but asks: ${handoff.open_questions.join(" | ")}`,
              'use verdict "escalate" to have them answered, or remove them',
              item.id,
            ),
          );
        if (verdict === "needs-review")
          out.push({
            rule: "drive-needs-review",
            severity: "warning",
            item: item.id,
            message: `"${item.id}" ends as done: drive has no review stage`,
            fix: "add a review unit that depends on it",
          });
        for (const f of handoff.follow_ups ?? []) {
          if (f.type === "question")
            out.push(
              violation(
                "drive-follow-up-question",
                `follow-up "${f.id}" is a question, which no check or review looks at`,
                'ask with verdict "escalate"; give work another type',
                item.id,
              ),
            );
          const gone = Array.isArray(f.dependsOn) ? droppedAmong(state, f.dependsOn) : [];
          if (gone.length)
            out.push(
              violation(
                "drive-dropped-dependency",
                `follow-up "${f.id}" ${WAITS_FOR_DROPPED(gone)}`,
                NOT_FOR_DROPPED,
                item.id,
              ),
            );
        }
        const ctx = engine.context(state);
        if (ctx)
          for (const m of engine.modules)
            out.push(...(m.complete?.(ctx, item, handoff, accounting) ?? []));
        return out;
      },
    },
  ];
}
