// ADLC E5 (ex-workflow #67, docs/adlc/specs/E5-spec.md section 7): what a change of a profile would do,
// before anybody decides. It writes nothing and gives no state.
import { accept, refuse, rejection } from "../common/adlc/checked.ts";
import { readEvidenceBook, type EvidenceBook } from "../common/adlc/evidence-book.ts";
import type { Checked, Digest, Rejection, RejectionCode } from "../common/adlc/types.ts";
import { barredFrom, targetOf } from "../common/profiles/rollback.ts";
import { candidateText, readCandidate, type Candidate } from "../common/profiles/candidate.ts";
import { sorted } from "../common/profiles/combine.ts";
import {
  guidanceChanges,
  loosenedTo,
  rowChanges,
  type GuidanceChange,
  type RowChange,
} from "../common/profiles/dry-run.ts";
import { isObject } from "../common/profiles/plain.ts";
import {
  presentOf,
  versionsOf,
  type CandidateRecord,
  type CandidateRevocation,
  type PromotionBook,
} from "../common/profiles/promotion.ts";
import { resolvePlan } from "../common/profiles/resolve.ts";
import { quoted } from "../common/profiles/text.ts";
import type { Profile, ProfileRef, ResolvedPlan, TaskClass } from "../common/profiles/types.ts";
import { weakened } from "../common/profiles/weaker.ts";
import { isOpen } from "../core/items/dependents.ts";
import type { WorkItem, WorkflowState } from "../core/types.ts";
import { EVIDENCE_KEY } from "./evidence-state.ts";
import { readExt } from "./ext.ts";
import { standing } from "./profile-approval.ts";
import { revocationsOf } from "./profile-approval-revoke.ts";
import { failedLooks, heldWith, openLooks, unclearLooks } from "./profile-approval-looks.ts";
import { clashes, promotionBook, recordCandidate, rejectedOn } from "./profile-candidate.ts";
import { planOf } from "./profile-plan.ts";
import type { PromotionSite } from "./profile-promotion.ts";
import { itemOf, payloadOf } from "./untrusted-passes.ts";

/**
 * A recorded candidate with the digest of its text, one that is not recorded, or a rollback. Before
 * the approval the engine knows the digest from nobody else: it hashes nothing.
 */
export type ProfileChange =
  | { item: string; digest?: Digest }
  | { candidate: unknown }
  | { id: string; to: ProfileRef | null };

export interface Impact {
  id: string;
  from: ProfileRef | null;
  to: ProfileRef | null;
  /** Position of the act that made `from` active: `rollBack` asks for it. */
  since: number | null;
  /** What the candidate says of itself; no rule reads it. */
  said?: { title: string } & Pick<Candidate, "author" | "origin" | "remarks">;
  rows: RowChange[];
  guidance: GuidanceChange[];
  /** What a person has to name. */
  loosened: string[];
  clashes: { class: TaskClass; why: string }[];
  /** Open items with a plan, as if they were planned again now. They keep it until somebody does. */
  items: { job: number; item: string; more: string[]; less: string[]; refused?: Rejection[] }[];
  /** What the candidate brings: each kind with the harness that it brings for it. */
  checks: { kind: string; harness: Digest[] }[];
  /** A person, and who may not be it. `complete` is false while the list can still grow. */
  approver: { not: string[]; complete: boolean };
  /** Other candidates of this id that failed or were rejected: since its base was made active, and ever. */
  earlier: Tries & { ever: Tries };
  /** Runs that ended without a verdict: at this text, and at every other candidate of this id. */
  unclear: { own: number; others: number };
  /** Approvals of this text that somebody took back, on any item, the last one last. */
  revocations: ({ item: string } & CandidateRevocation)[];
  /** What would be refused now. */
  problems: Rejection[];
}

interface Tries {
  failed: number;
  rejected: number;
}

/** Read from the state each time and stored nowhere. */
export type CandidateWord =
  | "proposed"
  | "in validation"
  | "waiting for a person"
  | `waiting for run ${string}`
  | "rejected"
  | "passed"
  | "approved"
  | "stale"
  | "active"
  | "replaced"
  | "rolled back"
  | "withdrawn"
  | "removed";

