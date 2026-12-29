// ADLC C3 (ex-workflow #62, docs/adlc/specs/C3-spec.md section 6): the runtime starts nothing for an item
// with an open blocker. The core moves such an item on by hand, in a ceremony and when another hand ends its run; a release up to
// 1.5.1 also did so when a gate was approved.
import { oneLine } from "../core/one-line.ts";
import type { WorkItem } from "../core/types.ts";
import type { Refusal } from "./record.ts";

export const openBlockers = (item: WorkItem) => item.blockers.filter((b) => !b.clearedAt);

/** Why nothing starts for the item, one refusal for each open blocker, with what clears it. */
export const blockerProblems = (item: WorkItem): Refusal[] =>
  openBlockers(item).map(({ id, reason }) => ({
    code: "unsupported-transition",
    path: `/blockers/${id}`,
    message: `"${item.id}" is blocked: ${oneLine(reason)}; clear it with clearBlocker (exwf unblock ${item.id} --blocker ${id})`,
  }));

export const isAboutBlocker = (r: Refusal): boolean => r.path.startsWith("/blockers/");
