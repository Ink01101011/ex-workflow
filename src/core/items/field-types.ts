// What a caller may give for an item. A ceremony passes its input to addItem and editItem, so a key
// that only the engine writes would pass the gates, and a value of another type would be stored in a
// state that then cannot be saved.
import { failInput } from "../errors.ts";
import { optionalText, textList } from "../input.ts";

// the keys of ItemPatch by the type of their value; a test holds them to the command line's schema
const TEXT = "title description type deadline classOfService role parent iteration phase";
const LIST = "dependsOn affects acceptance traces tags";

export function assertItemFields(id: string, of: object, isNew?: boolean): void {
  // judged elsewhere; `id` and `stage` are given once, to a new item
  const other = `priority weight impactAnalysis${isNew ? " id stage" : ""}`;
  for (const [k, v] of Object.entries(of)) {
    const among = (keys: string) => keys.split(" ").includes(k);
    if (v === undefined && (isNew || among(`${TEXT} ${LIST} ${other}`))) continue;
    const what = `item "${id}".${k}`;
    if (among(LIST)) textList(v, what);
    else if (among(TEXT)) optionalText(v ?? 0, what);
    else if (k === "priority" && !Number.isFinite(v))
      failInput(`${what} must be a number`, "give that, or leave it out");
    else if (!among(other))
      failInput(`item "${id}": "${k}" cannot be set`, "the engine sets it: leave it out");
  }
}