type State = WorkflowState<string>;
type HashedSubject = { artifactDigest?: Digest };
const no = (code: RejectionCode, path: string, message: string) =>
  refuse<never>([rejection(code, path, message)]);
const refOf = (p: Profile): ProfileRef => `${p.id}@${p.version}`;

export interface OpenPlans {
  plans: { job: number; item: WorkItem; plan: ResolvedPlan }[];
  /** The jobs that cannot be read: each of them may use any version. */
  unread: Rejection[];
}

/** The open items of all jobs that have a plan. */
export function openPlans(users: readonly State[]): OpenPlans {
  const out: OpenPlans = { plans: [], unread: [] };
  const lost = (path: string, message: string) =>
    void out.unread.push(rejection("invalid-shape", path, message));
  if (!Array.isArray(users)) {
    lost("/users", "the states of the jobs of the site are missing");
    return out;
  }
  for (const [job, state] of (users as readonly State[]).entries())
    try {
      if (!isObject(state) || !isObject(state.items)) {
        lost(`/users/${job}`, "not the state of a job");
        continue;
      }
      const own: OpenPlans["plans"] = [];
      let bad = false;
      for (const item of Object.values(state.items)) {
        const plan = planOf(state, item.id);
        if (!plan.ok) bad = true;
        else if (isOpen(item) && plan.value) own.push({ job, item, plan: plan.value.plan });
      }
      if (bad) lost(`/users/${job}`, "its plans cannot be read");
      else out.plans.push(...own);
    } catch {
      lost(`/users/${job}`, "its items cannot be read");
    }
  return out;
}

/** What `change` would do to the version set and to the open items of `users`. */
export function dryRun(
  state: State,
  change: ProfileChange,
  users: readonly State[],
  site: PromotionSite,
): Checked<Impact> {
  try {
    return impactOf(state, change, users, site);
  } catch {
    return no("invalid-shape", "/", "the input cannot be read");
  }
}

function impactOf(
  state: State,
  change: ProfileChange,
  users: readonly State[],
  site: PromotionSite,
): Checked<Impact> {
  const read = promotionBook(state);
  if (!read.ok) return read;
  const book = read.value;
  const evidence = readEvidenceBook(readExt(state, EVIDENCE_KEY), state.events);
  if (!evidence.ok) return evidence;
  const { plans, unread } = openPlans(users);
  if (unread.length) return refuse(unread);
  const asked = changeOf(state, book, change, site);
  if (!asked.ok) return asked;
  const { id, next, candidate, record, not, complete, problems } = asked.value;
  const present = presentOf(book, id);
  const before = present?.version.profile ?? null;
  const others = versionsOf(book)
    .filter((v) => v.active && v.version.profile.id !== id)
    .map((v) => v.version.profile);
  const base = present ? { ref: present.ref, digest: present.digest, since: present.since } : null;
  // one that is not recorded would have the present version as its base
  const own = candidate && candidateText(record ?? { candidate, base });
  const text = own?.ok ? own.value : undefined;
  const { checks = {} } = candidate ?? {};
  const tries = (since: number) => earlierOf(state, book, evidence.value, id, since, record);
  const offered = next ? [...others, next] : others;
  return accept({
    id,
    from: present?.ref ?? null,
    to: next && refOf(next),
    since: present?.since ?? null,
    ...(candidate ? { said: wordsOf(candidate) } : {}),
    rows: rowChanges(before, next),
    guidance: guidanceChanges(before, next),
    loosened: before ? loosenedTo(before, next) : [],
    clashes: next ? clashes(others, next) : [],
    items: plans.map(({ job, item, plan }) => ({
      job,
      item: item.id,
      ...againWith(offered, item, plan),
    })),
    checks: sorted(Object.keys(checks), (kind) => kind).map((kind) => ({
      kind,
      harness: checks[kind]!,
    })),
    approver: { not, complete },
    earlier: { ...tries(present?.since ?? 0), ever: tries(0) },
    unclear: unclearOf(book, evidence.value, id, text),
    revocations: text === undefined ? [] : revocationsOf(book, text),
    problems,
  });
}

