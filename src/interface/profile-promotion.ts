// ADLC E5 (ex-workflow #67, docs/adlc/specs/E5-spec.md section 4): the gate of a promotion job. A
// candidate is an ordinary work item, and the policy of C5 judges it with settings that are fixed
// here: a site gives digests, hosts and stages, and can leave out no check, no review and no person.
import { plainCopy, readEvidenceBook } from "../common/adlc/evidence-book.ts";
import type { Digest } from "../common/adlc/types.ts";
import { candidateText, PROMOTION_KINDS } from "../common/profiles/candidate.ts";
import { quoted } from "../common/profiles/text.ts";
import { RISK_LEVELS } from "../common/risk/options.ts";
import { assertId, fail, failInput } from "../core/errors.ts";
import type { Event, Methodology, Stage, WorkflowState } from "../core/types.ts";
import { EVIDENCE_KEY } from "./evidence-state.ts";
import { readExt } from "./ext.ts";
import { heldWith, openLooks, type OpenLook } from "./profile-approval-looks.ts";
import { promotionBook } from "./profile-candidate.ts";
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
 * nothing pass them without the three checks, an independent review and a person. A person cannot open
 * them while a look at the candidate is out: its report could not be stored after that.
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
  const trusted = withTrustedEvidence(gated, options);
  return {
    ...trusted,
    // a completion passes no gate here: every level asks for a person, who decides after it
    afterDecide(state, entry, decision, by, note, now) {
      const next = trusted.afterDecide!(state, entry, decision, by, note, now);
      for (const e of next.events.slice(state.events.length))
        if (e.type === "gate.trusted") assertNoneOut(next, e);
      return next;
    },
  };
}

/** Refuses a pass of a candidate while a run is out that may still bring a report on it. */
function assertNoneOut(state: WorkflowState<string>, pass: Event): void {
  const { item, gate, subject } = pass.payload as {
    item: string;
    gate: string;
    subject: { artifactDigest: Digest };
  };
  const out = looksOut(state, item, subject.artifactDigest);
  const at = `gate "${gate}" on "${item}"`;
  if (!out)
    return fail(
      "gate-unmet",
      `${at}: the books of the job cannot be read, so nobody knows which look is out`,
      "load the last state that reads",
      { items: [item] },
    );
  if (out.length === 0) return;
  const way = wayOn(out, item);
  // in the message too: the runtime gives a person the message only
  const why = `${at}: ${out.map((look) => look.why).join("; ")}: ${way}`;
  fail("gate-unmet", why, way, { items: [item] });
}

/** What helps: one run that can never end is enough to block the text on every item for good. */
function wayOn(out: OpenLook[], own: string): string {
  // the item of the gate itself is closed only by the pass that is refused here
  const closed = out.find((look) => look.closed && look.item !== own);
  if (closed)
    return `item "${closed.item}" is closed and takes no report any more: reject this candidate, and bring one with a new text, such as a higher version, on a new item`;
  const ends = out.map((look) => `run "${look.run}" on item "${look.item}"`).join(", ");
  return `store the end of ${ends}: its report, or that it crashed when it is lost, and then send a new look; then decide again, or reject the candidate`;
}

/**
 * The looks at the present candidate of an item that are out; none for an item without one, and
 * undefined when the books cannot be read.
 */
function looksOut(
  state: WorkflowState<string>,
  itemId: string,
  digest: Digest | undefined,
): OpenLook[] | undefined {
  const book = promotionBook(state);
  const evidence = readEvidenceBook(readExt(state, EVIDENCE_KEY), state.events);
  if (!book.ok || !evidence.ok) return undefined;
  const { candidates } = book.value;
  const record = Object.hasOwn(candidates, itemId) ? candidates[itemId]!.at(-1) : undefined;
  const text = record && candidateText(record);
  if (!text?.ok) return [];
  return openLooks(state, evidence.value, heldWith(book.value, text.value), digest);
}
