import type { Role } from "../../core/types.ts";

export function driveRoles(): Role[] {
  return [
    {
      id: "planner",
      name: "Planner",
      modelTier: "large",
      capabilities: [
        "facilitate",
        "order-backlog",
        "define-acceptance",
        "manage-flow",
        "control-change",
        "escalate",
      ],
      canApprove: [],
      inputs: ["job-goal", "handoffs", "questions"],
      outputs: ["units", "answers", "working-agreements"],
      do_not: ["do not do the work of a unit yourself"],
    },
    {
      id: "implementer",
      name: "Implementer",
      modelTier: "medium",
      capabilities: ["deliver"],
      canApprove: [],
      inputs: ["brief"],
      outputs: ["change", "check-results"],
      do_not: ["do not change anything outside your unit"],
    },
    {
      id: "reviewer",
      name: "Reviewer",
      modelTier: "large",
      capabilities: ["review", "verify"],
      canApprove: [],
      inputs: ["brief", "change"],
      outputs: ["findings"],
      do_not: ["do not fix what you find", "do not review your own work"],
    },
  ];
}