interface Asked {
  id: string;
  next: Profile | null;
  candidate?: Candidate;
  record?: CandidateRecord;
  not: string[];
  complete: boolean;
  problems: Rejection[];
}

function changeOf(
  state: State,
  book: PromotionBook,
  change: ProfileChange,
  site: PromotionSite,
): Checked<Asked> {
  if ("item" in change) {
    const record = lastRecord(book, change.item);
    if (!record) return no("unknown-key", "/item", "the item has no candidate");
    const { candidate } = record;
    const text = candidateText(record);
    if (!text.ok) return text;
    const { digest } = change;
    const given = digest === undefined ? undefined : { text: text.value, digest };
    const stands =
      given || Object.hasOwn(book.approvals, change.item)
        ? standing(state, change.item, site, given)
        : no("wrong-artifact", "/digest", "give the digest of the text: nobody has approved it");
    return accept({
      id: candidate.profile.id,
      next: candidate.profile,
      candidate,
      record,
      not: stands.ok ? stands.value.hands : [candidate.author],
      complete: stands.ok,
      problems: stands.ok ? [] : stands.rejections,
    });
  }
  if ("candidate" in change) {
    const read = readCandidate(change.candidate);
    if (!read.ok) return read;
    const candidate = read.value;
    return accept({
      id: candidate.profile.id,
      next: candidate.profile,
      candidate,
      not: [candidate.author],
      complete: false,
      problems: recordProblems(state, book, candidate),
    });
  }
  const { id, to } = change;
  const present = presentOf(book, id);
  if (!present) return no("unknown-key", "/id", "no version of this profile is active");
  const target = targetOf(book, id, to);
  if (!target.ok) return target;
  const next = target.value?.profile ?? null;
  const barred = barredFrom(book, present.version.profile, target.value);
  const not = barred === undefined ? [] : [barred];
  return accept({ id, next, not, complete: true, problems: [] });
}

/** What the record of a candidate would refuse on a new item: its own rules, on an item for the try. */
function recordProblems(state: State, book: PromotionBook, candidate: Candidate): Rejection[] {
  let id = "dry-run";
  while (Object.hasOwn(state.items, id) || Object.hasOwn(book.candidates, id)) id += "-";
  const item = { id, type: "task", status: "todo" } as WorkItem;
  const tried = recordCandidate(
    { ...state, items: { ...state.items, [id]: item } } as State,
    { item: id, candidate, by: "dry-run" },
    "2000-01-01T00:00:00.000Z",
  );
  return tried.ok ? [] : tried.rejections;
}

const lastRecord = (book: PromotionBook, item: string): CandidateRecord | undefined =>
  Object.hasOwn(book.candidates, item) ? book.candidates[item]!.at(-1) : undefined;

const wordsOf = ({ profile, author, origin, remarks }: Candidate): NonNullable<Impact["said"]> => ({
  title: profile.title,
  author,
  origin,
  ...(remarks ? { remarks } : {}),
});

/** The plan that a new `recordPlan` would give with the same word of the operator. */
function againWith(
  offered: readonly Profile[],
  item: WorkItem,
  plan: ResolvedPlan,
): Pick<Impact["items"][number], "more" | "less" | "refused"> {
  const { operator } = plan;
  const again = resolvePlan({ item, offered: [...offered], ...(operator ? { operator } : {}) });
  if (!again.ok) return { more: [], less: [], refused: again.rejections };
  return {
    more: weakened(again.value, plan).map((r) => r.key),
    less: weakened(plan, again.value).map((r) => r.key),
  };
}

/** How the candidates ended that were tried against the same present version. */
function earlierOf(
  state: State,
  book: PromotionBook,
  evidence: EvidenceBook,
  id: string,
  since: number,
  own: CandidateRecord | undefined,
): Tries {
  const out = { failed: 0, rejected: 0 };
  for (const [item, records] of Object.entries(book.candidates))
    for (const record of records) {
      if (record.candidate.profile.id !== id || record.seq < since || record === own) continue;
      const end = endOf(state, book, evidence, item, record);
      if (end !== undefined) out[end]++;
    }
  return out;
}

