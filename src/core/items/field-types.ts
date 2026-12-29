// The types of what a caller gives for an item: a ceremony passes its input to addItem and editItem,
// and a value of another type would be stored in a state that then cannot be saved.
import { failInput } from "../errors.ts";
import { optionalText, textList } from "../input.ts";

const TEXTS = [
  "title",
  "description",
  "type",
  "deadline",
  "classOfService",
  "stage",
  "role",
  "parent",
  "iteration",
  "phase",
];
const LISTS = ["dependsOn", "affects", "acceptance", "traces", "tags"];

export function assertItemFields(id: string, of: object): void {
  const f = of as Record<string, unknown>;
  for (const k of TEXTS) optionalText(f[k], `item "${id}".${k}`);
  for (const k of LISTS) if (f[k] !== undefined) textList(f[k], `item "${id}".${k}`);
  if (f["priority"] !== undefined && !Number.isFinite(f["priority"]))
    failInput(`item "${id}".priority must be a number`, "give a number, or leave priority out");
}
