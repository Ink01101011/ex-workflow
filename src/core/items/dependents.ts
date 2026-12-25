import { fail } from "../errors.ts";
import type { WorkItem, WorkflowState } from "../types.ts";

/**
 * What happens to an open item that waits for a dropped one. `release`: it goes on without that
 * result, and its brief says so. `drop`: it is dropped too, and what waits for it in turn. `keep`: it
 * waits until it is given another dependency.
 */
export type DependentsChoice = "release" | "drop" | "keep";
const CHOICES: readonly unknown[] = ["release", "drop", "keep"] satisfies DependentsChoice[];

/** The payload of `item.dropped`. */
export interface ItemDropped {
  id: string;
  reason: string;
  from: string;
  /** The item it was dropped with. */
  with?: string;
  /** What was chosen for each open item that waited for it. */
  dependents?: Record<string, DependentsChoice>;
}

export const isOpen = (i: WorkItem): boolean => i.status !== "done" && i.status !== "dropped";

/** The open items that wait for `id`. */
export const dependentsOf = (state: WorkflowState<string>, id: string): string[] =>
  Object.values(state.items)
    .filter((i) => i.id !== id && isOpen(i) && i.dependsOn.includes(id))
    .map((i) => i.id);

export interface Choices {
  /** The choice for this item; `otherwise` when the caller named none. */
  of(id: string, otherwise?: DependentsChoice): DependentsChoice | undefined;
  /** Fails when a choice was given for an item that the drop does not reach. */
  assertUsed(): void;
}

/** Reads `DropInput.dependents`: one choice for all, or one per item id. */
export function readChoices(input: unknown): Choices {
  if (input === undefined || CHOICES.includes(input))
    return {
      of: (_id, otherwise) => (input as DependentsChoice | undefined) ?? otherwise,
      assertUsed() {},
    };
  const each = typeof input === "object" && input !== null ? Object.entries(input) : [];
  if (each.length === 0 || Array.isArray(input) || !each.every(([, c]) => CHOICES.includes(c)))
    fail(
      "invalid-input",
      `dependents must be "release", "drop" or "keep", or one of them per item id (got ${JSON.stringify(input)})`,
      'pass e.g. dependents: "release", or dependents: { "B": "release", "C": "drop" }',
    );
  const given = new Map(each);
  const used = new Set<string>();
  return {
    of(id, otherwise) {
      used.add(id);
      return (given.get(id) as DependentsChoice | undefined) ?? otherwise;
    },
    assertUsed() {
      const idle = [...given.keys()].filter((id) => !used.has(id));
      if (idle.length)
        fail(
          "invalid-input",
          `dependents names ${idle.join(", ")}, which this drop does not reach`,
          "name only open items that wait for an item that is dropped",
          { items: idle },
        );
    },
  };
}
