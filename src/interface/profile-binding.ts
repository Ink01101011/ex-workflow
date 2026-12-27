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
  trustedHosts: string[];
}

type Obj = Record<string, unknown>;
const KEYS = ["profiles", "active", "start", "gates", "harness", "trustedHosts"];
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
    trustedHosts: list(o.trustedHosts, "trustedHosts", text, same),
  });
  checked.add(binding);
  return binding;
}

/** What in a plan this site cannot ask for: such a plan could never pass a gate. */
export function planFits(
  binding: ProfileBinding,
  state: WorkflowState<string>,
): (plan: ResolvedPlan) => Rejection[] {
  const own = binding.gates.find((g) => !state.stages.find((s) => s.id === g.stage)?.review);
  return ({ requirements }) =>
    requirements.flatMap(({ practice }, i) => {
      const no = (why: string) => [rejection("invalid-shape", `/requirements/${i}`, why)];
      if (practice.kind === "check" && !Object.hasOwn(binding.harness, practice.evidence))
        return no(`the binding has no harness for the check ${quoted(practice.evidence)}`);
      // the gate refuses an author, and on this stage only the author completes
      if (practice.kind === "approval" && practice.by !== "human" && own)
        return no(`gate "${own.id}" is on the stage of the author, so no role can approve there`);
      return [];
    });
}