/** The artifacts that the item stood for while it had this candidate. */
function digestsOf(
  book: PromotionBook,
  { items }: EvidenceBook,
  item: string,
  record: CandidateRecord,
): Digest[] {
  const until = book.candidates[item]!.find((r) => r.seq > record.seq)?.seq ?? Infinity;
  const subjects = Object.hasOwn(items, item) ? items[item]!.subjects : [];
  return subjects.filter((x) => x.seq > record.seq && x.seq < until).map((x) => x.artifactDigest);
}

/** The runs without a verdict at the candidates of a profile, those with this text apart. */
function unclearOf(
  book: PromotionBook,
  evidence: EvidenceBook,
  id: string,
  text: string | undefined,
): Impact["unclear"] {
  const own: Digest[] = [];
  const others: Digest[] = [];
  for (const [item, records] of Object.entries(book.candidates))
    for (const record of records) {
      if (record.candidate.profile.id !== id) continue;
      const said = candidateText(record);
      const to = said.ok && said.value === text ? own : others;
      to.push(...digestsOf(book, evidence, item, record));
    }
  return {
    own: unclearLooks(evidence, own),
    others: unclearLooks(
      evidence,
      others.filter((digest) => !own.includes(digest)),
    ),
  };
}

/** Did a person reject it, or did a look at it fail? For the reader: `standing` decides. */
function endOf(
  state: State,
  book: PromotionBook,
  evidence: EvidenceBook,
  item: string,
  record: CandidateRecord,
): "failed" | "rejected" | undefined {
  const text = candidateText(record);
  if (text.ok && rejectedOn(state, book, text.value) !== undefined) return "rejected";
  const digests = digestsOf(book, evidence, item, record);
  return digests.some((d) => failedLooks(evidence, d).length > 0) ? "failed" : undefined;
}

/** The word for the last candidate of an item. */
export function candidateView(
  state: State,
  itemId: string,
  site: PromotionSite,
): Checked<CandidateWord> {
  const read = promotionBook(state);
  if (!read.ok) return read;
  const book = read.value;
  const evidence = readEvidenceBook(readExt(state, EVIDENCE_KEY), state.events);
  if (!evidence.ok) return evidence;
  const record = lastRecord(book, itemId);
  const item = itemOf(state, itemId);
  if (!record || !item) return no("unknown-key", "/item", "the item has no candidate");
  const act = book.acts.find((a) => a.act === "activate" && a.item === itemId);
  if (act) return accept(versionWord(book, refOf(record.candidate.profile)));
  if (endOf(state, book, evidence.value, itemId, record)) return accept("rejected");
  if (item.status === "dropped") return accept("withdrawn");
  const text = candidateText(record);
  if (!text.ok) return text;
  const gates = site.gates.map((g) => g.id);
  const pass = state.events
    .filter((e) => e.type === "gate.trusted" && e.seq > record.seq)
    .map((e) => payloadOf(e) as { item?: unknown; gate?: string; subject?: HashedSubject })
    .filter((e) => e.item === itemId && gates.includes(e.gate ?? ""))
    .at(-1);
  const approval = Object.hasOwn(book.approvals, itemId)
    ? book.approvals[itemId]!.at(-1)
    : undefined;
  if (pass || approval) {
    // before an approval the digest is the one the pass was given for
    const digest = pass?.subject?.artifactDigest ?? "";
    const given = approval ? undefined : { text: text.value, digest };
    const stands = standing(state, itemId, site, given);
    if (!stands.ok || (approval && approval.pass !== stands.value.pass)) return accept("stale");
    return accept(approval ? "approved" : "passed");
  }
  const { subjects } = Object.hasOwn(evidence.value.items, itemId)
    ? evidence.value.items[itemId]!
    : { subjects: [] };
  if (item.status === "awaiting_human") {
    // the gate stays shut until the end of each is stored
    const digest = subjects.at(-1)?.artifactDigest;
    const out = openLooks(state, evidence.value, heldWith(book, text.value), digest);
    if (out.length === 0) return accept("waiting for a person");
    return accept<CandidateWord>(
      `waiting for run ${out.map((look) => quoted(look.run)).join(", ")}`,
    );
  }
  const looked = subjects.some((x) => x.seq > record.seq);
  return accept(looked || item.status !== "todo" ? "in validation" : "proposed");
}

