import { fail } from "../../core/errors.ts";
import { addItem } from "../../core/items/record.ts";
import type { NewItem } from "../../core/types.ts";
import { is, listCheck, recordCheck } from "./fields.ts";
import type { DriveModule, DriveWorkflow } from "./hooks.ts";
import { unitCheck, writeDrive } from "./record.ts";
import type { DriveState, DriveUnit } from "./state.ts";

/** A unit as `open` and `add` take it: the item, and what `ext.drive` keeps about it. */
export interface NewDriveUnit {
  item: Omit<NewItem, "stage" | "iteration" | "phase" | "impactAnalysis">;
  unit?: DriveUnit;
}

const ITEM = recordCheck(
  {
    id: is.text,
    title: is.text,
    type: is.oneOf("epic", "story", "task", "bug", "change-request", "deliverable", "question"),
    description: is.text,
    dependsOn: is.texts,
    priority: is.number,
    weight: is.amount,
    deadline: is.date,
    classOfService: is.oneOf("expedite", "fixed-date", "standard", "intangible"),
    role: is.text,
    parent: is.text,
    acceptance: is.texts,
    traces: is.texts,
    tags: is.texts,
    affects: is.texts,
  },
  ["id", "title"],
);

export const newUnitsCheck = (modules: readonly DriveModule[]) =>
  listCheck(recordCheck({ item: ITEM, unit: unitCheck(modules) }, ["item"]));

export const droppedAmong = ({ items }: DriveWorkflow, ids: readonly string[] = []): string[] =>
  ids.filter((id) => Object.hasOwn(items, id) && items[id]!.status === "dropped");
export const WAITS_FOR_DROPPED = (gone: readonly string[]) =>
  `could never start: it depends on ${gone.join(", ")}, which was dropped`;
export const NOT_FOR_DROPPED =
  "take the dropped item out of dependsOn, or add its work again as a new unit";

/** Adds the units, in any order, to the job's iteration. */
export function addUnits(
  state: DriveWorkflow,
  drive: DriveState,
  units: readonly NewDriveUnit[],
  by: string,
  at: string,
): DriveWorkflow {
  const names = (u: NewDriveUnit) => [
    ...(u.item.dependsOn ?? []),
    ...(u.item.affects ?? []),
    ...(u.item.parent === undefined ? [] : [u.item.parent]),
  ];
  let s = state;
  const records = { ...drive.units };
  let waiting = [...units];
  while (waiting.length > 0) {
    const later: NewDriveUnit[] = [];
    for (const u of waiting) {
      if (!names(u).every((id) => Object.hasOwn(s.items, id))) {
        later.push(u);
        continue;
      }
      const gone = droppedAmong(s, u.item.dependsOn);
      if (gone.length)
        fail("invalid-input", `unit "${u.item.id}" ${WAITS_FOR_DROPPED(gone)}`, NOT_FOR_DROPPED, {
          items: gone,
        });
      s = addItem(s, { ...u.item, iteration: drive.job.id }, by, at);
      if (u.unit) records[u.item.id] = u.unit;
    }
    if (later.length === waiting.length) {
      const ids = later.map((u) => u.item.id);
      const unknown = [
        ...new Set(later.flatMap(names).filter((id) => !Object.hasOwn(s.items, id))),
      ].filter((id) => !ids.includes(id));
      fail(
        "unknown-item",
        unknown.length
          ? `units refer to unknown item(s) ${unknown.join(", ")}`
          : `units ${ids.join(", ")} wait for each other`,
        unknown.length
          ? "add those units in the same call, or remove the reference"
          : "remove one of the dependencies",
        { items: unknown.length ? unknown : ids },
      );
    }
    waiting = later;
  }
  return writeDrive(s, { ...drive, units: records });
}
