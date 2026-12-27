// ADLC D1 (ex-workflow #63, docs/adlc/specs/D1-spec.md section 5): who may be the operator of a plan.
import { rejection } from "../common/adlc/checked.ts";
import { readEvidenceBook } from "../common/adlc/evidence-book.ts";
import type { Rejection } from "../common/adlc/types.ts";
import { quoted } from "../common/profiles/text.ts";
import { workersOf } from "../common/workers.ts";
import { hasCapability, roleOf } from "../core/roles/lookup.ts";
import type { WorkItem, WorkflowState } from "../core/types.ts";
import { assessorIn } from "./evidence-independence.ts";
import { EVIDENCE_KEY } from "./evidence-state.ts";
import { readExt } from "./ext.ts";

/**
 * Why `by` may not decide about the plan of `item`; empty when they may. The word `human` is a
 * person's only as far as the host says so. A role must be able to approve and has made nothing of
 * the item: it is no worker, no deliverer, and was not sent into a run of an author, for whatever
 * kind of evidence (the makers of C5 D41a).
 */
export function operatorProblems(
  state: WorkflowState<string>,
  item: WorkItem,
  by: string,
): Rejection[] {
  if (by === "human") return [];
  const denied = (why: string) => [rejection("grant-denied", "/operator/by", why)];
  const role = roleOf(state, by);
  if (!role || !hasCapability(role, "approve-gate"))
    return denied(`${quoted(by)} is no person and no role that may approve a gate`);
  // who works on it now is an author later
  if (workersOf(state, item).includes(by)) return denied(`role "${by}" works on "${item.id}"`);
  const book = readEvidenceBook(readExt(state, EVIDENCE_KEY), state.events);
  if (!book.ok) return book.rejections;
  const { items } = book.value;
  const entry = Object.hasOwn(items, item.id)
    ? items[item.id]!
    : { subjects: [], dispatches: [], reports: [] };
  return assessorIn(state, item, entry)(by)
    ? []
    : denied(
        `role "${by}" has made a part of "${item.id}": ask a person, or a role that has made none`,
      );
}
