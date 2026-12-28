// ADLC E5 (ex-workflow #67, docs/adlc/specs/E5-spec.md section 6): the acts that change which versions
// of a profile exist and are active. The act in the state is the truth: the host saves the new state
// with compare-and-swap and stores the binding of `bindingFor` after it.
import { accept, refuse, rejection } from "../common/adlc/checked.ts";
import type { Checked, RejectionCode, Timestamp } from "../common/adlc/types.ts";
import { deepFreeze } from "../common/deep-freeze.ts";
import {
  dependentsOf,
  harnessIssue,
  holdsSet,
  targetsOf,
  versionSet,
} from "../common/profiles/activation.ts";
import { union } from "../common/profiles/combine.ts";
import { loosenedTo } from "../common/profiles/dry-run.ts";
import { closed, isObject, strictCopy } from "../common/profiles/plain.ts";
import {
  presentOf,
  PROMOTION_KEY,
  versionsOf,
  type Act,
  type PromotionBook,
  type StoredVersion,
} from "../common/profiles/promotion.ts";
import { MAX_NAME, MAX_TEXT, quoted, textIssue } from "../common/profiles/text.ts";
import type { ProfileRef, TaskClass } from "../common/profiles/types.ts";
import { isReserved } from "../core/errors.ts";
import { isOpen } from "../core/items/dependents.ts";
import { appendEvent } from "../core/state.ts";
import type { WorkflowState } from "../core/types.ts";
import { sameData } from "./config-events.ts";
import { writeExt } from "./ext.ts";
import { standing } from "./profile-approval.ts";
import { profileBinding, type ProfileBinding } from "./profile-binding.ts";
import { clashes, promotionBook } from "./profile-candidate.ts";
import { planOf } from "./profile-plan.ts";
import type { PromotionSite } from "./profile-promotion.ts";

/** `added` is false when the act was there: then `state` is the one that was given. */
export interface Acted<N extends string> {
  state: WorkflowState<N>;
  added: boolean;
}
export interface ActivationInput {
  item: string;
  /** The binding as the host has it now. */
  binding: ProfileBinding;
}
export interface RollbackInput {
  id: string;
  from: ProfileRef;
  /** null takes the profile out of use. */
  to: ProfileRef | null;
  /** The name of a person whom the host has authenticated. */
  by: string;
  reason: string;
  /** Every row that gets looser, and no other. */
  rows: string[];
  /** Marks `from`, so that nobody goes back to it. */
  withdraw: boolean;
}
export interface VersionInput {
  ref: ProfileRef;
  by: string;
  reason: string;
}
/** An open item whose plan names the version; `job` is the place of its job in `users`. */
export interface VersionUser {
  job: number;
  item: string;
}

type State = WorkflowState<string>;
type Placed = "seq" | "at";
type Unplaced<A> = A extends Act ? Omit<A, Placed> : never;

const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const no = (code: RejectionCode, path: string, message: string) =>
  refuse<never>([rejection(code, path, message)]);

const refOf = ({ profile: p }: StoredVersion): ProfileRef => `${p.id}@${p.version}`;

/** Any input that throws while it is read is refused. */
function guarded<T>(act: () => Checked<T>): Checked<T> {
  try {
    return act();
  } catch {
    return no("invalid-shape", "/", "the input cannot be read");
  }
}

/** One act and its event, which `log` writes under the name of the act. */
function written<N extends string>(
  { events }: WorkflowState<N>,
  book: PromotionBook,
  said: Unplaced<Act>,
  now: Timestamp,
  log: (act: Act) => WorkflowState<N>,
): Checked<Acted<N>> {
  if (typeof now !== "string" || !INSTANT.test(now) || Number.isNaN(Date.parse(now)))
    return no("invalid-shape", "/now", "not a UTC instant");
  const act = { ...said, seq: (events.at(-1)?.seq ?? 0) + 1, at: now } as Act;
  const next = deepFreeze({ ...book, acts: [...book.acts, act] });
  return accept({ state: writeExt(log(act), PROMOTION_KEY, next), added: true });
}

