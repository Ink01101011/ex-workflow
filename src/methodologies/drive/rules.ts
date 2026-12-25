import type { Handoff, Rule, Violation } from "../../core/types.ts";
import type { DriveEngine } from "./engine.ts";
import { droppedAmong, NOT_FOR_DROPPED, WAITS_FOR_DROPPED } from "./units.ts";

/** Checks of a completion: the two of `drive` itself, then the modules' `complete` hooks. */
export function driveRules(engine: DriveEngine): Rule<"drive">[] {
  return [
    {
      id: "drive-complete",
      severity: "error",
      check(state, action): Violation[] {
        if (action.type !== "item.complete") return [];
        const { handoff } = action.payload as { handoff: Handoff };
        const item = state.items[handoff.item]!;
        const verdict = handoff.verdict ?? "done";
        const out: Violation[] = [];
        if ((verdict === "done" || verdict === "needs-review") && handoff.open_questions.length)
          out.push({
            rule: "drive-open-questions",
            severity: "error",
            item: item.id,
            message: `"${item.id}" is finished but asks: ${handoff.open_questions.join(" | ")}`,
            fix: 'use verdict "escalate" to have them answered, or remove them',
          });
        if (verdict === "needs-review")
          out.push({
            rule: "drive-needs-review",
            severity: "warning",
            item: item.id,
            message: `"${item.id}" ends as done: drive has no review stage`,
            fix: "add a review unit that depends on it",
          });
        for (const f of handoff.follow_ups ?? []) {
          const gone = Array.isArray(f.dependsOn) ? droppedAmong(state, f.dependsOn) : [];
          if (gone.length)
            out.push({
              rule: "drive-dropped-dependency",
              severity: "error",
              item: item.id,
              message: `follow-up "${f.id}" ${WAITS_FOR_DROPPED(gone)}`,
              fix: NOT_FOR_DROPPED,
            });
        }
        const ctx = engine.context(state);
        if (ctx)
          for (const m of engine.modules) out.push(...(m.complete?.(ctx, item, handoff) ?? []));
        return out;
      },
    },
  ];
}
