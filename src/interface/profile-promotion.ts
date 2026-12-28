// ADLC E5 (ex-workflow #67, docs/adlc/specs/E5-spec.md section 4): the gate of a promotion job. A
// candidate is an ordinary work item, and the policy of C5 judges it with settings that are fixed
// here: a site gives digests, hosts and stages, and can leave out no check, no review and no person.
import { plainCopy } from "../common/adlc/evidence-book.ts";
import type { Digest } from "../common/adlc/types.ts";
import { PROMOTION_KINDS } from "../common/profiles/candidate.ts";
import { quoted } from "../common/profiles/text.ts";
import { RISK_LEVELS } from "../common/risk/options.ts";
import { assertId, failInput } from "../core/errors.ts";
import type { Methodology, Stage } from "../core/types.ts";
import { withTrustedEvidence } from "./trusted-evidence.ts";
import { trustedOptions, type TrustedEvidenceOptions } from "./trusted-evidence-options.ts";

export { PROMOTION_KINDS };

export interface PromotionSite {
  gates: { id: string; stage: string }[];
  /** Pinned by the site, outside every candidate and outside the book. */
  harness: { heldOut: Digest[]; regression: Digest[]; security: Digest[] };
  trustedHosts: string[];
}

type Obj = Record<string, unknown>;
const isObj = (x: unknown): x is Obj => typeof x === "object" && x !== null && !Array.isArray(x);
const bad = (what: string, fix: string): never => failInput(`promotion site: ${what}`, fix);

/** An object with these keys and no other; what is missing is refused where it is used. */
function object(v: unknown, at: string, keys: readonly string[]): Obj {
  if (!isObj(v)) return bad(`${at} must be an object`, `give it the keys: ${keys.join(", ")}`);
  for (const k of Object.keys(v))
    if (!keys.includes(k)) bad(`unknown key ${quoted(k)} in ${at}`, `use only: ${keys.join(", ")}`);
  return v;
}

/** The site checked and copied: a later change by the caller has no effect. */
function siteOf(input: unknown): PromotionSite {
  const copy = plainCopy(input);
  if (!copy.ok) return bad("must be plain data", "pass an object without functions or cycles");
  const { gates, harness, trustedHosts } = object(copy.value, "the site", [
    "gates",
    "harness",
    "trustedHosts",
  ]);
  if (!Array.isArray(gates) || gates.length === 0)
    return bad(
      "gates must be a non-empty array",
      'e.g. [{ "id": "promotion", "stage": "review" }]',
    );
  const places = gates.map((g, i) => {
    const { id, stage } = object(g, `gates[${i}]`, ["id", "stage"]);
    assertId(id, `promotion site: gates[${i}].id`);
    assertId(stage, `promotion site: gates[${i}].stage`);
    return { id: id as string, stage: stage as string };
  });
  for (const key of ["id", "stage"] as const)
    if (new Set(places.map((g) => g[key])).size !== places.length)
      bad(`gates names one ${key} twice`, "give each stage one gate of its own");
  return {
    gates: places,
    harness: object(harness, "harness", ["heldOut", "regression", "security"]),
    trustedHosts,
  } as PromotionSite;
}

/** What the gate asks for, at every risk level; anything missing or empty fails `invalid-input`. */
export function promotionOptions(site: PromotionSite): TrustedEvidenceOptions {
  const { gates, harness, trustedHosts } = siteOf(site);
  const options: TrustedEvidenceOptions = {
    gates: gates.map((g) => g.id),
    checks: [
      { kind: PROMOTION_KINDS.heldOut, harness: harness.heldOut },
      { kind: PROMOTION_KINDS.regression, harness: harness.regression },
      { kind: PROMOTION_KINDS.security, harness: harness.security },
    ],
    review: { kind: PROMOTION_KINDS.review },
    trustedHosts,
    highRisk: { levels: [...RISK_LEVELS], requires: ["human"] },
  };
  trustedOptions(options, "promotion site");
  return options;
}

/** Ids of the gates that belong to a phase of the config and not to a stage (waterfall). */
function phaseGates(config: unknown): unknown[] {
  const phases = isObj(config) && Array.isArray(config.phases) ? config.phases : [];
  return phases.map((p: unknown) => (isObj(p) && isObj(p.gate) ? p.gate.id : undefined));
}

function gatedStages(stages: Stage[], config: unknown, gates: PromotionSite["gates"]): Stage[] {
  for (const { id, stage } of gates) {
    if (!stages.some((s) => s.id === stage))
      bad(`unknown stage "${stage}"`, `stages: ${stages.map((s) => s.id).join(", ")}`);
    if (phaseGates(config).includes(id))
      bad(`"${id}" is the gate of a phase, not of an item`, "give the gate another id");
    const other = stages.find((s) => s.gate && (s.id === stage) !== (s.gate.id === id));
    if (other)
      bad(
        `stage "${other.id}" has the gate "${other.gate!.id}" already`,
        "name that gate on its stage, or use a stage without a gate",
      );
  }
  return stages.map((s) => {
    const own = gates.find((g) => g.stage === s.id);
    return own && !s.gate
      ? { ...s, gate: { id: own.id, requires: [], evidence: [], onFail: { action: "block" } } }
      : s;
  });
}

/**
 * `methodology` for the promotion job of a site: puts the gates into the stages at `init`, and lets
 * nothing pass them without the three checks, an independent review and a person.
 */
export function withPromotion<C, N extends string>(
  methodology: Methodology<C, N>,
  site: PromotionSite,
): Methodology<C, N> {
  const options = promotionOptions(site);
  const { gates } = siteOf(site);
  const gated: Methodology<C, N> = {
    ...methodology,
    defaultStages: (config) => gatedStages(methodology.defaultStages(config), config, gates),
  };
  return withTrustedEvidence(gated, options);
}