/**
 * Makes the approved candidate of an item the present version. Everything the approval stands on is
 * asked again. Each item is activated once: after a rollback this does not bring the version back.
 */
export function activateCandidate<N extends string>(
  state: WorkflowState<N>,
  input: ActivationInput,
  site: PromotionSite,
  now: Timestamp,
): Checked<Acted<N>> {
  return guarded(() => activate(state, input, site, now));
}

function activate<N extends string>(
  state: WorkflowState<N>,
  { item, binding }: ActivationInput,
  site: PromotionSite,
  now: Timestamp,
): Checked<Acted<N>> {
  const read = promotionBook(state);
  if (!read.ok) return read;
  const { approvals, acts } = read.value;
  if (acts.some((a) => a.act === "activate" && a.item === item))
    return accept({ state, added: false });
  const approval = Object.hasOwn(approvals, item) ? approvals[item]!.at(-1) : undefined;
  if (!approval) return no("grant-denied", "/approval", "nobody has approved a candidate of it");
  const stands = standing(state, item, site);
  if (!stands.ok) return stands;
  const { book, record, digest, pass, reports, rows } = stands.value;
  const { candidate, base } = record;
  const seen = [approval.candidate, approval.pass, approval.reports, approval.base];
  if (!sameData(seen, [record.seq, pass, reports, base]))
    return no("stale-evidence", "/approval", "the gate was passed again: approve it again");
  if (!sameData(approval.rows, rows))
    return no("grant-denied", "/rows", "other rows get looser than the approval names");
  const { profile, checks = {}, instructions = [], author } = candidate;
  const active = versionsOf(book).filter((v) => v.active);
  const [clash] = clashes(
    active.map((v) => v.version.profile),
    profile,
  );
  if (clash) return no("invalid-shape", "/candidate/profile", `${clash.class}: ${clash.why}`);
  const version: StoredVersion = { profile, checks, instructions, digest, author };
  const harness = harnessIssue(book, version);
  if (harness !== undefined) return no("stale-evidence", "/candidate/checks", harness);
  const own = boundTo(binding);
  if (!own.ok) return own;
  if (!holdsSet(book, own.value))
    return no("stale-evidence", "/binding", "the host has another version set: use bindingFor");
  const act: Unplaced<Act> = {
    act: "activate",
    id: profile.id,
    from: base?.ref ?? null,
    to: `${profile.id}@${profile.version}`,
    item,
    approval: approval.seq,
    version,
  };
  return written(state, book, act, now, (a) =>
    appendEvent(state, "promotion.activate", "system", a, now),
  );
}

/**
 * Goes back to a version that was active before. It needs no gate, so it is fast; what gets looser is
 * named, and then the author of that version does not decide. Two profiles that ask for opposite
 * things after it do not stop it: `clashes` lists the classes that get no new plan.
 */