function versionWord(book: PromotionBook, ref: ProfileRef): CandidateWord {
  const there = versionsOf(book).find((v) => refOf(v.version.profile) === ref);
  if (!there) return "removed";
  if (there.active) return "active";
  if (there.withdrawn) return "withdrawn";
  const left = book.acts.filter((a) => "from" in a && a.from === ref).at(-1);
  return left?.act === "rollback" ? "rolled back" : "replaced";
}

/** The impact as lines; what a profile, a person or a report wrote stands in quotes. */
export function impactView(impact: Impact): string[] {
  const { id, from, to, said, rows, guidance, loosened, items, earlier } = impact;
  const names = (list: readonly string[]) => list.map(quoted).join(", ");
  const why = (list: readonly Rejection[]) => list.map((r) => quoted(r.message)).join("; ");
  const lines = [`profile ${quoted(id)}: from ${from ?? "nothing"} to ${to ?? "nothing"}`];
  if (said) {
    const { kind, ref } = said.origin;
    lines.push(`title ${quoted(said.title)}, by ${quoted(said.author)}, ${kind} ${quoted(ref)}`);
    for (const remark of said.remarks ?? [])
      lines.push(`remark, read by no rule: ${quoted(remark)}`);
  }
  for (const { key, change, before, after } of rows) {
    const terms = [before, after].filter((x) => x !== undefined).join(" -> ");
    lines.push(`${change}: ${quoted(key)}${terms && `: ${terms}`}`);
  }
  for (const { change, kind, text } of guidance) lines.push(`${change} ${kind}: ${quoted(text)}`);
  for (const { kind, harness } of impact.checks)
    lines.push(`brings the check ${quoted(kind)} on harness ${harness.join(", ")}`);
  lines.push(loosened.length ? `a person has to name: ${names(loosened)}` : "nothing gets looser");
  for (const clash of impact.clashes)
    lines.push(`no new plan for class ${clash.class}: ${quoted(clash.why)}`);
  const same = items.filter((x) => !x.refused && !x.more.length && !x.less.length);
  for (const x of items) {
    if (same.includes(x)) continue;
    const parts = x.refused ? [`refused: ${why(x.refused)}`] : [];
    if (x.more.length) parts.push(`more: ${names(x.more)}`);
    if (x.less.length) parts.push(`less: ${names(x.less)}`);
    lines.push(`job ${x.job}, item ${quoted(x.item)}, if it is planned again: ${parts.join("; ")}`);
  }
  lines.push(`open items with the same rows: ${same.length}`);
  const { not, complete } = impact.approver;
  const but = not.length ? `, but not ${names(not)}` : "";
  lines.push(`to decide: a person${but}${complete ? "" : "; this list is not complete yet"}`);
  for (const { item, by, reason, seq } of impact.revocations)
    lines.push(
      `an approval on item ${quoted(item)} was taken back by ${quoted(by)}: ${quoted(reason)} (position ${seq})`,
    );
  const counted = ({ failed, rejected }: Tries) => `${failed} failed, ${rejected} rejected`;
  lines.push(`candidates before it on this base: ${counted(earlier)}`);
  lines.push(`candidates before it on all bases: ${counted(earlier.ever)}`);
  const { own, others } = impact.unclear;
  lines.push(
    `runs without a verdict: ${own} at this candidate, ${others} at the others of this profile`,
  );
  for (const r of impact.problems)
    lines.push(`refused now: ${r.code} ${quoted(r.path)}: ${quoted(r.message)}`);
  return lines;
}
