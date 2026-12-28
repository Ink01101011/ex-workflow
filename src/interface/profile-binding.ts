// ADLC D1 (ex-workflow #63, docs/adlc/specs/D1-spec.md section 6): what one site sets and no profile
// may: gates, start stages, harnesses and trusted hosts. Checked, copied and frozen once.
import { rejection } from "../common/adlc/checked.ts";
import { plainCopy, reservedKind } from "../common/adlc/evidence-book.ts";
import type { Checked, Digest, Rejection } from "../common/adlc/types.ts";
import { deepFreeze } from "../common/deep-freeze.ts";
import { readProfile } from "../common/profiles/read.ts";
import { MAX_NAME, quoted, textIssue } from "../common/profiles/text.ts";
import type { Profile, ProfileRef, ResolvedPlan } from "../common/profiles/types.ts";
import { assertId, failInput } from "../core/errors.ts";
import { atWork } from "../core/items/running.ts";
import { rolesWith } from "../core/roles/lookup.ts";
import type { WorkflowState } from "../core/types.ts";

export interface ProfileBinding {
  /** Every version a stored plan may name. */
  profiles: Profile[];
  /** Refs that new plans use; one version of an id. */
  active: ProfileRef[];
  /** Stages in which work starts. */
  start: string[];
  /** Guarded gates and the stage each is on. */
  gates: { id: string; stage: string; integrated?: boolean }[];
  /** Evidence kind of a `check` -> digests of the harnesses that may produce it. */
  harness: Record<string, Digest[]>;
  /** Roles that review and do not work on the items they review. */
  reviewers: string[];
  trustedHosts: string[];
}

type Obj = Record<string, unknown>;
const KEYS = ["profiles", "active", "start", "gates", "harness", "reviewers", "trustedHosts"];
const DIGEST = /^sha256:[0-9a-f]{64}$/;
const isObj = (x: unknown): x is Obj => typeof x === "object" && x !== null && !Array.isArray(x);
const refOf = (p: Profile): ProfileRef => `${p.id}@${p.version}`;
/** Bindings this module made: frozen, so they are not checked again. */
const checked = new WeakSet<object>();

const bad = (what: string, fix: string): never => failInput(`profile binding: ${what}`, fix);

function known(o: Obj, keys: readonly string[], at: string): void {
  for (const k of Object.keys(o))
    if (!keys.includes(k)) bad(`unknown key ${quoted(k)} in ${at}`, `use only: ${keys.join(", ")}`);
}

/** The entries of a non-empty list; no two may have the same name. */
function list<T>(
  v: unknown,
  at: string,
  read: (x: unknown, at: string) => T,
  name: (x: T) => string,
) {
  if (!Array.isArray(v) || v.length === 0)
    return bad(`${at} must be a non-empty array`, `name at least one entry in ${at}`);
  const out = v.map((x, i) => read(x, `${at}[${i}]`));
  const names = out.map(name);
  const twice = names.find((n, i) => names.indexOf(n) !== i);
  if (twice !== undefined) bad(`${at} names ${quoted(twice)} twice`, "name it once");
  return out;
}

function text(v: unknown, at: string): string {
  const issue = textIssue(v, MAX_NAME);
  return issue === undefined ? (v as string) : bad(`${at}: ${issue}`, "use a name");
}
function id(v: unknown, at: string): string {
  assertId(v, `profile binding: ${at}`);
  return v as string;
}
function digest(v: unknown, at: string): Digest {
  return typeof v === "string" && DIGEST.test(v)
    ? v
    : bad(`${at} is not a digest`, "use sha256:<64 lower-case hex>");
}
function profile(v: unknown, at: string): Profile {
  const read: Checked<Profile> = readProfile(v);
  if (read.ok) return read.value;
  const why = read.rejections.map((r) => `${r.path} ${r.message}`).join("; ");
  return bad(`${at} is no valid profile: ${why}`, "correct the profile, see readProfile");
}
function gate(v: unknown, at: string): ProfileBinding["gates"][number] {
  if (!isObj(v))
    return bad(`${at} must be an object`, 'e.g. { "id": "release", "stage": "review" }');
  known(v, ["id", "stage", "integrated"], at);
  const { integrated } = v;
  if (integrated !== undefined && typeof integrated !== "boolean")
    bad(`${at}.integrated must be true or false`, "leave it out for false");
  return {
    id: id(v.id, `${at}.id`),
    stage: id(v.stage, `${at}.stage`),
    ...(integrated === true ? { integrated } : {}),
  };
}