export function rollBack<N extends string>(
  state: WorkflowState<N>,
  input: RollbackInput,
  now: Timestamp,
): Checked<Acted<N> & { clashes: { class: TaskClass; why: string }[] }> {
  return guarded(() => {
    const said = wordOf(input, ["id", "from", "to", "rows", "withdraw"]);
    if (!said.ok) return said;
    const { id, from, to, by, reason, rows, withdraw } = said.value as RollbackInput;
    const act: Unplaced<Act> = {
      act: "rollback",
      id,
      from,
      to,
      by,
      reason,
      rows: Array.isArray(rows) ? union(rows, []) : rows,
      withdraw,
    };
    const read = promotionBook(state);
    if (!read.ok) return read;
    const book = read.value;
    const active = versionsOf(book).filter((v) => v.active && v.version.profile.id !== id);
    const others = active.map((v) => v.version.profile);
    const last = book.acts.filter((a) => "id" in a && a.id === id).at(-1);
    if (last && sameAct(last, act)) {
      const there = presentOf(book, id)?.version.profile;
      return accept({ state, added: false, clashes: there ? clashes(others, there) : [] });
    }
    const person = personIssue(state, by);
    if (person !== undefined) return no("grant-denied", "/by", person);
    const present = presentOf(book, id);
    if (present === undefined || present.ref !== from)
      return no("stale-evidence", "/from", "it is not the version that is active now");
    const target = targetOf(book, id, to);
    if (!target.ok) return target;
    if (target.value === null && others.length === 0)
      return no("unsupported-transition", "/to", "no profile of the site would be active");
    if (typeof withdraw !== "boolean")
      return no("invalid-shape", "/withdraw", "neither true nor false");
    if (!Array.isArray(rows)) return no("invalid-shape", "/rows", "not a list of rows");
    const looser = loosenedTo(present.version.profile, target.value?.profile ?? null);
    if (rows.length !== looser.length || !looser.every((row) => rows.includes(row)))
      return no("grant-denied", "/rows", `these get looser: ${looser.map(quoted).join(", ")}`);
    if (looser.length > 0 && target.value?.author === by)
      return no("grant-denied", "/by", `${quoted(by)} wrote the looser version`);
    const done = written(state, book, act, now, (a) =>
      appendEvent(state, "promotion.rollback", by, a, now),
    );
    if (!done.ok) return done;
    const next = target.value?.profile;
    return accept({ ...done.value, clashes: next ? clashes(others, next) : [] });
  });
}

/** The version to go back to; null when there is none left and none is asked for. */
function targetOf(
  book: PromotionBook,
  id: string,
  to: ProfileRef | null,
): Checked<StoredVersion | null> {
  const targets = targetsOf(book, id);
  if (to === null) {
    if (targets.length === 0) return accept(null);
    const names = targets.map(refOf).join(", ");
    return no("unsupported-transition", "/to", `there is a version to go back to: ${names}`);
  }
  const found = targets.find((v) => refOf(v) === to);
  if (found) return accept(found);
  if (versionsOf(book).some((v) => v.version.profile.id === id && refOf(v.version) === to))
    return no(
      "unsupported-transition",
      "/to",
      "it is active now, was never active or is withdrawn",
    );
  return no("unknown-key", "/to", "the profile has no such version");
}

/**
 * Marks a version, so that no rollback goes to it. Open items keep it: `items` lists them, and a
 * person decides about each.
 */
export function withdrawVersion<N extends string>(
  state: WorkflowState<N>,
  input: VersionInput,
  users: readonly State[],
  now: Timestamp,
): Checked<Acted<N> & { items: VersionUser[] }> {
  return guarded(() => {
    const read = idle(state, input, "withdraw", users);
    if (!read.ok) return read;
    const { book, act, there, items } = read.value;
    if (there) return accept({ state, added: false, items });
    if (versionsOf(book).find((v) => refOf(v.version) === act.ref)!.withdrawn)
      return no("unsupported-transition", "/ref", "it is withdrawn already");
    const done = written(state, book, act, now, (a) =>
      appendEvent(state, "promotion.withdraw", act.by, a, now),
    );
    return done.ok ? accept({ ...done.value, items }) : done;
  });
}

/** Takes a version out of the set, when no open item and no other version needs it. */
export function removeVersion<N extends string>(
  state: WorkflowState<N>,
  input: VersionInput,
  users: readonly State[],
  now: Timestamp,
): Checked<Acted<N>> {
  return guarded(() => {
    const read = idle(state, input, "remove", users);
    if (!read.ok) return read;
    const { book, act, there, items } = read.value;
    if (there) return accept({ state, added: false });
    if (items.length)
      return refuse(
        items.map(({ job, item }) =>
          rejection(
            "unsupported-transition",
            `/users/${job}/items/${item}`,
            `the plan of the open item names ${act.ref}`,
          ),
        ),
      );
    const need = dependentsOf(book, act.ref);
    if (need.length)
      return no(
        "unsupported-transition",
        "/ref",
        `it brought the harness of a check that ${need.join(", ")} asks for`,
      );
    return written(state, book, act, now, (a) =>
      appendEvent(state, "promotion.remove", act.by, a, now),
    );
  });
}

