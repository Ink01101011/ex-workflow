import { readInvestigation } from "./record.ts";
import { executionActors } from "./execution.ts";
import { independenceConflicts } from "../../common/independence.ts";
import type { Rule } from "../../core/types.ts";
export function investigationRules(): Rule[] {
  return [
    {
      id: "independent-replay",
      severity: "error",
      check(s, a) {
        if (a.type !== "item.complete") return [];
        const round = readInvestigation(s)?.rounds.find(
          (r) => r.item === (a.payload as { item?: string })?.item,
        );
        const prior = readInvestigation(s)?.rounds.find(
          (r) => r.experiment.id === round?.experiment.replayOf,
        );
        return prior && independenceConflicts(a.by, executionActors(s, prior.item)).length
          ? [
              {
                rule: "independent-replay",
                item: round!.item,
                severity: "error",
                message: "Replay executor also executed the original experiment",
                fix: "assign a different deliver-capable role",
              },
            ]
          : [];
      },
    },
    {
      id: "investigation-item-drop",
      severity: "error",
      check(s, a) {
        if (a.type !== "item.drop") return [];
        const item = (a.payload as { item: string }).item;
        const x = readInvestigation(s);
        if (!x || x.phase === "closed") return [];
        const question = x.item === item;
        if (!question && !x.rounds.some((r) => r.item === item)) return [];
        return [
          {
            rule: "investigation-item-drop",
            item,
            severity: "error",
            message: `"${item}" is the ${question ? "question" : "active experiment"} of the open investigation (phase ${x.phase})`,
            fix: "end the investigation with the ceremony stop {reason}; it drops its open items",
          },
        ];
      },
    },
    {
      id: "investigation-execution-only",
      severity: "error",
      check(s, a) {
        if (a.type !== "item.complete") return [];
        const p = a.payload as { item: string };
        const x = readInvestigation(s);
        return x?.phase === "observe" && x.rounds.at(-1)?.item === p.item
          ? []
          : [
              {
                rule: "investigation-execution-only",
                item: p.item,
                severity: "error",
                message: "Only the active preregistered experiment can complete",
                fix: `complete only the active experiment item in phase observe; current phase is ${x?.phase ?? "intake"}`,
              },
            ];
      },
    },
  ];
}