/** The binding checked, copied and deeply frozen; anything wrong fails `invalid-input`. */
export function profileBinding(input: unknown): ProfileBinding {
  if (typeof input === "object" && input !== null && checked.has(input))
    return input as ProfileBinding;
  const copy = plainCopy(input);
  if (!copy.ok) return bad("must be plain data", "pass an object without functions or cycles");
  const o = copy.value;
  if (!isObj(o)) return bad("must be an object", `give it the keys: ${KEYS.join(", ")}`);
  known(o, KEYS, "the binding");
  const same = (x: string) => x;
  const profiles = list(o.profiles, "profiles", profile, refOf);
  const active = list(o.active, "active", text, (ref) => ref.slice(0, ref.lastIndexOf("@")));
  for (const ref of active)
    if (!profiles.some((p) => refOf(p) === ref))
      bad(`active names ${quoted(ref)}, which is not in profiles`, "add that version to profiles");
  const gates = list(o.gates, "gates", gate, (g) => g.id);
  list(
    gates,
    "the stages of gates",
    (g) => g as ProfileBinding["gates"][number],
    (g) => g.stage,
  );
  if (!isObj(o.harness) || Object.keys(o.harness).length === 0)
    return bad(
      "harness must name the harness of each check",
      'e.g. { "test-run": ["sha256:..."] }',
    );
  const harness = Object.entries(o.harness).map(([kind, digests]) => {
    const at = `harness.${quoted(kind)}`;
    if (reservedKind(text(kind, at))) bad(`${at} is a reserved kind`, "use another kind");
    return [kind, list(digests, at, digest, same)] as const;
  });
  const binding: ProfileBinding = deepFreeze({
    profiles,
    active,
    start: list(o.start, "start", id, same),
    gates,
    harness: Object.fromEntries(harness),
    reviewers: list(o.reviewers, "reviewers", id, same),
    trustedHosts: list(o.trustedHosts, "trustedHosts", text, same),
  });
  checked.add(binding);
  return binding;
}

/**
 * The roles that work on the item: each that was at work on it in a stage up to the last gate, but
 * not those who only came to a guarded stage in which no work starts. Before the first run it is the
 * role the item is assigned to, and without one every role that can deliver.
 */
function makers(
  { gates, start }: ProfileBinding,
  state: WorkflowState<string>,
  itemId: string,
): string[] {
  const stages = state.stages.map((s) => s.id);
  const last = Math.max(...gates.map((g) => stages.indexOf(g.stage)));
  const makes = (stage: string) =>
    start.includes(stage) ||
    (stages.indexOf(stage) <= last && !gates.some((g) => g.stage === stage));
  const item = state.items[itemId]!;
  const runs = item.transitions.filter((t) => atWork(t.to) && makes(t.to.stage));
  if (runs.length) return runs.map((t) => t.by);
  return item.role === undefined ? rolesWith(state, "deliver").map((r) => r.id) : [item.role];
}

/**
 * On the stage of the author a review runs inside the author's run and frees its worker for that one
 * kind only (C5 D34b), so each kind needs a reviewer role of its own. A higher level asks for every
 * kind that a lower one asks for, so the most kinds at one level are all of them.
 */
function tooFewIssue(
  gate: string,
  kinds: readonly string[],
  free: readonly string[],
): string | undefined {
  if (free.length >= kinds.length) return undefined;
  const names = (list: readonly string[]) => list.map((r) => `"${r}"`).join(", ");
  return `gate "${gate}" is on the stage of the author, where each kind of review needs a reviewer role of its own: the plan asks for ${kinds.length} kinds (${names(kinds)}) and the binding names ${free.length} that can review the item (${names(free)}); name ${kinds.length - free.length} more registered in reviewers`;
}

/** Why no reviewer of the binding could review the item; each run would be paid for nothing. */
function reviewerIssue(
  binding: ProfileBinding,
  state: WorkflowState<string>,
  itemId: string,
  kinds: readonly string[],
  own: string | undefined,
): string | undefined {
  const { reviewers } = binding;
  const names = (list: readonly string[]) => list.map((r) => `"${r}"`).join(", ");
  const known = reviewers.filter((r) => Object.hasOwn(state.roles, r));
  if (!known.length)
    return `no reviewer of the binding is a registered role (${names(reviewers)}): register the role, or name a registered one in reviewers`;
  const made = makers(binding, state, itemId);
  const free = known.filter((r) => !made.includes(r));
  if (free.length) return own === undefined ? undefined : tooFewIssue(own, kinds, free);
  return `every reviewer of the binding works on "${itemId}" (${names(known)}): name in reviewers a registered role that does not work on it`;
}

/** What in a plan this site cannot ask for: such a plan could never pass a gate. */
export function planFits(
  binding: ProfileBinding,
  state: WorkflowState<string>,
): (plan: ResolvedPlan) => Rejection[] {
  const own = binding.gates.find((g) => !state.stages.find((s) => s.id === g.stage)?.review);
  return ({ item, requirements }) => {
    const kinds = requirements.flatMap(({ practice: p }) =>
      p.kind === "review" ? [p.evidence] : [],
    );
    const issue = kinds.length ? reviewerIssue(binding, state, item, kinds, own?.id) : undefined;
    const rows = requirements.flatMap(({ practice }, i) => {
      const no = (why: string) => [rejection("invalid-shape", `/requirements/${i}`, why)];
      if (practice.kind === "check" && !Object.hasOwn(binding.harness, practice.evidence))
        return no(`the binding has no harness for the check ${quoted(practice.evidence)}`);
      // the gate refuses an author, and on this stage only the author completes
      if (practice.kind === "approval" && practice.by !== "human" && own)
        return no(`gate "${own.id}" is on the stage of the author, so no role can approve there`);
      return [];
    });
    return issue === undefined
      ? rows
      : [...rows, rejection("invalid-shape", "/binding/reviewers", issue)];
  };
}