/** What a withdrawal and a removal ask alike: a version of the set that is not active. */
function idle(
  state: State,
  input: VersionInput,
  kind: "withdraw" | "remove",
  users: readonly State[],
): Checked<{
  book: PromotionBook;
  act: { act: "withdraw" | "remove" } & VersionInput;
  there: boolean;
  items: VersionUser[];
}> {
  const said = wordOf(input, ["ref"]);
  if (!said.ok) return said;
  const { ref, by, reason } = said.value as VersionInput;
  const act = { act: kind, ref, by, reason };
  const read = promotionBook(state);
  if (!read.ok) return read;
  const book = read.value;
  const items = usersOf(users, ref);
  if (!items.ok) return items;
  const there = book.acts.some((a) => sameAct(a, act));
  if (!there) {
    const person = personIssue(state, by);
    if (person !== undefined) return no("grant-denied", "/by", person);
    const version = versionsOf(book).find((v) => refOf(v.version) === ref);
    if (!version) return no("unknown-key", "/ref", "there is no such version");
    if (version.active) return no("unsupported-transition", "/ref", "it is active: use rollBack");
  }
  return accept({ book, act, there, items: items.value });
}

/** The open items of all jobs whose plan names the version. A job that cannot be read may use it. */
function usersOf(users: readonly State[], ref: ProfileRef): Checked<VersionUser[]> {
  if (!Array.isArray(users))
    return no("invalid-shape", "/users", "the states of the jobs of the site are missing");
  const out: VersionUser[] = [];
  for (const [job, state] of (users as readonly State[]).entries()) {
    if (!isObject(state) || !isObject(state.items))
      return no("invalid-shape", `/users/${job}`, "not the state of a job");
    for (const item of Object.values(state.items)) {
      const plan = planOf(state, item.id);
      if (!plan.ok) return no("invalid-shape", `/users/${job}`, "its plans cannot be read");
      if (isOpen(item) && plan.value?.plan.profiles.includes(ref)) out.push({ job, item: item.id });
    }
  }
  return accept(out);
}

/** A closed input with a name and a reason, as a copy. */
function wordOf(input: unknown, keys: readonly string[]): Checked<unknown> {
  const copy = strictCopy(input);
  if (!copy.ok) return copy;
  const v = copy.value;
  if (!isObject(v)) return no("invalid-shape", "/", "the input is not an object");
  const out: Parameters<typeof closed>[4] = [];
  closed(v, [...keys, "by", "reason"], [], "", out);
  if (out.length) return refuse(out);
  const name = textIssue(v.by, MAX_NAME);
  if (name !== undefined) return no("invalid-shape", "/by", name);
  const why = textIssue(v.reason, MAX_TEXT);
  return why === undefined ? accept(v) : no("invalid-shape", "/reason", why);
}

const personIssue = (state: State, by: string): string | undefined =>
  isReserved(by) || Object.hasOwn(state.roles, by)
    ? `${quoted(by)} is not the name of a person`
    : undefined;

/** The same act, whenever it was written. */
function sameAct(there: Act, act: object): boolean {
  const { seq: _seq, at: _at, ...said } = there;
  return sameData(said, act);
}

function boundTo(input: unknown): Checked<ProfileBinding> {
  try {
    return accept(profileBinding(input));
  } catch (e) {
    return no("invalid-shape", "/binding", e instanceof Error ? e.message : "not a binding");
  }
}

/**
 * The binding of the site with the version set of the acts. The host stores it after the act, and
 * only when `revision` is higher than that of the one it has.
 */
export function bindingFor(
  state: State,
  binding: ProfileBinding,
): Checked<{ binding: ProfileBinding; revision: number }> {
  const read = promotionBook(state);
  if (!read.ok) return read;
  if (read.value.acts.length === 0)
    return no("unsupported-transition", "/book", "there is no baseline");
  const own = boundTo(binding);
  if (!own.ok) return own;
  const { revision, ...set } = versionSet(read.value);
  const next = boundTo({ ...own.value, ...set });
  return next.ok ? accept({ binding: next.value, revision }) : next;
}
