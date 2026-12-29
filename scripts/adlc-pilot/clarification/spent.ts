import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { readRuns, totalTokens } from "../kit/index.ts";

/** The folders of a root that hold runs of their own, one level down. */
export const storesIn = (root: string): string[] =>
  existsSync(root) ? readdirSync(root).map((name) => join(root, name)) : [];

/**
 * The tokens of all runs kept in these stores. A run of unknown cost counts as `charge`; with
 * no charge, or with a store that cannot be read, the sum is unknown.
 */
export function spentIn(stores: readonly string[], charge?: number): number | undefined {
  let spent = 0;
  for (const store of stores) {
    if (!existsSync(join(store, "runs"))) continue;
    const runs = readRuns(store);
    if (!runs.ok) return undefined;
    for (const { manifest } of runs.value) {
      const cost = totalTokens(manifest.meter);
      const tokens = "value" in cost ? cost.value : charge;
      if (tokens === undefined) return undefined;
      spent += tokens;
    }
  }
  return spent;
}
