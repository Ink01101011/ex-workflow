// ADLC E5 (ex-workflow #67, docs/adlc/specs/E5-spec.md section 5): a person takes an approval back. It
// asks nothing about the candidate, so it works when everything the approval stands on is stale.
import { accept, refuse, rejection } from "../common/adlc/checked.ts";
import type { Checked, RejectionCode, Timestamp } from "../common/adlc/types.ts";
import { deepFreeze } from "../common/deep-freeze.ts";
import { candidateText } from "../common/profiles/candidate.ts";
import {
  PROMOTION_KEY,
  type CandidateRevocation,
  type PromotionBook,
} from "../common/profiles/promotion.ts";
import { appendEvent } from "../core/state.ts";
import type { WorkflowState } from "../core/types.ts";
import { writeExt } from "./ext.ts";
import { personIssue, wordOf } from "./profile-approval-word.ts";
import { promotionBook } from "./profile-candidate.ts";

export interface RevocationInput {
  item: string;
  /** Position (`seq`) of the approval that is taken back. */
  approval: number;
  /** The name of a person whom the host has authenticated; the author of the candidate may be it. */
  by: string;
  reason: string;
}

const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const no = (code: RejectionCode, path: string, message: string) =>
  refuse<never>([rejection(code, path, message)]);

/** The approvals of a text that were taken back, on every item, the last one last. */
export function revocationsOf(
  { candidates, revocations = {} }: PromotionBook,
  text: string,
): ({ item: string } & CandidateRevocation)[] {
  // an item with an approval keeps its candidate, so all of its revocations are of one text
  const all = Object.entries(revocations).flatMap(([item, own]) => {
    const said = candidateText(candidates[item]!.at(-1)!);
    return said.ok && said.value === text ? own.map((r) => ({ item, ...r })) : [];
  });
  return all.sort((a, b) => a.seq - b.seq);
}

/**
 * Records that a person takes the last approval of an item back, before its activation. The same again
 * changes nothing. A new approval has to name this record.
 */
export function revokeApproval<N extends string>(
  state: WorkflowState<N>,
  input: RevocationInput,
  now: Timestamp,
): Checked<WorkflowState<N>> {
  const said = wordOf(input, ["item", "approval"]);
  if (!said.ok) return said;
  const { item, approval, by, reason } = said.value as RevocationInput;
  // a list of one text is the same key, and the log would say another thing than the book
  if (typeof item !== "string") return no("invalid-shape", "/item", "not the id of an item");
  if (!Number.isSafeInteger(approval))
    return no("invalid-shape", "/approval", "not the position of an approval");
  const read = promotionBook(state);
  if (!read.ok) return read;
  const book = read.value;
  const { approvals, revocations = {} } = book;
  const own = Object.hasOwn(revocations, item) ? revocations[item]! : [];
  const there = own.find((r) => r.approval === approval);
  if (there?.by === by && there.reason === reason) return accept(state);
  const person = personIssue(state, by);
  if (person !== undefined) return no("grant-denied", "/by", person);
  if (!Object.hasOwn(approvals, item))
    return no("unknown-key", "/item", "nobody has approved a candidate of it");
  if (book.acts.some((a) => a.act === "activate" && a.item === item))
    return no("unsupported-transition", "/item", "its version was activated: use rollBack");
  if (there) return no("unsupported-transition", "/approval", "it was taken back before");
  if (approvals[item]!.at(-1)!.seq !== approval)
    return no("stale-evidence", "/approval", "it is not the last approval of the item");
  if (typeof now !== "string" || !INSTANT.test(now) || Number.isNaN(Date.parse(now)))
    return no("invalid-shape", "/now", "not a UTC instant");
  const seq = state.events.at(-1)!.seq + 1;
  const entry: CandidateRevocation = { approval, by, reason, seq, at: now };
  const logged = appendEvent(state, "candidate.revoked", by, { item, ...entry }, now);
  const next = { ...book, revocations: { ...revocations, [item]: [...own, entry] } };
  return accept(writeExt(logged, PROMOTION_KEY, deepFreeze(next)));
}
