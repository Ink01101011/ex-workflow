import type { Stage } from "../../core/types.ts";

export const WORK = "work";
/** The custom entry policy the modules' `hold` hooks answer. */
export const MAY_START = "drive-may-start";

export function driveStages(): Stage[] {
  return [
    { id: "ready", name: "Ready", entryPolicy: [], exitPolicy: [] },
    {
      id: WORK,
      name: "Work",
      entryPolicy: [
        { kind: "no-open-blockers" },
        { kind: "custom", id: MAY_START, description: "no rule module holds the unit" },
      ],
      exitPolicy: [],
    },
    { id: "done", name: "Done", entryPolicy: [], exitPolicy: [] },
  ];
}
