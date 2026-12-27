// Options of the policy `withTrustedEvidence` (ADLC C5, ex-workflow #61, docs/adlc/specs/C5-spec.md
// section 7, D42 and D43). Missing configuration must stop, not pass: there is no default for what
// has to be proven, only for how high risk is recognised.
import { plainCopy, reservedKind } from "../common/adlc/evidence-book.ts";
import type { Digest } from "../common/adlc/types.ts";
import { deepFreeze } from "../common/deep-freeze.ts";
import type { RiskLevel } from "../common/risk/escalation.ts";
import { RISK_LEVELS } from "../common/risk/options.ts";
import { assertId, failInput } from "../core/errors.ts";
import type { GateRequirement } from "../core/types.ts";

export interface TrustedEvidenceOptions {
  /** Ids of the stage gates the policy guards. */
  gates: string[];
  /**
   * Deterministic checks: the kind of evidence and the harness digests that may produce it. `from`:
   * the lowest risk level that asks for it, default `low`; one check at least is asked at every level.
   */
  checks: { kind: string; harness: Digest[]; from?: RiskLevel }[];
  /**
   * The kind of evidence that counts as an independent review; always asked at high risk. `from`
   * asks for it from a lower level on.
   */
  review: { kind: string; from?: RiskLevel };
  /** Further independent reviews, each from its level on. They ask for no person. */
  reviews?: { kind: string; from: RiskLevel }[];
  /** Hosts whose observations count now, also for evidence accepted earlier. */
  trustedHosts: string[];
  /** Guarded gates that need evidence of the integrated artifact. */
  integratedGates?: string[];
  highRisk?: {
    /** Default `["high", "critical"]`; holds every level above its lowest. */
    levels?: RiskLevel[];
    /** What high risk adds to the gate. Default `["human"]`. */
    requires?: GateRequirement[];
    /** Factors of a risk assessment that count as high at every level. Default `["irreversible"]`. */
    irreversibleFactors?: string[];
  };
}
/** The options with every default filled in; deeply frozen. */
export interface TrustedEvidenceSettings extends Required<Omit<TrustedEvidenceOptions, "reviews">> {
  reviews?: { kind: string; from: RiskLevel }[];
  highRisk: Required<NonNullable<TrustedEvidenceOptions["highRisk"]>>;
}

/** What a pass of one gate was given under: `gate.trusted` keeps it, in a fixed order. */
export interface GateSettings {
  checks: { kind: string; harness: string[]; from?: RiskLevel }[];
  review: string;
  /** This and `reviews` only when the options have them: older passes keep their settings. */
  reviewFrom?: RiskLevel;
  reviews?: { kind: string; from: RiskLevel }[];
  hosts: string[];
  integrated: boolean;
  /** The lowest level that counts as high. */
  high: RiskLevel;
  requires: string[];
  factors: string[];
}

type Obj = Record<string, unknown>;
const DIGEST = /^sha256:[0-9a-f]{64}$/;
const isObj = (x: unknown): x is Obj => typeof x === "object" && x !== null && !Array.isArray(x);
const isText = (x: unknown): x is string => typeof x === "string" && x.trim() !== "";

/**
 * `options` checked and copied, so a later change by the caller has no effect. Fails
 * `invalid-input`, prefixed with `who`, for anything missing, empty, unknown or contradictory.
 */
export function trustedOptions(options: unknown, who: string): TrustedEvidenceSettings {
  const bad = (what: string, fix: string): never => failInput(`${who} options: ${what}`, fix);
  const object = (v: unknown, at: string, keys: readonly string[]): Obj => {
    if (!isObj(v)) return bad(`${at} must be an object`, `give it the keys: ${keys.join(", ")}`);
    for (const k of Object.keys(v))
      if (!keys.includes(k)) bad(`unknown key "${k}" in ${at}`, `use only: ${keys.join(", ")}`);
    return v;
  };
  const list = (v: unknown, at: string): unknown[] =>
    Array.isArray(v) && v.length > 0
      ? v
      : bad(`${at} must be a non-empty array`, `name at least one entry in ${at}`);
  const texts = (v: unknown, at: string): string[] =>
    list(v, at).map((x) => (isText(x) ? x : bad(`${at} has an empty entry`, "use text")));
  const ids = (v: unknown, at: string): string[] =>
    list(v, at).map((x) => {
      assertId(x, `${who} options: gate id in ${at}`);
      return x as string;
    });
  const kindOf = (v: unknown, at: string): string => {
    if (!isText(v)) return bad(`${at} must name an evidence kind`, 'e.g. "test-run"');
    // a report never carries these kinds, so such a gate could not open
    return reservedKind(v) ? bad(`${at} "${v}" is a reserved kind`, "use another kind") : v;
  };
  const levelOf = (v: unknown, at: string): RiskLevel =>
    RISK_LEVELS.find((l) => l === v) ??
    bad(`${at} must be a known risk level`, `use one of: ${RISK_LEVELS.join(", ")}`);
  /** The level a row was given; a row without one stays without. */
  const fromOf = (v: unknown, at: string): { from?: RiskLevel } =>
    v === undefined ? {} : { from: levelOf(v, `${at}.from`) };

  const copy = plainCopy(options);
  if (!copy.ok) return bad("must be plain data", "pass an object without functions or cycles");
  const o = object(copy.value, "options", [
    "gates",
    "checks",
    "review",
    "reviews",
    "trustedHosts",
    "integratedGates",
    "highRisk",
  ]);
  const gates = ids(o.gates, "gates");
  const checks = list(o.checks, "checks").map((c, i) => {
    const at = `checks[${i}]`;
    const { kind, harness, from } = object(c, at, ["kind", "harness", "from"]);
    const digests = texts(harness, `${at}.harness`);
    if (!digests.every((d) => DIGEST.test(d)))
      bad(`${at}.harness has an entry that is not a digest`, "use sha256:<64 lower-case hex>");
    return { kind: kindOf(kind, `${at}.kind`), harness: digests, ...fromOf(from, at) };
  });
  if (!checks.some((c) => (c.from ?? "low") === "low"))
    bad(
      "no entry of checks is asked at every level",
      'leave out `from` of one check, or use "low"',
    );
  const main = object(o.review, "review", ["kind", "from"]);
  const review = { kind: kindOf(main.kind, "review.kind"), ...fromOf(main.from, "review") };
  const reviews =
    o.reviews === undefined
      ? undefined
      : list(o.reviews, "reviews").map((r, i) => {
          const at = `reviews[${i}]`;
          const { kind, from } = object(r, at, ["kind", "from"]);
          return { kind: kindOf(kind, `${at}.kind`), from: levelOf(from, `${at}.from`) };
        });
  const kinds = [...checks, review, ...(reviews ?? [])].map((r) => r.kind);
  if (new Set(kinds).size !== kinds.length)
    bad("checks and review must name different kinds", "give each check and the review its own");
  const integratedGates =
    o.integratedGates === undefined ? [] : ids(o.integratedGates, "integratedGates");
  const stray = integratedGates.find((g) => !gates.includes(g));
  if (stray !== undefined)
    bad(`integratedGates names "${stray}", which is not in gates`, "add it to gates too");
  return deepFreeze({
    gates,
    checks,
    review,
    ...(reviews ? { reviews } : {}),
    trustedHosts: texts(o.trustedHosts, "trustedHosts"),
    integratedGates,
    highRisk: highRisk(o.highRisk),
  });

  function highRisk(v: unknown): TrustedEvidenceSettings["highRisk"] {
    const h =
      v === undefined ? {} : object(v, "highRisk", ["levels", "requires", "irreversibleFactors"]);
    const levels = h.levels === undefined ? ["high", "critical"] : texts(h.levels, "levels");
    const known = RISK_LEVELS as readonly string[];
    const lowest = known.findIndex((l) => levels.includes(l));
    // a gap would make a higher risk easier than a lower one
    if (
      !levels.every((l) => known.includes(l)) ||
      !known.slice(lowest).every((l) => levels.includes(l))
    )
      bad(
        `highRisk.levels must be known levels up to "critical" without a gap`,
        `take one level and all after it: ${known.join(", ")}`,
      );
    const requires =
      h.requires === undefined
        ? ["human" as const]
        : list(h.requires, "highRisk.requires").map((q): GateRequirement => {
            if (q === "human") return q;
            const { capability } = object(q, "highRisk.requires", ["capability"]);
            return isText(capability)
              ? { capability }
              : bad("highRisk.requires has an entry without a capability", 'e.g. ["human"]');
          });
    const irreversibleFactors =
      h.irreversibleFactors === undefined
        ? ["irreversible"]
        : texts(h.irreversibleFactors, "highRisk.irreversibleFactors");
    return { levels: levels as RiskLevel[], requires, irreversibleFactors };
  }
}

// no Array#toSorted: it needs Node 20
// oxlint-disable-next-line unicorn/no-array-sort
const set = (xs: readonly string[]) => [...new Set(xs)].sort();

/** The settings that decide for `gate`; equal for two options that only differ in their order. */
export function gateSettings(o: TrustedEvidenceSettings, gate: string): GateSettings {
  const checks = new Map(
    o.checks.map((c) => [
      c.kind,
      { kind: c.kind, harness: set(c.harness), ...(c.from ? { from: c.from } : {}) },
    ]),
  );
  const { reviews } = o;
  return {
    checks: set([...checks.keys()]).map((kind) => checks.get(kind)!),
    review: o.review.kind,
    ...(o.review.from ? { reviewFrom: o.review.from } : {}),
    ...(reviews
      ? {
          reviews: set(reviews.map((r) => r.kind)).map(
            (kind) => reviews.find((r) => r.kind === kind)!,
          ),
        }
      : {}),
    hosts: set(o.trustedHosts),
    integrated: o.integratedGates.includes(gate),
    high: RISK_LEVELS.find((l) => o.highRisk.levels.includes(l))!,
    requires: set(o.highRisk.requires.map((q) => (q === "human" ? q : `role:${q.capability}`))),
    factors: set(o.highRisk.irreversibleFactors),
  };
}
